import { createHash, randomBytes } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { ErrorCode, MCP_APPROVAL_WAIT_MS, type McpApprovalRequest } from '@ops-console/shared';
import { ApiError } from '../common/errors';
import { McpClientRegistry } from './client-registry';

/** An authorization code is swapped for tokens within this long, or not at all. */
const CODE_LIFE_MS = 60_000;

type Request = {
  id: string;
  clientId: string;
  clientName: string;
  redirectUri: string;
  state: string | null;
  challenge: string;
  expiresAt: number;
};

type Code = { clientId: string; redirectUri: string; challenge: string; expiresAt: number };

/**
 * Sign-ins waiting for the operator's Allow or Deny on the approval page, and the codes Allow hands out. In memory only:
 * a restart drops them and the client asks again (docs/specs/mcp-policy.md).
 */
@Injectable()
export class McpApprovals {
  private readonly requests = new Map<string, Request>();
  private readonly codes = new Map<string, Code>();

  constructor(@Inject(McpClientRegistry) private readonly registry: McpClientRegistry) {}

  /** A request the authorization endpoint checked; the approval page reads it by the id returned. */
  open(input: Omit<Request, 'id' | 'expiresAt'>): string {
    this.sweep();
    const id = randomBytes(16).toString('base64url');
    this.requests.set(id, { ...input, id, expiresAt: Date.now() + MCP_APPROVAL_WAIT_MS });
    return id;
  }

  get(id: string): McpApprovalRequest {
    const found = this.live(id);
    return {
      id: found.id,
      client_name: found.clientName,
      redirect_uri: found.redirectUri,
      expires_at: new Date(found.expiresAt).toISOString(),
    };
  }

  /** Allow: the client is approved and the browser goes back with a code. */
  approve(id: string): string {
    const found = this.live(id);
    this.requests.delete(id);
    this.registry.approve(found.clientId);
    const code = randomBytes(32).toString('base64url');
    this.codes.set(code, {
      clientId: found.clientId,
      redirectUri: found.redirectUri,
      challenge: found.challenge,
      expiresAt: Date.now() + CODE_LIFE_MS,
    });
    return back(found, { code });
  }

  /** Deny: the browser goes back with `access_denied`. */
  deny(id: string): string {
    const found = this.live(id);
    this.requests.delete(id);
    return back(found, { error: 'access_denied', error_description: 'The operator denied the sign-in.' });
  }

  /** Swaps a code once; null when it is unknown, used, expired, another client's or the verifier does not match. */
  redeem(code: string, clientId: string, redirectUri: string | undefined, verifier: string): string | null {
    const found = this.codes.get(code);
    this.codes.delete(code);
    if (!found || found.expiresAt <= Date.now() || found.clientId !== clientId) return null;
    if (redirectUri !== undefined && redirectUri !== found.redirectUri) return null;
    if (createHash('sha256').update(verifier).digest('base64url') !== found.challenge) return null;
    return found.clientId;
  }

  private live(id: string): Request {
    const found = this.requests.get(id);
    if (!found || found.expiresAt <= Date.now()) {
      this.requests.delete(id);
      throw new ApiError(
        404,
        ErrorCode.NotFound,
        'This sign-in request timed out or was answered. Sign in again from the client.',
      );
    }
    return found;
  }

  private sweep(): void {
    const now = Date.now();
    for (const [id, one] of this.requests) if (one.expiresAt <= now) this.requests.delete(id);
    for (const [code, one] of this.codes) if (one.expiresAt <= now) this.codes.delete(code);
  }
}

function back(request: Request, params: Record<string, string>): string {
  const url = new URL(request.redirectUri);
  for (const [name, value] of Object.entries(params)) url.searchParams.set(name, value);
  if (request.state !== null) url.searchParams.set('state', request.state);
  return url.toString();
}
