import { type CreatedClientToken, MCP_DEFERRED_QUERY, type McpClient, McpClientKind } from '@ops-console/shared';
import { useId, useState } from 'react';
import { Section } from '../app/page';
import { Button, Spinner } from '../components/ui/button';
import { Empty } from '../components/ui/empty';
import { ManagedNote } from '../components/ui/managed-note';
import { copyLabel, useCopy } from '../lib/clipboard';
import { useCreateClientToken, useMcpClients, useRevokeMcpClient } from '../lib/mcp-client-queries';
import { usePolicy } from '../lib/queries';
import { remoteOrigin } from '../lib/session';

const SMALL = 'px-3 py-1.25 text-xs';
const INPUT =
  'rounded-md border border-divider bg-card px-2.5 py-1.5 font-mono text-xs text-text outline-none focus:border-accent-400';

const when = (iso: string) => new Date(iso).toLocaleString();

function CopyButton({ text, label = 'Copy' }: { text: string; label?: string }) {
  const [state, copy] = useCopy();
  return (
    <Button className={SMALL} onClick={() => copy(text)}>
      {copyLabel(state, label)}
    </Button>
  );
}

/**
 * Settings › MCP clients (docs/specs/mcp-policy.md): the MCP URL an outside agent calls, Client tokens for one that
 * cannot sign in by OAuth, and every signed-in client with Revoke. A Paired device reads the list and changes nothing.
 */
export function McpClientsPane() {
  const query = useMcpClients();
  const organization = usePolicy().data?.organization ?? null;
  if (query.isPending) return <Empty>Loading MCP clients…</Empty>;
  if (query.isError) return <Empty>Could not read the MCP clients: {query.error.message}</Empty>;
  const { data: clients, meta } = query.data;
  const readOnly = remoteOrigin();
  return (
    <div>
      <Section
        title="MCP endpoint"
        sub="Agents outside the console, such as Claude Desktop or Cursor, reach its Sessions here. They sign in with your Allow on this machine, or with a Client token."
      >
        {!meta.allowed ? (
          <div data-mcp-denied className="flex flex-wrap items-center gap-3 px-5 py-4 text-[13px]">
            {organization && <ManagedNote organization={organization} reason={meta.message ?? undefined} />}
            <span className="text-xs text-neutral-700">{meta.message}</span>
          </div>
        ) : (
          <div className="flex flex-col gap-2 px-5 py-4">
            <div className="flex items-center gap-3">
              <code data-mcp-url className="min-w-0 flex-1 truncate text-xs">
                {meta.url}
              </code>
              <CopyButton text={meta.url} />
            </div>
            <p className="m-0 text-xs text-neutral-700">
              Add <code>?{MCP_DEFERRED_QUERY}</code> to list only <code>tool_search</code>; the client finds the other
              tools through it. <code>ops-console mcp url</code> prints this address.
            </p>
          </div>
        )}
      </Section>
      {meta.allowed && !readOnly && <NewTokenSection />}
      <Section title="Connected clients" sub="Revoke ends a client's sign-in or Client token at once.">
        {clients.length === 0 ? (
          <Empty>No MCP client has signed in.</Empty>
        ) : (
          <ul className="m-0 list-none divide-y divide-line p-0">
            {clients.map((client) => (
              <ClientRow key={client.id} client={client} readOnly={readOnly || !meta.allowed} />
            ))}
          </ul>
        )}
      </Section>
    </div>
  );
}

/** New Client token: a name, then the token once with Copy and the MCP URL. */
function NewTokenSection() {
  const make = useCreateClientToken();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [made, setMade] = useState<CreatedClientToken | null>(null);
  const nameId = useId();
  const reset = () => {
    setOpen(false);
    setName('');
    setMade(null);
    make.reset();
  };
  return (
    <Section
      title="Client tokens"
      sub="For a client that cannot sign in by OAuth. A token does not expire; it is shown once."
      aside={
        !open && (
          <Button className={SMALL} onClick={() => setOpen(true)}>
            New Client token
          </Button>
        )
      }
    >
      {open && made === null && (
        <form
          className="flex flex-col gap-3 px-5 py-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (name.trim() === '') return;
            make.mutate(name.trim(), { onSuccess: setMade });
          }}
        >
          <label htmlFor={nameId} className="flex flex-col gap-1 text-xs font-semibold">
            Name
            <input
              id={nameId}
              value={name}
              maxLength={100}
              placeholder="CI script"
              onChange={(event) => setName(event.target.value)}
              className={`${INPUT} w-60 font-body`}
            />
          </label>
          {make.error && (
            <p role="alert" className="m-0 text-xs text-accent-700">
              {make.error.message}
            </p>
          )}
          <div className="flex gap-2">
            <Button type="submit" variant="primary" className={SMALL} disabled={make.isPending || name.trim() === ''}>
              {make.isPending && <Spinner />}
              Make token
            </Button>
            <Button className={SMALL} onClick={reset}>
              Cancel
            </Button>
          </div>
        </form>
      )}
      {made !== null && (
        <div data-client-token className="flex flex-col gap-3 px-5 py-4 text-[13px]">
          <p className="m-0 text-xs text-neutral-700">
            Copy the token now: the console keeps only its hash and cannot show it again. Send it as{' '}
            <code>Authorization: Bearer</code> to the MCP URL.
          </p>
          <div className="flex items-center gap-3">
            <code className="min-w-0 flex-1 truncate text-xs">{made.token}</code>
            <CopyButton text={made.token} label="Copy token" />
          </div>
          <div>
            <Button className={SMALL} onClick={reset}>
              Done
            </Button>
          </div>
        </div>
      )}
    </Section>
  );
}

function ClientRow({ client, readOnly }: { client: McpClient; readOnly: boolean }) {
  const revoke = useRevokeMcpClient();
  const how =
    client.kind === McpClientKind.Token ? 'Client token' : `signed in · sends back to ${client.redirect_host}`;
  return (
    <li className="flex flex-wrap items-center gap-4 px-5 py-3">
      <div className="min-w-0 flex-1">
        <div className="font-semibold">{client.name}</div>
        <div className="text-xs text-neutral-700">
          {how} · made {when(client.created_at)} ·{' '}
          {client.last_used_at === null ? 'never used' : `last used ${when(client.last_used_at)}`}
        </div>
        {revoke.error && (
          <p role="alert" className="m-0 text-xs text-accent-700">
            {revoke.error.message}
          </p>
        )}
      </div>
      {!readOnly && (
        <Button
          className={SMALL}
          aria-label={`Revoke ${client.name}`}
          disabled={revoke.isPending}
          onClick={() => revoke.mutate(client.id)}
        >
          Revoke
        </Button>
      )}
    </li>
  );
}
