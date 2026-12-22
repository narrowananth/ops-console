import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { Inject, Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { ErrorCode, isLoopbackHost, MCP_PATH, Scope } from '@ops-console/shared';
import express, { type Request, type Response, Router } from 'express';
import { z } from 'zod';
import { DAEMON_ADDRESS, type DaemonAddress } from '../common/daemon-address';
import { ApiError } from '../common/errors';
import { RootRoutes } from '../common/root-routes';
import { SESSION, type Session } from '../common/session';
import { ManagedPolicy } from '../policy/managed-policy';
import { DeviceProofs, DPOP_HEADER } from '../remote/device-proof';
import { PairedDevices } from '../remote/paired-devices';
import { reachedRemotePort } from '../remote/principal';
import { McpApprovals } from './approvals';
import { McpClientRegistry } from './client-registry';
import { inputSchema, type SessionTool, SessionTools } from './session-tools';

const RESOURCE_METADATA = '/.well-known/oauth-protected-resource';
const SERVER_METADATA = '/.well-known/oauth-authorization-server';
/** The console's page where the operator allows or denies a sign-in. */
export const APPROVAL_PAGE = '/mcp-authorize';

const registerSchema = z.object({
  client_name: z.string().trim().min(1).max(100).optional(),
  redirect_uris: z.array(z.string()).min(1).max(10),
});

const authorizeSchema = z.object({
  response_type: z.literal('code'),
  client_id: z.string().min(1),
  redirect_uri: z.string().min(1).optional(),
  code_challenge: z.string().min(43).max(128),
  code_challenge_method: z.literal('S256'),
  state: z.string().max(1000).optional(),
});

const tokenSchema = z.discriminatedUnion('grant_type', [
  z.object({
    grant_type: z.literal('authorization_code'),
    code: z.string().min(1),
    client_id: z.string().min(1),
    redirect_uri: z.string().optional(),
    code_verifier: z.string().min(43).max(128),
  }),
  z.object({ grant_type: z.literal('refresh_token'), refresh_token: z.string().min(1), client_id: z.string().min(1) }),
]);

/** Who called `/mcp`: an MCP client acts as a Loopback client; a Paired device holds its Scopes. */
type Caller = { scopes: readonly Scope[] | 'all' };

/** `https`, or `http` to this machine, as MCP's authorization spec allows a redirect address. */
export function redirectAllowed(uri: string): boolean {
  let url: URL;
  try {
    url = new URL(uri);
  } catch {
    return false;
  }
  if (url.hash !== '') return false;
  if (url.protocol === 'https:') return true;
  return url.protocol === 'http:' && isLoopbackHost(url.hostname);
}

/**
 * The MCP endpoint and the console's own OAuth server (docs/specs/mcp-policy.md), outside `/api`. OAuth answers on the
 * daemon's own port only; `/mcp` answers on both, taking a Device token on the Remote port. A Managed policy that turns
 * outside MCP clients off closes all of it with 403 `policy_denied`.
 */
@Injectable()
export class McpRoutes implements OnModuleInit {
  private readonly log = new Logger('mcp-clients');

  constructor(
    @Inject(RootRoutes) private readonly root: RootRoutes,
    @Inject(ManagedPolicy) private readonly policy: ManagedPolicy,
    @Inject(McpClientRegistry) private readonly registry: McpClientRegistry,
    @Inject(McpApprovals) private readonly approvals: McpApprovals,
    @Inject(PairedDevices) private readonly devices: PairedDevices,
    @Inject(DeviceProofs) private readonly proofs: DeviceProofs,
    @Inject(SessionTools) private readonly tools: SessionTools,
    @Inject(DAEMON_ADDRESS) private readonly address: DaemonAddress,
    @Inject(SESSION) private readonly session: Session,
  ) {}

  onModuleInit(): void {
    this.root.add(this.router());
  }

  router(): Router {
    const router = Router();
    // Prefixes: `use` matches whole path segments, so `/mcp` leaves the approval page's `/mcp-authorize` alone.
    const paths = [MCP_PATH, RESOURCE_METADATA, SERVER_METADATA, '/oauth'];
    router.use(paths, (request, response, next) => {
      const denied = this.policy.denial('mcpClients');
      if (denied !== null) {
        refuse(response, new ApiError(403, ErrorCode.PolicyDenied, denied));
        return;
      }
      if (request.baseUrl !== MCP_PATH && reachedRemotePort(request)) {
        refuse(
          response,
          new ApiError(403, ErrorCode.LoopbackOnly, "Sign in to the console's MCP endpoint on the console's machine."),
        );
        return;
      }
      next();
    });
    router.use(paths, express.json({ limit: '2mb' }), express.urlencoded({ extended: false }));
    router.all(MCP_PATH, (request, response) => this.mcp(request, response));
    router.get([RESOURCE_METADATA, `${RESOURCE_METADATA}${MCP_PATH}`], (request, response) => {
      const base = baseOf(request);
      response.json({
        resource: `${base}${MCP_PATH}`,
        authorization_servers: [base],
        bearer_methods_supported: ['header'],
        resource_name: 'Ops Console',
      });
    });
    router.get(SERVER_METADATA, (request, response) => {
      const base = baseOf(request);
      response.json({
        issuer: base,
        authorization_endpoint: `${base}/oauth/authorize`,
        token_endpoint: `${base}/oauth/token`,
        registration_endpoint: `${base}/oauth/register`,
        revocation_endpoint: `${base}/oauth/revoke`,
        response_types_supported: ['code'],
        grant_types_supported: ['authorization_code', 'refresh_token'],
        code_challenge_methods_supported: ['S256'],
        token_endpoint_auth_methods_supported: ['none'],
        revocation_endpoint_auth_methods_supported: ['none'],
      });
    });
    router.post('/oauth/register', (request, response) => this.register(request, response));
    router.get('/oauth/authorize', (request, response) => this.authorize(request, response));
    router.post('/oauth/token', (request, response) => this.token(request, response));
    router.post('/oauth/revoke', (request, response) => {
      const token = typeof request.body?.token === 'string' ? request.body.token : '';
      if (token !== '') this.registry.revokeToken(token);
      response.status(200).end();
    });
    return router;
  }

  private register(request: Request, response: Response): void {
    const parsed = registerSchema.safeParse(request.body);
    if (!parsed.success) {
      oauthError(response, 400, 'invalid_client_metadata', 'client_name and redirect_uris are needed.');
      return;
    }
    const bad = parsed.data.redirect_uris.find((uri) => !redirectAllowed(uri));
    if (bad !== undefined) {
      oauthError(response, 400, 'invalid_redirect_uri', 'A redirect address must be https, or http to this machine.');
      return;
    }
    const name = parsed.data.client_name ?? 'MCP client';
    const row = this.registry.register(name, parsed.data.redirect_uris);
    response.status(201).json({
      client_id: row.id,
      client_id_issued_at: Math.floor(Date.parse(row.createdAt) / 1000),
      client_name: name,
      redirect_uris: parsed.data.redirect_uris,
      token_endpoint_auth_method: 'none',
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
    });
  }

  private authorize(request: Request, response: Response): void {
    const parsed = authorizeSchema.safeParse(request.query);
    const client = typeof request.query.client_id === 'string' ? this.registry.client(request.query.client_id) : null;
    // Without a known client and address the browser cannot go back safely, so the error shows here.
    if (!client) {
      oauthError(response, 400, 'invalid_client', 'This client is not registered with the console.');
      return;
    }
    const redirect = typeof request.query.redirect_uri === 'string' ? request.query.redirect_uri : client.redirects[0];
    if (redirect === undefined || !client.redirects.includes(redirect)) {
      oauthError(response, 400, 'invalid_request', 'redirect_uri is not one the client registered.');
      return;
    }
    if (!parsed.success) {
      const url = new URL(redirect);
      url.searchParams.set('error', 'invalid_request');
      url.searchParams.set('error_description', 'PKCE with S256 and response_type=code are needed.');
      if (typeof request.query.state === 'string') url.searchParams.set('state', request.query.state);
      response.redirect(302, url.toString());
      return;
    }
    const id = this.approvals.open({
      clientId: client.id,
      clientName: client.name,
      redirectUri: redirect,
      state: parsed.data.state ?? null,
      challenge: parsed.data.code_challenge,
    });
    response.redirect(302, `${APPROVAL_PAGE}/${id}`);
  }

  private token(request: Request, response: Response): void {
    response.setHeader('Cache-Control', 'no-store');
    const parsed = tokenSchema.safeParse(request.body);
    if (!parsed.success) {
      oauthError(response, 400, 'invalid_request', 'grant_type, client_id and the grant fields are needed.');
      return;
    }
    const input = parsed.data;
    let pair: ReturnType<McpClientRegistry['issue']> | null;
    if (input.grant_type === 'authorization_code') {
      const clientId = this.approvals.redeem(input.code, input.client_id, input.redirect_uri, input.code_verifier);
      pair = clientId === null ? null : this.registry.issue(clientId);
    } else {
      pair = this.registry.refresh(input.client_id, input.refresh_token);
    }
    if (pair === null) {
      oauthError(response, 400, 'invalid_grant', 'The code or refresh token is wrong, used or expired. Sign in again.');
      return;
    }
    response.json({
      access_token: pair.access,
      token_type: 'Bearer',
      expires_in: pair.expiresInS,
      refresh_token: pair.refresh,
    });
  }

  private async mcp(request: Request, response: Response): Promise<void> {
    const caller = this.caller(request, response);
    if (caller === null) return;
    if (request.method !== 'POST') {
      response.setHeader('Allow', 'POST');
      response.status(405).json({ error: { code: 'method_not_allowed', message: 'The endpoint takes POST only.' } });
      return;
    }
    const deferred = request.query.tools === 'deferred';
    const server = this.server(caller, deferred);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    response.on('close', () => {
      void transport.close();
      void server.close();
    });
    try {
      await server.connect(transport);
      await transport.handleRequest(request, response, request.body);
    } catch (error) {
      this.log.warn(`an MCP request failed: ${error instanceof Error ? error.message : String(error)}`);
      if (!response.headersSent)
        response.status(500).json({ error: { code: 'internal', message: 'The request failed.' } });
    }
  }

  /** The caller a request's bearer names; null after answering 401 or 403. */
  private caller(request: Request, response: Response): Caller | null {
    const header = request.headers.authorization;
    const token = header?.startsWith('Bearer ') ? header.slice('Bearer '.length) : undefined;
    if (reachedRemotePort(request)) {
      // A device token bound to a Device key needs its proof here too, as on the API.
      const proof = request.headers[DPOP_HEADER];
      const pathname = request.originalUrl.split('?')[0] ?? '';
      const proven = (jkt: string) =>
        token !== undefined &&
        this.proofs.check(typeof proof === 'string' ? proof : undefined, request.method, pathname, token) === jkt;
      const found =
        token === undefined ? null : this.devices.authenticate(token, request.socket.remoteAddress ?? null, proven);
      if (found === null) {
        this.unauthorized(response, `http://127.0.0.1:${this.address.port}`, token !== undefined);
        return null;
      }
      if (found.pending) {
        refuse(response, new ApiError(403, ErrorCode.ApprovalPending, 'Approve this device on the console first.'));
        return null;
      }
      return { scopes: found.device.scopes };
    }
    // The session token is the console's own; an MCP client signs in, or uses a Client token.
    if (token === undefined || this.session.accepts(token) || this.registry.authenticate(token) === null) {
      this.unauthorized(response, baseOf(request), token !== undefined);
      return null;
    }
    return { scopes: 'all' };
  }

  private unauthorized(response: Response, base: string, gave: boolean): void {
    const error = gave ? ', error="invalid_token"' : '';
    response.setHeader('WWW-Authenticate', `Bearer resource_metadata="${base}${RESOURCE_METADATA}"${error}`);
    refuse(response, new ApiError(401, ErrorCode.Unauthorized, 'Sign in to the console, or use a Client token.'));
  }

  /** A server for one request: the endpoint keeps no MCP session. */
  private server(caller: Caller, deferred: boolean): Server {
    const server = new Server(
      { name: 'ops-console', title: 'Ops Console', version: this.session.version },
      {
        capabilities: { tools: {} },
        instructions:
          "Ops Console's Sessions: list and read them, start one, send a message, and catch up with get_milestones.",
      },
    );
    server.setRequestHandler(ListToolsRequestSchema, () => ({
      tools: this.tools.tools
        .filter((one) => !deferred || one.name === 'tool_search')
        .map((one) => ({ name: one.name, description: one.description, inputSchema: listed(one) })),
    }));
    server.setRequestHandler(CallToolRequestSchema, async (call) => {
      const one = this.tools.find(call.params.name);
      if (!one) return failed(`No tool named ${call.params.name}. tool_search finds the tools.`);
      if (caller.scopes !== 'all' && !caller.scopes.includes(one.scope)) {
        return failed(`This device was paired without the ${scopeName(one.scope)} Scope, which ${one.name} needs.`);
      }
      const input = one.input.safeParse(call.params.arguments ?? {});
      if (!input.success) return failed(`Invalid arguments: ${z.prettifyError(input.error)}`);
      try {
        const answer = await one.call(input.data as never);
        return { content: [{ type: 'text' as const, text: JSON.stringify(answer) }] };
      } catch (error) {
        return failed(error instanceof Error ? error.message : String(error));
      }
    });
    return server;
  }
}

function listed(one: SessionTool): { type: 'object'; [key: string]: unknown } {
  return { ...inputSchema(one), type: 'object' };
}

function failed(text: string) {
  return { content: [{ type: 'text' as const, text }], isError: true };
}

const scopeName = (scope: Scope): string => (scope === Scope.Read ? 'Read' : 'Sessions');

/** Where the client reached the daemon's own port, as it names it; the HTTP guard already checked it is this machine. */
function baseOf(request: Request): string {
  return `http://${request.headers.host ?? '127.0.0.1'}`;
}

function refuse(response: Response, error: ApiError): void {
  response.locals.errorCode = error.code;
  response.status(error.status).json({ error: { code: error.code, message: error.message } });
}

function oauthError(response: Response, status: number, error: string, description: string): void {
  response.status(status).json({ error, error_description: description });
}
