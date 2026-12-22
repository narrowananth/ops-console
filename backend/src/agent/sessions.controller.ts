import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Patch, Post, Query, Req, Res } from '@nestjs/common';
import {
  type AccessModeLimit,
  type AccountUsageReport,
  type AgentRun,
  type Attachment,
  accountUsageQuerySchema,
  answerQuestionsSchema,
  type CheckpointDiff,
  commandBodySchema,
  createSideChatSchema,
  type DeletedPrompt,
  deleteSessionQuerySchema,
  type EditedMessage,
  editMessageSchema,
  type FanOutResult,
  type FollowUp,
  fanOutSchema,
  followUpBodySchema,
  InteractionMode,
  type Message,
  type OutputFile,
  orderBodySchema,
  type Page,
  PLAN_IMPLEMENTATION_PROMPT_PREFIX,
  type PromptSuggestion,
  pinBodySchema,
  planBodySchema,
  type QuestionRequest,
  type QueuedMessage,
  queueMoveBodySchema,
  type RegeneratedTitle,
  type RewoundMessage,
  type RunDetail,
  type RunFailure,
  type RunInsightsReport,
  rewindMessageSchema,
  runFailuresQuerySchema,
  runInsightsQuerySchema,
  Scope,
  type Session,
  type SessionCheckpoints,
  SessionKind,
  sendMessageSchema,
  sessionListQuerySchema,
  sessionPatchSchema,
} from '@ops-console/shared';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { parseInput, validationFailed } from '../common/errors';
import { serveFile } from '../common/serve-file';
import { RequiresScope } from '../remote/route-scope';
import { AccountUsage } from './account-usage';
import { Attachments } from './attachments';
import { ClaudeModeLimits } from './claude-mode-limits';
import { CommandReceipts } from './command-receipts';
import { OutputFiles } from './output-files';
import { PromptSuggestions } from './prompt-suggestions';
import { ResumeAtReset } from './resume-at-reset';
import { RunAnalytics } from './run-analytics';
import { RunFailures } from './run-failures';
import { RunInsights } from './run-insights.service';
import { RunRegistry } from './runs';
import { AgentRuntime } from './runtime';
import { SessionFanOut } from './session-fan-out';
import { SessionForks } from './session-forks';
import { SessionGroups } from './session-groups';
import { SessionKinds } from './session-kinds';
import { SessionLifecycle } from './session-lifecycle';
import { SessionsService } from './sessions.service';
import { SideChats } from './side-chats';
import { ToolImages } from './tool-images';
import { TurnCheckpoints } from './turn-checkpoints';

const idParams = z.object({ id: z.string().min(1) });
const editParams = idParams.extend({ message_id: z.string().min(1) });
const fileParams = idParams.extend({ file: z.string().min(1) });
const subagentTranscriptParams = idParams.extend({ agent_id: z.string().regex(/^[A-Za-z0-9_-]+$/) });
const questionParams = idParams.extend({ request_id: z.string().min(1) });
const checkpointParams = idParams.extend({ ordinal: z.coerce.number().int().min(0) });
/** `restore_files` on a delete; left out, the files go back when they can. */
const deletePromptQuery = z.object({ restore_files: z.enum(['true', 'false']).optional() });
const attachQuery = z.object({ name: z.string().trim().min(1).max(255) });

/** What the console recorded for each Claude account: totals, per day, per kind, per subagent type and top runs. */
@RequiresScope(Scope.Read)
@Controller('agent-accounts/usage')
export class AccountUsageController {
  constructor(@Inject(AccountUsage) private readonly usage: AccountUsage) {}

  @Get()
  read(@Query() query: unknown): { data: AccountUsageReport } {
    return { data: this.usage.read(parseInput(accountUsageQuerySchema, query, 'query')) };
  }
}

/** The Running tray. */
@RequiresScope(Scope.Sessions)
@Controller('agent-runs')
export class AgentRunsController {
  constructor(
    @Inject(SessionsService) private readonly sessions: SessionsService,
    @Inject(RunInsights) private readonly insights: RunInsights,
    @Inject(RunRegistry) private readonly registry: RunRegistry,
    @Inject(AgentRuntime) private readonly runtime: AgentRuntime,
    @Inject(RunFailures) private readonly failures: RunFailures,
    @Inject(RunAnalytics) private readonly analytics: RunAnalytics,
    @Inject(ResumeAtReset) private readonly resumes: ResumeAtReset,
  ) {}

