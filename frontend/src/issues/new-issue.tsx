import type { Issue } from '@ops-console/shared';
import { type FormEvent, useState } from 'react';
import { Button, Spinner } from '../components/ui/button';
import { Dropdown } from '../components/ui/dropdown';
import { useCreateIssue, useIssueLabels, useIssueTemplates } from '../lib/issue-queries';
import { NameChips } from './issue-parts';

const FIELD =
  'w-full rounded-md border border-divider bg-card px-2.5 py-1.5 text-[13px] text-text outline-none focus:border-accent-400';

const BLANK = '';

/** New issue: a template of the Repo's, or blank, filled in and filed on the Repo's tracker. */
export function NewIssue({
  repoId,
  onCreated,
  onCancel,
}: {
  repoId: string;
  onCreated: (issue: Issue) => void;
  onCancel: () => void;
}) {
  const templates = useIssueTemplates(repoId).data ?? [];
  const offered = useIssueLabels(repoId).data ?? [];
  const create = useCreateIssue(repoId);
  const [template, setTemplate] = useState(BLANK);
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [labels, setLabels] = useState<string[]>([]);
  const [assignees, setAssignees] = useState<string[]>([]);

  const pick = (file: string) => {
    setTemplate(file);
    const chosen = templates.find((one) => one.file === file);
    setTitle(chosen?.title ?? '');
    setBody(chosen?.body ?? '');
    setLabels(chosen?.labels ?? []);
    setAssignees(chosen?.assignees ?? []);
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (title.trim() === '') return;
    create.mutate({ title: title.trim(), body, labels, assignees }, { onSuccess: onCreated });
  };

  return (
    <form onSubmit={submit} aria-label="New issue" className="flex max-w-3xl flex-col gap-4 px-6 py-5">
      <h2 className="m-0 text-xl font-bold">New issue</h2>
      {templates.length > 0 && (
        <Dropdown
          label="Template"
          value={template}
          options={[
            { value: BLANK, label: 'Blank issue', description: 'Start from nothing' },
            ...templates.map((one) => ({ value: one.file, label: one.name, description: one.about ?? one.file })),
          ]}
          onChange={pick}
          className="max-w-sm"
        />
      )}
      <label className="flex flex-col gap-1 text-xs text-neutral-700">
        Title
        <input
          aria-label="Title"
          value={title}
          required
          maxLength={256}
          onChange={(event) => setTitle(event.target.value)}
          className={FIELD}
        />
      </label>
      <label className="flex flex-col gap-1 text-xs text-neutral-700">
        Description
        <textarea
          aria-label="Description"
          value={body}
          rows={12}
          onChange={(event) => setBody(event.target.value)}
          className={`${FIELD} resize-y font-mono text-xs`}
        />
      </label>
      <div className="flex flex-col gap-1 text-xs text-neutral-700">
        Labels
        <NameChips what="label" names={labels} offered={offered} onChange={setLabels} />
      </div>
      <div className="flex flex-col gap-1 text-xs text-neutral-700">
        Assignees
        <NameChips what="assignee" names={assignees} onChange={setAssignees} />
      </div>
      {create.isError && (
        <p role="alert" className="m-0 text-xs text-accent-700">
          Could not file the issue: {create.error.message}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <Button className="px-3 py-1.5 text-xs" onClick={onCancel}>
          Cancel
        </Button>
        <Button
          type="submit"
          variant="primary"
          className="px-3 py-1.5 text-xs"
          disabled={title.trim() === '' || create.isPending}
        >
          {create.isPending && <Spinner />}
          File issue
        </Button>
      </div>
    </form>
  );
}
