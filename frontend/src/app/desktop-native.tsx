import { SNAPSHOT_TEXT_NAME, type SnapShotEvent, type TextMenuAction, type TextMenuFacts } from '@ops-console/shared';
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ConfirmDialog } from '../components/ui/confirm-dialog';
import { type ContextMenuEntry, openContextMenu } from '../components/ui/context-menu';
import { useT } from '../i18n/use-t';
import { desktopBridge } from '../lib/desktop';
import { attachToDraft } from '../workspace/attachments';
import { consolePx } from './ui-store';

/** The Session this window shows: the Sessions page's open one, or a Session window's own. */
export function openSessionId(location: Pick<Location, 'pathname' | 'search'> = window.location): string | null {
  if (location.pathname === '/sessions') return new URLSearchParams(location.search).get('session');
  const own = /^\/session-window\/([^/]+)/.exec(location.pathname)?.[1];
  return own ? decodeURIComponent(own) : null;
}

/** The text-field menu's rows for a right click's facts: suggestions and Add to Dictionary, then the edits. */
export function textMenuEntries(facts: TextMenuFacts, run: (action: TextMenuAction) => void): ContextMenuEntry[] {
  if (!facts.editable) {
    return [
      ...(facts.link ? [{ label: 'Copy Link', onSelect: () => run({ action: 'copyLink', url: facts.link }) }] : []),
      ...(facts.selection ? [{ label: 'Copy', onSelect: () => run({ action: 'copy' }) }] : []),
    ];
  }
  const spelling: ContextMenuEntry[] = facts.misspelled
    ? [
        ...(facts.suggestions.length === 0
          ? [{ label: 'No suggestions', onSelect: () => undefined, disabled: true }]
          : facts.suggestions.map((word) => ({ label: word, onSelect: () => run({ action: 'replace', word }) }))),
        { label: 'Add to Dictionary', onSelect: () => run({ action: 'learn', word: facts.misspelled }) },
        { separator: true },
      ]
    : [];
  return [
    ...spelling,
    { label: 'Cut', onSelect: () => run({ action: 'cut' }), disabled: !facts.canCut },
    { label: 'Copy', onSelect: () => run({ action: 'copy' }), disabled: !facts.canCopy },
    { label: 'Paste', onSelect: () => run({ action: 'paste' }), disabled: !facts.canPaste },
    { separator: true },
    { label: 'Select All', onSelect: () => run({ action: 'selectAll' }), disabled: !facts.canSelectAll },
  ];
}

/** A SnapShot's capture as the files that go into the Draft: the image, and the window text beside it. */
export function snapShotFiles(event: Extract<SnapShotEvent, { kind: 'captured' }>): File[] {
  const bytes = Uint8Array.from(atob(event.image), (char) => char.charCodeAt(0));
  return [
    new File([bytes], 'snapshot.png', { type: 'image/png' }),
    ...(event.text ? [new File([event.text], SNAPSHOT_TEXT_NAME, { type: 'text/plain' })] : []),
  ];
}

type Notice =
  | { kind: 'permission'; screen: boolean; accessibility: boolean }
  | { kind: 'no-session' }
  | { kind: 'failed'; message: string };

/**
 * What the Desktop app hands a console page beyond its bridge's calls: the text-field menu of a right click, each
 * SnapShot with the dialog it may need, and the page's language for the app's menus and spelling. Nothing in a browser.
 */
export function DesktopNative() {
  const [bridge] = useState(desktopBridge);
  const t = useT();
  const navigate = useNavigate();
  const [notice, setNotice] = useState<Notice | null>(null);

  useEffect(() => bridge?.setLanguage?.(t.locale), [bridge, t.locale]);

  useEffect(() => {
    const run = bridge?.textMenuAction;
    if (!bridge?.onTextMenu || !run) return;
    return bridge.onTextMenu((facts) =>
      openContextMenu(
        { x: consolePx(facts.x), y: consolePx(facts.y) },
        facts.editable ? 'Text field' : 'Selection',
        textMenuEntries(facts, run),
      ),
    );
  }, [bridge]);

  useEffect(() => {
    if (!bridge?.snapshot) return;
    return bridge.snapshot.onEvent((event) => {
      if (event.kind === 'permission') setNotice(event);
      else if (event.kind === 'failed') setNotice(event);
      else {
        const sessionId = openSessionId();
        if (sessionId === null) setNotice({ kind: 'no-session' });
        else attachToDraft(sessionId, snapShotFiles(event));
      }
    });
  }, [bridge]);

  const snapshot = bridge?.snapshot;
  if (notice === null || !snapshot) return null;
  const close = () => setNotice(null);
  if (notice.kind === 'no-session') {
    return (
      <ConfirmDialog
        title="Open a Session for the SnapShot"
        action="Open Sessions"
        dismiss="Close"
        onConfirm={() => {
          close();
          navigate('/sessions');
        }}
        onCancel={close}
      >
        A SnapShot goes into the open Session’s Draft. Open a Session, then take it again.
      </ConfirmDialog>
    );
  }
  if (notice.kind === 'failed') {
    return (
      <ConfirmDialog
        title="The SnapShot did not run"
        action="Try again"
        dismiss="Close"
        onConfirm={() => {
          close();
          void snapshot.take(true);
        }}
        onCancel={close}
      >
        {notice.message}
      </ConfirmDialog>
    );
  }
  const pane = notice.screen ? 'accessibility' : 'screen';
  return (
    <ConfirmDialog
      title="SnapShot needs a permission"
      action="Open System Settings"
      alternative={
        notice.screen
          ? {
              action: 'Take without text',
              onConfirm: () => {
                close();
                void snapshot.take(false);
              },
            }
          : undefined
      }
      onConfirm={() => {
        close();
        void snapshot.openSettings(pane);
      }}
      onCancel={close}
    >
      {notice.screen
        ? 'To read the text of the window you capture, allow Ops Console in System Settings › Privacy & Security › Accessibility. Take without text captures the image alone.'
        : 'To capture the screen, allow Ops Console in System Settings › Privacy & Security › Screen & System Audio Recording, then take the SnapShot again.'}
    </ConfirmDialog>
  );
}
