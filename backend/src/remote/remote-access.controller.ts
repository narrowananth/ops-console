import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Patch, Post, Put, Req } from '@nestjs/common';
import {
  createMediaTicketSchema,
  createPairingCodeSchema,
  createPairingSchema,
  ErrorCode,
  type MediaTicket,
  type PairedDevice,
  PairedDeviceRoute,
  type Pairing,
  type PairingCode,
  patchRemoteAccessSchema,
  policyDeniedMessage,
  putRemoteAccessSchema,
  RemoteAccessMode,
  type RemoteAccess as RemoteAccessView,
  renamePairedDeviceSchema,
  Scope,
  type SocketTicket,
  type TailscaleCheck,
  type UnusedPairingCode,
} from '@ops-console/shared';
import type { Request } from 'express';
import { z } from 'zod';
import { ApiError, parseInput } from '../common/errors';
import { ManagedPolicy } from '../policy/managed-policy';
import { DeviceProofs, DPOP_HEADER } from './device-proof';
import { PairedDevices } from './paired-devices';
import { type MediaHolder, MediaTickets, PairingCodes, SocketTickets, type TicketHolder } from './pairing-codes';
import { principalOf } from './principal';
import { RemoteAccess } from './remote-access.service';
import { AllowsPending, LOOPBACK_ONLY, RequiresScope } from './route-scope';

const idParams = z.object({ id: z.string().min(1) });

/** Remote access, Pairing codes, pairing, Socket tickets and Paired devices (ADR 0003). */
@Controller()
export class RemoteAccessController {
  constructor(
    @Inject(RemoteAccess) private readonly remote: RemoteAccess,
    @Inject(PairedDevices) private readonly devices: PairedDevices,
    @Inject(PairingCodes) private readonly codes: PairingCodes,
    @Inject(SocketTickets) private readonly tickets: SocketTickets,
    @Inject(ManagedPolicy) private readonly policy: ManagedPolicy,
    @Inject(MediaTickets) private readonly media: MediaTickets,
    @Inject(DeviceProofs) private readonly proofs: DeviceProofs,
  ) {}

  @Get('remote-access')
  @RequiresScope(Scope.Read)
  @AllowsPending()
  view(@Req() request: Request): { data: RemoteAccessView } {
    const id = deviceId(request);
    if (id === null) return { data: this.remote.view(null) };
    return { data: this.remote.view(this.devices.get(id, id), request.headers.host ?? null) };
  }

  @Put('remote-access')
  @RequiresScope(LOOPBACK_ONLY)
  async set(@Body() body: unknown): Promise<{ data: RemoteAccessView }> {
    const input = parseInput(putRemoteAccessSchema, body, 'body');
    return { data: await this.remote.set(input.mode, input.port, input.tailscale_port) };
  }

  /** Whether Tailscale is installed, running and signed in, for the setup card. */
  @Get('remote-access/tailscale')
  @RequiresScope(LOOPBACK_ONLY)
  async tailscale(): Promise<{ data: TailscaleCheck }> {
    return { data: await this.remote.tailscaleCheck() };
  }

  /** Opens Tailscale's app on macOS, where the operator signs in and connects. */
  @Post('remote-access/tailscale/open')
  @RequiresScope(LOOPBACK_ONLY)
  @HttpCode(204)
  async openTailscale(): Promise<void> {
    await this.remote.openTailscale();
  }

  /** Require approval for new devices, on or off, the Pairing address and the Machine name. */
  @Patch('remote-access')
  @RequiresScope(LOOPBACK_ONLY)
  patch(@Body() body: unknown): { data: RemoteAccessView } {
    const input = parseInput(patchRemoteAccessSchema, body, 'body');
    // The address is checked first, so a body with a wrong address changes nothing.
    if (input.pairing_address !== undefined) this.remote.setPairingAddress(input.pairing_address);
    if (input.machine_name !== undefined) this.remote.setMachineName(input.machine_name);
    if (input.require_approval !== undefined) this.remote.setRequireApproval(input.require_approval);
    return { data: this.remote.view(null) };
  }

  @Post('pairing-codes')
  @RequiresScope(LOOPBACK_ONLY)
  makeCode(@Body() body: unknown): { data: PairingCode } {
    const input = parseInput(createPairingCodeSchema, body, 'body');
    const view = this.remote.view(null);
    if (view.mode === RemoteAccessMode.Off) {
      throw new ApiError(409, ErrorCode.RemoteAccessOff, 'Turn on Remote access first');
    }
    const allowed = this.policy.pairingScopes();
    const beyond =
      allowed === null ? [] : input.scopes.filter((scope) => scope !== Scope.Read && !allowed.includes(scope));
    if (beyond.length > 0) {
      throw new ApiError(
        403,
        ErrorCode.PolicyDenied,
        policyDeniedMessage(this.policy.organization ?? '', `pairing a device with the ${beyond.join(', ')} Scope`),
      );
    }
    if (input.address !== undefined && !this.remote.shows(input.address)) {
      throw new ApiError(400, ErrorCode.ValidationFailed, 'Pick one of the addresses Remote access shows.');
    }
    const address = input.address ?? view.pairing_address ?? `http://${view.machine}:${view.port}`;
    const made = this.codes.make(input.scopes, input.label ?? null, address);
    return { data: { ...made.code, code: made.typed, link: `${address}/pair#code=${made.secret}` } };
  }

  /** Pairing codes not yet used, without their link or code. */
  @Get('pairing-codes')
  @RequiresScope(LOOPBACK_ONLY)
  codesList(): { data: UnusedPairingCode[] } {
    return { data: this.codes.list() };
  }

