import { describe, expect, it } from 'vitest';
import { type WorktreeFacts, type WorktreeRules, worktreeVerdict } from '../src/workspace/worktree-verdict';

const NOW = Date.parse('2026-12-23T12:00:00.000Z');
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

const facts = (overrides: Partial<WorktreeFacts> = {}): WorktreeFacts => ({
  sessionExists: false,
  runGoing: false,
  dirty: false,
  processes: 0,
  uniqueCommits: false,
  inProduction: false,
  merged: false,
  changedAt: NOW - 2 * DAY,
  ...overrides,
});

const ALL: WorktreeRules = { unchanged: true, merged: true, afterDays: 1 };
const NONE: WorktreeRules = { unchanged: false, merged: false, afterDays: null };

describe('worktree verdict', () => {
  it('keeps a worktree something still needs, whatever the rules say', () => {
    const cases: [Partial<WorktreeFacts>, string][] = [
      [{ sessionExists: true }, 'session_exists'],
      [{ runGoing: true }, 'run_going'],
      [{ dirty: true }, 'uncommitted_changes'],
      [{ processes: 2 }, 'in_use'],
      [{ uniqueCommits: true }, 'unique_commits'],
      [{ changedAt: NOW - HOUR / 2 }, 'recently_changed'],
    ];
    for (const [overrides, reason] of cases) {
      expect(worktreeVerdict(facts({ inProduction: true, merged: true, ...overrides }), ALL, NOW)).toEqual({
        action: 'keep',
        reason,
      });
    }
  });

  it('removes by the first rule that is on and met', () => {
    expect(worktreeVerdict(facts({ inProduction: true }), ALL, NOW)).toEqual({ action: 'remove', reason: 'unchanged' });
    expect(worktreeVerdict(facts({ merged: true }), ALL, NOW)).toEqual({ action: 'remove', reason: 'merged' });
    expect(worktreeVerdict(facts(), ALL, NOW)).toEqual({ action: 'remove', reason: 'idle' });
  });

  it('keeps a worktree no rule that is on reaches', () => {
    expect(worktreeVerdict(facts({ inProduction: true, merged: true }), NONE, NOW)).toEqual({
      action: 'keep',
      reason: 'rule_unmet',
    });
    expect(worktreeVerdict(facts(), { ...NONE, afterDays: 3 }, NOW)).toEqual({ action: 'keep', reason: 'rule_unmet' });
    // A host that did not answer leaves Merged unmet.
    expect(worktreeVerdict(facts({ merged: null }), { ...NONE, merged: true }, NOW)).toEqual({
      action: 'keep',
      reason: 'rule_unmet',
    });
  });
});
