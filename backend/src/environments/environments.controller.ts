import { Readable } from 'node:stream';
import { All, Body, Controller, Delete, Get, HttpCode, Inject, Param, Patch, Post, Req, Res } from '@nestjs/common';
import {
  API_PREFIX,
  createLinkSchema,
  type Environment,
  type InstallUpdate,
  type LinkedEnvironment,
  type LinkOptions,
  linkPasswordSchema,
  patchEnvironmentSchema,
  renameLinkSchema,
  Scope,
  type UpdateState,
  UpdateWhen,
  updateStateSchema,
} from '@ops-console/shared';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { parseInput } from '../common/errors';
import { SESSION, type Session } from '../common/session';
import { LOOPBACK_ONLY, RequiresScope, TakesSecret } from '../remote/route-scope';
import { EnvironmentIdentity } from './environment-identity';
import { LinkedEnvironments } from './linked-environments';

const idParams = z.object({ id: z.string().min(1) });

/** Request headers a proxied call keeps; the credential is the link's own, never the browser's. */
const FORWARDED_REQUEST = ['content-type', 'accept', 'if-none-match', 'range'];
/** Response headers passed back to the browser. */
const FORWARDED_RESPONSE = [
  'content-type',
  'content-disposition',
  'cache-control',
  'etag',
  'content-range',
  'accept-ranges',
];

/** This console's Environment: what other consoles and clients read to tell it apart, and its label. */
@Controller('environment')
export class EnvironmentController {
  constructor(@Inject(EnvironmentIdentity) private readonly identity: EnvironmentIdentity) {}

  @Get()
  @RequiresScope(Scope.Read)
  async describe(): Promise<{ data: Environment }> {
    return { data: await this.identity.describe() };
  }

  /** Renames this console; null goes back to the machine's own name. */
  @Patch()
  @RequiresScope(LOOPBACK_ONLY)
  async rename(@Body() body: unknown): Promise<{ data: Environment }> {
    return { data: await this.identity.rename(parseInput(patchEnvironmentSchema, body, 'body').label) };
  }
}

/** Linked environments, and the proxy that reaches them from this console's own port. Loopback only. */
@RequiresScope(LOOPBACK_ONLY)
@Controller('environments')
export class EnvironmentsController {
  constructor(
    @Inject(LinkedEnvironments) private readonly links: LinkedEnvironments,
    @Inject(SESSION) private readonly session: Session,
  ) {}

  @Get()
  list(): { data: LinkedEnvironment[] } {
    return { data: this.links.list() };
  }

  /** SSH hosts from `~/.ssh/config` and WSL distributions, for the Add environment dialog. */
  @Get('options')
  async options(): Promise<{ data: LinkOptions }> {
    return { data: await this.links.options() };
  }

  @Post()
  async create(@Body() body: unknown): Promise<{ data: LinkedEnvironment }> {
    return { data: await this.links.create(parseInput(createLinkSchema, body, 'body')) };
  }

  @Get(':id')
  get(@Param() params: unknown): { data: LinkedEnvironment } {
    return { data: this.links.get(parseInput(idParams, params, 'params').id) };
  }

  @Patch(':id')
  rename(@Param() params: unknown, @Body() body: unknown): { data: LinkedEnvironment } {
    const { id } = parseInput(idParams, params, 'params');
    return { data: this.links.rename(id, parseInput(renameLinkSchema, body, 'body').label) };
  }

  @Delete(':id')
  @HttpCode(204)
  async remove(@Param() params: unknown): Promise<void> {
    await this.links.remove(parseInput(idParams, params, 'params').id);
  }

  @Post(':id/reconnect')
  @HttpCode(200)
  reconnect(@Param() params: unknown): { data: LinkedEnvironment } {
    return { data: this.links.reconnect(parseInput(idParams, params, 'params').id) };
  }

  /** The operator's answer to the password or passphrase SSH asks for. Used once, never kept. */
  @Post(':id/password')
  @TakesSecret()
  @HttpCode(204)
  password(@Param() params: unknown, @Body() body: unknown): void {
    const { id } = parseInput(idParams, params, 'params');
    this.links.answerPassword(id, parseInput(linkPasswordSchema, body, 'body').password);
  }

  @Delete(':id/password')
  @HttpCode(204)
  cancelPassword(@Param() params: unknown): void {
    this.links.answerPassword(parseInput(idParams, params, 'params').id, null);
  }

  /** Updates an outdated console to this one's version, through its own Update route; it installs once no run is going there, and the link follows the restart. */
  @Post(':id/update')
  @HttpCode(202)
  async update(@Param() params: unknown): Promise<{ data: UpdateState }> {
    const { id } = parseInput(idParams, params, 'params');
    const install: InstallUpdate = { when: UpdateWhen.Idle, version: this.session.version, allow_downgrade: true };
    return { data: await this.links.call(id, 'POST', '/updates', updateStateSchema, install) };
  }

  /**
   * Any API call, made on the Linked environment as this console's link: the switcher sends the whole page's calls here
   * while it shows that environment.
   */
  @All(':id/proxy/*path')
  async proxy(@Param() params: unknown, @Req() request: Request, @Res() response: Response): Promise<void> {
    const { id } = parseInput(idParams, params, 'params');
    const prefix = `/${API_PREFIX}/environments/${encodeURIComponent(id)}/proxy`;
    const rest = request.originalUrl.startsWith(prefix) ? request.originalUrl.slice(prefix.length) : '/';
    const headers: Record<string, string> = {};
    for (const name of FORWARDED_REQUEST) {
      const value = request.headers[name];
      if (typeof value === 'string') headers[name] = value;
    }
    const json = (request.headers['content-type'] ?? '').includes('application/json');
    const hasBody = request.method !== 'GET' && request.method !== 'HEAD';
    const body = !hasBody
      ? null
      : json
        ? JSON.stringify(request.body ?? {})
        : (Readable.toWeb(request) as unknown as RequestInit['body']);
    const abort = new AbortController();
    response.once('close', () => abort.abort());
    const answer = await this.links.request(id, request.method, rest || '/', {
      body,
      headers,
      signal: abort.signal,
      duplex: hasBody && !json,
    });
    response.status(answer.status);
    for (const name of FORWARDED_RESPONSE) {
      const value = answer.headers.get(name);
      if (value !== null) response.setHeader(name, value);
    }
    if (answer.body === null) {
      response.end();
      return;
    }
    Readable.fromWeb(answer.body as import('node:stream/web').ReadableStream).pipe(response);
  }
}
