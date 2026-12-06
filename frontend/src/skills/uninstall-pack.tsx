import { BUILTIN_ID_PREFIX, type Trigger, type TriggerView } from '@ops-console/shared';
import { ConfirmDialog } from '../components/ui/confirm-dialog';
import { useUninstallPack } from '../lib/queries';
import { triggerWords } from '../triggers/labels';

/** The Triggers that hold any skill of the pack as a Helper skill, in page order. */
export function packHolders(views: TriggerView[], packId: string): Trigger[] {
  const prefix = `${BUILTIN_ID_PREFIX}${packId}/`;
  return views
    .filter((view) => view.helpers.some((helper) => helper.id.startsWith(prefix)))
    .map((view) => view.trigger);
}

/**
 * Asks before a pack goes: it names the Triggers that lose Helper skills. Jobs already running keep their copy, and the
 * Trigger skills Discover shows under the pack stay: they belong to no pack.
 */
export function UninstallPackDialog(props: {
  packId: string;
  name: string;
  skillCount: number;
  holders: Trigger[];
  /** The Trigger skills shown under the pack. */
  triggerSkillCount: number;
  onDone: () => void;
}) {
  const uninstall = useUninstallPack();
  const { holders } = props;
  const close = () => {
    uninstall.reset();
    props.onDone();
  };
  return (
    <ConfirmDialog
      title={`Uninstall ${props.name}?`}
      action="Uninstall"
      pending={uninstall.isPending}
      error={uninstall.error?.message}
      onConfirm={() => uninstall.mutate(props.packId, { onSuccess: props.onDone })}
      onCancel={close}
    >
      {`All ${props.skillCount} skills leave the / menu and the Helper skill picker. `}
      {holders.length > 0 &&
        `${triggerWords(holders)} ${holders.length === 1 ? 'holds' : 'hold'} skills of it as Helper skills and will lose them. Jobs already running keep their copy. `}
      {props.triggerSkillCount > 0 && 'Its Trigger skills stay: they belong to no pack.'}
    </ConfirmDialog>
  );
}
