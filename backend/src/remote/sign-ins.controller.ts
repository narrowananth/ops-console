import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Post, Req } from '@nestjs/common';
import {
  createScriptTokenSchema,
  createSignInSchema,
  ErrorCode,
  type ScriptToken,
  type ScriptTokenMade,
  type SignIn,
  type SignInCodeMade,
  type SignInMade,
  type SignOuts,
} from '@ops-console/shared';
import type { Request } from 'express';
import { z } from 'zod';
import { ApiError, parseInput } from '../common/errors';
import { DeviceProofs } from './device-proof';
import { PairedDevices } from './paired-devices';
import { principalOf } from './principal';
import { bindingKey } from './remote-access.controller';
import { LOOPBACK_ONLY, RequiresScope } from './route-scope';
import { ScriptTokens } from './script-tokens';
import { SignInCodes, SignIns } from './sign-ins';

const idParams = z.object({ id: z.string().min(1) });

/** Sign-ins, Sign out all other devices and Script tokens: access handed out at the console's machine (ADR 0003). */
@Controller()
export class SignInsController {
  constructor(
    @Inject(SignIns) private readonly signIns: SignIns,
    @Inject(SignInCodes) private readonly codes: SignInCodes,
    @Inject(PairedDevices) private readonly devices: PairedDevices,
    @Inject(ScriptTokens) private readonly scripts: ScriptTokens,
    @Inject(DeviceProofs) private readonly proofs: DeviceProofs,
  ) {}

  /** What `ops-console open` puts in the URL in place of the session token. */
  @Post('sign-in-codes')
  @RequiresScope(LOOPBACK_ONLY)
  makeCode(): { data: SignInCodeMade } {
    const made = this.codes.make();
    return { data: { code: made.code, expires_at: new Date(made.expiresAt).toISOString() } };
  }

  /** The daemon's own port's one route without a credential: a Sign-in code in, a Sign-in token out. */
  @Post('sign-ins')
  @RequiresScope(LOOPBACK_ONLY)
  signIn(@Req() request: Request, @Body() body: unknown): { data: SignInMade } {
    if (principalOf(request).kind !== 'signing_in') {
      throw new ApiError(404, ErrorCode.NotFound, 'Signing in happens on the daemon’s own port, without a credential');
    }
    const { code } = parseInput(createSignInSchema, body, 'body');
    const jkt = bindingKey(this.proofs, request);
    if (!this.codes.redeem(code)) {
      throw new ApiError(
        401,
        ErrorCode.SignInCodeInvalid,
        'That sign-in link is used or expired. Run `ops-console open` again.',
      );
    }
    return { data: this.signIns.create(request.headers['user-agent'] ?? null, jkt) };
  }

  @Get('sign-ins')
  @RequiresScope(LOOPBACK_ONLY)
  list(@Req() request: Request): { data: SignIn[] } {
    return { data: this.signIns.list(signInId(request)) };
  }

  @Delete('sign-ins/:id')
  @RequiresScope(LOOPBACK_ONLY)
  @HttpCode(204)
  signOut(@Param() params: unknown): void {
    this.signIns.end(parseInput(idParams, params, 'params').id);
  }

  /** Sign out all other devices: every active Paired device and every Sign-in but the caller's. */
  @Post('sign-outs')
  @RequiresScope(LOOPBACK_ONLY)
  @HttpCode(200)
  signOutOthers(@Req() request: Request): { data: SignOuts } {
    const devices = this.devices.revokeAll();
    const signIns = this.signIns.endAllBut(signInId(request));
    return { data: { devices, sign_ins: signIns } };
  }

  @Get('script-tokens')
  @RequiresScope(LOOPBACK_ONLY)
  scriptTokens(): { data: ScriptToken[] } {
    return { data: this.scripts.list() };
  }

  @Post('script-tokens')
  @RequiresScope(LOOPBACK_ONLY)
  issue(@Body() body: unknown): { data: ScriptTokenMade } {
    return { data: this.scripts.create(parseInput(createScriptTokenSchema, body, 'body')) };
  }

  @Delete('script-tokens/:id')
  @RequiresScope(LOOPBACK_ONLY)
  @HttpCode(204)
  revoke(@Param() params: unknown): void {
    this.scripts.end(parseInput(idParams, params, 'params').id);
  }
}

function signInId(request: Request): string | null {
  const principal = principalOf(request);
  return principal.kind === 'loopback' ? principal.signInId : null;
}
