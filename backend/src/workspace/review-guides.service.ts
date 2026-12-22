import { Inject, Injectable } from '@nestjs/common';
import type { PullRequestDetail, ReviewGuide } from '@ops-console/shared';
import { TextGenerationService } from '../text-generation/text-generation.service';
import { PullRequestsService } from './pull-requests.service';

type Kept = Omit<ReviewGuide, 'stale'>;

/**
 * Review guides: a pull request's numbered stops through its diff, written by the text generator that writes pull
 * requests. The newest guide of each pull request is kept until the daemon stops; it reads stale once the head moves.
 */
@Injectable()
export class ReviewGuidesService {
  private readonly kept = new Map<string, Kept>();

  constructor(
    @Inject(PullRequestsService) private readonly pulls: PullRequestsService,
    @Inject(TextGenerationService) private readonly textGeneration: TextGenerationService,
  ) {}

  /** The kept guide, or null before one was written. */
  async get(repoId: string, number: number): Promise<ReviewGuide | null> {
    const kept = this.kept.get(key(repoId, number));
    if (!kept) return null;
    const pr = await this.pulls.get(repoId, number);
    return { ...kept, stale: kept.head_sha !== pr.head_sha };
  }

  /** Writes the guide for the pull request's head now, in place of the kept one. */
  async generate(repoId: string, number: number): Promise<ReviewGuide> {
    const pr = await this.pulls.get(repoId, number);
    const stops = await this.textGeneration.reviewGuide(repoId, guideInput(pr));
    const guide: Kept = { head_sha: pr.head_sha, generated_at: new Date().toISOString(), stops };
    this.kept.set(key(repoId, number), guide);
    return { ...guide, stale: false };
  }
}

const key = (repoId: string, number: number) => `${repoId}#${number}`;

/** What the prompt reads of a pull request: its text, commits, diff and the threads review resolved. */
function guideInput(pr: PullRequestDetail) {
  const settled = pr.comments
    .filter((comment) => comment.parent_id === null && comment.resolved)
    .map((comment) => `- ${comment.file_path ? `${comment.file_path}: ` : ''}${comment.body.replace(/\s+/g, ' ')}`);
  return {
    number: pr.number,
    title: pr.title,
    description: pr.body,
    baseBranch: pr.base_branch,
    headBranch: pr.branch,
    commitSummary: pr.commits.map((commit) => `${commit.sha.slice(0, 7)} ${commit.message}`).join('\n'),
    diffSummary: pr.files.map((file) => `${file.name} | +${file.additions} -${file.deletions}`).join('\n'),
    diffPatch: pr.files
      .map((file) => [`--- ${file.name}`, ...file.lines.map((line) => `${line.sign}${line.text}`)].join('\n'))
      .join('\n\n'),
    settledReview: settled.join('\n'),
    files: pr.files.map((file) => file.name),
  };
}
