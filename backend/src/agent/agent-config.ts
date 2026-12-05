import type { RelayConfig } from '../accounts/console-relay';
import type { UsageSource } from '../accounts/usage-source';
import type { AgentSdk } from './agent-sdk';

export const AGENT_CONFIG = Symbol('AGENT_CONFIG');

export type AgentConfig = {
  sdk: AgentSdk;
  /** Where an account's current usage comes from, besides its runs. */
  usage: UsageSource;
  /** How many job runs go at once; the rest wait their turn. */
  jobRunLimit?: number;
  /** How long a spare Claude Code process waits for its message before it is closed. */
  warmTtlMs?: number;
  /** The Console relay; left out, runs use each account's own folder unless CLIProxy is on. */
  relay?: RelayConfig;
};
