import { ProcessState, type SessionProcess, TabOpener } from '@ops-console/shared';
import { expect, test } from '@playwright/test';
import { stateLabel, stateSentence } from '../src/browser/processes';

const STARTED = '2026-12-22T10:00:00Z';
const shell = (over: Partial<SessionProcess>): SessionProcess => ({
  id: 'p1',
  session_id: 's1',
  name: 'shell',
  command: '',
  folder: '/work',
  state: ProcessState.Running,
  exit_code: null,
  started_at: STARTED,
  started_by: TabOpener.Operator,
  action_id: null,
  role: null,
  preview_url: null,
  stop_on_settle: false,
  busy_with: null,
  ...over,
});

test('a terminal whose shell runs a program says which, and an idle one says only running', () => {
  const now = Date.parse(STARTED) + 120_000;
  expect(stateLabel(shell({ busy_with: 'vim' }))).toBe('running vim');
  expect(stateSentence(shell({ busy_with: 'pnpm' }), now)).toBe('Running pnpm · started 2m ago');
  expect(stateLabel(shell({}))).toBe('running');
  expect(stateSentence(shell({}), now)).toBe('Running · started 2m ago');
  expect(stateLabel(shell({ state: ProcessState.Exited, exit_code: 1, busy_with: null }))).toBe('exited 1');
});