  @Delete('pairing-codes/:id')
  @RequiresScope(LOOPBACK_ONLY)
  @HttpCode(204)
  cancelCode(@Param() params: unknown): void {
    this.codes.cancel(parseInput(idParams, params, 'params').id);
  }

  /** The Remote port's one route without a credential: a Pairing code in, a Device token out. */
  @Post('pairings')
  @RequiresScope(LOOPBACK_ONLY)
  pair(@Req() request: Request, @Body() body: unknown): { data: Pairing } {
    if (principalOf(request).kind !== 'pairing') {
      throw new ApiError(404, ErrorCode.NotFound, 'Pairing happens on the Remote port, without a credential');
    }
    const input = parseInput(createPairingSchema, body, 'body');
    const jkt = bindingKey(this.proofs, request);
    const granted = this.codes.redeem(input.code);
    const paired = this.devices.create({
      name: granted.label ?? input.name,
      scopes: granted.scopes,
      route: this.remote.mode() === RemoteAccessMode.Lan ? PairedDeviceRoute.Lan : PairedDeviceRoute.Tailscale,
      userAgent: request.headers['user-agent'] ?? null,
      address: request.socket.remoteAddress ?? null,
      pending: this.remote.requiresApproval(),
      jkt,
      ...(input.kind ? { kind: input.kind } : {}),
    });
    return { data: paired };
  }

  @Post('socket-tickets')
  @RequiresScope(Scope.Read)
  ticket(@Req() request: Request): { data: SocketTicket } {
    const holder = ticketHolder(request);
    if (holder === null || holder.kind === 'session') {
      throw new ApiError(
        409,
        ErrorCode.InvalidState,
        'A script token opens no socket, and the session token opens one directly',
      );
    }
    const issued = this.tickets.issue(holder);
    return { data: { ticket: issued.ticket, expires_at: new Date(issued.expiresAt).toISOString() } };
  }

  /** A ticket a `<video>` or `<audio>` element loads one GET path with, since it sends no header. */
  @Post('media-tickets')
  @RequiresScope(Scope.Read)
  mediaTicket(@Req() request: Request, @Body() body: unknown): { data: MediaTicket } {
    const { path } = parseInput(createMediaTicketSchema, body, 'body');
    const holder = ticketHolder(request);
    if (holder === null) throw new ApiError(409, ErrorCode.InvalidState, 'A script token sends its own header');
    const issued = this.media.issue(holder, path);
    return { data: { ticket: issued.ticket, expires_at: new Date(issued.expiresAt).toISOString() } };
  }

  @Get('paired-devices')
  @RequiresScope(LOOPBACK_ONLY)
  list(): { data: PairedDevice[] } {
    return { data: this.devices.list(null) };
  }

  @Patch('paired-devices/:id')
  @RequiresScope(LOOPBACK_ONLY)
  rename(@Param() params: unknown, @Body() body: unknown): { data: PairedDevice } {
    const { id } = parseInput(idParams, params, 'params');
    return { data: this.devices.rename(id, parseInput(renamePairedDeviceSchema, body, 'body').name) };
  }

  /** Lets in a device waiting for approval. Only someone at the console's machine approves. */
  @Post('paired-devices/:id/approve')
  @RequiresScope(LOOPBACK_ONLY)
  @HttpCode(200)
  approve(@Param() params: unknown): { data: PairedDevice } {
    const { id } = parseInput(idParams, params, 'params');
    return { data: this.devices.approve(id) };
  }

  /** Revokes an active device, denies a waiting one, or removes an ended one. A Paired device may end only itself:
   * Forget this console, or Cancel while it waits. */
  @Delete('paired-devices/:id')
  @RequiresScope(Scope.Read)
  @AllowsPending()
  @HttpCode(204)
  end(@Req() request: Request, @Param() params: unknown): void {
    const { id } = parseInput(idParams, params, 'params');
    const own = deviceId(request);
    if (own !== null && own !== id) {
      throw new ApiError(403, ErrorCode.LoopbackOnly, 'Only a browser on the console’s own machine can do this.');
    }
    this.devices.end(id);
  }
}

/** Who a ticket is issued to: the device, the Sign-in, or the session token's client; null for a Script token. */
function ticketHolder(request: Request): MediaHolder | null {
  const principal = principalOf(request);
  if (principal.kind === 'device') return { kind: 'device', id: principal.device.id } satisfies TicketHolder;
  if (principal.kind !== 'loopback') return null;
  return principal.signInId === null ? { kind: 'session' } : { kind: 'sign_in', id: principal.signInId };
}

/**
 * The Device key a new token is bound to: the thumbprint of the key that signed the request's proof, or null when it
 * carries none. A proof that is there but fails is refused, so a page never believes it is bound when it is not.
 */
export function bindingKey(proofs: DeviceProofs, request: Request): string | null {
  const proof = request.headers[DPOP_HEADER];
  if (proof === undefined) return null;
  const pathname = request.originalUrl.split('?')[0] ?? '';
  const jkt = proofs.check(typeof proof === 'string' ? proof : undefined, request.method, pathname, null);
  if (jkt === null) throw new ApiError(401, ErrorCode.Unauthorized, 'The Device key proof is wrong or stale.');
  return jkt;
}

function deviceId(request: Request): string | null {
  const principal = principalOf(request);
  return principal.kind === 'device' || principal.kind === 'pending' ? principal.device.id : null;
}
