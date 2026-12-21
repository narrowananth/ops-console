import type { AgentRun, RunDetail, RunFacts, RunPurpose } from '@ops-console/shared';
import { accountNameOf } from '@ops-console/shared';
import { type ReactNode, useState } from 'react';
import { Link } from 'react-router-dom';
import { AccountName } from '../components/ui/agent-badge';
import { modelFullName } from '../lib/model-names';
import { useAgentAccounts, useRunDetail, useRunQueue } from '../lib/queries';
import { alertPath, pullRequestPath, sessionPath } from '../workspace/links';
import { previewOf } from '../workspace/queued-message';
import { RemoveQueued } from '../workspace/remove-queued';
import { Split, SubagentTable } from './run-breakdown';
import { Pill, PillLink } from './run-controls';
import { SlowBox } from './run-diagnostics';
import { FailureBox } from './run-ended';
import {
  ACCESS_NAME,
  clock,
  costText,
  EFFORT_NAME,
  KIND_NAME,
  modelName,
  PURPOSE_NAME,
  tokens,
  usageText,
  usageTip,
} from './run-look';
import { useRunClock } from './run-model';
import { Stepper } from './run-phases';
import { Steps } from './run-steps';
import { Timeline } from './run-timeline';

function QueueBox({ run }: { run: AgentRun }) {
  const queue = useRunQueue(run.session.id);
  const queued = run.session.queued_messages;
  if (queued.length === 0) return null;
  return (
    <section className="mb-4 flex flex-col gap-1.5 rounded-xl border border-info/30 bg-info/[0.07] px-3 py-2 text-xs">
      {queued.map((message, index) => (
        <div key={message.id} className="flex items-center gap-2.5">
          <span className="flex-none rounded-full bg-info/14 px-2 py-px font-mono text-[11px] text-info">
            {run.running ? `${index + 1} of ${queued.length} queued` : 'on hold'}
          </span>
          <span className="min-w-0 flex-1 truncate" title={previewOf(message.text)}>
            “{previewOf(message.text)}”
          </span>
          <Pill className="py-0.5" disabled={queue.sendNow.isPending} onClick={() => queue.sendNow.mutate(message.id)}>
            Send now
          </Pill>
          <RemoveQueued
            sessionId={run.session.id}
            messageId={message.id}
            button={(remove, removing) => (
              <Pill className="py-0.5" disabled={queue.sendNow.isPending || removing} onClick={remove}>
                Remove
              </Pill>
            )}
          />
        </div>
      ))}
    </section>
  );
}

/** The analytics of one run: where it is, why it is slow or ended, where its time went, every call. */
export function RunAnalytics({
  run,
  detail,
  compact = false,
}: {
  run: AgentRun;
  detail: RunDetail;
  /** In the tray's narrow popover. */
  compact?: boolean;
}) {
  const live = detail.run;
  const clockOfRun = useRunClock(live, detail.steps);
  const [agent, setAgent] = useState<string | null>(null);
  const [reveal, setReveal] = useState<{ id: string; n: number } | null>(null);
  const jump = (id: string) => {
    setAgent(null);
    setReveal((now) => ({ id, n: (now?.n ?? 0) + 1 }));
  };
  return (
    <>
      {detail.stages.length > 0 && <Stepper stages={detail.stages} />}
      <SlowBox detail={detail} run={run} />
      {detail.failure && <FailureBox failure={detail.failure} run={run} />}
      {clockOfRun && (
        <>
          <Split run={live} clock={clockOfRun} />
          <SubagentTable
            run={live}
            clock={clockOfRun}
            filter={agent}
            onFilter={setAgent}
            errors={detail.facts.subagent_errors}
          />
          <Timeline run={live} clock={clockOfRun} steps={detail.steps} onJump={jump} compact={compact} />
        </>
      )}
      <Steps run={live} clock={clockOfRun} steps={detail.steps} agent={agent} onAgent={setAgent} reveal={reveal} />
      {detail.steps.length === 0 && (
        <p className="m-0 text-xs text-neutral-700">
          The console kept no steps for this run: it started before steps were kept.
        </p>
      )}
    </>
  );
}

/** The model mix as one line: each model's share of the run's cost, or of its tokens when nothing was priced. */
function mixOf(models: RunFacts['models']): { text: string; tip: string } | null {
  if (models.length === 0) return null;
  const byCost = models.reduce((sum, one) => sum + one.cost_usd, 0) > 0;
  const total = models.reduce((sum, one) => sum + (byCost ? one.cost_usd : one.tokens), 0);
  const share = (one: RunFacts['models'][number]) => Math.round(((byCost ? one.cost_usd : one.tokens) / total) * 100);
  return {
    text: models.map((one) => `${modelName(one.model)} ${share(one)}%`).join(' · '),
    tip: models
      .map((one) => `${modelFullName(one.model)}: ${tokens(one.tokens)} tok · ${costText(one.cost_usd, one.model)}`)
      .join('\n'),
  };
}

