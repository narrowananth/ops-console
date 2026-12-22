import { FollowUpBehavior } from '@ops-console/shared';
import { useState } from 'react';
import { Section } from '../app/page';
import { Dropdown, type DropdownOption } from '../components/ui/dropdown';
import { Segmented } from '../components/ui/segmented';
import { Toggle } from '../components/ui/toggle';
import { useRenderMathSetting, useWrapCodeSetting } from '../lib/chat-display';
import { SendShortcut, useComposerRichText, useResizeImages, useSendShortcut } from '../lib/composer-settings';
import { useFollowUpBehavior } from '../lib/follow-up';
import { useAgentSettings, usePatchSettings } from '../lib/queries';
import { SideChatOpenIn, useSideChatOpenIn } from '../workspace/side-chats';
import { NotifyRow } from './general-pane';

/** Settings › Chat: how the composer sends while the agent works, where side chats open, and the Handoff size. */
export function ChatPane() {
  return (
    <div>
      <ChatSection />
      <HandoffSection />
    </div>
  );
}

const FOLLOW_UPS: { value: FollowUpBehavior; label: string; title: string }[] = [
  {
    value: FollowUpBehavior.Steer,
    label: 'Steer',
    title: 'Enter puts the message into the turn the agent is running; it reads it at its next step.',
  },
  {
    value: FollowUpBehavior.Queue,
    label: 'Queue',
    title: 'Enter queues the message; it goes out when the turn ends.',
  },
];

const SEND_SHORTCUTS: DropdownOption<SendShortcut>[] = [
  { value: SendShortcut.Enter, label: 'Enter', description: 'Enter sends. Shift+Enter adds a line.' },
  {
    value: SendShortcut.ModEnterMultiline,
    label: 'mod+Enter once multiline',
    description: 'Enter sends a one-line message. Once it has a line break, Enter adds a line and mod+Enter sends.',
  },
  { value: SendShortcut.ModEnter, label: 'mod+Enter', description: 'Enter always adds a line. mod+Enter sends.' },
];

const SIDE_CHAT_PLACES: { value: SideChatOpenIn; label: string; title: string }[] = [
  {
    value: SideChatOpenIn.Panel,
    label: 'Right panel',
    title: 'A side chat opens as a tab beside its Session, which stays in view. Cmd or Ctrl click opens the main view.',
  },
  { value: SideChatOpenIn.Main, label: 'Main view', title: 'A side chat opens in place of its Session.' },
];

/**
 * What Enter does in the composer while the agent works, and where side chats open. This browser keeps both choices.
 */
