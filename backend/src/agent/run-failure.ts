import { ErrorCode, FailureClass, RunOutcome } from '@ops-console/shared';
import { redact } from '../action-log/redact';
import { maskSecrets } from '../secrets/secret-values';
import { contentSchema } from './parts';

/** The exact error a run ended on: the SDK's words or what was thrown, and the code that came with it. */
export type RunError = { message: string; code: string | null };

/** Why a failed run failed, as its Run outcome keeps it. */
export type FailureFacts = {
  failureClass: FailureClass;
  message: string | null;
  code: string | null;
  retryable: boolean | null;
  failedTool: string | null;
  failedAgentId: string | null;
};

/** The last failed step of the run: its tool, error and the subagent that made it. */
export type FailedStep = { tool: string; error: string | null; agentId: string | null };

const verdict = (failureClass: FailureClass, retryable: boolean | null) => ({ failureClass, retryable });

/** The SDK's error codes (`SDKAssistantMessageError`) and the console's own, each with its class. */
const BY_CODE: Record<string, { failureClass: FailureClass; retryable: boolean | null }> = {
  rate_limit: verdict(FailureClass.UsageLimit, true),
  authentication_failed: verdict(FailureClass.SignedOut, false),
  oauth_org_not_allowed: verdict(FailureClass.PermissionError, false),
  account_on_hold: verdict(FailureClass.PermissionError, false),
  verification_required: verdict(FailureClass.PermissionError, false),
  billing_error: verdict(FailureClass.PermissionError, false),
  cloud_credential_error: verdict(FailureClass.PermissionError, false),
  overloaded: verdict(FailureClass.ProviderError, true),
  server_error: verdict(FailureClass.ProviderError, true),
  invalid_request: verdict(FailureClass.ProviderError, false),
  model_not_found: verdict(FailureClass.ProviderError, false),
  max_output_tokens: verdict(FailureClass.ProviderError, false),
  [ErrorCode.KeychainTimeout]: verdict(FailureClass.PermissionError, true),
};

/** Read in this order. */
const BY_TEXT: { pattern: RegExp; failureClass: FailureClass; retryable: boolean | null }[] = [
  { pattern: /usage limit|rate[ _-]?limit|\b429\b/i, ...verdict(FailureClass.UsageLimit, true) },
  {
    pattern: /\b401\b|authenticat|not logged in|log ?in again|invalid api key|oauth token/i,
    ...verdict(FailureClass.SignedOut, false),
  },
  {
    pattern:
      /ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|EPIPE|socket hang up|fetch failed|network|timed out|Could not resolve host/i,
    ...verdict(FailureClass.TransportError, true),
  },
  // A request the provider turned down, or an empty balance: the same request would be turned down again.
  {
    pattern: /\b40[02]\b|invalid[ _]request|bad request|refused the request|insufficient balance/i,
    ...verdict(FailureClass.ProviderError, false),
  },
  {
    pattern: /overloaded|\b5\d\d\b|internal server error|bad gateway|service unavailable|api error/i,
    ...verdict(FailureClass.ProviderError, true),
  },
  {
    pattern: /EPERM|EACCES|permission denied|operation not permitted|\b403\b|forbidden|read-only file system/i,
    ...verdict(FailureClass.PermissionError, false),
  },
];

/** The class of an error from its code, then its words; null when neither says. */
export function classOf(error: RunError): { failureClass: FailureClass; retryable: boolean | null } | null {
  const byCode = error.code === null ? undefined : BY_CODE[error.code];
  if (byCode) return byCode;
  return BY_TEXT.find((rule) => rule.pattern.test(error.message)) ?? null;
}

/** The text of a model message, such as the words of the SDK's API-error message; '' when it has none. */
export function saidIn(content: unknown): string {
  const parsed = contentSchema.safeParse(content);
  if (!parsed.success) return '';
  if (typeof parsed.data === 'string') return parsed.data;
  return parsed.data.flatMap((block) => ('text' in block && block.type === 'text' ? [block.text] : [])).join('\n');
}

/** Masked, then cut, as a step's error is kept: a cut first could leave half a secret. */
export const keptError = (text: string): string => redact(maskSecrets(text)).slice(0, 500);

/**
 * Why a run that ended with `outcome` failed; null for a run that did not fail. The outcome decides first, then the
 * error's code and words, then the run's last failed step.
 */
export function failureOf(input: {
  outcome: RunOutcome;
  error: RunError | null;
  step: FailedStep | null;
}): FailureFacts | null {
  const { outcome, error, step } = input;
  if (outcome === RunOutcome.Done || outcome === RunOutcome.Stopped || outcome === RunOutcome.Paused) return null;
  const where = { failedTool: step?.tool ?? null, failedAgentId: step?.agentId ?? null };
  const said = error ?? (step?.error ? { message: step.error, code: null } : null);
  const kept = { message: said ? keptError(said.message) : null, code: said?.code ?? null, ...where };
  if (outcome === RunOutcome.RateLimited) return { ...kept, ...verdict(FailureClass.UsageLimit, true) };
  if (outcome === RunOutcome.SignedOut) return { ...kept, ...verdict(FailureClass.SignedOut, false) };
  if (outcome === RunOutcome.Interrupted) return { ...kept, ...verdict(FailureClass.Interrupted, true) };
  const sorted = said ? classOf(said) : null;
  if (sorted) return { ...kept, ...sorted };
  if (error === null && step !== null) return { ...kept, ...verdict(FailureClass.ToolError, true) };
  return { ...kept, ...verdict(FailureClass.Unknown, null) };
}