/** Everything about one run that does not fit its card: where it runs, why, where the time went, every call. */
export function RunDetailPanel({ run, repoName }: { run: AgentRun; repoName: (id: string | null) => string }) {
  const detail = useRunDetail(run.session.id);
  const list = useAgentAccounts().data;
  const accounts = list?.data ?? [];
  const { session } = run;
  const facts = detail.data?.facts;
  const usage = usageText(run);
  // The account the run ran on, when the console recorded it; else the account the Session uses now.
  const ranOn = facts?.account_id ?? null;
  const account = accounts.find((one) => one.id === session.account_id);
  const mix = facts ? mixOf(facts.models) : null;
  const ranOnAccount = accounts.find((one) => one.id === ranOn);
  const info: [string, ReactNode, string?][] = [
    ['Kind', KIND_NAME[session.kind]],
    ['Access', ACCESS_NAME[session.access_mode]],
    ...(ranOn !== null
      ? ([
          [
            'Ran on',
            ranOnAccount ? (
              <AccountName key="ran-on" account={ranOnAccount} compact />
            ) : (
              accountNameOf(ranOn, accounts, list?.meta.removed ?? []).name
            ),
            ranOn !== session.account_id && account
              ? `The Session uses ${account.email ?? account.label} now.`
              : undefined,
          ],
        ] as [string, ReactNode, string?][])
      : account
        ? ([
            ['Account', <AccountName key="account" account={account} compact />, 'The account the Session uses now.'],
          ] as [string, ReactNode, string][])
        : []),
    ['Started', run.started_at ? clock(run.started_at) : '—'],
    ['Model', modelName(session.model)],
    ['Effort', EFFORT_NAME[session.effort]],
    ...(mix ? ([['Models used', mix.text, mix.tip]] as [string, string, string][]) : []),
    ...(facts?.purpose
      ? ([['Purpose', PURPOSE_NAME[facts.purpose as RunPurpose] ?? facts.purpose]] as [string, string][])
      : []),
    ...(facts?.skill ? ([['Skill', facts.skill.name]] as [string, string][]) : []),
    ...(facts ? ([['Approvals', String(facts.approvals)]] as [string, string][]) : []),
    ...(session.repo_id ? ([['Repo', repoName(session.repo_id)]] as [string, string][]) : []),
    ...(!run.running && run.finished_at ? ([['Ended', clock(run.finished_at)]] as [string, string][]) : []),
    ...(usage ? ([['Usage', usage, usageTip(run)]] as [string, string, string][]) : []),
  ];
  return (
    <div className="border-t border-line px-5 py-4">
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <PillLink to={sessionPath(session.id)}>Open Session ↗</PillLink>
        {session.repo_id !== null && session.pr_number !== null && (
          <PillLink to={pullRequestPath(session.repo_id, session.pr_number)}>
            Pull request #{session.pr_number} ↗
          </PillLink>
        )}
        {session.alert_id && <PillLink to={alertPath(session.alert_id)}>Monitor Alert ↗</PillLink>}
      </div>
      <dl
        data-testid="run-facts"
        className="m-0 mb-4 grid grid-cols-3 gap-x-8 gap-y-1.5 text-xs max-[1100px]:grid-cols-2 max-[640px]:grid-cols-1"
      >
        {info.map(([name, value, tip]) => (
          <div key={name} className="flex min-w-0 gap-2">
            <dt className="w-20 flex-none text-neutral-700">{name}</dt>
            <dd
              title={tip ?? (typeof value === 'string' ? value : undefined)}
              className="m-0 min-w-0 font-mono text-text break-words max-[900px]:truncate"
            >
              {value}
            </dd>
          </div>
        ))}
      </dl>
      {session.spawned.length > 0 && (
        <div data-testid="spawned" className="mb-4 flex flex-wrap items-center gap-1.5 text-xs">
          <span className="text-neutral-700">Spawned {session.spawned.length === 1 ? 'Session' : 'Sessions'}</span>
          {session.spawned.map((one) => (
            <Link
              key={one.id}
              to={sessionPath(one.id)}
              title={`${one.title}: ${one.run_outcome ?? one.state}`}
              className="max-w-64 truncate rounded-full border border-divider bg-card px-2.5 py-0.5 text-text no-underline hover:bg-neutral-200"
            >
              {one.title}
            </Link>
          ))}
        </div>
      )}
      <QueueBox run={run} />
      {detail.isPending && <p className="m-0 text-xs text-neutral-700">Reading the run…</p>}
      {detail.isError && (
        <p role="alert" className="m-0 text-xs text-accent-700">
          {detail.error.message}
        </p>
      )}
      {detail.data && <RunAnalytics run={run} detail={detail.data} />}
    </div>
  );
}
