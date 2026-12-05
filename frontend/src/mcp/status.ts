import { HealthStatus, type SignedInCheck, SignedInResult } from '@ops-console/shared';

export type StatusLook = { glyph: string; className: string; tip: string };

export const statusGlyph: Record<HealthStatus, StatusLook> = {
  [HealthStatus.Ok]: {
    glyph: '● connected',
    className: 'text-ok',
    tip: 'The last check reached it. No call checked its sign-in, so a call may still be refused.',
  },
  [HealthStatus.Auth]: {
    glyph: '◐ needs auth',
    className: 'text-accent-700',
    tip: 'It needs a sign-in before the agent can use it.',
  },
  [HealthStatus.Fail]: {
    glyph: '✕ failed',
    className: 'text-accent-700',
    tip: 'The last check could not reach it. The reason shows on the row; Reconnect checks again.',
  },
  [HealthStatus.Off]: {
    glyph: '○ disabled',
    className: 'text-neutral-700',
    tip: 'Turned off. New Claude sessions do not get it.',
  },
  [HealthStatus.Checking]: {
    glyph: '◌ checking',
    className: 'text-neutral-700',
    tip: 'The console is checking it now.',
  },
};

/** Who a Signed-in check speaks for. */
export function checkedFor(check: SignedInCheck): string {
  return check.account === null ? 'every account' : check.account;
}

/** The status as the last Signed-in check reads it: "signed in" only once a real call worked. */
export function checkedLook(status: HealthStatus, check: SignedInCheck | null): StatusLook {
  if (check === null) return statusGlyph[status];
  const who = check.account === null ? 'for every Claude account' : `for ${check.account}`;
  if (status === HealthStatus.Ok && check.result === SignedInResult.SignedIn) {
    return {
      glyph: '● signed in',
      className: 'text-ok',
      tip: `A call that needs the sign-in worked ${who}. The agent can use it.`,
    };
  }
  if (status === HealthStatus.Ok && check.result === SignedInResult.NoSignIn) {
    return {
      glyph: '● reachable (no sign-in needed)',
      className: 'text-ok',
      tip: 'It answered with no token at all: it needs no sign-in, so there is none to check.',
    };
  }
  if (status === HealthStatus.Ok && check.result === SignedInResult.NotChecked) {
    return {
      glyph: '● reachable, sign-in not checked',
      className: 'text-ok',
      tip: `It answered ${who}, and no safe call checks its sign-in, so a call may still be refused.${check.detail ? ` ${check.detail}.` : ''}`,
    };
  }
  if (check.result === SignedInResult.NeedsSignIn && status === HealthStatus.Auth) {
    return {
      glyph: '◐ needs sign-in',
      className: 'text-accent-700',
      tip: `${check.detail ?? 'The server refused the sign-in'} (${who}).`,
    };
  }
  return statusGlyph[status];
}