  @Get()
  list(): { data: AgentRun[]; meta: { next_cursor: null } } {
    return { data: this.insights.list(), meta: { next_cursor: null } };
  }

  /** What runs that ended today cost together. */
  @Get('usage')
  usage(): { data: { cost_usd: number; tokens: number; runs: number } } {
    return { data: this.insights.usageToday() };
  }

  /** Runs that ended failed and subagents that failed, newest first, with why; kept 90 days, past their Session. */
  @Get('failures')
  failed(@Query() query: unknown): Page<RunFailure> {
    return this.failures.list(parseInput(runFailuresQuerySchema, query, 'query'));
  }

  /** What the runs that ended in a range add up to: outcomes, time, cost, and by account, model, Repo, tool and subagent type. */
  @Get('insights')
  insightsOf(@Query() query: unknown): { data: RunInsightsReport } {
    return { data: this.analytics.read(parseInput(runInsightsQuerySchema, query, 'query')) };
  }

  /** One run with its steps, where the time went, and why it is slow or failed. */
  @Get(':id')
  detail(@Param() params: unknown): { data: RunDetail } {
    return { data: this.insights.detail(parseInput(idParams, params, 'params').id) };
  }

  /** Stops every run going. */
  @Post('stop-all')
  @HttpCode(200)
  stopAll(): { data: { stopped: number } } {
    const ids = this.registry.sessionIds();
    for (const id of ids) this.runtime.stop(id);
    return { data: { stopped: ids.length } };
  }

  /** Takes every ended run out of the tray. */
  @Delete()
  @HttpCode(200)
  dismissAll(): { data: { dismissed: number } } {
    return { data: { dismissed: this.sessions.dismissEndedRuns() } };
  }

  /** Don't resume: the run of the Session `id` does not start again at the reset. */
  @Delete(':id/resume')
  @HttpCode(204)
  cancelResume(@Param() params: unknown): void {
    this.resumes.cancel(this.sessions.get(parseInput(idParams, params, 'params').id).id);
  }

  /** Dismisses the run of the Session `id`: it leaves the tray. */
  @Delete(':id')
  @HttpCode(204)
  dismiss(@Param() params: unknown): void {
    this.sessions.dismissRun(parseInput(idParams, params, 'params').id);
  }
}

/** Routes shared by every kind; each kind's own fields come from its handler in `SessionKinds`. */
const subagentParams = z.object({ id: z.string().min(1), taskId: z.string().min(1) });

/** A create body as the kinds read it, with the group a New Session in group joins. */
const groupedBodySchema = z.looseObject({ group_id: z.string().min(1).optional() });

@RequiresScope(Scope.Sessions)
@Controller('sessions')
export class SessionsController {
  constructor(
    @Inject(SessionsService) private readonly sessions: SessionsService,
    @Inject(AgentRuntime) private readonly runtime: AgentRuntime,
    @Inject(SessionKinds) private readonly kinds: SessionKinds,
    @Inject(Attachments) private readonly attachments: Attachments,
    @Inject(ToolImages) private readonly toolImages: ToolImages,
    @Inject(OutputFiles) private readonly outputs: OutputFiles,
    @Inject(SessionForks) private readonly forks: SessionForks,
    @Inject(SessionLifecycle) private readonly lifecycle: SessionLifecycle,
    @Inject(PromptSuggestions) private readonly suggestions: PromptSuggestions,
    @Inject(TurnCheckpoints) private readonly checkpoints: TurnCheckpoints,
    @Inject(SessionGroups) private readonly groups: SessionGroups,
    @Inject(SideChats) private readonly sideChats: SideChats,
    @Inject(SessionFanOut) private readonly fanOut: SessionFanOut,
    @Inject(CommandReceipts) private readonly receipts: CommandReceipts,
    @Inject(ClaudeModeLimits) private readonly modeLimits: ClaudeModeLimits,
  ) {}

