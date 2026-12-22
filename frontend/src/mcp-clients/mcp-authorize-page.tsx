import { ErrorCode } from '@ops-console/shared';
import { useState } from 'react';
import { Button, Spinner } from '../components/ui/button';
import { ApiError } from '../lib/api';
import { useAnswerMcpApproval, useMcpApprovalRequest } from '../lib/mcp-client-queries';
import { machineName, remoteOrigin } from '../lib/session';

/** The approval page's address: the console's OAuth server sends the browser here with the request's id. */
export const MCP_AUTHORIZE_PATH = '/mcp-authorize/:id';

function Card({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex flex-1 items-center justify-center p-4">
      <div
        data-mcp-authorize
        className="flex w-full max-w-110 flex-col gap-4 rounded-lg border border-line bg-card px-6 py-5 text-[13px] shadow-sm"
      >
        {children}
      </div>
    </div>
  );
}

/**
 * The approval page (docs/specs/mcp-policy.md): an MCP client asks to reach the console's Sessions, and the operator
 * allows or denies it. Only a browser on the console's machine may answer; a Paired device is told to approve there.
 */
export function McpAuthorizePage({ id }: { id: string }) {
  if (remoteOrigin()) {
    return (
      <Card>
        <h1 className="m-0 text-[17px]">Approve on {machineName()}</h1>
        <p className="m-0 text-neutral-700">
          An MCP client signs in to the console only from its own machine. Open this sign-in in a browser on{' '}
          {machineName()}, or start the sign-in from the client there.
        </p>
      </Card>
    );
  }
  return <Approval id={id} />;
}

function Approval({ id }: { id: string }) {
  const request = useMcpApprovalRequest(id);
  const answer = useAnswerMcpApproval(id);
  const [sent, setSent] = useState<'approve' | 'deny' | null>(null);
  const reply = (choice: 'approve' | 'deny') =>
    answer.mutate(choice, {
      onSuccess: (url) => {
        setSent(choice);
        window.location.assign(url);
      },
    });
  if (request.isPending) {
    return (
      <Card>
        <p className="m-0">Loading the sign-in…</p>
      </Card>
    );
  }
  if (request.isError) {
    const gone = request.error instanceof ApiError && request.error.code === ErrorCode.NotFound;
    return (
      <Card>
        <h1 className="m-0 text-[17px]">{gone ? 'This sign-in timed out' : 'Could not read this sign-in'}</h1>
        <p role="alert" className="m-0 text-neutral-700">
          {gone
            ? 'It waited 10 minutes, or was answered already. Sign in again from the client.'
            : request.error.message}
        </p>
      </Card>
    );
  }
  const { client_name: name, redirect_uri: redirect } = request.data;
  if (sent !== null) {
    return (
      <Card>
        <p className="m-0">
          {sent === 'approve' ? `Allowed ${name}.` : `Denied ${name}.`} Going back to the client… You can close this
          tab.
        </p>
      </Card>
    );
  }
  return (
    <Card>
      <h1 className="m-0 text-[17px]">Allow {name} to use Ops Console?</h1>
      <p className="m-0 text-neutral-700">
        It can list and read your Sessions, start Sessions and send them messages as you, under each Session's Access
        mode. Revoke it any time in Settings › MCP clients.
      </p>
      <div className="flex flex-col gap-1">
        <span className="text-xs font-semibold">Sends the browser back to</span>
        <code data-redirect className="break-all text-xs">
          {redirect}
        </code>
      </div>
      {answer.error && (
        <p role="alert" className="m-0 text-xs text-accent-700">
          {answer.error.message}
        </p>
      )}
      <div className="flex gap-2">
        <Button
          variant="primary"
          className="px-3 py-1.25 text-xs"
          disabled={answer.isPending}
          onClick={() => reply('approve')}
        >
          {answer.isPending && answer.variables === 'approve' && <Spinner />}
          Allow
        </Button>
        <Button className="px-3 py-1.25 text-xs" disabled={answer.isPending} onClick={() => reply('deny')}>
          Deny
        </Button>
      </div>
    </Card>
  );
}
