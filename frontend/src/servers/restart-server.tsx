import type { Server } from '@ops-console/shared';
import { useState } from 'react';
import { Button } from '../components/ui/button';
import { ConfirmDialog } from '../components/ui/confirm-dialog';
import { RestartIcon } from '../components/ui/icons';
import { useRestartServer } from '../lib/server-queries';
import { isReady } from './server-parts';

/** Restarts the machine, after the operator says so. */
export function RestartServer({ server }: { server: Server }) {
  const restart = useRestartServer(server.id);
  const [asking, setAsking] = useState(false);
  const close = () => {
    restart.reset();
    setAsking(false);
  };
  return (
    <>
      <Button className="px-2.5 py-1 text-xs" disabled={!isReady(server)} onClick={() => setAsking(true)}>
        <RestartIcon />
        Restart
      </Button>
      {asking && (
        <ConfirmDialog
          title={`Restart ${server.name}?`}
          action="Restart"
          pending={restart.isPending}
          error={restart.error?.message}
          onConfirm={() => restart.mutate(undefined, { onSuccess: close })}
          onCancel={close}
        >
          The whole machine goes down and comes up again, usually in a few minutes. Until then nothing on it answers,
          and its open terminals end. What does not start by itself stays down.
        </ConfirmDialog>
      )}
    </>
  );
}
