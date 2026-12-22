import { ErrorCode, ISSUE_TRACKER_LABELS, type IssueTrackerKind } from '@ops-console/shared';
import type { z } from 'zod';
import { ApiError } from '../common/errors';
import { reasonOf } from '../connectors/hosted-mcp';
import { trackerError } from './issue-tracker';

export type Fetch = typeof fetch;

const TIMEOUT_MS = 30_000;

/** One tracker's HTTP API: JSON in and out, with the sign-in header on every call. */
export class TrackerHttp {
  constructor(
    private readonly kind: IssueTrackerKind,
    private readonly account: string,
    private readonly base: string,
    private readonly headers: Record<string, string>,
    private readonly fetcher: Fetch = fetch,
  ) {}

  /** The answer parsed against `schema`; an empty answer reads as null. */
  async call<S extends z.ZodType>(
    method: string,
    path: string,
    schema: S,
    body?: unknown,
    contentType = 'application/json',
  ): Promise<z.infer<S>> {
    let answer: Response;
    try {
      answer = await this.fetcher(`${this.base}${path}`, {
        method,
        headers: {
          accept: 'application/json',
          ...(body === undefined ? {} : { 'content-type': contentType }),
          ...this.headers,
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (error) {
      throw new ApiError(
        502,
        ErrorCode.UpstreamFailed,
        `${ISSUE_TRACKER_LABELS[this.kind]} did not answer: ${reasonOf(error)}`,
      );
    }
    const text = await answer.text();
    if (!answer.ok) throw trackerError(this.kind, this.account, answer.status, wordsOf(text));
    const parsed = schema.safeParse(text.trim() === '' ? null : JSON.parse(text));
    if (!parsed.success) {
      throw new ApiError(
        502,
        ErrorCode.UpstreamFailed,
        `${ISSUE_TRACKER_LABELS[this.kind]} gave an answer the console cannot read`,
      );
    }
    return parsed.data;
  }
}

/** The message in a tracker's error answer: its `message`, `errorMessages` or `errors`, else the text. */
function wordsOf(text: string): string {
  try {
    const value = JSON.parse(text) as Record<string, unknown>;
    const pick = value.message ?? value.errorMessages ?? value.errors ?? value.error;
    if (typeof pick === 'string') return pick;
    if (Array.isArray(pick)) {
      return pick.map((one) => (typeof one === 'string' ? one : JSON.stringify(one))).join('; ');
    }
    if (pick && typeof pick === 'object') return Object.values(pick).map(String).join('; ');
  } catch {
    // Not JSON: the text itself.
  }
  return text.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
}