  /** Each kind's spec makes its own Sessions; a body without a `kind` is a `repo` Session. */
  @Post()
  async create(@Body() body: unknown): Promise<{ data: Session }> {
    const named = typeof body === 'object' && body !== null && 'kind' in body ? body.kind : SessionKind.Repo;
    const create = Object.values(SessionKind).includes(named as SessionKind)
      ? this.kinds.get(named as SessionKind)?.create
      : undefined;
    if (!create) throw validationFailed('invalid body: kind');
    // New Session in group: the group is the console's, not the kind's, so it comes off the body first.
    const { group_id: groupId, ...rest } = parseInput(groupedBodySchema, body, 'body');
    if (groupId !== undefined) this.groups.get(groupId);
    const created = await create(rest);
    if (groupId === undefined) return { data: created };
    this.groups.join([created.id], { groupId });
    return { data: this.sessions.view(this.sessions.get(created.id)) };
  }

  @Get()
  list(@Query() query: unknown): Page<Session> {
    return this.sessions.list(parseInput(sessionListQuerySchema, query, 'query'));
  }

  @Get(':id')
  get(@Param() params: unknown): { data: Session } {
    return { data: this.sessions.view(this.sessions.get(parseInput(idParams, params, 'params').id)) };
  }

  @Patch(':id')
  async update(@Param() params: unknown, @Body() body: unknown): Promise<{ data: Session }> {
    const { id } = parseInput(idParams, params, 'params');
    const patch = parseInput(sessionPatchSchema, body, 'body');
    const session = this.sessions.get(id);
    // A mode the Session's Claude settings turn off would be refused by Claude at start-up: it is refused here.
    if (patch.access_mode !== undefined && patch.access_mode !== session.accessMode)
      await this.modeLimits.refuse({ ...session, ...(patch.model ? { model: patch.model } : {}) }, patch.access_mode);
    return { data: this.sessions.view(this.sessions.update(id, patch)) };
  }

  /** The Access modes the Session's agent's own settings turn off, for its Access picker. */
  @Get(':id/access-limits')
  async accessLimits(@Param() params: unknown): Promise<{ data: AccessModeLimit[] }> {
    return { data: await this.modeLimits.forSession(this.sessions.get(parseInput(idParams, params, 'params').id)) };
  }

  @Delete(':id')
  @HttpCode(204)
  async remove(@Param() params: unknown, @Query() query: unknown): Promise<void> {
    const { id } = parseInput(idParams, params, 'params');
    // Its side chats go with it, and what they kept too.
    const ids = [id, ...this.sessions.sideChatsOf(id).map((chat) => chat.id)];
    this.sessions.remove(id, parseInput(deleteSessionQuerySchema, query, 'query'));
    for (const one of ids) {
      await this.outputs.remove(one);
      await this.attachments.remove(one);
    }
  }

  /**
   * A side chat of the Session, with its conversation, folder, model and Access mode; `text`, when given, is sent to it
   * (docs/specs/side-chats.md).
   */
  @Post(':id/side-chats')
  @HttpCode(201)
  sideChat(@Param() params: unknown, @Body() body: unknown): { data: Session } {
    const { id } = parseInput(idParams, params, 'params');
    const { text } = parseInput(createSideChatSchema, body ?? {}, 'body');
    return { data: this.sideChats.start(id, text) };
  }

  /**
   * Edits the last message and runs it again (Behavior 8a), with its files and skill as a send takes them. The files go
   * back from the Turn checkpoint before it on `restore_files`; left out, when they can.
   */
  @Post(':id/messages/:message_id/edit')
  @HttpCode(202)
  async edit(@Param() params: unknown, @Body() body: unknown): Promise<{ data: EditedMessage }> {
    const { id, message_id } = parseInput(editParams, params, 'params');
    const { text, skill, restore_files, command_id } = parseInput(editMessageSchema, body, 'body');
    return {
      data: await this.receipts.once(command_id, `edit ${id} ${message_id}`, () =>
        this.runtime.edit(id, message_id, text, skill, restore_files),
      ),
    };
  }

  /**
   * Deletes the last prompt and the agent's reply after it, with the files back from the Turn checkpoint before it on
   * `?restore_files=true` and, left out, when they can; starts no run. 409 `session_busy` while a run goes, 409 `invalid_state` for an
   * older prompt, 404 for an unknown one.
   */
  @Delete(':id/messages/:message_id')
  @HttpCode(200)
  async deletePrompt(@Param() params: unknown, @Query() query: unknown): Promise<{ data: DeletedPrompt }> {
    const { id, message_id } = parseInput(editParams, params, 'params');
    const { restore_files } = parseInput(deletePromptQuery, query, 'query');
    return {
      data: await this.runtime.deletePrompt(
        id,
        message_id,
        restore_files === undefined ? undefined : restore_files === 'true',
      ),
    };
  }

