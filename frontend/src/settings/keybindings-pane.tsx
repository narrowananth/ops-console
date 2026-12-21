import {
  DEFAULT_KEYBINDINGS,
  KEYBINDING_COMMANDS,
  type KeybindingCommand,
  type KeybindingRule,
  mergeActions,
  parseKeybindingShortcut,
  parseKeybindingWhenExpression,
  sameKeybindingRule,
  scriptRunCommand,
  unknownWhenVariables,
} from '@ops-console/shared';
import { type KeyboardEvent, useState } from 'react';
import { Section } from '../app/page';
import { Button } from '../components/ui/button';
import { Empty } from '../components/ui/empty';
import { commandLabel, conflictLabels, formatShortcut, shortcutFromEvent } from '../keybindings/match';
import { useKeybindings, useRemoveKeybinding, useRepos, useSaveKeybinding } from '../lib/queries';
import { ascending } from '../lib/sort';

type Row = {
  id: string;
  command: KeybindingCommand;
  /** The rule in force, or null for a command with no shortcut at all. */
  rule: KeybindingRule | null;
  source: 'Default' | 'Custom';
  unassigned: boolean;
  /** The default this row stands in for, which Reset puts back. */
  fallback: KeybindingRule | null;
};

const MAC = /mac|iphone|ipad/i.test(navigator.platform);

/** One row per rule in force, then a row for each command with none, so search finds it and it can be given one. */
export function keybindingRows(
  rules: readonly KeybindingRule[],
  /** `script.<id>.run` of every Repo's Actions, so each can be given a shortcut. */
  actionCommands: readonly KeybindingCommand[] = [],
): Row[] {
  const rows: Row[] = rules.map((rule, index) => {
    const defaults = DEFAULT_KEYBINDINGS.filter((one) => one.command === rule.command);
    const isDefault = defaults.some((one) => sameKeybindingRule(one, rule));
    const unassigned = rule.when === 'false';
    const fallback =
      defaults.find((one) => one.key === rule.key) ??
      defaults.find((one) => !rules.some((other) => sameKeybindingRule(one, other))) ??
      null;
    return {
      id: `${index}:${rule.command}:${rule.key}:${rule.when ?? ''}`,
      command: rule.command,
      rule,
      source: isDefault ? 'Default' : 'Custom',
      unassigned,
      fallback,
    };
  });
  const bound = new Set(rules.map((rule) => rule.command));
  for (const command of [...KEYBINDING_COMMANDS, ...new Set(actionCommands)]) {
    if (!bound.has(command))
      rows.push({ id: `none:${command}`, command, rule: null, source: 'Default', unassigned: true, fallback: null });
  }
  return ascending(rows, (row) => `${commandLabel(row.command)} ${row.rule?.key ?? ''}`);
}

function shortcutText(key: string): string {
  const shortcut = parseKeybindingShortcut(key);
  return shortcut ? formatShortcut(shortcut, MAC) : key;
}

export function matchesSearch(row: Row, query: string): boolean {
  const words = query.trim().toLowerCase();
  if (words === '') return true;
  const text = [
    row.command,
    commandLabel(row.command),
    row.rule?.key ?? '',
    row.rule && !row.unassigned ? shortcutText(row.rule.key) : 'unassigned',
    row.rule?.when ?? (row.unassigned ? '' : 'always'),
    row.source,
  ]
    .join(' ')
    .toLowerCase();
  return text.includes(words);
}

/** Settings › Keybindings: every command, its shortcut and when it applies, saved to `keybindings.json`. */
export function KeybindingsPane() {
  const keybindings = useKeybindings();
  const repos = useRepos();
  const [query, setQuery] = useState('');
  if (keybindings.isPending) return <Empty>Reading the keybindings…</Empty>;
  if (keybindings.isError) return <Empty>Could not read the keybindings: {keybindings.error.message}</Empty>;
  const { rules, issues, path } = keybindings.data.data;
  const actionCommands = (repos.data?.data ?? []).flatMap((repo) =>
    mergeActions(repo.actions, repo.project_file.scripts).map((action) => scriptRunCommand(action.id)),
  );
  const rows = keybindingRows(rules, actionCommands).filter((row) => matchesSearch(row, query));
  return (
    <div>
      <Section
        title="Keybindings"
        sub={
          <>
            {MAC ? 'mod is Cmd.' : 'mod is Ctrl.'} The last rule that matches wins. Edits to{' '}
            <code className="font-mono">{path}</code> apply when saved.
          </>
        }
        aside={
          <input
            type="search"
            aria-label="Search keybindings"
            placeholder="Search keybindings"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            className="w-64 rounded-md border border-line bg-card px-3 py-1.5 text-sm"
          />
        }
      >
        {issues.length > 0 && (
          <ul
            role="alert"
            className="m-0 list-none border-b border-line bg-accent-100 px-4 py-2 text-xs text-accent-900"
          >
            {issues.map((issue) => (
              <li key={`${issue.kind}:${issue.index ?? ''}`}>
                {issue.index === undefined
                  ? `keybindings.json is ignored: ${issue.message}`
                  : `Entry ${issue.index + 1} of keybindings.json is ignored: ${issue.message}`}
              </li>
            ))}
          </ul>
        )}
        {rows.length === 0 ? (
          <Empty>No keybindings match your search.</Empty>
        ) : (
          <ul aria-label="Keybindings" className="m-0 list-none divide-y divide-line p-0">
            {rows.map((row) => (
              <KeybindingRow key={row.id} row={row} rules={rules} />
            ))}
          </ul>
        )}
      </Section>
    </div>
  );
}

