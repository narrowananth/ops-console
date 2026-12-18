import { type McpServer, SignInHolder } from '@ops-console/shared';
import { Button } from '../components/ui/button';
import { useConsoleRelay, useShareMcpServer, useSignInOtherAccounts } from '../lib/queries';
import { checkedFor, checkedLook } from './status';

const section = 'flex items-center gap-3 border-b border-line px-5 py-3.5';

/**
 * The agent accounts that still need a per-account sign-in another account already holds, such as one added since:
 * the row asks for them. Empty for every other server.
 */
export function accountsToSignIn(server: McpServer | undefined): string[] {
  const signIn = server?.registered ? server.sign_in : null;
  if (signIn?.holder !== SignInHolder.PerAccount || signIn.accounts_signed_in.length === 0) return [];
  return signIn.accounts_missing;
}

/** The row's one-click Sign in for the other accounts; it opens Claude Code's sign-in for each, one after another. */
export function SignInOthersButton({ server, className }: { server: McpServer; className: string }) {
  const others = useSignInOtherAccounts();
  return (
    <button
      type="button"
      className={className}
      disabled={others.isPending}
      title={`Opens a sign-in for ${accountsToSignIn(server).join(', ')}, one after another`}
      onClick={() => others.mutate(server.name)}
    >
      Sign in for the other accounts
    </button>
  );
}

/**
 * Who holds a hosted server's sign-in and what the last Signed-in check found, with Use for every account and Sign in
 * for the other accounts. Nothing for a server with no OAuth sign-in. Through the Console relay the one sign-in in the
 * Claude Code home serves every account: Connect or Sign in makes it, and Sign in for the other accounts does not show.
 */
export function SignInSection({ server }: { server: McpServer }) {
  const share = useShareMcpServer();
  const others = useSignInOtherAccounts();
  const relayed = useConsoleRelay().data?.data.mode === 'relay';
  const signIn = server.sign_in;
  if (!server.registered || signIn === null) return null;
  const error = share.error ?? others.error;
  const look = checkedLook(server.status, server.check);
  return (
    <section aria-label="Sign-in">
      <div className="border-b border-line px-5 py-2.5 text-xs">
        <div className="font-semibold">Sign-in</div>
        <div className="text-neutral-700">
          {signIn.holder === SignInHolder.Console
            ? 'Ops Console signed in once. Every agent account and CLIProxy use this sign-in.'
            : 'Claude Code keeps this sign-in in each Claude Code account.'}
        </div>
        {signIn.holder === SignInHolder.PerAccount && (
          <div className="text-neutral-700">
            Signed in: {signIn.accounts_signed_in.join(', ') || 'none'}
            {signIn.accounts_missing.length > 0 && ` · Not signed in: ${signIn.accounts_missing.join(', ')}`}
          </div>
        )}
        {server.check && (
          <div title={look.tip} className={look.className}>
            {look.glyph} · checked for {checkedFor(server.check)}
          </div>
        )}
        {signIn.refused && <div className="text-neutral-700">{signIn.refused}.</div>}
      </div>
      {signIn.holder === SignInHolder.PerAccount && signIn.can_share && (
        <div className={section}>
          <div className="flex-1">
            <div className="font-semibold">Use for every account</div>
            <div className="text-xs text-neutral-700">
              Signs in once in your browser. Every agent account, one added later and CLIProxy use it, and switching
              account keeps it.
            </div>
          </div>
          <Button variant="primary" disabled={share.isPending} onClick={() => share.mutate(server.name)}>
            Use for every account
          </Button>
        </div>
      )}
      {signIn.holder === SignInHolder.PerAccount && signIn.accounts_missing.length > 0 && !relayed && (
        <div className={section}>
          <div className="flex-1">
            <div className="font-semibold">Sign in for the other accounts</div>
            <div className="text-xs text-neutral-700">
              Opens a sign-in for {signIn.accounts_missing.join(', ')}, one after another.
            </div>
          </div>
          <Button disabled={others.isPending} onClick={() => others.mutate(server.name)}>
            Sign in for the other accounts
          </Button>
        </div>
      )}
      {error && (
        <div role="alert" className="px-5 py-2 text-xs text-accent-700">
          {error.message}
        </div>
      )}
    </section>
  );
}