  /** Edit from here: rewinds the conversation to just before any prompt, with the files too on `restore_files`. */
  @Post(':id/messages/:message_id/rewind')
  @HttpCode(200)
  async rewind(@Param() params: unknown, @Body() body: unknown): Promise<{ data: RewoundMessage }> {
    const { id, message_id } = parseInput(editParams, params, 'params');
    const { restore_files } = parseInput(rewindMessageSchema, body, 'body');
    return { data: await this.runtime.rewind(id, message_id, restore_files) };
  }

  /** The Session's Turn checkpoints, oldest first, and why Revert files too is refused in it, if it is. */
  @Get(':id/checkpoints')
  async checkpointsOf(@Param() params: unknown): Promise<SessionCheckpoints> {
    return this.checkpoints.list(parseInput(idParams, params, 'params').id);
  }

  /** One turn's patch, from the checkpoint before it; 404 when either is missing. */
  @Get(':id/checkpoints/:ordinal/diff')
  async checkpointDiff(@Param() params: unknown): Promise<{ data: CheckpointDiff }> {
    const { id, ordinal } = parseInput(checkpointParams, params, 'params');
    return { data: await this.checkpoints.diff(id, ordinal) };
  }

  /** Fork from this response: a new Session holding the conversation up to the end of that agent response. */
  @Post(':id/messages/:message_id/fork')
  @HttpCode(201)
  async fork(@Param() params: unknown): Promise<{ data: Session }> {
    const { id, message_id } = parseInput(editParams, params, 'params');
    const forked = await this.forks.fork(id, message_id);
    // A fork joins the group of the Session it came from; one with no group starts a new one with it.
    this.groups.adopt(id, [forked.id]);
    return { data: this.sessions.view(this.sessions.get(forked.id)) };
  }

  /**
   * Starts a Claude Code process for the Session's next message, which the operator is about to send. Answers 204 at
   * once; the process is ready later and is closed after a minute unused. 409 `session_busy` while a run goes.
   */
  @Post(':id/warm')
  @HttpCode(204)
  warm(@Param() params: unknown): void {
    this.runtime.warm(parseInput(idParams, params, 'params').id);
  }

  /** Ends the Session's run; 409 `invalid_state` when none is going. */
  @Post(':id/stop')
  @HttpCode(204)
  stop(@Param() params: unknown): void {
    this.runtime.stop(parseInput(idParams, params, 'params').id);
  }

  /** Ends the Session's run like Stop, and keeps it in the Running tray for Play. */
  @Post(':id/pause')
  @HttpCode(204)
  pause(@Param() params: unknown): void {
    this.runtime.stop(parseInput(idParams, params, 'params').id, true);
  }

  /** Queue: adds the message at the end of the Session's queue; with no run going the oldest starts. */
  @Post(':id/queue')
  @HttpCode(200)
  async queue(@Param() params: unknown, @Body() body: unknown): Promise<{ data: FollowUp }> {
    const { id } = parseInput(idParams, params, 'params');
    const { text, command_id } = parseInput(followUpBodySchema, body, 'body');
    return { data: await this.receipts.once(command_id, `queue ${id}`, () => this.runtime.queue(id, text)) };
  }

  /** Steer: puts the message into the running turn, or queues it with why. */
  @Post(':id/steer')
  @HttpCode(200)
  async steer(@Param() params: unknown, @Body() body: unknown): Promise<{ data: FollowUp }> {
    const { id } = parseInput(idParams, params, 'params');
    const { text, command_id } = parseInput(followUpBodySchema, body, 'body');
    return { data: await this.receipts.once(command_id, `steer ${id}`, () => this.runtime.steer(id, text)) };
  }

  /** Resume on a held queue: the oldest Queued message starts. */
  @Post(':id/queue/resume')
  @HttpCode(204)
  resumeQueue(@Param() params: unknown): void {
    this.runtime.resumeQueue(parseInput(idParams, params, 'params').id);
  }

