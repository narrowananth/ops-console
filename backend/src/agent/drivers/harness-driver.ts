import type { Agent, AgentModel, EditedMessage } from '@ops-console/shared';
import type { AccountRow } from '../../accounts/accounts.service';
import type { HarnessRoute } from '../../accounts/harness/harness-route';
import type { Run } from '../runs';
import {
  type AgentDriver,
  type AttemptResult,
  type DriverSupport,
  modelsOf,
  type RewindAt,
  SUPPORTS,
} from './agent-driver';
import type { ClaudeDriver } from './claude-driver';

/**
 * The driver of a harness agent (ADR 0012): each attempt is a Claude Code run as the Claude driver runs it, with the
 * run's relay key bound to the agent and its account, and Claude Code's model aliases set to the route's models, so the
 * relay sends every request to the agent's provider.
 */
export class HarnessDriver implements AgentDriver {
  readonly agent: Agent;
  readonly supports: DriverSupport;

  constructor(
    private readonly route: HarnessRoute,
    private readonly claude: ClaudeDriver,
  ) {
    this.agent = route.agent;
    this.supports = SUPPORTS[route.agent];
  }

  models(): AgentModel[] {
    return modelsOf(this.agent);
  }

  attempt(run: Run, prompt: string, account: AccountRow): Promise<AttemptResult> {
    return this.claude.attemptAs(run, prompt, account, { agent: this.agent, smallModel: this.route.smallModel });
  }

  rewind(at: RewindAt): Promise<Pick<EditedMessage, 'reverted' | 'revert_error'>> {
    return this.claude.rewind(at);
  }
}
