import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Post, Req } from '@nestjs/common';
import {
  ACCESS_LIMIT_HEADER,
  answerLinkRequestSchema,
  createDelegationSchema,
  createGuestProposalSchema,
  type DelegatedTask,
  type Delegation,
  EnvironmentTool,
  ErrorCode,
  environmentToolCallSchema,
  type GuestProposal,
  type GuestShare,
  type GuestView,
  HANDOFF_HEADER,
  type LinkRequest,
  type MachineHandoffResult,
  machineHandoffSchema,
  Scope,
  WRITE_ENVIRONMENT_TOOLS,
} from '@ops-console/shared';
import type { Request } from 'express';
import { z } from 'zod';
import { ApiError, parseInput } from '../common/errors';
import { holds, principalOf } from '../remote/principal';
import { GuestRoute, LOOPBACK_ONLY, RequiresScope } from '../remote/route-scope';
import { DelegatedTasks } from './delegated-tasks';
import { accessLimitOf, EnvironmentHost } from './environment-host';
import { GuestLinks } from './guest-links';
import { MachineHandoffs } from './machine-handoff';

const idParams = z.object({ id: z.string().min(1) });
const toolParams = z.object({ tool: z.enum(EnvironmentTool) });
const replySchema = z.object({ text: z.string().trim().min(1).max(100_000) });

const header = (request: Request, name: string): string | undefined => {
  const value = request.headers[name];
  return Array.isArray(value) ? value[0] : value;
};

/**
 * What this console answers for another console's link: a Delegated task, an Environment tool and a Machine handoff.
 * A Console link holds the Scopes its Pairing code gave; an SSH or WSL link reaches this console as a Loopback client.
 */
@Controller()
export class EnvironmentHostController {
  constructor(
    @Inject(EnvironmentHost) private readonly host: EnvironmentHost,
    @Inject(MachineHandoffs) private readonly handoffs: MachineHandoffs,
  ) {}

  @Post('delegations')
  @RequiresScope(Scope.Sessions)
  @HttpCode(201)
  delegate(@Body() body: unknown, @Req() request: Request): { data: Delegation } {
    const input = parseInput(createDelegationSchema, body, 'body');
    return {
      data: this.host.delegate(principalOf(request), input, accessLimitOf(header(request, ACCESS_LIMIT_HEADER))),
    };
  }

  /** Read tools need the `read` Scope; `send_message` and `stop_session` need `sessions`. */
  @Post('environment-tools/:tool')
  @RequiresScope(Scope.Read)
  @HttpCode(200)
  async tool(@Param() params: unknown, @Body() body: unknown, @Req() request: Request): Promise<{ data: unknown }> {
    const { tool } = parseInput(toolParams, params, 'params');
    const principal = principalOf(request);
    if (WRITE_ENVIRONMENT_TOOLS.includes(tool) && !holds(principal, Scope.Sessions)) {
      throw new ApiError(403, ErrorCode.ScopeMissing, `This link needs the sessions scope for ${tool}.`);
    }
    const input = parseInput(environmentToolCallSchema, body ?? {}, 'body');
    return {
      data: await this.host.call(principal, tool, input, accessLimitOf(header(request, ACCESS_LIMIT_HEADER))),
    };
  }

  /** Takes a Session another console moves here: the body is its git bundle, the header its manifest. */
  @Post('handoffs')
  @RequiresScope(Scope.Sessions)
  @HttpCode(201)
  async receive(@Req() request: Request): Promise<{ data: { session_id: string; branch: string } }> {
    return {
      data: await this.handoffs.receive(
        principalOf(request),
        { manifest: header(request, HANDOFF_HEADER), limit: header(request, ACCESS_LIMIT_HEADER) },
        request,
      ),
    };
  }
}

/** A Session's Delegated tasks, Link requests, Machine handoff and Guest links, as the operator sees them. */
@RequiresScope(LOOPBACK_ONLY)
@Controller()
export class SessionEnvironmentController {
  constructor(
    @Inject(DelegatedTasks) private readonly tasks: DelegatedTasks,
    @Inject(MachineHandoffs) private readonly handoffs: MachineHandoffs,
    @Inject(GuestLinks) private readonly guests: GuestLinks,
  ) {}