  /** Edits a Queued message in its place; 404 once it has left the queue. */
  @Patch(':id/queue/:message_id')
  editQueued(@Param() params: unknown, @Body() body: unknown): { data: QueuedMessage } {
    const { id, message_id } = parseInput(editParams, params, 'params');
    const { text } = parseInput(followUpBodySchema, body, 'body');
    return { data: this.runtime.editQueued(id, message_id, text) };
  }

  /** Removes a Queued message; one already gone is no error. */
  @Delete(':id/queue/:message_id')
  @HttpCode(204)
  removeQueued(@Param() params: unknown): void {
    const { id, message_id } = parseInput(editParams, params, 'params');
    this.runtime.removeQueued(id, message_id);
  }

  /** Moves a Queued message before another, or to the end; 404 once either has left the queue. */
  @Post(':id/queue/:message_id/move')
  @HttpCode(204)
  moveQueued(@Param() params: unknown, @Body() body: unknown): void {
    const { id, message_id } = parseInput(editParams, params, 'params');
    const { before_id } = parseInput(queueMoveBodySchema, body, 'body');
    this.runtime.moveQueued(id, message_id, before_id);
  }

  /** Send now on one Queued message: steered into the running turn, or started when no run goes. */
  @Post(':id/queue/:message_id/send')
  @HttpCode(200)
  async sendQueued(@Param() params: unknown, @Body() body: unknown): Promise<{ data: FollowUp }> {
    const { id, message_id } = parseInput(editParams, params, 'params');
    const { command_id } = parseInput(commandBodySchema, body ?? {}, 'body');
    return {
      data: await this.receipts.once(command_id, `send-queued ${id} ${message_id}`, () =>
        this.runtime.sendQueuedNow(id, message_id),
      ),
    };
  }

  /** Starts a paused, stopped or failed run again; 409 `session_busy` while a run is going. */
  @Post(':id/resume')
  @HttpCode(202)
  async resume(@Param() params: unknown, @Body() body: unknown): Promise<{ data: { message_id: string } }> {
    const { id } = parseInput(idParams, params, 'params');
    const { command_id } = parseInput(commandBodySchema, body ?? {}, 'body');
    return { data: await this.receipts.once(command_id, `resume ${id}`, () => this.runtime.resumeRun(id)) };
  }

  /** Resume on one interrupted subagent: a message that has the agent resume it by its id. */
  @Post(':id/subagents/:taskId/resume')
  @HttpCode(202)
  resumeSubagent(@Param() params: unknown): { data: { message_id: string } } {
    const { id, taskId } = parseInput(subagentParams, params, 'params');
    return { data: this.runtime.resumeSubagent(id, taskId) };
  }

  /** The Agent questions the Session's run waits on, for the question panel; none once the run ends. */
  @Get(':id/questions')
  questions(@Param() params: unknown): { data: QuestionRequest[] } {
    return { data: this.runtime.questions(parseInput(idParams, params, 'params').id) };
  }

  /** The operator's answers to one Agent question, one per question. */
  @Post(':id/questions/:request_id')
  @HttpCode(204)
  async answerQuestion(@Param() params: unknown, @Body() body: unknown): Promise<void> {
    const { id, request_id } = parseInput(questionParams, params, 'params');
    const { answers, attachments, command_id } = parseInput(answerQuestionsSchema, body, 'body');
    const files = attachments ? { attachments, folder: this.attachments.folder(id) } : undefined;
    await this.receipts.once(command_id, `answer ${id} ${request_id}`, () =>
      this.runtime.answerQuestion(id, request_id, answers, files),
    );
  }

  /** Dismisses one Agent question without an answer; the run carries on. */
  @Delete(':id/questions/:request_id')
  @HttpCode(204)
  dismissQuestion(@Param() params: unknown): void {
    const { id, request_id } = parseInput(questionParams, params, 'params');
    this.runtime.dismissQuestion(id, request_id);
  }

  @Get(':id/messages')
  async messages(@Param() params: unknown): Promise<{ data: Message[]; meta: { next_cursor: null } }> {
    const data = await this.runtime.messages(parseInput(idParams, params, 'params').id);
    return { data, meta: { next_cursor: null } };
  }

