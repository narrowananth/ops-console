import type { RelayConfig } from '../accounts/console-relay';
import type { SignInEndpointsByAgent } from '../accounts/sign-in/agent-sign-ins';
import type { UsageSource } from '../accounts/usage-source';
import type { AgentSdk } from './agent-sdk';
import type { CodexCommand } from './drivers/codex-app-server';

export const AGENT_CONFIG = Symbol('AGENT_CONFIG');

export type AgentConfig = {
  sdk: AgentSdk;
  /** Where an account's current usage comes from, besides its runs. */
  usage: UsageSource;
  /** How many job runs go at once; the rest wait their turn. */
  jobRunLimit?: number;
  /** How long a spare Claude Code process waits for its message before it is closed. */
  warmTtlMs?: number;
  /** The wait before each automatic retry of a failure that passes on its own; `RETRY_DELAYS_MS` when absent. */
  retryDelaysMs?: number[];
  /** How long a run may hear nothing from Claude Code before the watchdog cuts it; `SILENCE_MS` when absent. */
  silenceMs?: number;
  /** The Console relay; left out, runs use each account's own folder unless CLIProxy is on. */
  relay?: RelayConfig;
  /** Where each agent's console sign-in goes; each provider's own when left out. */
  signIns?: SignInEndpointsByAgent;
  /** What starts `codex app-server`: the pinned Codex CLI when left out; tests start a fake. */
  codex?: CodexCommand;
  /** What starts Cursor's CLI: `cursor-agent` on the login PATH when left out; tests start a fake. */
  cursor?: CodexCommand;
  /** What starts the Console tools bridge for a Codex run: `ops-console console-mcp` when left out; tests start it from source. */
  consoleToolsBridge?: CodexCommand;
  /** Cursor's API, for a Cursor account's usage read; tests point it at a stand-in. */
  cursorApi?: string;
};