  @Get('sessions/:id/delegated-tasks')
  delegated(@Param() params: unknown): { data: DelegatedTask[] } {
    return { data: this.tasks.list(parseInput(idParams, params, 'params').id) };
  }

  @Post('delegated-tasks/:id/reply')
  @HttpCode(200)
  async reply(@Param() params: unknown, @Body() body: unknown): Promise<{ data: DelegatedTask }> {
    const { id } = parseInput(idParams, params, 'params');
    return { data: await this.tasks.reply(id, parseInput(replySchema, body, 'body').text) };
  }

  @Post('delegated-tasks/:id/cancel')
  @HttpCode(200)
  async cancel(@Param() params: unknown): Promise<{ data: DelegatedTask }> {
    return { data: await this.tasks.cancel(parseInput(idParams, params, 'params').id) };
  }

  @Get('sessions/:id/link-requests')
  linkRequests(@Param() params: unknown): { data: LinkRequest[] } {
    return { data: this.tasks.requests(parseInput(idParams, params, 'params').id) };
  }

  @Post('link-requests/:id')
  @HttpCode(200)
  answer(@Param() params: unknown, @Body() body: unknown): { data: LinkRequest } {
    const { id } = parseInput(idParams, params, 'params');
    return { data: this.tasks.answer(id, parseInput(answerLinkRequestSchema, body, 'body').environment_id) };
  }

  @Post('sessions/:id/machine-handoff')
  @HttpCode(200)
  async move(@Param() params: unknown, @Body() body: unknown): Promise<{ data: MachineHandoffResult }> {
    const { id } = parseInput(idParams, params, 'params');
    return { data: await this.handoffs.move(id, parseInput(machineHandoffSchema, body, 'body').environment_id) };
  }

  @Get('sessions/:id/guest-shares')
  shares(@Param() params: unknown): { data: GuestShare[] } {
    return { data: this.guests.list(parseInput(idParams, params, 'params').id) };
  }

  @Post('sessions/:id/guest-shares')
  @HttpCode(201)
  share(@Param() params: unknown): { data: GuestShare } {
    return { data: this.guests.create(parseInput(idParams, params, 'params').id) };
  }

  @Delete('guest-shares/:id')
  @HttpCode(200)
  revoke(@Param() params: unknown): { data: GuestShare } {
    return { data: this.guests.revoke(parseInput(idParams, params, 'params').id) };
  }

  @Get('sessions/:id/guest-proposals')
  proposals(@Param() params: unknown): { data: GuestProposal[] } {
    return { data: this.guests.proposals(parseInput(idParams, params, 'params').id) };
  }

  @Post('guest-proposals/:id/send')
  @HttpCode(200)
  async send(@Param() params: unknown): Promise<{ data: GuestProposal }> {
    return { data: await this.guests.send(parseInput(idParams, params, 'params').id) };
  }

  @Post('guest-proposals/:id/dismiss')
  @HttpCode(200)
  async dismiss(@Param() params: unknown): Promise<{ data: GuestProposal }> {
    return { data: await this.guests.dismiss(parseInput(idParams, params, 'params').id) };
  }
}

/** What a guest calls with its Guest token: the one Session it watches, and proposing a message there. */
@Controller('guest')
export class GuestController {
  constructor(@Inject(GuestLinks) private readonly guests: GuestLinks) {}

  @Get()
  @GuestRoute()
  async view(@Req() request: Request): Promise<{ data: GuestView }> {
    return { data: await this.guests.view(guestOf(request)) };
  }

  @Post('proposals')
  @GuestRoute()
  @HttpCode(201)
  async propose(@Body() body: unknown, @Req() request: Request): Promise<{ data: { id: string } }> {
    return { data: await this.guests.propose(guestOf(request), parseInput(createGuestProposalSchema, body, 'body')) };
  }
}

function guestOf(request: Request): string {
  const principal = principalOf(request);
  if (principal.kind !== 'guest') throw new ApiError(401, ErrorCode.GuestLinkInvalid, 'Open the Guest link again.');
  return principal.shareId;
}
