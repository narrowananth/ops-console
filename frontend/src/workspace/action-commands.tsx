import { scriptRunCommand } from '@ops-console/shared';
import { useCommand } from '../keybindings/commands';
import { useRunAction, useSessionActions } from '../lib/project-file-queries';

/**
 * Registers `script.<id>.run` for each Action of the open Session's Repo, so a keybinding runs it as a Session process
 * (t3code's project action commands). Draws nothing.
 */
export function ActionCommands({ sessionId, onRan }: { sessionId: string; onRan: () => void }) {
  const actions = useSessionActions(sessionId);
  const run = useRunAction(sessionId);
  return (
    <>
      {(actions.data?.actions ?? []).map((action) => (
        <ActionCommand key={action.id} id={action.id} onRun={() => run.mutate(action.id, { onSuccess: onRan })} />
      ))}
    </>
  );
}

function ActionCommand({ id, onRun }: { id: string; onRun: () => void }) {
  useCommand(scriptRunCommand(id), onRun);
  return null;
}
