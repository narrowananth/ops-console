import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Post, Query } from '@nestjs/common';
import {
  type CreatedClientToken,
  createClientTokenSchema,
  type McpApprovalAnswer,
  type McpApprovalRequest,
  type McpClientList,
  type MilestonePage,
  mcpUrl,
  milestoneQuerySchema,
  Scope,
} from '@ops-console/shared';
import { z } from 'zod';
import { DAEMON_ADDRESS, type DaemonAddress } from '../common/daemon-address';
import { parseInput } from '../common/errors';
import { ManagedPolicy } from '../policy/managed-policy';
import { LOOPBACK_ONLY, RequiresScope } from '../remote/route-scope';
import { McpApprovals } from './approvals';
import { McpClientRegistry } from './client-registry';
import { Milestones } from './milestones';

const idParams = z.object({ id: z.string().min(1) });

/** Settings › MCP clients, the approval page and the Milestone feed (docs/specs/mcp-policy.md). */
@Controller()
export class McpClientsController {
  constructor(
    @Inject(McpClientRegistry) private readonly registry: McpClientRegistry,
    @Inject(McpApprovals) private readonly approvals: McpApprovals,
    @Inject(Milestones) private readonly milestones: Milestones,
    @Inject(ManagedPolicy) private readonly policy: ManagedPolicy,
    @Inject(DAEMON_ADDRESS) private readonly address: DaemonAddress,
  ) {}

  @Get('mcp-clients')
  @RequiresScope(Scope.Read)
  list(): McpClientList {
    const message = this.policy.denial('mcpClients');
    return {
      data: message === null ? this.registry.list() : [],
      meta: { url: mcpUrl(this.address.port), allowed: message === null, message },
    };
  }

  @Post('mcp-clients/tokens')
  @RequiresScope(LOOPBACK_ONLY)
  @HttpCode(201)
  createToken(@Body() body: unknown): { data: CreatedClientToken } {
    this.policy.refuse('mcpClients');
    return { data: this.registry.createToken(parseInput(createClientTokenSchema, body, 'body').name) };
  }

  @Delete('mcp-clients/:id')
  @RequiresScope(LOOPBACK_ONLY)
  @HttpCode(204)
  revoke(@Param() params: unknown): void {
    this.registry.revoke(parseInput(idParams, params, 'params').id);
  }

  @Get('mcp-clients/requests/:id')
  @RequiresScope(LOOPBACK_ONLY)
  request(@Param() params: unknown): { data: McpApprovalRequest } {
    this.policy.refuse('mcpClients');
    return { data: this.approvals.get(parseInput(idParams, params, 'params').id) };
  }

  @Post('mcp-clients/requests/:id/approve')
  @RequiresScope(LOOPBACK_ONLY)
  @HttpCode(200)
  approve(@Param() params: unknown): { data: McpApprovalAnswer } {
    this.policy.refuse('mcpClients');
    return { data: { redirect_url: this.approvals.approve(parseInput(idParams, params, 'params').id) } };
  }

  @Post('mcp-clients/requests/:id/deny')
  @RequiresScope(LOOPBACK_ONLY)
  @HttpCode(200)
  deny(@Param() params: unknown): { data: McpApprovalAnswer } {
    return { data: { redirect_url: this.approvals.deny(parseInput(idParams, params, 'params').id) } };
  }

  @Get('milestones')
  @RequiresScope(Scope.Read)
  page(@Query() query: unknown): MilestonePage {
    const { after, limit } = parseInput(milestoneQuerySchema, query, 'query');
    return this.milestones.after(after, limit);
  }
}
