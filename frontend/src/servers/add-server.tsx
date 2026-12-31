import type { Server } from '@ops-console/shared';
import { useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Button } from '../components/ui/button';
import { ConfirmDialog } from '../components/ui/confirm-dialog';
import { useCreateServer, useTrustServer } from '../lib/server-queries';
import { serverPath } from '../workspace/links';
import { FingerprintNote } from './fingerprint';
import { EMPTY_DRAFT, readDraft, ServerFields } from './server-form';

/** Add server: the form, then the fingerprint to trust, then the Server's page. */
export function AddServer() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="primary" onClick={() => setOpen(true)}>
        Add server
      </Button>
      {open && <AddServerDialog onClose={() => setOpen(false)} />}
    </>
  );
}

function AddServerDialog({ onClose }: { onClose: () => void }) {
  const navigate = useNavigate();
  const create = useCreateServer();
  const trust = useTrustServer();
  const [draft, setDraft] = useState(EMPTY_DRAFT);
  const [problem, setProblem] = useState<string | null>(null);
  const [added, setAdded] = useState<Server | null>(null);
  const name = useRef<HTMLInputElement>(null);
  const show = (server: Server) => {
    onClose();
    navigate(serverPath(server.id));
  };

  if (added?.seen_fingerprint) {
    const fingerprint = added.seen_fingerprint;
    return (
      <ConfirmDialog
        key="trust"
        title={`Trust ${added.name}?`}
        action="Trust"
        dismiss="Not now"
        pending={trust.isPending}
        error={trust.error?.message}
        onConfirm={() => trust.mutate({ id: added.id, fingerprint }, { onSuccess: show })}
        onCancel={() => show(added)}
      >
        <FingerprintNote server={added} />
      </ConfirmDialog>
    );
  }

  const add = () => {
    if (create.isPending) return;
    const read = readDraft(draft);
    if ('problem' in read) return setProblem(read.problem);
    setProblem(null);
    create.mutate(read.body, {
      // One that does not answer is stored too: its page says why, and its settings are there to correct.
      onSuccess: (server) => (server.seen_fingerprint === null ? show(server) : setAdded(server)),
    });
  };
  return (
    <ConfirmDialog
      key="form"
      title="Add a server"
      action="Add"
      pending={create.isPending}
      disabled={draft.name.trim() === '' || draft.address.trim() === ''}
      error={problem ?? create.error?.message}
      initialFocus={name}
      onConfirm={add}
      onCancel={onClose}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          add();
        }}
      >
        <ServerFields draft={draft} onChange={setDraft} nameRef={name} />
        {/* Enter in a field adds the Server; the button to press is the dialog's own. */}
        <button type="submit" hidden />
      </form>
    </ConfirmDialog>
  );
}
