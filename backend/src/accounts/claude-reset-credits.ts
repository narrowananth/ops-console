import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { Inject, Injectable, type OnModuleInit, Optional } from '@nestjs/common';
import { Agent, ErrorCode, type ResetCreditOption, ResetCreditOutcome } from '@ops-console/shared';
import { z } from 'zod';
import { ApiError } from '../common/errors';
import { AccountsService } from './accounts.service';
import { RELAY_CONFIG, type RelayConfig } from './console-relay';

/** The reset program Claude Code claims from. */
const PROGRAM = 'cedar_ember';
const READ_WAIT_MS = 10_000;
const CLAIM_WAIT_MS = 25_000;

const grantSchema = z.object({
  id: z.string().regex(/^[a-z0-9_-]{1,40}$/),
  resets_left: z.number().int().nonnegative(),
  ends_at: z.string().nullable().optional(),
  paused: z.boolean().optional(),
  usable_now: z.boolean().optional(),
  clears: z.array(z.unknown()).optional(),
  type: z.unknown().optional(),
  gives_back_weekly: z.boolean().optional(),
});
type Grant = z.infer<typeof grantSchema>;
const blockSchema = z.object({ eligible: z.boolean(), grants: z.array(z.unknown()).optional() });
const claimSchema = z.object({
  result: z.enum(['reset', 'already_used', 'not_limited', 'cooldown', 'ineligible', 'unavailable']),
});
const accountFileSchema = z.object({ oauthAccount: z.object({ organizationUuid: z.string().min(1) }).optional() });

/** Claude Code's names for each kind of reset. */
const KINDS = {
  session: { label: '5-hour reset', description: 'Refills your 5-hour limit.' },
  weekly: { label: 'Weekly reset', description: 'Refills your weekly limit.' },
  fable: {
    label: 'Fable reset',
    description:
      "Refills your Fable allowance and gives back what Fable used of your weekly limit; the week's rest stays.",
  },
  full: { label: 'Full reset', description: 'Refills your 5-hour and weekly limits.' },
} as const;
type Kind = keyof typeof KINDS;

/** Claude Code's grouping: a grant that gives back weekly usage is a Fable reset, else its type, else what it clears. */
function kindOf(grant: Grant): Kind {
  if (grant.gives_back_weekly) return 'fable';
  if (grant.type === 'session' || grant.type === 'weekly' || grant.type === 'full') return grant.type;
  const clears = grant.clears ?? [];
  const session = clears.includes('five_hour');
  const other = clears.some((limit) => limit !== 'five_hour');
  return session && !other ? 'session' : other && !session ? 'weekly' : 'full';
}

/** The usable grants of the usage answer's `cedar_ember` block, one option per kind, the first grant of each claimed. */
export function resetOptions(block: unknown, now = Date.now()): ResetCreditOption[] {
  const parsed = blockSchema.safeParse(block);
  if (!parsed.success || !parsed.data.eligible) return [];
  const byKind = new Map<Kind, Grant[]>();
  for (const raw of parsed.data.grants ?? []) {
    const grant = grantSchema.safeParse(raw).data;
    if (!grant || grant.paused || !grant.usable_now || grant.resets_left === 0) continue;
    if (grant.ends_at && !(Date.parse(grant.ends_at) > now)) continue;
    const kind = kindOf(grant);
    byKind.set(kind, [...(byKind.get(kind) ?? []), grant]);
  }
  return (Object.keys(KINDS) as Kind[]).flatMap((kind) => {
    const grants = byKind.get(kind);
    const first = grants?.[0];
    if (!grants || !first) return [];
    return [
      {
        credit_id: first.id,
        ...KINDS[kind],
        available: grants.reduce((sum, grant) => sum + grant.resets_left, 0),
        expires_at: first.ends_at ? new Date(first.ends_at).toISOString() : null,
      },
    ];
  });
}

/**
 * Claude reset credits: usage resets Anthropic grants a Claude account, read with its usage and claimed on the
 * operator's click, as Claude Code's `/usage` does. The console reads the account's sign-in from where Claude Code keeps
 * it and never refreshes it. A claim whose answer did not come keeps its request id, so trying again claims the same
 * grant once; claims of one account go one at a time.
 */
@Injectable()
export class ClaudeResetCredits implements OnModuleInit {
  /** Per account, the request id of a claim whose outcome is not known yet. */
  private readonly pending = new Map<string, string>();
  private readonly locks = new Map<string, Promise<unknown>>();

  constructor(
    @Inject(AccountsService) private readonly accounts: AccountsService,
    @Optional() @Inject(RELAY_CONFIG) private readonly config?: RelayConfig,
  ) {}

  onModuleInit(): void {
    if (this.config) this.accounts.readResetCreditsWith((configDir) => this.read(configDir));
  }

