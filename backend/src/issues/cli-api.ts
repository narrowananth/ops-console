import { ErrorCode, type IssueTrackerKind } from '@ops-console/shared';
import type { z } from 'zod';
import { ApiError } from '../common/errors';
import { execProgram } from '../common/platform';
import { hostCliPool } from '../common/spawn-pool';
import { notSignedIn, trackerError } from './issue-tracker';

/**
 * A Git host's REST API through its CLI, signed in as the operator (ADR 0005): `gh api` or `glab api`. The body goes in
 * on stdin as JSON.
 */
export class CliApi {
  constructor(
    private readonly bin: string,
    private readonly kind: IssueTrackerKind,
    private readonly account: string,
    /** Arguments every call carries, such as `--hostname`. */
    private readonly extra: string[] = [],
  ) {}

  async call<S extends z.ZodType>(method: string, path: string, schema: S, body?: unknown): Promise<z.infer<S>> {
    const args = ['api', '-X', method, path, ...this.extra];
    if (body !== undefined) args.push('-H', 'Content-Type: application/json', '--input', '-');
    let out: string;
    try {
      out = await hostCliPool.run(async () => {
        const pending = execProgram(this.bin, args, { maxBuffer: 20 * 1024 * 1024, timeout: 60_000 });
        pending.child.stdin?.end(body === undefined ? undefined : JSON.stringify(body));
        return (await pending).stdout;
      });
    } catch (error) {
      const { stderr, code } = error as { stderr?: unknown; code?: unknown };
      if (code === 'ENOENT') throw notSignedIn(this.kind, this.account, `needs ${this.bin}, which is not installed`);
      const said = typeof stderr === 'string' ? stderr : '';
      const status = /\bHTTP (\d{3})\b/.exec(said)?.[1] ?? /\b(40[134]|429)\b/.exec(said)?.[1];
      if (/not logged|auth login|no token|authenticat/i.test(said)) throw notSignedIn(this.kind, this.account);
      if (/rate limit/i.test(said)) throw trackerError(this.kind, this.account, 429, said);
      throw trackerError(this.kind, this.account, status ? Number(status) : 502, said.split('\n')[0] ?? '');
    }
    const parsed = (schema as z.ZodType).safeParse(out.trim() === '' ? null : JSON.parse(out));
    if (!parsed.success) {
      throw new ApiError(502, ErrorCode.UpstreamFailed, `\`${this.bin} api\` gave an answer the console cannot read`);
    }
    return parsed.data as z.infer<S>;
  }
}
