import {
  FEEDBACK_TEXT_MAX,
  FeedbackKind,
  FeedbackMode,
  type FeedbackReport,
  FeedbackSource,
} from '@ops-console/shared';
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { z } from 'zod';
import { Section } from '../app/page';
import { Button, Spinner } from '../components/ui/button';
import { ConfirmDialog } from '../components/ui/confirm-dialog';
import { Dropdown } from '../components/ui/dropdown';
import { Empty } from '../components/ui/empty';
import {
  useDeleteFeedback,
  useFeedbackReports,
  useFeedbackSetting,
  useFileFeedback,
  useSaveFeedbackSetting,
  useStartTriage,
} from '../lib/feedback-queries';
import { useStored } from '../lib/remember';
import { sessionPath } from '../workspace/links';

const SMALL = 'px-3 py-1.25 text-xs';
const FIELD =
  'w-full rounded-md border border-divider bg-card px-2.5 py-1.5 text-xs font-normal outline-none focus:border-accent-400';

const MODES: { value: FeedbackMode; label: string; description: string }[] = [
  { value: FeedbackMode.Off, label: 'Off', description: 'The agent has no send_feedback tool' },
  {
    value: FeedbackMode.OnRequest,
    label: 'When asked',
    description: 'Only when you ask for a report in the Session',
  },
  {
    value: FeedbackMode.On,
    label: 'On',
    description: "Whenever the agent hits a problem with the console's own tools or pages",
  },
];

const KINDS: { value: FeedbackKind; label: string }[] = [
  { value: FeedbackKind.Bug, label: 'Bug' },
  { value: FeedbackKind.Confusing, label: 'Confusing' },
  { value: FeedbackKind.Missing, label: 'Missing' },
  { value: FeedbackKind.Other, label: 'Other' },
];

const KIND_LABEL = Object.fromEntries(KINDS.map((kind) => [kind.value, kind.label])) as Record<FeedbackKind, string>;

const SOURCE_LABEL: Record<FeedbackSource, string> = {
  [FeedbackSource.Agent]: 'agent',
  [FeedbackSource.Cli]: 'ops-console feedback',
  [FeedbackSource.Console]: 'you',
};

const reportSchema = z.object({
  kind: z.enum(FeedbackKind),
  subject: z.string(),
  expected: z.string(),
  actual: z.string(),
  workaround: z.string(),
});
type Report = z.infer<typeof reportSchema>;
const BLANK: Report = { kind: FeedbackKind.Bug, subject: '', expected: '', actual: '', workaround: '' };

/** The report being written, kept until it is filed or cancelled; null while the form is closed. */
const useReportDraft = () =>
  useStored<Report | null>('settings.feedback-report', reportSchema.nullable(), null, 'typing');

/**
 * Settings › Diagnostics › Feedback: when the agent may file a report, a form to write one, the reports kept on this
 * machine and a Triage Session. Nothing is sent; each report opens a GitHub issue the operator files or not.
 */
export function FeedbackSection() {
  const setting = useFeedbackSetting();
  const save = useSaveFeedbackSetting();
  const reports = useFeedbackReports();
  const [draft, setDraft] = useReportDraft();
  return (
    <Section
      title="Feedback"
      sub="Reports about the console itself, kept on this machine. Nothing is sent: each one opens a GitHub issue filled in for you to file."
      aside={
        <div className="flex items-end gap-2">
          <TriageButton />
          <Button className={SMALL} disabled={draft !== null} onClick={() => setDraft(BLANK)}>
            Write a report
          </Button>
        </div>
      }
    >
      <div className="divide-y divide-line">
        <div className="flex flex-wrap items-center gap-4 px-5 py-3">
          <div className="min-w-0 flex-1">
            <div className="font-semibold">Agent reports</div>
            <div className="text-xs text-neutral-700">
              When a Session's agent may file a report with <code>send_feedback</code>. It says what failed and which
              tools it called, never what they read or wrote.
            </div>
          </div>
          {setting.isError ? (
            <span className="text-xs text-accent-700">{setting.error.message}</span>
          ) : (
            <Dropdown
              label="Agent reports"
              className="min-w-40"
              value={setting.data?.mode ?? FeedbackMode.OnRequest}
              options={MODES}
              disabled={!setting.data || save.isPending}
              onChange={(mode) => save.mutate({ mode })}
            />
          )}
        </div>
        {save.isError && <p className="m-0 px-5 py-2 text-xs text-accent-700">{save.error.message}</p>}
        {draft && <ReportForm draft={draft} onChange={setDraft} />}
        {reports.isPending ? (
          <Empty>Loading reports…</Empty>
        ) : reports.isError ? (
          <Empty>Could not read reports: {reports.error.message}</Empty>
        ) : reports.data.length === 0 ? (
          <Empty>No reports yet.</Empty>
        ) : (
          <ul aria-label="Feedback reports" className="m-0 list-none divide-y divide-line p-0">
            {reports.data.map((report) => (
              <ReportRow key={report.id} report={report} />
            ))}
          </ul>
        )}
      </div>
    </Section>
  );
}