function KeybindingRow({ row, rules }: { row: Row; rules: readonly KeybindingRule[] }) {
  const save = useSaveKeybinding();
  const remove = useRemoveKeybinding();
  const shown = {
    key: row.unassigned ? '' : (row.rule?.key ?? ''),
    when: row.unassigned ? '' : (row.rule?.when ?? ''),
  };
  const [draft, setDraft] = useState(shown);
  const [recording, setRecording] = useState(false);
  const dirty = draft.key !== shown.key || draft.when !== shown.when;
  const whenTree = draft.when.trim() === '' ? undefined : parseKeybindingWhenExpression(draft.when);
  const unknown = whenTree ? unknownWhenVariables(whenTree) : [];
  const conflicts =
    draft.key === '' ? [] : conflictLabels(rules, { key: draft.key, when: draft.when, self: row.rule }, MAC);
  const busy = save.isPending || remove.isPending;
  const label = commandLabel(row.command);

  const capture = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (!recording) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.key === 'Escape' && !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey) {
      setRecording(false);
      return;
    }
    const key = shortcutFromEvent(event, MAC);
    if (key === null) return;
    setDraft((now) => ({ ...now, key }));
    setRecording(false);
  };
  const submit = () => {
    const when = draft.when.trim();
    save.mutate({
      command: row.command,
      key: draft.key,
      ...(when ? { when } : {}),
      ...(row.rule ? { replace: row.rule } : {}),
    });
  };

  return (
    <li aria-label={label} className="px-4 py-3">
      <div className="flex flex-wrap items-center gap-3">
        <div className="min-w-48 flex-1">
          <div className="text-sm font-semibold">{label}</div>
          <div className="font-mono text-[11px] text-neutral-700">{row.command}</div>
        </div>
        <button
          type="button"
          aria-label={`Shortcut for ${label}`}
          onClick={() => setRecording(true)}
          onBlur={() => setRecording(false)}
          onKeyDown={capture}
          className={`min-w-36 rounded-md border px-3 py-1.5 text-left font-mono text-sm ${
            recording ? 'border-accent bg-accent/10' : 'border-line bg-card'
          }`}
        >
          {recording ? 'Press shortcut' : draft.key ? shortcutText(draft.key) : 'Unassigned'}
        </button>
        <input
          aria-label={`When for ${label}`}
          placeholder="Always"
          value={draft.when}
          onChange={(event) => setDraft((now) => ({ ...now, when: event.target.value }))}
          className="w-80 rounded-md border border-line bg-card px-3 py-1.5 font-mono text-xs"
        />
        <span className="w-14 text-xs text-neutral-700">{row.source}</span>
        <span className="flex gap-1">
          {dirty && (
            <>
              <Button
                variant="primary"
                className="px-3 py-1 text-xs"
                disabled={busy || draft.key === '' || (draft.when.trim() !== '' && !whenTree)}
                onClick={submit}
              >
                Save
              </Button>
              <Button variant="plain" className="px-3 py-1 text-xs" onClick={() => setDraft(shown)}>
                Cancel
              </Button>
            </>
          )}
          {!dirty && row.source === 'Custom' && row.fallback && (
            <Button
              variant="plain"
              className="px-3 py-1 text-xs"
              disabled={busy}
              onClick={() => {
                const fallback = row.fallback;
                if (fallback && row.rule) save.mutate({ ...fallback, replace: row.rule });
              }}
            >
              Reset to default
            </Button>
          )}
          {!dirty && row.source === 'Default' && row.rule && !row.unassigned && (
            <Button
              variant="plain"
              className="px-3 py-1 text-xs"
              disabled={busy}
              onClick={() => row.rule && save.mutate({ ...row.rule, when: 'false', replace: row.rule })}
            >
              Unassign
            </Button>
          )}
          {!dirty && row.source === 'Custom' && !row.fallback && row.rule && (
            <Button
              variant="plain"
              className="px-3 py-1 text-xs"
              disabled={busy}
              onClick={() => row.rule && remove.mutate(row.rule)}
            >
              Remove
            </Button>
          )}
        </span>
      </div>
      {draft.when.trim() !== '' && !whenTree && (
        <p className="mt-1.5 mb-0 text-xs text-accent-700">Cannot read this condition.</p>
      )}
      {unknown.length > 0 && (
        <p className="mt-1.5 mb-0 text-xs text-accent-700">
          {unknown.length === 1 ? `Unknown condition: ${unknown[0]}` : `Unknown conditions: ${unknown.join(', ')}`}. It
          never holds.
        </p>
      )}
      {conflicts.length > 0 && (
        <p className="mt-1.5 mb-0 text-xs text-accent-700">
          Conflicts with {conflicts.slice(0, 3).join(', ')}
          {conflicts.length > 3 ? ', and more' : ''}.
        </p>
      )}
      {(save.isError || remove.isError) && (
        <p role="alert" className="mt-1.5 mb-0 text-xs text-accent-700">
          {(save.error ?? remove.error)?.message}
        </p>
      )}
    </li>
  );
}
