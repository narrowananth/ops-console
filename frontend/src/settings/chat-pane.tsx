import { FollowUpBehavior } from '@ops-console/shared';
import { useState } from 'react';
import { Section } from '../app/page';
import { Dropdown, type DropdownOption } from '../components/ui/dropdown';
import { Segmented } from '../components/ui/segmented';
import { Toggle } from '../components/ui/toggle';
import { isMacPlatform } from '../keybindings/match';
import { useRenderMathSetting, useWrapCodeSetting } from '../lib/chat-display';
import {
  ResponseStreaming,
  SendShortcut,
  ToolCallVisibility,
  useComposerRichText,
  useOpenAtLastMessageSetting,
  useResizeImagesSetting,
  useResponseStreamingSetting,
  useSendShortcutSetting,
  useSkillsInSlashSetting,
  useToolCallsSetting,
} from '../lib/composer-settings';
import { useFollowUpBehavior } from '../lib/follow-up';
import { useAgentSettings, usePatchSettings } from '../lib/queries';
import { SideChatOpenIn, useSideChatOpenIn } from '../workspace/side-chats';
import { NotifyRow } from './general-pane';

/**
 * Settings › Chat: how the composer sends and what it offers, how a Session's conversation opens and draws, and the
 * Handoff size.
 */
