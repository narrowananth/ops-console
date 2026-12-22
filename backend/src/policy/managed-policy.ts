import { createHash } from 'node:crypto';
import {
  type AccessCeiling,
  AGENT_NAME,
  type Agent,
  type AgentPin,
  accessCeilingOf,
  ErrorCode,
  type LoadedPolicy,
  type PolicySummary,
  policyDeniedMessage,
  policySummaryOf,
  RemoteAccessMode,
  readManagedPolicy,
  type Scope,
  type UpdatePolicy,
  updatePolicyOf,
} from '@ops-console/shared';
import { ApiError } from '../common/errors';
import { policyIo } from './policy-io';

/** The capabilities a policy can switch off, and how a refusal names each. */
const CAPABILITIES = {
  mcpClients: 'outside MCP clients',
  otlpExport: 'OTLP export',
  worktreeLayoutCommands: 'worktree layout commands',
} as const;
export type PolicyCapability = keyof typeof CAPABILITIES;

/** The first 12 hex digits of the document's SHA-256, as `ops-console policy show` compares them. */
export function policyFingerprint(policy: LoadedPolicy): string {
  return createHash('sha256').update(JSON.stringify(policy.document)).digest('hex').slice(0, 12);
}

/**
 * The Managed policy the daemon started with (docs/specs/mcp-policy.md). Read once: a policy deployed later applies at
 * the next start, and `ops-console policy show` says when the running daemon has an older one.
 */
export class ManagedPolicy {
  constructor(readonly loaded: LoadedPolicy | null) {}

  /** Reads the machine's policy; throws `ManagedPolicyError` for one that cannot be enforced. */
  static load(env: NodeJS.ProcessEnv = process.env): ManagedPolicy {
    return new ManagedPolicy(readManagedPolicy(policyIo(env)));
  }

  get organization(): string | null {
    return this.loaded?.document.organization ?? null;
  }

  summary(): PolicySummary {
    return policySummaryOf(this.loaded, this.loaded === null ? null : policyFingerprint(this.loaded));
  }

  updatePolicy(): UpdatePolicy {
    return updatePolicyOf(this.loaded);
  }

  accessCeiling(): AccessCeiling {
    return accessCeilingOf(this.loaded);
  }

  /** Managed settings, by key or dot path. */
  settings(): Record<string, { value: unknown; locked: boolean }> {
    return this.loaded?.document.settings ?? {};
  }

  allows(capability: PolicyCapability): boolean {
    return this.loaded?.document.limits?.[capability] !== false;
  }

  /** Why `capability` is off, for a refusal; null when it is allowed. */
  denial(capability: PolicyCapability): string | null {
    const organization = this.organization;
    return organization === null || this.allows(capability)
      ? null
      : policyDeniedMessage(organization, CAPABILITIES[capability]);
  }

  /** Why `agent` cannot run here; null when it may. */
  agentDenial(agent: Agent): string | null {
    const allowed = this.loaded?.document.limits?.agents?.allowed;
    const organization = this.organization;
    if (organization === null || allowed === undefined || allowed.includes(agent)) return null;
    return policyDeniedMessage(organization, AGENT_NAME[agent]);
  }

  /** Whether runs and moves may take `agent`. */
  allowsAgent(agent: Agent): boolean {
    return this.agentDenial(agent) === null;
  }

  /** Refuses `agent` with 403 `policy_denied` when the policy leaves it out. */
  refuseAgent(agent: Agent): void {
    const denied = this.agentDenial(agent);
    if (denied !== null) throw new ApiError(403, ErrorCode.PolicyDenied, denied);
  }

  /** Refuses a capability the policy switched off with 403 `policy_denied`. */
  refuse(capability: PolicyCapability): void {
    const denied = this.denial(capability);
    if (denied !== null) throw new ApiError(403, ErrorCode.PolicyDenied, denied);
  }

  agentPin(agent: Agent): AgentPin | null {
    return this.loaded?.document.limits?.agents?.accounts?.[agent] ?? null;
  }

  /** Why Remote access may not take `mode`; null when it may. */
  remoteModeDenial(mode: RemoteAccessMode): string | null {
    const modes = this.loaded?.document.limits?.remoteAccess?.modes;
    const organization = this.organization;
    if (mode === RemoteAccessMode.Off || organization === null || modes === undefined || modes.includes(mode)) {
      return null;
    }
    return policyDeniedMessage(
      organization,
      mode === RemoteAccessMode.Lan ? 'Remote access on this network' : 'Remote access through Tailscale',
    );
  }

  requiresApproval(): boolean {
    return this.loaded?.document.limits?.remoteAccess?.requireApproval === true;
  }

  /** The Scopes a Pairing code may grant; null for any. */
  pairingScopes(): readonly Scope[] | null {
    return this.loaded?.document.limits?.remoteAccess?.scopes ?? null;
  }
}

/** No policy. */
export const UNMANAGED = new ManagedPolicy(null);