function ChatSection() {
  const [followUp, setFollowUp] = useFollowUpBehavior();
  const [sideChatsIn, setSideChatsIn] = useSideChatOpenIn();
  const [renderMath, setRenderMath] = useRenderMathSetting();
  const [wrapCode, setWrapCode] = useWrapCodeSetting();
  const [sendShortcut, setSendShortcut] = useSendShortcut();
  const [richText, setRichText] = useComposerRichText();
  const [resizeImages, setResizeImages] = useResizeImages();
  return (
    <div id="chat" className="mb-8 scroll-mt-6">
      <Section title="Chat" sub="How the composer sends while the agent works, and how its replies draw.">
        <NotifyRow
          title="Follow-up behaviour"
          text="Steer puts a message into the running turn. Queue holds it for when the turn ends. mod+Enter does the other one."
        >
          <Segmented
            label="Follow-up behaviour"
            hideLabel
            value={followUp}
            onChange={setFollowUp}
            options={FOLLOW_UPS}
          />
        </NotifyRow>
        <NotifyRow title="Send shortcut" text="Which key sends a message. The composer's hints follow this choice.">
          <Dropdown
            label="Send shortcut"
            value={sendShortcut}
            options={SEND_SHORTCUTS}
            onChange={setSendShortcut}
            listClassName="w-80"
          />
        </NotifyRow>
        <NotifyRow
          title="Rich text composer"
          text="Style Markdown as you type. Shift+Enter continues a list, Tab nests it, a ``` fence gets a language picker, and mod+B, mod+I and mod+E wrap the selection."
        >
          <Toggle label="Rich text composer" checked={richText} onChange={setRichText} />
        </NotifyRow>
        <NotifyRow
          title="Resize image attachments"
          text="Scale an attached image down to 2000 pixels on its long edge before it uploads. Smaller images go as they are."
        >
          <Toggle label="Resize image attachments" checked={resizeImages} onChange={setResizeImages} />
        </NotifyRow>
        <NotifyRow
          title="Open side chats in"
          text="Side chats ask a side question with the Session's context while it keeps working."
        >
          <Segmented
            label="Open side chats in"
            hideLabel
            value={sideChatsIn}
            onChange={setSideChatsIn}
            options={SIDE_CHAT_PLACES}
          />
        </NotifyRow>
        <NotifyRow
          title="Render math"
          text="Typeset LaTeX in the agent's replies: $…$, $$…$$, \(…\), \[…\] and math fences, outside code. Copying a formula keeps its TeX. Your own messages stay as typed."
        >
          <Toggle label="Render math" checked={renderMath} onChange={setRenderMath} />
        </NotifyRow>
        <NotifyRow
          title="Wrap code"
          text="Code blocks in the agent's replies wrap long lines. Each block's Wrap button switches it for that block."
        >
          <Toggle label="Wrap code" checked={wrapCode} onChange={setWrapCode} />
        </NotifyRow>
      </Section>
    </div>
  );
}

const HANDOFF_MIN = 1_024;
const HANDOFF_MAX = 64_000;
const HANDOFF_DEFAULT = 16_000;
const FIELD =
  'w-24 rounded-md border border-divider bg-card px-2 py-1 text-xs text-text outline-none focus:border-accent-400 disabled:opacity-50';

/**
 * Handoff size: how much of the earlier conversation a Session carries when it moves to another agent program
 * (docs/specs/handoff-token-budget.md). The daemon keeps it.
 */
function HandoffSection() {
  const settings = useAgentSettings();
  const patch = usePatchSettings();
  const saved = settings.data?.data.handoff_tokens ?? HANDOFF_DEFAULT;
  const [typed, setTyped] = useState<string | null>(null);
  const shown = typed ?? String(saved);
  const parsed = Number(shown);
  const valid = Number.isInteger(parsed) && parsed >= HANDOFF_MIN && parsed <= HANDOFF_MAX;
  return (
    <div id="handoff" className="mb-8 scroll-mt-6">
      <Section title="Handoff" sub="What a Session carries when it moves to another agent program.">
        <NotifyRow
          title="Handoff size"
          text="How much of the earlier conversation a Session carries when it moves to another agent. The agent can read the rest with read_session."
        >
          <div className="flex items-center gap-2">
            <input
              type="number"
              aria-label="Handoff size"
              min={HANDOFF_MIN}
              max={HANDOFF_MAX}
              step={1_024}
              disabled={settings.isLoading}
              value={shown}
              onChange={(event) => setTyped(event.target.value)}
              onBlur={() => {
                if (!valid) return;
                if (parsed !== saved) patch.mutate({ handoff_tokens: parsed });
                setTyped(null);
              }}
              className={FIELD}
            />
            <span className="text-xs text-neutral-700">tokens</span>
          </div>
        </NotifyRow>
        {!valid && (
          <p role="alert" className="mx-5 mt-0 mb-3 text-xs text-accent-700">
            Pick a whole number from {HANDOFF_MIN.toLocaleString()} to {HANDOFF_MAX.toLocaleString()}.
          </p>
        )}
        {settings.isError && (
          <p role="alert" className="mx-5 mt-0 mb-3 text-xs text-accent-700">
            Could not read the setting: {settings.error.message}
          </p>
        )}
        {patch.error && (
          <p role="alert" className="mx-5 mt-0 mb-3 text-xs text-accent-700">
            Not saved: {patch.error.message}
          </p>
        )}
      </Section>
    </div>
  );
}