  /** The account's reset options; none when it is signed out or Anthropic does not answer. */
  async read(configDir: string): Promise<ResetCreditOption[]> {
    const token = await this.token(configDir);
    if (token === null || !this.config) return [];
    const url = new URL('/api/oauth/usage', this.config.upstream);
    url.searchParams.set('cedar_ember', '1');
    url.searchParams.set('skip_spend', '1');
    const response = await fetch(url, { headers: headers(token), signal: AbortSignal.timeout(READ_WAIT_MS) }).catch(
      () => null,
    );
    if (!response?.ok) return [];
    const body = (await response.json().catch(() => null)) as { cedar_ember?: unknown } | null;
    return resetOptions(body?.cedar_ember);
  }

  /** Claims the grant `creditId` for the Claude account `accountId`. */
  claim(accountId: string, creditId: string): Promise<ResetCreditOutcome> {
    const before = this.locks.get(accountId) ?? Promise.resolve();
    const run = before.then(
      () => this.claimNow(accountId, creditId),
      () => this.claimNow(accountId, creditId),
    );
    this.locks.set(
      accountId,
      run.catch(() => {}),
    );
    return run;
  }

  private async claimNow(accountId: string, creditId: string): Promise<ResetCreditOutcome> {
    const account = this.accounts.get(accountId);
    if (account.agent !== Agent.Claude || account.configDir === null)
      throw new ApiError(409, ErrorCode.InvalidState, 'Only Claude accounts have reset credits.');
    const configDir = this.accounts.configDir(account);
    const token = await this.token(configDir);
    const organization = await organizationOf(configDir);
    if (!this.config || token === null || organization === null)
      throw new ApiError(409, ErrorCode.InvalidState, 'Sign in to Claude again to claim resets.');
    const requestId = this.pending.get(accountId) ?? randomUUID();
    this.pending.set(accountId, requestId);
    const url = new URL(
      `/api/organizations/${encodeURIComponent(organization)}/reset_rate_limits`,
      this.config.upstream,
    );
    const response = await fetch(url, {
      method: 'POST',
      headers: { ...headers(token), 'content-type': 'application/json' },
      body: JSON.stringify({ program: PROGRAM, grant_id: creditId, request_id: requestId }),
      signal: AbortSignal.timeout(CLAIM_WAIT_MS),
    }).catch(() => null);
    // No answer: the request id stays, so trying again claims the same grant once.
    if (response === null)
      throw new ApiError(502, ErrorCode.UpstreamFailed, 'Claude could not claim the reset. Try again in a moment.');
    if (response.status === 429) {
      this.pending.delete(accountId);
      throw new ApiError(429, ErrorCode.RateLimited, 'Claude is rate limiting resets. Try again soon.');
    }
    if (response.status === 401 || response.status === 403) {
      this.pending.delete(accountId);
      throw new ApiError(409, ErrorCode.InvalidState, 'Sign in to Claude again to claim resets.');
    }
    const body = claimSchema.safeParse(await response.json().catch(() => null));
    if (!response.ok || !body.success)
      throw new ApiError(502, ErrorCode.UpstreamFailed, 'Claude could not claim the reset. Try again in a moment.');
    if (body.data.result === 'unavailable')
      throw new ApiError(
        502,
        ErrorCode.UpstreamFailed,
        'Claude could not confirm the reset. If you are still limited, try again.',
      );
    this.pending.delete(accountId);
    if (body.data.result === 'cooldown')
      throw new ApiError(409, ErrorCode.InvalidState, 'Claude resets are cooling down. Try again later.');
    const outcome = {
      reset: ResetCreditOutcome.Reset,
      not_limited: ResetCreditOutcome.NothingToReset,
      already_used: ResetCreditOutcome.AlreadyUsed,
      ineligible: ResetCreditOutcome.NoCredit,
    }[body.data.result];
    await this.accounts.readUsageNow(accountId).catch(() => undefined);
    return outcome;
  }

  private async token(configDir: string): Promise<string | null> {
    return (await this.config?.credentials.claudeToken(configDir))?.accessToken ?? null;
  }
}

const headers = (token: string) => ({
  authorization: `Bearer ${token}`,
  'anthropic-beta': 'oauth-2025-04-20',
  'user-agent': 'claude-cli/2.1.0 (external, cli)',
});

/** The organization Claude Code signed the account in to, from `.claude.json` in its folder. */
async function organizationOf(configDir: string): Promise<string | null> {
  const text = await readFile(path.join(configDir, '.claude.json'), 'utf8').catch(() => null);
  if (text === null) return null;
  try {
    return accountFileSchema.parse(JSON.parse(text)).oauthAccount?.organizationUuid ?? null;
  } catch {
    return null;
  }
}