/** Starts a Triage Session: an agent with the playbook and this install's facts, asking what went wrong. */
function TriageButton() {
  const triage = useStartTriage();
  const navigate = useNavigate();
  return (
    <span className="flex items-center gap-2">
      {triage.isError && <span className="text-xs text-accent-700">{triage.error.message}</span>}
      <Button
        className={SMALL}
        disabled={triage.isPending}
        title="An agent looks into an Ops Console problem with this install's facts and drafts an issue"
        onClick={() => triage.mutate({}, { onSuccess: (started) => navigate(sessionPath(started.session_id)) })}
      >
        {triage.isPending && <Spinner />}
        Triage an issue
      </Button>
    </span>
  );
}

function ReportForm({ draft, onChange }: { draft: Report; onChange: (next: Report | null) => void }) {
  const file = useFileFeedback();
  const { kind, subject, expected, actual, workaround } = draft;
  const change = (next: Partial<Report>) => onChange({ ...draft, ...next });
  const ready = subject.trim() !== '' && actual.trim() !== '';
  return (
    <form
      aria-label="New report"
      className="grid gap-3 px-5 py-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (!ready) return;
        file.mutate(draft, { onSuccess: () => onChange(null) });
      }}
    >
      <div className="flex flex-wrap items-end gap-3">
        <Dropdown
          label="Kind"
          className="min-w-32"
          value={kind}
          options={KINDS}
          onChange={(next) => change({ kind: next })}
        />
        <label className="flex min-w-60 flex-1 flex-col gap-1.5 text-xs font-semibold">
          About
          <input
            className={FIELD}
            value={subject}
            maxLength={100}
            placeholder="A page, a tool or an ops-console command"
            onChange={(event) => change({ subject: event.target.value })}
          />
        </label>
      </div>
      <TextBox label="What happened" value={actual} onChange={(next) => change({ actual: next })} />
      <TextBox label="What you expected" value={expected} onChange={(next) => change({ expected: next })} />
      <TextBox label="What you did instead" value={workaround} onChange={(next) => change({ workaround: next })} />
      <div className="flex items-center justify-end gap-2">
        {file.isError && <span className="text-xs text-accent-700">{file.error.message}</span>}
        <Button type="button" variant="plain" className={SMALL} onClick={() => onChange(null)}>
          Cancel
        </Button>
        <Button type="submit" variant="primary" className={SMALL} disabled={!ready || file.isPending}>
          Keep report
        </Button>
      </div>
    </form>
  );
}

function TextBox({ label, value, onChange }: { label: string; value: string; onChange: (value: string) => void }) {
  return (
    <label className="flex flex-col gap-1.5 text-xs font-semibold">
      {label}
      <textarea
        className={FIELD}
        rows={2}
        value={value}
        maxLength={FEEDBACK_TEXT_MAX}
        onChange={(event) => onChange(event.target.value)}
      />
    </label>
  );
}

function ReportRow({ report }: { report: FeedbackReport }) {
  const remove = useDeleteFeedback();
  const [confirming, setConfirming] = useState(false);
  const title = `${KIND_LABEL[report.kind]}: ${report.subject}`;
  return (
    <li aria-label={title} className="flex flex-wrap items-start gap-4 px-5 py-3">
      <div className="min-w-0 flex-1">
        <div className="font-semibold">{title}</div>
        <div className="text-xs text-neutral-700">
          From {SOURCE_LABEL[report.source]}, {new Date(report.created_at).toLocaleString()}
          {report.trace.length > 0 &&
            `, ${report.trace.length} tool call${report.trace.length === 1 ? '' : 's'} in its trace`}
        </div>
        <p className="m-0 mt-1 text-xs whitespace-pre-wrap">{report.actual}</p>
      </div>
      <div className="flex items-center gap-2">
        <a
          className={`${SMALL} rounded-md border border-divider bg-card font-heading font-semibold shadow-sm hover:bg-neutral-200`}
          href={report.issue_url}
          target="_blank"
          rel="noreferrer"
        >
          Open GitHub issue
        </a>
        <Button variant="plain" className={SMALL} onClick={() => setConfirming(true)}>
          Delete
        </Button>
      </div>
      {confirming && (
        <ConfirmDialog
          title={`Delete “${title}”?`}
          action="Delete"
          pending={remove.isPending}
          error={remove.error?.message}
          onConfirm={() => remove.mutate(report.id, { onSuccess: () => setConfirming(false) })}
          onCancel={() => setConfirming(false)}
        >
          The report is removed from this machine. An issue you already filed stays on GitHub.
        </ConfirmDialog>
      )}
    </li>
  );
}
