import { ConfirmDialog } from '../components/ui/confirm-dialog';
import { pastedSecret } from './pasted-secrets';

/**
 * What a click on a pasted secret's chip opens: which kind of secret it is, its length, never its value (ADR 0004).
 * Remove takes it out of the message. Paste as is puts the value back as plain text, for a secret the agent should read;
 * it is offered only while this page still holds the value.
 */
export function PastedSecretDialog({
  sessionId,
  placeholder,
  onRemove,
  onPasteAsIs,
  onClose,
}: {
  sessionId: string;
  placeholder: string;
  onRemove: () => void;
  onPasteAsIs: (value: string) => void;
  onClose: () => void;
}) {
  const known = pastedSecret(sessionId, placeholder);
  return (
    <ConfirmDialog
      title={known ? `Pasted ${known.kind.toLowerCase()}` : 'Pasted secret'}
      action="Remove from message"
      dismiss="Keep masked"
      alternative={known ? { action: 'Paste as is', onConfirm: () => onPasteAsIs(known.value) } : undefined}
      onConfirm={onRemove}
      onCancel={onClose}
    >
      <p className="m-0">
        {known ? `${known.value.length} characters, masked. ` : ''}
        The console keeps it for this Session. The agent reads the placeholder{' '}
        <code className="font-mono text-xs">{placeholder}</code>, and the console puts the value back only in a call it
        runs itself.
      </p>
      {known && (
        <p className="m-0 mt-2">Paste as is puts the value in the message as plain text, so the agent reads it.</p>
      )}
    </ConfirmDialog>
  );
}
