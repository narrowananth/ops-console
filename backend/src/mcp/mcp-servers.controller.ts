import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Patch, Post } from '@nestjs/common';
import { createMcpServerSchema, type McpServer, Scope, updateMcpServerSchema } from '@ops-console/shared';
import { z } from 'zod';
import { parseInput } from '../common/errors';
import { LOOPBACK_ONLY, RequiresScope, TakesSecret } from '../remote/route-scope';
import { McpServersService } from './mcp-servers.service';

const nameParams = z.object({ name: z.string().min(1) });
const bridgeTokenBody = z.object({ key: z.string().min(1), url: z.string().min(1), refused: z.string().optional() });

@RequiresScope(Scope.Connections)
@Controller('mcp-servers')
export class McpServersController {
  constructor(@Inject(McpServersService) private readonly servers: McpServersService) {}

  @Get()
  list() {
    return this.servers.list();
  }

  @Post()
  @TakesSecret(['env', 'headers'])
  async create(@Body() body: unknown): Promise<{ data: McpServer }> {
    return { data: await this.servers.create(parseInput(createMcpServerSchema, body, 'body')) };
  }

  @Patch(':name')
  @TakesSecret(['env', 'headers'])
  async update(@Param() params: unknown, @Body() body: unknown): Promise<{ data: McpServer }> {
    const { name } = parseInput(nameParams, params, 'params');
    return { data: await this.servers.update(name, parseInput(updateMcpServerSchema, body, 'body')) };
  }

  @Post(':name/checks')
  @HttpCode(200)
  async reconnect(@Param() params: unknown): Promise<{ data: McpServer }> {
    return { data: await this.servers.reconnect(parseInput(nameParams, params, 'params').name) };
  }

  @Post(':name/auth')
  @HttpCode(202)
  async authenticate(@Param() params: unknown): Promise<void> {
    await this.servers.authenticate(parseInput(nameParams, params, 'params').name);
  }

  /** Use for every account: the console signs in once, for every Claude account. */
  @Post(':name/share')
  @HttpCode(202)
  async share(@Param() params: unknown): Promise<void> {
    await this.servers.share(parseInput(nameParams, params, 'params').name);
  }

  /** Sign in for the other accounts: Claude Code's sign-in in each account that has none. */
  @Post(':name/sign-ins')
  @HttpCode(202)
  async signInOthers(@Param() params: unknown): Promise<void> {
    await this.servers.signInOthers(parseInput(nameParams, params, 'params').name);
  }

  /** The Integrations page opened: Signed-in checks older than two minutes run again, `connection.checked` reports them. */
  @Post('signed-in-checks')
  @HttpCode(202)
  async signedInChecks(): Promise<void> {
    await this.servers.checkSignedInWhenDue();
  }

  /** A Hosted bridge asks for an access token; its key proves the launcher started it. */
  @Post(':name/bridge-token')
  @RequiresScope(LOOPBACK_ONLY)
  @HttpCode(200)
  async bridgeToken(@Param() params: unknown, @Body() body: unknown): Promise<{ data: { access_token: string } }> {
    const { name } = parseInput(nameParams, params, 'params');
    const { key, url, refused } = parseInput(bridgeTokenBody, body, 'body');
    return { data: { access_token: await this.servers.bridgeToken(name, key, url, refused) } };
  }

  /** Delete: Remove, waited for, and everything the console keeps for the server goes; it leaves the list. */
  @Delete(':name')
  @HttpCode(204)
  async delete(@Param() params: unknown): Promise<void> {
    await this.servers.delete(parseInput(nameParams, params, 'params').name);
  }

  @Delete(':name/credentials')
  async remove(@Param() params: unknown): Promise<{ data: McpServer }> {
    return { data: await this.servers.remove(parseInput(nameParams, params, 'params').name) };
  }
}
