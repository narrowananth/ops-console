import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Patch, Post, Put, Req } from '@nestjs/common';
import {
  createPairingCodeSchema,
  createPairingSchema,
  ErrorCode,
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
} from '@ops-console/shared';
import type { Request } from 'express';
import { z } from 'zod';
import { ApiError, parseInput } from '../common/errors';
import { ManagedPolicy } from '../policy/managed-policy';
import { PairedDevices } from './paired-devices';
import { PairingCodes, SocketTickets } from './pairing-codes';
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
    return { data: await this.remote.set(input.mode, input.port) };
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

  /** Require approval for new devices, on or off. */
  @Patch('remote-access')
  @RequiresScope(LOOPBACK_ONLY)
  patch(@Body() body: unknown): { data: RemoteAccessView } {
    const input = parseInput(patchRemoteAccessSchema, body, 'body');
    return { data: this.remote.setRequireApproval(input.require_approval) };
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
    const made = this.codes.make(input.scopes, input.label ?? null);
    const address = view.addresses[0] ?? `http://${view.machine}:${view.port}`;
    return {
      data: {
        code: made.typed,
        link: `${address}/pair#code=${made.secret}`,
        expires_at: new Date(made.expiresAt).toISOString(),
        scopes: [...new Set([Scope.Read, ...input.scopes])],
      },
    };
  }

  /** The Remote port's one route without a credential: a Pairing code in, a Device token out. */
  @Post('pairings')
  @RequiresScope(LOOPBACK_ONLY)
  pair(@Req() request: Request, @Body() body: unknown): { data: Pairing } {
    if (principalOf(request).kind !== 'pairing') {
      throw new ApiError(404, ErrorCode.NotFound, 'Pairing happens on the Remote port, without a credential');
    }
    const input = parseInput(createPairingSchema, body, 'body');
    const granted = this.codes.redeem(input.code);
    const paired = this.devices.create({
      name: granted.label ?? input.name,
      scopes: granted.scopes,
      route: this.remote.mode() === RemoteAccessMode.Lan ? PairedDeviceRoute.Lan : PairedDeviceRoute.Tailscale,
      userAgent: request.headers['user-agent'] ?? null,
      address: request.socket.remoteAddress ?? null,
      pending: this.remote.requiresApproval(),
    });
    return { data: paired };
  }

  @Post('socket-tickets')
  @RequiresScope(Scope.Read)
  ticket(@Req() request: Request): { data: SocketTicket } {
    const id = deviceId(request);
    if (id === null) {
      throw new ApiError(409, ErrorCode.InvalidState, 'A Loopback client opens sockets with its session token');
    }
    const issued = this.tickets.issue(id);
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

function deviceId(request: Request): string | null {
  const principal = principalOf(request);
  return principal.kind === 'device' || principal.kind === 'pending' ? principal.device.id : null;
}
