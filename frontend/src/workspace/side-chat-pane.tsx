import type { Message, Repo, Session } from '@ops-console/shared';
import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { MessageView } from '../agents/transcript';
import { ConfirmDialog } from '../components/ui/confirm-dialog';
import { Empty } from '../components/ui/empty';
import { CloseIcon, MaximizeIcon, TrashIcon } from '../components/ui/icons';
import { useDeleteSession, useMessages } from '../lib/queries';
import { ScrollToEnd, useFollowLatest } from './conversation';
import { sessionPath } from './links';
import { SessionComposer } from './session-composer';
import { addSideChatToSession } from './side-chats';

const NO_MESSAGES: Message[] = [];
const NONE = () => undefined;

const ICON_BUTTON =
  'flex size-7 flex-none cursor-pointer items-center justify-center rounded-md border-0 bg-transparent text-neutral-700 hover:bg-neutral-200 hover:text-text disabled:cursor-not-allowed disabled:opacity-50';

/**
 * A side chat as the right panel's tab beside its Session (t3code `SideThreadPane`): its title, Context from, Add to
 * chat, Delete, Open in main view and Close, then its conversation and its own composer. Closing an unused side chat
 * deletes it.
 */
export function SideChatPane({
  parent,
  chat,
  repos,
  onClose,
}: {
  parent: Session;
  chat: Session;
  repos: Repo[];
  onClose: () => void;
}) {
  const messages = useMessages(chat.id);
  const remove = useDeleteSession();
  const navigate = useNavigate();
  const latest = useFollowLatest();
  const [confirming, setConfirming] = useState(false);
  const [added, setAdded] = useState(false);
  const used = parent.side_chats.find((one) => one.id === chat.id)?.used ?? (messages.data?.length ?? 0) > 0;
  const close = () => {
    // An unused side chat goes when its tab closes (t3code).
    if (!used) remove.mutate({ id: chat.id });
    onClose();
  };
  return (
    <section aria-label={`Side chat ${chat.title}`} className="flex min-h-0 w-full flex-col bg-bg">
      <header className="flex h-10 flex-none items-center gap-1 border-b border-line pr-1 pl-3">
        <div className="min-w-0 flex-1">
          <h3 className="m-0 truncate text-xs font-semibold" title={chat.title}>
            {chat.title}
          </h3>
          <Link
            to={sessionPath(parent.id)}
            title="The Session this side chat took its context from"
            className="block truncate text-[11px] text-neutral-700 no-underline hover:text-text"
          >
            Context from {parent.title}
          </Link>
        </div>
        <button
          type="button"
          aria-disabled={!used || undefined}
          title={used ? "Adds this side chat to the Session's next message." : 'Available after the first message.'}
          onClick={() => {
            if (!used) return;
            addSideChatToSession(parent.id, chat);
            setAdded(true);
          }}
          className="flex-none cursor-pointer rounded-md border border-line bg-card px-2 py-1 text-xs text-text hover:bg-neutral-200 aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
        >
          {added ? 'Added' : 'Add to chat'}
        </button>
        <button
          type="button"
          aria-label="Open in main view"
          title="Open this side chat in the main view"
          onClick={() => navigate(sessionPath(chat.id))}
          className={ICON_BUTTON}
        >
          <MaximizeIcon />
        </button>
        <button
          type="button"
          aria-label="Delete side chat"
          title="Delete this side chat and its conversation"
          disabled={chat.state === 'working'}
          onClick={() => setConfirming(true)}
          className={ICON_BUTTON}
        >
          <TrashIcon />
        </button>
        <button type="button" aria-label="Close side chat" title="Close" onClick={close} className={ICON_BUTTON}>
          <CloseIcon />
        </button>
      </header>
      {confirming && (
        <ConfirmDialog
          title={`Delete side chat "${chat.title}"?`}
          action="Delete"
          pending={remove.isPending}
          error={remove.isError ? remove.error.message : null}
          onConfirm={() =>
            remove.mutate(
              { id: chat.id },
              {
                onSuccess: () => {
                  setConfirming(false);
                  onClose();
                },
              },
            )
          }
          onCancel={() => setConfirming(false)}
        >
          This permanently clears its conversation history.
        </ConfirmDialog>
      )}
      <div className="relative flex min-h-0 flex-1 flex-col">
        <div ref={latest.setScroller} onScroll={latest.onScroll} className="min-h-0 flex-1 overflow-y-auto">
          <div ref={latest.setContent}>
            {messages.isPending ? (
              <Empty>Reading the side chat…</Empty>
            ) : messages.isError ? (
              <Empty>Could not read the side chat: {messages.error.message}</Empty>
            ) : messages.data.length === 0 ? (
              <Empty>Ask a side question. {parent.title} keeps working and its history stays as it is.</Empty>
            ) : (
              <ul className="m-0 list-none px-0 py-2">
                {messages.data.map((message) => (
                  <MessageView
                    key={message.id}
                    message={message}
                    sessionId={chat.id}
                    files={[]}
                    editable={false}
                    deferred={false}
                    onEdit={NONE}
                    onDelete={NONE}
                  />
                ))}
              </ul>
            )}
          </div>
        </div>
        <ScrollToEnd show={!latest.atEnd} onClick={latest.scrollToEnd} />
      </div>
      <SessionComposer
        session={chat}
        repos={repos}
        messages={messages.data ?? NO_MESSAGES}
        commands={[]}
        reverted={null}
        takesPicks={false}
        secondary
        onSent={NONE}
        onRevertedClose={NONE}
      />
    </section>
  );
}
