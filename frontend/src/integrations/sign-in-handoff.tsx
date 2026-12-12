import type { Connector } from '@ops-console/shared';
import { Button } from '../components/ui/button';
import { COPY_FAILED, copyLabel, useCopy } from '../lib/clipboard';

/**
 * The one-time code and the link a browser sign-in waits on, while a Connector signs in. With `copy`, the line above the
 * code and a Copy button, for a sign-in whose CLI does not put the code on the clipboard itself; with `valid`, a line
 * under the code saying how long it works.
 */
export function SignInHandoff({
  signIn,
  label,
  copy,
  valid,
}: {
  signIn: NonNullable<Connector['sign_in']>;
  label: string;
  copy?: string;
  valid?: string;
}) {
  const [state, copyCode] = useCopy();
  if (!signIn.code && !signIn.url) return null;
  const code = signIn.code;
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-md bg-neutral-200 px-3.5 py-3">
      {code && (
        <div className="flex flex-col">
          <span className="text-xs text-neutral-700">{copy ?? 'Enter this code (already copied)'}</span>
          <span className="font-mono text-lg font-semibold tracking-widest">{code}</span>
          {valid && <span className="text-xs text-neutral-700">{valid}</span>}
        </div>
      )}
      {code && copy && (
        <Button
          className="shrink-0"
          title={state === 'failed' ? COPY_FAILED : 'Copy the code'}
          onClick={() => copyCode(code)}
        >
          {copyLabel(state, 'Copy code')}
        </Button>
      )}
      {signIn.url && (
        <a
          href={signIn.url}
          target="_blank"
          rel="noreferrer"
          className="ml-auto inline-flex items-center gap-2 rounded-md bg-accent px-4 py-2 font-heading text-sm font-semibold text-on-fill no-underline shadow-sm hover:bg-accent-600 hover:text-on-fill"
        >
          Open {label} ↗
        </a>
      )}
    </div>
  );
}
