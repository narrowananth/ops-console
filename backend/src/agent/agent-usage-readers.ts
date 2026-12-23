import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import { Agent } from '@ops-console/shared';
import { z } from 'zod';
import { AccountsService } from '../accounts/accounts.service';
import { HarnessRoutes } from '../accounts/harness/harness-routes';
import { AgentSignIns } from '../accounts/sign-in/agent-sign-ins';
import { USAGE_TIMEOUT_MS, type UsageReading } from '../accounts/usage-source';
import { AGENT_CONFIG, type AgentConfig } from './agent-config';
import { rateLimitsSchema, usageWindow } from './drivers/codex-driver';
import { CodexModels } from './drivers/codex-models';

/** Cursor's API, where the CLI reads its plan usage. */
export const CURSOR_API = 'https://api2.cursor.sh';

const cursorAuthSchema = z.object({ accessToken: z.string().min(1) });
const cursorUsageSchema = z.object({
  billingCycleEnd: z.union([z.string(), z.number()]).optional(),
  planUsage: z.object({ totalPercentUsed: z.number().optional() }).optional(),
});

/**
 * Where `cursor-agent` keeps its sign-in under `home` with `AGENT_CLI_CREDENTIAL_STORE=file`: `~/.cursor/auth.json` on
 * macOS, `~/.config/cursor/auth.json` elsewhere. Both are tried.
 */
async function cursorToken(home: string): Promise<string | null> {
  for (const file of [path.join(home, '.cursor', 'auth.json'), path.join(home, '.config', 'cursor', 'auth.json')]) {
    const text = await readFile(file, 'utf8').catch(() => null);
    if (text === null) continue;
    const parsed = cursorAuthSchema.safeParse(JSON.parse(text));
    if (parsed.success) return parsed.data.accessToken;
  }
  return null;
}

/** Cursor's plan usage as a reading: one monthly window, in the long window's place, that resets with the billing cycle. */
export function cursorReading(body: unknown): UsageReading | null {
  const parsed = cursorUsageSchema.safeParse(body);
  const pct = parsed.data?.planUsage?.totalPercentUsed;
  if (!parsed.success || pct === undefined || !Number.isFinite(pct)) return null;
  const end = Number(parsed.data.billingCycleEnd);
  const resetsAt = Number.isFinite(end) && end > 0 ? new Date(end).toISOString() : null;
  return { fiveHour: null, weekly: { pct: Math.min(Math.max(pct, 0), 100), resetsAt } };
}

/**
 * Reads the usage of Codex, Cursor and Antigravity accounts outside their runs, on the Accounts timer: Codex's
 * `account/rateLimits/read` from an app-server of its own, Cursor's plan usage from Cursor's API on the CLI's sign-in,
 * Antigravity's quota from its model list. A run of Codex reports its windows itself, so a Codex account with a run
 * going is skipped.
 */
@Injectable()
export class AgentUsageReaders implements OnModuleInit {
  constructor(
    @Inject(AGENT_CONFIG) private readonly config: AgentConfig,
    @Inject(AccountsService) private readonly accounts: AccountsService,
    @Inject(AgentSignIns) private readonly signIns: AgentSignIns,
    @Inject(CodexModels) private readonly codex: CodexModels,
    @Inject(HarnessRoutes) private readonly routes: HarnessRoutes,
  ) {}

  onModuleInit(): void {
    this.accounts.readUsageWith(Agent.Codex, (account) => this.codexUsage(account.id));
    this.accounts.readUsageWith(Agent.Cursor, (account) => this.cursorUsage(account.configDir));
    this.accounts.readUsageWith(Agent.Antigravity, (account) => this.antigravityUsage(account.id));
  }

  private async codexUsage(accountId: string): Promise<UsageReading | null> {
    const tokens = await this.signIns.fresh(Agent.Codex, accountId);
    if (tokens === null || tokens.account_id === null) return null;
    const row = this.accounts.get(accountId);
    const waitMs = this.accounts.checkWaitMs(row, USAGE_TIMEOUT_MS);
    const read = await this.codex.withServer(
      { accessToken: tokens.access_token, accountId: tokens.account_id, plan: tokens.plan },
      await this.accounts.envFor(row),
      waitMs,
      (server) => server.request('account/rateLimits/read', {}),
    );
    const limits = rateLimitsSchema.safeParse(read).data?.rateLimits;
    if (!limits) return null;
    return { fiveHour: usageWindow(limits.primary), weekly: usageWindow(limits.secondary) };
  }

  private async cursorUsage(home: string | null): Promise<UsageReading | null> {
    if (home === null) return null;
    const token = await cursorToken(home);
    if (token === null) return null;
    const base = this.config.cursorApi ?? CURSOR_API;
    const response = await fetch(`${base}/aiserver.v1.DashboardService/GetCurrentPeriodUsage`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
        'connect-protocol-version': '1',
        'x-cursor-client-type': 'cli',
      },
      body: '{}',
      redirect: 'error',
      signal: AbortSignal.timeout(USAGE_TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(`Cursor answered ${response.status} to the usage read`);
    return cursorReading(await response.json());
  }

  private async antigravityUsage(accountId: string): Promise<UsageReading | null> {
    const route = this.routes.of(Agent.Antigravity);
    if (!route?.limits) return null;
    const tokens = await this.signIns.fresh(Agent.Antigravity, accountId);
    if (tokens === null) return null;
    return route.limits(tokens, AbortSignal.timeout(USAGE_TIMEOUT_MS));
  }
}
