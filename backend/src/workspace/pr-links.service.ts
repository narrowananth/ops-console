import { Inject, Injectable } from '@nestjs/common';
import { ErrorCode, type PullRequestPreview, type Session, SessionKind } from '@ops-console/shared';
import { SessionsService } from '../agent/sessions.service';
import { ApiError } from '../common/errors';
import { PullRequestsService } from './pull-requests.service';

/**
 * Pull requests named by their web address: the hover card a chat link shows, and the operator's link of one to a
 * Session by hand. Both find the imported Repo the address names and read that one pull request.
 */
@Injectable()
export class PrLinksService {
  constructor(
    @Inject(PullRequestsService) private readonly pulls: PullRequestsService,
    @Inject(SessionsService) private readonly sessions: SessionsService,
  ) {}

  /** What a chat link's hover card shows: one read of the pull request, kept a minute. */
  async preview(url: string): Promise<PullRequestPreview> {
    const { repo, number } = this.named(url, 404);
    const pr = await this.pulls.one(this.pulls.hosted(repo.id), number);
    if (!pr) throw new ApiError(404, ErrorCode.NotFound, `${repo.name} has no pull request #${number}`);
    return {
      repo_id: repo.id,
      host: repo.host,
      slug: repo.remoteSlug as string,
      number: pr.number,
      title: pr.title,
      author: pr.author,
      state: pr.state,
      draft: pr.draft ?? false,
      checks: pr.checks,
      review_state: pr.review_state,
      branch: pr.branch,
      base_branch: pr.base_branch,
    };
  }

  /**
   * Adds a pull request of the Session's own Repo to its Session pull requests, as if the console had opened it. One
   * already there stays as it is.
   */
  async link(sessionId: string, url: string): Promise<Session> {
    const row = this.sessions.get(sessionId);
    if (row.kind !== SessionKind.Repo || row.repoId === null) {
      throw new ApiError(409, ErrorCode.InvalidState, 'Only a Session in a Repo keeps pull requests');
    }
    const { repo, number } = this.named(url, 400);
    if (repo.id !== row.repoId) {
      throw new ApiError(
        400,
        ErrorCode.ValidationFailed,
        `That pull request is in ${repo.name}, not this Session's Repo: link it from a Session there`,
      );
    }
    const pr = await this.pulls.one(this.pulls.hosted(repo.id), number);
    if (!pr) throw new ApiError(404, ErrorCode.NotFound, `${repo.name} has no pull request #${number}`);
    this.sessions.rememberPullRequest(sessionId, { number: pr.number, url: pr.url, branch: pr.branch });
    return this.sessions.view(this.sessions.get(sessionId));
  }

  private named(url: string, status: 400 | 404) {
    const named = this.pulls.repoOfUrl(url.trim());
    if (named) return named;
    throw new ApiError(
      status,
      status === 404 ? ErrorCode.NotFound : ErrorCode.ValidationFailed,
      'That is not the address of a pull request in an imported Repo',
    );
  }
}
