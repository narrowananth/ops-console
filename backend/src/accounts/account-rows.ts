import { asc, eq } from 'drizzle-orm';
import { type AccountSetup, providerAccounts, type ReportedUsage } from '../db/schema';
import type { Db, Tx } from '../db/store';

type Stored = typeof providerAccounts.$inferSelect;
type Setup = Required<AccountSetup>;

/** What a setting is when the operator set none. `setup` holds only the settings that differ. */
const DEFAULTS: Setup = {
  program: null,
  checkTimeoutS: null,
  displayName: null,
  accentColor: null,
  launchArgs: null,
  endpointBaseUrl: null,
  endpointAuth: null,
  endpointHasKey: false,
  readUsage: true,
  models: [],
};

/** An Agent account as the code reads it: its columns, with what `usage` and `setup` hold beside them. */
export type AccountRow = Omit<Stored, 'usage' | 'setup'> &
  Setup & {
    fiveHourPct: number | null;
    fiveHourResetsAt: string | null;
    weeklyPct: number | null;
    weeklyResetsAt: string | null;
    usageSeenAt: string | null;
  };

function toRow({ usage, setup, ...columns }: Stored): AccountRow {
  const { five_hour: fiveHour, weekly } = usage.windows ?? {};
  return {
    ...columns,
    ...DEFAULTS,
    ...setup,
    fiveHourPct: fiveHour?.pct ?? null,
    fiveHourResetsAt: fiveHour?.resetsAt ?? null,
    weeklyPct: weekly?.pct ?? null,
    weeklyResetsAt: weekly?.resetsAt ?? null,
    usageSeenAt: usage.seenAt ?? null,
  };
}

function usageOf(row: AccountRow): ReportedUsage {
  const window = (pct: number | null, resetsAt: string | null) => (pct === null ? undefined : { pct, resetsAt });
  return {
    seenAt: row.usageSeenAt ?? undefined,
    windows: {
      five_hour: window(row.fiveHourPct, row.fiveHourResetsAt),
      weekly: window(row.weeklyPct, row.weeklyResetsAt),
    },
  };
}

function setupOf(row: AccountRow): AccountSetup {
  const set = Object.entries(DEFAULTS).flatMap(([key, value]) => {
    const own = row[key as keyof Setup];
    return own === value || (Array.isArray(own) && own.length === 0) ? [] : [[key, own]];
  });
  return Object.fromEntries(set);
}

/** Every account, of every agent, in list order. */
export function accountRows(db: Db): AccountRow[] {
  return db.select().from(providerAccounts).orderBy(asc(providerAccounts.position)).all().map(toRow);
}

export function accountRow(db: Db | Tx, id: string): AccountRow | undefined {
  const stored = db.select().from(providerAccounts).where(eq(providerAccounts.id, id)).get();
  return stored && toRow(stored);
}

/** Writes `patch` over the account, in the caller's transaction, and returns it as it is now; nothing once it is removed. */
export function updateAccount(tx: Tx, id: string, patch: Partial<Omit<AccountRow, 'id'>>): AccountRow | undefined {
  const before = accountRow(tx, id);
  if (!before) return undefined;
  const row = { ...before, ...patch };
  tx.update(providerAccounts)
    .set({
      agent: row.agent,
      label: row.label,
      position: row.position,
      configDir: row.configDir,
      signedIn: row.signedIn,
      enabled: row.enabled,
      email: row.email,
      plan: row.plan,
      lastCheckedAt: row.lastCheckedAt,
      usage: usageOf(row),
      setup: setupOf(row),
    })
    .where(eq(providerAccounts.id, id))
    .run();
  return row;
}
