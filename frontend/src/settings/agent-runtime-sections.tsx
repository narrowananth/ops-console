import {
  AGENT_RUNTIME_DEFAULTS,
  type AgentRuntimeSetting,
  ApprovalKind,
  AUTO_COMPACT_MAX,
  AUTO_COMPACT_MIN,
  IdleCompaction,
} from '@ops-console/shared';
import { useState } from 'react';
import { Section } from '../app/page';
import { Button } from '../components/ui/button';
import { Empty } from '../components/ui/empty';
import { Toggle } from '../components/ui/toggle';
import { useAgentSettings, useApprovalGrants, usePatchSettings, useRemoveApprovalGrant } from '../lib/queries';
import { SettingRow, type SettingRowProps } from './setting-row';

const Row = (props: SettingRowProps) => <SettingRow wrap {...props} />;

/** The `agent_runtime` setting and a way to change one field of it; the rest stay. */
function useRuntimeSetting(): {
  setting: AgentRuntimeSetting;
  save: (change: Partial<AgentRuntimeSetting>) => void;
  error: string | null;
} {
  const settings = useAgentSettings();
  const patch = usePatchSettings();
  const setting = settings.data?.data.agent_runtime ?? AGENT_RUNTIME_DEFAULTS;
  return {
    setting,
    save: (change) => patch.mutate({ agent_runtime: { ...setting, ...change } }),
    error: patch.isError ? patch.error.message : null,
  };
}

/** Settings › Sessions › Usage limits: Auto-resume for a run a usage limit stopped. */
export function UsageLimitsSection() {
  const { setting, save, error } = useRuntimeSetting();
  return (
    <Section
      setting="agent_runtime"
      title="Usage limits"
      sub="What happens to a Session whose run every account's usage limit stopped."
    >
      <div className="divide-y divide-line">
        {error && (
          <p role="alert" className="m-0 px-5 pt-3 text-xs text-accent-700">
            Not saved: {error}
          </p>
        )}
        <Row
          setting="auto-resume"
          title="Auto-resume"
          text="The run starts again a minute after the limit resets. You can cancel it on each run in the Running tray."
        >
          <Toggle
            label="Auto-resume"
            checked={setting.auto_resume_limited}
            onChange={(on) => save({ auto_resume_limited: on })}
          />
        </Row>
      </div>
    </Section>
  );
}

/** Settings › Sessions › Compaction: idle and background compaction, and Claude Code's auto-compact window. */
export function CompactionSection() {
  const { setting, save, error } = useRuntimeSetting();
  const [typed, setTyped] = useState(setting.auto_compact_window === null ? '' : String(setting.auto_compact_window));
  const parsed = typed.trim() === '' ? null : Number(typed.replace(/[,_\s]/g, ''));
  const valid =
    parsed === null || (Number.isInteger(parsed) && parsed >= AUTO_COMPACT_MIN && parsed <= AUTO_COMPACT_MAX);
  return (
    <Section
      setting="agent_runtime"
      title="Compaction"
      sub="When Claude Code shortens a long conversation. /compact in the composer always does it at once."
    >
      <div className="divide-y divide-line">
        {error && (
          <p role="alert" className="m-0 px-5 pt-3 text-xs text-accent-700">
            Not saved: {error}
          </p>
        )}
        <Row
          setting="idle-compaction"
          title="Compact idle Sessions"
          text="An idle Claude Code conversation over 200,000 tokens is compacted 2 minutes before its prompt cache expires, so the next message does not pay to cache it all again."
        >
          <Toggle
            label="Compact idle Sessions"
            checked={setting.idle_compaction === IdleCompaction.BeforeCacheExpires}
            onChange={(on) => save({ idle_compaction: on ? IdleCompaction.BeforeCacheExpires : IdleCompaction.Off })}
          />
        </Row>
        <Row
          setting="background-compaction"
          title="Background compaction"
          text="Once a conversation reaches 65% of the point where it compacts, a compacted copy is prepared beside it, so the run that would compact starts on the copy without waiting."
        >
          <Toggle
            label="Background compaction"
            checked={setting.background_compaction}
            onChange={(on) => save({ background_compaction: on })}
          />
        </Row>
        <Row
          setting="auto-compact-window"
          title="Auto-compact after"
          text={
            valid
              ? 'Tokens from 100,000 to 1,000,000. Empty keeps Claude Code’s own window for each model.'
              : 'Give a whole number from 100,000 to 1,000,000, or leave it empty.'
          }
        >
          <form
            className="flex items-center gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              if (valid) save({ auto_compact_window: parsed });
            }}
          >
            <input
              aria-label="Auto-compact after"
              inputMode="numeric"
              placeholder="Claude Code's own"
              value={typed}
              onChange={(event) => setTyped(event.target.value)}
              className="w-36 rounded-md border border-divider bg-card px-2 py-1 text-xs text-text outline-none focus:border-accent-400"
            />
            <Button type="submit" className="px-2.5 py-1 text-xs" disabled={!valid}>
              Save
            </Button>
          </form>
        </Row>
      </div>
    </Section>
  );
}

const KIND_LABEL: Record<ApprovalKind, string> = {
  [ApprovalKind.Command]: 'Command',
  [ApprovalKind.Edit]: 'File edits',
  [ApprovalKind.ProdWrite]: 'PROD write',
  [ApprovalKind.Crucial]: 'Crucial',
};

/** Settings › Sessions › Remembered approvals: each Allow for this Session and Always allow, with Remove. */
export function ApprovalGrantsSection() {
  const grants = useApprovalGrants();
  const remove = useRemoveApprovalGrant();
  return (
    <Section
      title="Remembered approvals"
      sub="What Always allow and Allow for this Session stopped asking about. Remove one to be asked again."
    >
      {grants.isPending ? (
        <Empty>Reading the remembered approvals…</Empty>
      ) : grants.isError ? (
        <Empty>Could not read the remembered approvals: {grants.error.message}</Empty>
      ) : grants.data.length === 0 ? (
        <Empty>Nothing is remembered. Every approval asks.</Empty>
      ) : (
        <ul className="m-0 list-none divide-y divide-line p-0">
          {grants.data.map((grant) => (
            <li key={grant.id} className="flex items-center gap-3 px-5 py-3 text-[13px]">
              <span className="flex-none rounded-full bg-neutral-200 px-2 text-xs text-neutral-800">
                {KIND_LABEL[grant.kind]}
              </span>
              <span className="min-w-0 flex-1 truncate font-mono text-xs" title={grant.match}>
                {grant.match === '*' ? 'Every file edit' : grant.match}
              </span>
              <span className="flex-none text-xs text-neutral-700">
                {grant.session_id === null ? 'Every Session' : (grant.session_title ?? 'One Session')}
              </span>
              <Button
                variant="plain"
                className="px-2 py-1 text-xs"
                disabled={remove.isPending}
                onClick={() => remove.mutate(grant.id)}
              >
                Remove
              </Button>
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

/** Settings › Text generation › Prompt suggestions (t3code's `promptSuggestionsEnabled`). */
export function PromptSuggestionsRow() {
  const { setting, save } = useRuntimeSetting();
  return (
    <Row
      setting="prompt-suggestions"
      title="Prompt suggestions"
      text="After a turn ends, the text generator for titles predicts your next message and the empty composer offers it. Tab or a click puts it in the box; Escape dismisses it. Needs a text generator; Default suggests nothing."
    >
      <Toggle
        label="Prompt suggestions"
        checked={setting.prompt_suggestions}
        onChange={(on) => save({ prompt_suggestions: on })}
      />
    </Row>
  );
}