  /** A subagent's own transcript, for the Session page's subagent view. */
  @Get(':id/subagents/:agent_id/messages')
  async subagentMessages(@Param() params: unknown): Promise<{ data: Message[]; meta: { next_cursor: null } }> {
    const { id, agent_id } = parseInput(subagentTranscriptParams, params, 'params');
    return { data: await this.runtime.subagentMessages(id, agent_id), meta: { next_cursor: null } };
  }

  /**
   * Saves the request body as a file for the Session's next message; `name` is the operator's file name. A file over
   * `ATTACHMENT_MAX_BYTES` is refused with 413, and one that would leave too little free disk with 507.
   */
  @Post(':id/attachments')
  @HttpCode(201)
  async attach(
    @Param() params: unknown,
    @Query() query: unknown,
    @Req() request: Request,
  ): Promise<{ data: Attachment }> {
    const { id } = parseInput(idParams, params, 'params');
    const { name } = parseInput(attachQuery, query, 'query');
    this.sessions.get(id);
    const length = Number(request.headers['content-length']);
    return { data: await this.attachments.save(id, name, request, Number.isFinite(length) ? length : null) };
  }

  /** A file attached to one of the Session's messages, to open in the console. */
  @Get(':id/attachments/:file')
  file(@Param() params: unknown, @Req() request: Request, @Res() response: Response): void {
    const { id, file } = parseInput(fileParams, params, 'params');
    this.sessions.get(id);
    serveFile(request, response, this.attachments.read(id, file));
  }

  /** An image a tool returned in one of the Session's turns, for its work log row. */
  @Get(':id/tool-images/:file')
  toolImage(@Param() params: unknown, @Req() request: Request, @Res() response: Response): void {
    const { id, file } = parseInput(fileParams, params, 'params');
    this.sessions.get(id);
    serveFile(request, response, this.toolImages.read(file));
  }

  /** Files the agent wrote for the operator in the Session's output folder. */
  @Get(':id/outputs')
  async outputFiles(@Param() params: unknown): Promise<{ data: OutputFile[] }> {
    const { id } = parseInput(idParams, params, 'params');
    this.sessions.get(id);
    return { data: await this.outputs.list(id) };
  }

  /** One output file, to open in the console. */
  @Get(':id/outputs/:file')
  async outputFile(@Param() params: unknown, @Req() request: Request, @Res() response: Response): Promise<void> {
    const { id, file } = parseInput(fileParams, params, 'params');
    this.sessions.get(id);
    serveFile(request, response, await this.outputs.read(id, file));
  }

  /** To the top of Pinned, or to `order` (Undo). */
  @Post(':id/pin')
  @HttpCode(200)
  pin(@Param() params: unknown, @Body() body: unknown): { data: Session } {
    const { id } = parseInput(idParams, params, 'params');
    const { order } = parseInput(pinBodySchema, body ?? {}, 'body');
    return this.lifecycleView(this.lifecycle.pin(id, order));
  }

  @Post(':id/unpin')
  @HttpCode(200)
  unpin(@Param() params: unknown): { data: Session } {
    return this.lifecycleView(this.lifecycle.unpin(parseInput(idParams, params, 'params').id));
  }

  /** Moves the Session within Pinned or Active. */
  @Post(':id/order')
  @HttpCode(200)
  order(@Param() params: unknown, @Body() body: unknown): { data: Session } {
    const { id } = parseInput(idParams, params, 'params');
    const to = parseInput(orderBodySchema, body, 'body');
    return this.lifecycleView(this.lifecycle.order(id, 'order' in to ? { order: to.order } : { afterId: to.after_id }));
  }

  @Post(':id/settle')
  @HttpCode(200)
  settle(@Param() params: unknown): { data: Session } {
    return this.lifecycleView(this.lifecycle.settle(parseInput(idParams, params, 'params').id));
  }

  @Post(':id/unsettle')
  @HttpCode(200)
  unsettle(@Param() params: unknown): { data: Session } {
    return this.lifecycleView(this.lifecycle.unsettle(parseInput(idParams, params, 'params').id));
  }

  @Post(':id/archive')
  @HttpCode(200)
  archive(@Param() params: unknown): { data: Session } {
    return this.lifecycleView(this.lifecycle.archive(parseInput(idParams, params, 'params').id));
  }

  @Post(':id/unarchive')
  @HttpCode(200)
  unarchive(@Param() params: unknown): { data: Session } {
    return this.lifecycleView(this.lifecycle.unarchive(parseInput(idParams, params, 'params').id));
  }

