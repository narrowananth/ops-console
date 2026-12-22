import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Patch, Post, Put, Query } from '@nestjs/common';
import {
  type Issue,
  type IssueComment,
  type IssueDetail,
  type IssueTemplate,
  type IssueTrackerAccount,
  IssueTrackerKind,
  issueChangeSchema,
  issueListQuerySchema,
  linkSessionIssueSchema,
  newIssueCommentSchema,
  newIssueSchema,
  Scope,
  type Session,
  type SessionIssue,
  saveIssueTrackerAccountSchema,
  startIssueSessionSchema,
} from '@ops-console/shared';
import { z } from 'zod';
import { parseInput } from '../common/errors';
import { RequiresScope } from '../remote/route-scope';
import { IssuesService } from './issues.service';

const repoParams = z.object({ repo: z.string().min(1) });
const issueParams = z.object({ repo: z.string().min(1), key: z.string().trim().min(1).max(100) });
const sessionParams = z.object({ id: z.string().min(1) });
const sessionIssueParams = z.object({ id: z.string().min(1), repo: z.string().min(1), key: z.string().min(1) });
const lookupQuery = z.object({ ref: z.string().trim().min(1).max(100) });
const accountParams = z.object({ kind: z.enum(IssueTrackerKind), account: z.string().min(1).max(200) });

@RequiresScope(Scope.Sessions)
@Controller()
export class IssuesController {
  constructor(@Inject(IssuesService) private readonly issues: IssuesService) {}

  @Get('repos/:repo/issues')
  async list(@Param() params: unknown, @Query() query: unknown) {
    const { repo } = parseInput(repoParams, params, 'params');
    const input = parseInput(issueListQuerySchema, query, 'query');
    const place = await this.issues.place(repo);
    const page = await this.issues.list(repo, input);
    return { data: page.issues, meta: { next_cursor: page.next, tracker: place.kind } };
  }

  @Post('repos/:repo/issues')
  @HttpCode(201)
  async create(@Param() params: unknown, @Body() body: unknown): Promise<{ data: Issue }> {
    const { repo } = parseInput(repoParams, params, 'params');
    return { data: await this.issues.create(repo, parseInput(newIssueSchema, body, 'body')) };
  }

  @Get('repos/:repo/issue-labels')
  async labels(@Param() params: unknown): Promise<{ data: string[] }> {
    return { data: await this.issues.labels(parseInput(repoParams, params, 'params').repo) };
  }

  @Get('repos/:repo/issue-templates')
  async templates(@Param() params: unknown): Promise<{ data: IssueTemplate[] }> {
    return { data: await this.issues.templates(parseInput(repoParams, params, 'params').repo) };
  }

  @Get('repos/:repo/issues/:key')
  async get(@Param() params: unknown): Promise<{ data: IssueDetail }> {
    const { repo, key } = parseInput(issueParams, params, 'params');
    return { data: await this.issues.get(repo, key) };
  }

  @Patch('repos/:repo/issues/:key')
  async update(@Param() params: unknown, @Body() body: unknown): Promise<{ data: Issue }> {
    const { repo, key } = parseInput(issueParams, params, 'params');
    return { data: await this.issues.update(repo, key, parseInput(issueChangeSchema, body, 'body')) };
  }

  @Post('repos/:repo/issues/:key/comments')
  @HttpCode(201)
  async comment(@Param() params: unknown, @Body() body: unknown): Promise<{ data: IssueComment }> {
    const { repo, key } = parseInput(issueParams, params, 'params');
    return { data: await this.issues.comment(repo, key, parseInput(newIssueCommentSchema, body, 'body').body) };
  }

  @Post('repos/:repo/issues/:key/sessions')
  @HttpCode(201)
  async start(@Param() params: unknown, @Body() body: unknown): Promise<{ data: Session }> {
    const { repo, key } = parseInput(issueParams, params, 'params');
    return { data: await this.issues.startSession(repo, key, parseInput(startIssueSessionSchema, body ?? {}, 'body')) };
  }

  @Get('issues/lookup')
  async lookup(@Query() query: unknown) {
    return { data: await this.issues.lookup(parseInput(lookupQuery, query, 'query').ref) };
  }

  @Get('sessions/:id/issues')
  sessionIssues(@Param() params: unknown): { data: SessionIssue[]; meta: { next_cursor: null } } {
    const { id } = parseInput(sessionParams, params, 'params');
    return { data: this.issues.sessionIssues(id), meta: { next_cursor: null } };
  }

  @Post('sessions/:id/issues')
  @HttpCode(201)
  async link(@Param() params: unknown, @Body() body: unknown): Promise<{ data: SessionIssue[] }> {
    const { id } = parseInput(sessionParams, params, 'params');
    const input = parseInput(linkSessionIssueSchema, body, 'body');
    return { data: await this.issues.link(id, input.repo_id, input.key) };
  }

  @Delete('sessions/:id/issues/:repo/:key')
  @HttpCode(204)
  unlink(@Param() params: unknown): void {
    const { id, repo, key } = parseInput(sessionIssueParams, params, 'params');
    this.issues.unlink(id, repo, key);
  }

  @Get('issue-tracker-accounts')
  @RequiresScope(Scope.Settings)
  accounts(): { data: IssueTrackerAccount[]; meta: { next_cursor: null } } {
    return { data: this.issues.accounts(), meta: { next_cursor: null } };
  }

  @Put('issue-tracker-accounts')
  @RequiresScope(Scope.Settings)
  async saveAccount(@Body() body: unknown): Promise<{ data: IssueTrackerAccount }> {
    return { data: await this.issues.saveAccount(parseInput(saveIssueTrackerAccountSchema, body, 'body')) };
  }

  @Delete('issue-tracker-accounts/:kind/:account')
  @RequiresScope(Scope.Settings)
  @HttpCode(204)
  async deleteAccount(@Param() params: unknown): Promise<void> {
    const { kind, account } = parseInput(accountParams, params, 'params');
    await this.issues.deleteAccount(kind, account);
  }
}