export function ChatPane() {
  return (
    <div>
      <ComposerSection />
      <ConversationSection />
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

const SIDE_CHAT_PLACES: { value: SideChatOpenIn; label: string; title: string }[] = [
  {
    value: SideChatOpenIn.Panel,
    label: 'Right panel',
    title: 'A side chat opens as a tab beside its Session, which stays in view. Cmd or Ctrl click opens the main view.',
  },
  { value: SideChatOpenIn.Main, label: 'Main view', title: 'A side chat opens in place of its Session.' },
];

const MOD = isMacPlatform() ? 'Cmd' : 'Ctrl';

const SEND_SHORTCUTS: DropdownOption<SendShortcut>[] = [
  { value: SendShortcut.Enter, label: 'Enter', description: 'Shift+Enter adds a new line' },
  {
    value: SendShortcut.ModEnterMultiline,
    label: `${MOD}+Enter for multiline`,
    description: `Enter sends one line; once there are two, ${MOD}+Enter sends`,
  },
  { value: SendShortcut.ModEnter, label: `${MOD}+Enter always`, description: 'Enter adds a new line' },
];

const TOOL_CALLS: DropdownOption<ToolCallVisibility>[] = [
  { value: ToolCallVisibility.ShowAll, label: 'Show all', description: 'Every command, edit and search' },
  { value: ToolCallVisibility.HideSuccessful, label: 'Hide successful', description: 'Failed and running steps stay' },
  { value: ToolCallVisibility.HideAll, label: 'Hide all', description: "The agent's words only" },
  { value: ToolCallVisibility.Zen, label: 'Zen', description: "Only each turn's final answer" },
];

const STREAMING: DropdownOption<ResponseStreaming>[] = [
  { value: ResponseStreaming.Live, label: 'Live', description: 'Each word as it arrives' },
  {
    value: ResponseStreaming.Paragraph,
    label: 'By paragraph',
    description: 'Each paragraph or code block once complete',
  },
  { value: ResponseStreaming.Turn, label: 'When the turn ends', description: 'The reply appears at once' },
];

/** How the composer sends, while the agent works too, and what it attaches and offers. This browser keeps each. */
function ComposerSection() {
  const [sendShortcut, setSendShortcut] = useSendShortcutSetting();
  const [resize, setResize] = useResizeImagesSetting();
  const [richText, setRichText] = useComposerRichText();
  const [skillsInSlash, setSkillsInSlash] = useSkillsInSlashSetting();
  const [followUp, setFollowUp] = useFollowUpBehavior();
  const [sideChatsIn, setSideChatsIn] = useSideChatOpenIn();
  return (
    <div id="chat" className="mb-8 scroll-mt-6">
      <Section
        title="Composer"
        sub="How the composer sends, while the agent works too, and what it attaches and offers."
      >
        <div className="divide-y divide-line">
          <NotifyRow
            setting="send-shortcut"
            title="Send shortcut"
            text="When Enter sends a message and when it adds a line."
          >
            <Dropdown
              label="Send shortcut"
              className="min-w-48"
              value={sendShortcut}
              options={SEND_SHORTCUTS}
              onChange={setSendShortcut}
            />
          </NotifyRow>
          <NotifyRow
            setting="rich-text"
            title="Rich text composer"
            text="Style Markdown as you type. Shift+Enter continues a list, Tab nests it, a ``` fence gets a language picker, and mod+B, mod+I and mod+E wrap the selection."
          >
            <Toggle label="Rich text composer" checked={richText} onChange={setRichText} />
          </NotifyRow>
          <NotifyRow
            setting="resize-images"
            title="Resize image attachments"
            text="Scale attached PNG, JPEG and WebP images to at most 2000 pixels on the longest edge. Off keeps them as they are; some models refuse very large images."
          >
            <Toggle label="Resize image attachments" checked={resize} onChange={setResize} />
          </NotifyRow>
          <NotifyRow
            setting="skills-in-slash"
            title="Skills in the / menu"
            text="The / menu lists skills after the commands, as $ does."
          >
            <Toggle label="Skills in the / menu" checked={skillsInSlash} onChange={setSkillsInSlash} />
          </NotifyRow>
          <NotifyRow
            setting="follow-up"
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
          <NotifyRow
            setting="side-chats"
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
        </div>
      </Section>
    </div>
  );
}

/** How a Session's conversation opens and how the agent's replies draw. This browser keeps each choice. */
function ConversationSection() {
  const [openAtLast, setOpenAtLast] = useOpenAtLastMessageSetting();
  const [toolCalls, setToolCalls] = useToolCallsSetting();
  const [streaming, setStreaming] = useResponseStreamingSetting();
  const [renderMath, setRenderMath] = useRenderMathSetting();
  const [wrapCode, setWrapCode] = useWrapCodeSetting();
  return (
    <Section title="Conversation" sub="How a Session's conversation opens and how the agent's replies draw.">
      <div className="divide-y divide-line">
        <NotifyRow
          setting="open-at-last-message"
          title="Open Sessions at your last message"
          text="A Session opens with your last message at the top and the reply under it, instead of at the end."
        >
          <Toggle label="Open Sessions at your last message" checked={openAtLast} onChange={setOpenAtLast} />
        </NotifyRow>
        <NotifyRow
          setting="tool-calls"
          title="Tool calls in chat"
          text="Hide the commands, edits and searches the agent runs. Hide successful keeps failures; Zen shows only each turn's final answer. Approvals, questions and errors always show."
        >
          <Dropdown
            label="Tool calls in chat"
            className="min-w-40"
            value={toolCalls}
            options={TOOL_CALLS}
            onChange={setToolCalls}
          />
        </NotifyRow>
        <NotifyRow
          setting="response-streaming"
          title="Response streaming"
          text="How the agent's reply appears while it writes."
        >
          <Dropdown
            label="Response streaming"
            className="min-w-40"
            value={streaming}
            options={STREAMING}
            onChange={setStreaming}
          />
        </NotifyRow>
        <NotifyRow
          setting="render-math"
          title="Render math"
          text="Typeset LaTeX in the agent's replies: $…$, $$…$$, \(…\), \[…\] and math fences, outside code. Copying a formula keeps its TeX. Your own messages stay as typed."
        >
          <Toggle label="Render math" checked={renderMath} onChange={setRenderMath} />
        </NotifyRow>
        <NotifyRow
          setting="wrap-code"
          title="Wrap code"
          text="Code blocks in the agent's replies wrap long lines. Each block's Wrap button switches it for that block."
        >
          <Toggle label="Wrap code" checked={wrapCode} onChange={setWrapCode} />
        </NotifyRow>
      </div>
    </Section>
  );
}

const HANDOFF_MIN = 1_024;
const HANDOFF_MAX = 64_000;
const HANDOFF_DEFAULT = 16_000;
const FIELD =
  'w-24 rounded-md border border-divider bg-card px-2 py-1 text-xs text-text outline-none focus:border-accent-400 disabled:opacity-50';

/**
 * Handoff size: how much of the earlier conversation a Session carries when it moves to another agent program
 * (docs/specs/composer-and-conversation.md). The daemon keeps it.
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
          setting="handoff-size"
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
