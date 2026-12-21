import { Body, Controller, Get, HttpCode, Inject, Param, Post, Put, Res } from '@nestjs/common';
import {
  type HtmlRender,
  type McpApp,
  type McpAppToolInfo,
  type McpCallToolResult,
  mcpAppCallToolBodySchema,
  mcpAppModelContextBodySchema,
  mcpAppReadResourceBodySchema,
  mcpAppToolInfoBodySchema,
  Scope,
} from '@ops-console/shared';
import type { Response } from 'express';
import { z } from 'zod';
import { parseInput } from '../common/errors';
import { RequiresScope } from '../remote/route-scope';
import { HtmlRenders } from './html-renders';
import { McpApps } from './mcp-apps';
import { SessionsService } from './sessions.service';

const idParams = z.object({ id: z.string().min(1) });
const callParams = idParams.extend({ call_id: z.string().min(1).max(256) });

/**
 * A page's HTML goes to the console's own code, which hands it to a sandboxed frame. Opened by itself it stays in a
 * sandbox with an opaque origin and is never sniffed as anything else.
 */
function sendDocument(response: Response, html: string): void {
  response
    .status(200)
    .set({
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Security-Policy': 'sandbox allow-scripts allow-forms',
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'no-store',
    })
    .send(html);
}

/**
 * The pages the agent publishes with `html_render` and the MCP Apps captured under its tool calls
 * (docs/specs/html-renders-and-mcp-apps.md). An app's tool calls and resource reads go to its server through the
 * Session's running agent, or the console's own client of the server while none runs.
 */
@Controller('sessions')
@RequiresScope(Scope.Sessions)
export class AgentPagesController {
  constructor(
    @Inject(SessionsService) private readonly sessions: SessionsService,
    @Inject(HtmlRenders) private readonly renders: HtmlRenders,
    @Inject(McpApps) private readonly apps: McpApps,
  ) {}

  @Get(':id/html-renders')
  listRenders(@Param() params: unknown): { data: HtmlRender[] } {
    const { id } = parseInput(idParams, params, 'params');
    this.sessions.get(id);
    return { data: this.renders.list(id) };
  }

  @Get(':id/html-renders/:call_id')
  render(@Param() params: unknown): { data: HtmlRender } {
    const { id, call_id } = parseInput(callParams, params, 'params');
    this.sessions.get(id);
    return { data: this.renders.get(id, call_id) };
  }

  @Get(':id/html-renders/:call_id/document')
  async renderDocument(@Param() params: unknown, @Res() response: Response): Promise<void> {
    const { id, call_id } = parseInput(callParams, params, 'params');
    this.sessions.get(id);
    sendDocument(response, await this.renders.document(id, call_id));
  }

  @Get(':id/mcp-apps')
  listApps(@Param() params: unknown): { data: McpApp[] } {
    const { id } = parseInput(idParams, params, 'params');
    this.sessions.get(id);
    return { data: this.apps.list(id) };
  }

  @Get(':id/mcp-apps/:call_id/document')
  async appDocument(@Param() params: unknown, @Res() response: Response): Promise<void> {
    const { id, call_id } = parseInput(callParams, params, 'params');
    this.sessions.get(id);
    sendDocument(response, await this.apps.document(id, call_id));
  }

  /** Whether the app may call the tool, and whether the console asks the operator first. */
  @Post(':id/mcp-apps/:call_id/tool-info')
  @HttpCode(200)
  async toolInfo(@Param() params: unknown, @Body() body: unknown): Promise<{ data: McpAppToolInfo }> {
    const { id, call_id } = parseInput(callParams, params, 'params');
    const { name } = parseInput(mcpAppToolInfoBodySchema, body, 'body');
    this.sessions.get(id);
    return { data: await this.apps.toolInfo(id, call_id, name) };
  }

  @Post(':id/mcp-apps/:call_id/tools/call')
  @HttpCode(200)
  async callTool(@Param() params: unknown, @Body() body: unknown): Promise<{ data: McpCallToolResult }> {
    const { id, call_id } = parseInput(callParams, params, 'params');
    const input = parseInput(mcpAppCallToolBodySchema, body, 'body');
    this.sessions.get(id);
    return { data: await this.apps.callTool(id, call_id, input.name, input.arguments) };
  }

  @Post(':id/mcp-apps/:call_id/resources/read')
  @HttpCode(200)
  async readResource(@Param() params: unknown, @Body() body: unknown): Promise<{ data: { contents: unknown[] } }> {
    const { id, call_id } = parseInput(callParams, params, 'params');
    const { uri } = parseInput(mcpAppReadResourceBodySchema, body, 'body');
    this.sessions.get(id);
    return { data: await this.apps.readResource(id, call_id, uri) };
  }

  /** What the app tells the agent with its next message; empty content clears it. */
  @Put(':id/mcp-apps/:call_id/model-context')
  @HttpCode(204)
  modelContext(@Param() params: unknown, @Body() body: unknown): void {
    const { id, call_id } = parseInput(callParams, params, 'params');
    const context = parseInput(mcpAppModelContextBodySchema, body, 'body');
    this.sessions.get(id);
    this.apps.setModelContext(id, call_id, context);
  }
}
