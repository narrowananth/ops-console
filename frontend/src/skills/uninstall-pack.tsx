import { ConfirmDialog } from '../components/ui/confirm-dialog';
import { useUninstallPack } from '../lib/queries';

/** Asks before a pack goes. The Trigger skills Discover lists with the pack stay: they belong to no pack. */
export function UninstallPackDialog(props: {
  packId: string;
  name: string;
  skillCount: number;
  /** The Trigger skills listed with the pack. */
  triggerSkillCount: number;
  onDone: () => void;
}) {
  const uninstall = useUninstallPack();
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
      {`All ${props.skillCount} skills leave the / menu. `}
      {props.triggerSkillCount > 0 && `Its ${props.triggerSkillCount} Trigger skills stay.`}
    </ConfirmDialog>
  );
}