  /** The operator saw the Session: its finished turns read as read. */
  @Post(':id/read')
  @HttpCode(200)
  read(@Param() params: unknown): { data: Session } {
    return this.lifecycleView(this.lifecycle.markRead(parseInput(idParams, params, 'params').id));
  }

  /** Unread again until the operator next opens it; 409 `invalid_state` with no finished turn. */
  @Post(':id/unread')
  @HttpCode(200)
  unread(@Param() params: unknown): { data: Session } {
    return this.lifecycleView(this.lifecycle.markUnread(parseInput(idParams, params, 'params').id));
  }

  /** Regenerate title: the text generator writes the title again from the whole conversation. */
  @Post(':id/title/regenerate')
  @HttpCode(200)
  async regenerateTitle(@Param() params: unknown): Promise<{ data: RegeneratedTitle }> {
    return { data: await this.runtime.regenerateTitle(parseInput(idParams, params, 'params').id) };
  }

  /** Prompt suggestions: the next message predicted after the Session's last turn, or null. */
  @Get(':id/prompt-suggestion')
  promptSuggestion(@Param() params: unknown): { data: PromptSuggestion | null } {
    const { id } = parseInput(idParams, params, 'params');
    this.sessions.get(id);
    return { data: this.suggestions.get(id) };
  }

  private lifecycleView(row: Parameters<SessionsService['view']>[0]): { data: Session } {
    return { data: this.sessions.view(row) };
  }

  /**
   * Approve on a plan card: the Session leaves plan mode and the plan, as the card holds it, goes to the agent to carry
   * out, as t3code's Implement does.
   */
  @Post(':id/plan/approve')
  @HttpCode(202)
  async approvePlan(@Param() params: unknown, @Body() body: unknown): Promise<{ data: { message_id: string } }> {
    const { id } = parseInput(idParams, params, 'params');
    const { markdown, command_id } = parseInput(planBodySchema, body, 'body');
    return {
      data: await this.receipts.once(command_id, `plan-approve ${id}`, () => {
        this.sessions.update(id, { interaction_mode: InteractionMode.Default });
        return this.runtime.send(id, `${PLAN_IMPLEMENTATION_PROMPT_PREFIX}${markdown}`);
      }),
    };
  }

  /** Save on a plan card: the plan as a Markdown file in the Session's output folder. */
  @Post(':id/plan/save')
  @HttpCode(201)
  async savePlan(@Param() params: unknown, @Body() body: unknown): Promise<{ data: OutputFile }> {
    const { id } = parseInput(idParams, params, 'params');
    const { markdown } = parseInput(planBodySchema, body, 'body');
    this.sessions.get(id);
    return { data: await this.outputs.writePlan(id, markdown) };
  }

  @Post(':id/messages')
  @HttpCode(202)
  async send(
    @Param() params: unknown,
    @Body() body: unknown,
  ): Promise<{ data: { message_id: string; side_chat_id?: string } }> {
    const { id } = parseInput(idParams, params, 'params');
    const { text, skill, command_id } = parseInput(sendMessageSchema, body, 'body');
    return {
      data: await this.receipts.once(command_id, `send ${id}`, () => this.runtime.sendOperator(id, text, skill)),
    };
  }

  /**
   * A new Repo Session's first message to several models: this Session takes the first, and each other model starts a
   * Session of its own on the same branch. 409 `invalid_state` once the Session has run or when it has no Repo.
   */
  @Post(':id/fan-out')
  @HttpCode(202)
  async fanOutSend(@Param() params: unknown, @Body() body: unknown): Promise<{ data: FanOutResult }> {
    const { id } = parseInput(idParams, params, 'params');
    const { models, text, skill, command_id } = parseInput(fanOutSchema, body, 'body');
    return {
      data: await this.receipts.once(command_id, `fan-out ${id}`, () => this.fanOut.send(id, models, text, skill)),
    };
  }

  /**
   * Restart agent session: the next message starts a new agent process, which reads skills, plugins and MCP servers
   * again (docs/specs/goals-and-compact.md). 409 `session_busy` while a run goes.
   */
  @Post(':id/agent/restart')
  @HttpCode(204)
  restartAgent(@Param() params: unknown): void {
    this.runtime.restartAgent(parseInput(idParams, params, 'params').id);
  }
}
