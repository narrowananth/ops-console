import {
  ContainerAction,
  ContainerEngine,
  KubernetesKind,
  type Server,
  type ServerContainer,
  type ServerWorkloads,
  type WorkloadAction,
} from '@ops-console/shared';
import { type ReactNode, useState } from 'react';
import { Spinner } from '../components/ui/button';
import { ConfirmDialog } from '../components/ui/confirm-dialog';
import { Empty } from '../components/ui/empty';
import { IconButton } from '../components/ui/icon-button';
import { LogsIcon, PlayIcon, RestartIcon, StopIcon, TerminalIcon } from '../components/ui/icons';
import { Segmented } from '../components/ui/segmented';
import { formatBytes } from '../lib/bytes';
import { type LogTarget, useContainerAction, useServerWorkloads, useWorkloadAction } from '../lib/server-queries';
import { ascending } from '../lib/sort';
import { failed } from './attention';
import { plural } from './figures';
import { LogsPanel } from './logs-panel';
import { Mark } from './marks';
import { Ago, AskIcon, Block, CARD, Column, DOT, Failure, isOnline, Pill, TD, TH, type Tone } from './server-parts';
import type { OpenTab } from './server-tabs';
import { type ShellTarget, useShells } from './shells';

const NO_ENGINE: Partial<Record<ContainerEngine, string>> = {
  [ContainerEngine.None]: 'Neither Docker nor Podman is installed on this Server. Install one there, then check again.',
  [ContainerEngine.Denied]:
    'This user may not use Docker. On the Server, add the user to the docker group (sudo usermod -aG docker <user>), then check again.',
  [ContainerEngine.Stopped]: 'Docker is installed on this Server and is not running. Start it there, then check again.',
};

type Kind = 'containers' | 'kubernetes' | 'terraform' | 'services' | 'pm2' | 'ports';
type Verb = ContainerAction.Stop | ContainerAction.Restart;

/** What Stop and Restart ask first about. */
type Asked = { name: string; verb: Verb; text: string; run: Run };
type Run = { container: string; action: ContainerAction } | { work: WorkloadAction };

/** What a row's buttons do, and what holds them back. */
type Hands = {
  server: Server;
  /** Offline, or an action is on its way. */
  held: boolean;
  /** The row whose action is on its way. */
  busy: string | null;
  logs: LogTarget | null;
  onLogs: (target: LogTarget) => void;
  onShell: (target: ShellTarget) => void;
  onAsk: (asked: Asked) => void;
  onRun: (run: Run) => void;
};

const keyOf = (run: Run): string =>
  'container' in run
    ? `container ${run.container}`
    : `${run.work.kind} ${'id' in run.work ? run.work.id : 'namespace' in run.work ? `${run.work.namespace}/${run.work.name}` : run.work.name}`;

const sameTarget = (a: LogTarget | null, b: LogTarget) => JSON.stringify(a) === JSON.stringify(b);

/** Everything the Server runs, by kind. Only what is found there gets a place. */
export function WorkloadsTab({ server, onTab }: { server: Server; onTab: OpenTab }) {
  const { overview } = server;
  const online = isOnline(server);
  const read = useServerWorkloads(server.id, online);
  const actOnContainer = useContainerAction(server.id);
  const actOnWork = useWorkloadAction(server.id);
  const shells = useShells(server.id);
  const [kind, setKind] = useState<Kind | 'all'>('all');
  const [asked, setAsked] = useState<Asked | null>(null);
  const [logs, setLogs] = useState<LogTarget | null>(null);
  if (overview === null) return <Empty>Nothing read yet: the Server has not answered.</Empty>;

  const act = asked === null || 'container' in asked.run ? actOnContainer : actOnWork;
  const pending = actOnContainer.isPending
    ? actOnContainer.variables
    : actOnWork.isPending
      ? { work: actOnWork.variables }
      : null;
  const reset = () => {
    actOnContainer.reset();
    actOnWork.reset();
  };
  const run = (what: Run, onSuccess?: () => void) => {
    reset();
    if ('container' in what) actOnContainer.mutate(what, { onSuccess });
    else actOnWork.mutate(what.work, { onSuccess });
  };
  const hands: Hands = {
    server,
    held: !online || pending !== null,
    busy: pending && keyOf(pending),
    logs,
    onLogs: (target) => setLogs((now) => (sameTarget(now, target) ? null : target)),
    onShell: (target) => shells.open.mutate({ target }, { onSuccess: () => onTab('terminal') }),
    onAsk: (next) => {
      reset();
      setAsked(next);
    },
    onRun: run,
  };

  const { containers, engine } = overview;
  const work = read.data;
  const pods = work?.kubernetes?.pods ?? [];
  const counts: Record<Kind, number> = {
    containers: containers.length,
    kubernetes: work?.kubernetes ? Math.max(1, pods.length) : 0,
    terraform: work?.terraform ? Math.max(1, work.terraform.folders.length) : 0,
    services: work?.services?.length ?? 0,
    pm2: work?.pm2?.length ?? 0,
    ports: work?.ports.length ?? 0,
  };
  const found = KINDS.filter(({ value }) => counts[value] > 0);
  const picked = found.some(({ value }) => value === kind) ? kind : 'all';
  const shows = (one: Kind) => counts[one] > 0 && (picked === 'all' || picked === one);
  const missing = NO_ENGINE[engine];
  // An engine that is there and cannot be read is worth a word; one that is not, only when nothing else is found.
  const says = picked === 'all' && missing && (engine !== ContainerEngine.None || (work && found.length === 0));
  const error =
    (asked ? undefined : (actOnContainer.error?.message ?? actOnWork.error?.message)) ?? shells.open.error?.message;

  return (
    <div className="flex min-h-0 w-full flex-1 flex-col">
      <div className="flex min-h-32 flex-1 overflow-auto">
        <Column>
          {found.length > 1 && (
            <div className="mb-5">
              <Segmented
                label="Show"
                hideLabel
                value={picked}
                options={[
                  { value: 'all' as const, label: 'Everything' },
                  ...found.map(({ value, label }) => ({
                    value,
                    label,
                    detail: <span className="ml-1.5 font-mono text-[10px] text-neutral-700">{counts[value]}</span>,
                  })),
                ]}
                onChange={setKind}
              />
            </div>
          )}
          {error && (
            <div className="mb-4">
              <Failure>{error}</Failure>
            </div>
          )}
          <div className={online ? '' : 'opacity-60'}>
            {says && (
              <Block title="Containers">
                <div className={CARD}>
                  <Empty>{missing}</Empty>
                </div>
              </Block>
            )}
            {shows('containers') && <Containers containers={containers} hands={hands} />}
            {shows('kubernetes') && work?.kubernetes && <Kubernetes cluster={work.kubernetes} hands={hands} />}
            {shows('terraform') && work?.terraform && <Terraform terraform={work.terraform} hands={hands} />}
            {shows('pm2') && work?.pm2 && <Pm2 apps={work.pm2} hands={hands} />}
            {shows('services') && work?.services && <Services services={work.services} hands={hands} />}
            {shows('ports') && work && <Ports ports={work.ports} containers={containers} />}
            {picked === 'all' && work && work.tools.length > 0 && <Tools tools={work.tools} />}
            {read.isLoading && (
              <p role="status" className="mt-5 mb-0 flex items-center gap-2 px-1 text-xs text-neutral-700">
                <Spinner />
                Looking for services, Kubernetes, Terraform and open ports…
              </p>
            )}
            {read.error && (
              <div className="mt-5 px-1">
                <Failure>Could not read what else runs here: {read.error.message}</Failure>
              </div>
            )}
          </div>
        </Column>
      </div>
      {logs !== null && (
        <LogsPanel key={JSON.stringify(logs)} serverId={server.id} target={logs} onClose={() => setLogs(null)} />
      )}
      {asked && (
        <ConfirmDialog
          title={`${VERBS[asked.verb]} ${asked.name}?`}
          action={VERBS[asked.verb]}
          pending={act.isPending}
          error={act.error?.message}
          onConfirm={() => run(asked.run, () => setAsked(null))}
          onCancel={() => {
            reset();
            setAsked(null);
          }}
        >
          {asked.text}
        </ConfirmDialog>
      )}
    </div>
  );
}

const KINDS: { value: Kind; label: string }[] = [
  { value: 'containers', label: 'Containers' },
  { value: 'kubernetes', label: 'Kubernetes' },
  { value: 'terraform', label: 'Terraform' },
  { value: 'pm2', label: 'PM2' },
  { value: 'services', label: 'Services' },
  { value: 'ports', label: 'Ports' },
];

const VERBS: Record<Verb, string> = { [ContainerAction.Stop]: 'Stop', [ContainerAction.Restart]: 'Restart' };

/** What a stop or a restart means for whoever uses it. */
const meaning = (verb: Verb, server: Server) =>
  verb === ContainerAction.Stop
    ? `What it serves on ${server.name} stops answering until it is started again.`
    : `What it serves on ${server.name} stops answering for a moment.`;

/** Restart and Stop for what is up, Start for what is not. */
function Switch({
  name,
  up,
  hands,
  runOf,
}: {
  name: string;
  up: boolean;
  hands: Hands;
  runOf: (action: ContainerAction) => Run;
}) {
  const ask = (verb: Verb) => hands.onAsk({ name, verb, text: meaning(verb, hands.server), run: runOf(verb) });
  if (!up) {
    return (
      <IconButton
        label={`Start ${name}`}
        disabled={hands.held}
        onClick={() => hands.onRun(runOf(ContainerAction.Start))}
      >
        <PlayIcon />
      </IconButton>
    );
  }
  return (
    <>
      <IconButton label={`Restart ${name}`} disabled={hands.held} onClick={() => ask(ContainerAction.Restart)}>
        <RestartIcon />
      </IconButton>
      <IconButton label={`Stop ${name}`} tone="danger" disabled={hands.held} onClick={() => ask(ContainerAction.Stop)}>
        <StopIcon />
      </IconButton>
    </>
  );
}

function LogsButton({ target, hands }: { target: LogTarget; hands: Hands }) {
  return (
    <IconButton
      label={`Logs of ${target.name}`}
      pressed={sameTarget(hands.logs, target)}
      disabled={!isOnline(hands.server)}
      onClick={() => hands.onLogs(target)}
    >
      <LogsIcon />
    </IconButton>
  );
}

const ShellButton = ({ target, label, hands }: { target: ShellTarget; label: string; hands: Hands }) => (
  <IconButton label={label} disabled={!isOnline(hands.server)} onClick={() => hands.onShell(target)}>
    <TerminalIcon />
  </IconButton>
);

/** A row's buttons at its right edge, with a spinner while one of them works. */
const Actions = ({ busy = false, children }: { busy?: boolean; children: ReactNode }) => (
  <td className="py-1.5 pr-3 pl-2">
    <div className="flex items-center justify-end gap-0.5">
      {busy && <Spinner />}
      {children}
    </div>
  </td>
);

function Table({ head, children }: { head: { label: string; right?: boolean }[]; children: ReactNode }) {
  return (
    <div className={`overflow-x-auto ${CARD}`}>
      <table className="w-full border-collapse text-[13px]">
        <thead>
          <tr className="border-b border-line">
            {head.map(({ label, right }) => (
              <th key={label} className={`${TH} ${right ? 'text-right' : ''}`}>
                {label}
              </th>
            ))}
            <th className={TH}>
              <span className="sr-only">Actions</span>
            </th>
          </tr>
        </thead>
        {children}
      </table>
    </div>
  );
}

const ROW = 'border-t border-line first:border-t-0';
const NUMBER = `${TD} text-right font-mono text-xs whitespace-nowrap tabular-nums`;

function State({ tone, children }: { tone: Tone; children: ReactNode }) {
  return (
    <span className="flex items-baseline gap-2 text-xs">
      <span aria-hidden className={`size-2 flex-none rounded-full ${DOT[tone]}`} />
      <span className="min-w-0">{children}</span>
    </span>
  );
}

/** A name with what it is under it, both cut to one line. */
const Named = ({ name, under, mark }: { name: string; under?: string; mark?: ReactNode }) => (
  <div className="flex min-w-0 items-center gap-2.5">
    {mark}
    <div className="min-w-0">
      <div className="truncate font-semibold" title={name}>
        {name}
      </div>
      {under && (
        <div className="truncate font-mono text-[11px] text-neutral-700" title={under}>
          {under}
        </div>
      )}
    </div>
  </div>
);

/** A paused one, and one that keeps crashing, is still there to stop. */
const isUp = ({ state }: ServerContainer) => ['running', 'paused', 'restarting'].includes(state);

const containerTone = (container: ServerContainer): Tone => {
  const { state, status } = container;
  if (status.includes('(unhealthy)') || state === 'dead') return 'bad';
  if (state === 'running') return 'ok';
  return state === 'exited' ? (failed(container) ? 'bad' : 'idle') : 'warn';
};

/** `0.0.0.0:8080->80/tcp, [::]:8080->80/tcp` as `8080 → 80`, each once. */
const portsOf = (ports: string): string =>
  [
    ...new Set(
      ports
        .split(',')
        .map((one) => one.trim().replace(/\/(tcp|udp)$/, ''))
        .filter(Boolean)
        .map((one) =>
          one.replace(/^.*:(\d[\d-]*)->(.+)$/, (_, out, into) => (out === into ? out : `${out} → ${into}`)),
        ),
    ),
  ].join(', ');

/** The containers, those of one Compose project together. */
function Containers({ containers, hands }: { containers: ServerContainer[]; hands: Hands }) {
  const projects = ascending([...new Set(containers.map(({ project }) => project ?? ''))], (name) => name);
  // The ones of no project come last, under no name when there is no project at all.
  const groups = [...projects.filter(Boolean), ...(projects.includes('') ? [''] : [])];
  const running = containers.filter(({ state }) => state === 'running').length;
  return (
    <Block title="Containers" sub={`${running} of ${containers.length} running`}>
      <Table
        head={[
          { label: 'Container' },
          { label: 'Status' },
          { label: 'Ports' },
          { label: 'CPU', right: true },
          { label: 'Memory', right: true },
        ]}
      >
        {groups.map((group) => {
          const own = ascending(
            containers.filter(({ project }) => (project ?? '') === group),
            (one) => one.name,
          );
          return (
            <tbody key={group} className="border-t border-line first-of-type:border-t-0">
              {(group !== '' || groups.length > 1) && (
                <tr className="bg-surface">
                  <th
                    colSpan={6}
                    scope="rowgroup"
                    className="px-4 py-1.5 text-left text-xs font-normal text-neutral-700"
                  >
                    {group === '' ? (
                      'On their own'
                    ) : (
                      <>
                        Compose project <span className="font-semibold text-text">{group}</span>
                      </>
                    )}
                  </th>
                </tr>
              )}
              {own.map((container) => (
                <ContainerRow key={container.id} container={container} hands={hands} />
              ))}
            </tbody>
          );
        })}
      </Table>
    </Block>
  );
}

function ContainerRow({ container, hands }: { container: ServerContainer; hands: Hands }) {
  const { name, image, status, ports, cpu_percent: cpu, memory } = container;
  const target = { kind: 'container' as const, name };
  return (
    <tr aria-label={name} className="border-t border-line">
      <td className={`${TD} max-w-72`}>
        <Named name={name} under={image} mark={<Mark of={image} name={name} />} />
      </td>
      <td className={TD}>
        <State tone={containerTone(container)}>{status}</State>
      </td>
      <td className={`${TD} max-w-48 truncate font-mono text-xs text-neutral-700`} title={ports}>
        {portsOf(ports) || '–'}
      </td>
      <td className={NUMBER}>{cpu === null ? '–' : `${cpu.toFixed(1)}%`}</td>
      <td className={NUMBER}>{memory === null ? '–' : formatBytes(memory)}</td>
      <Actions busy={hands.busy === `container ${name}`}>
        <LogsButton target={target} hands={hands} />
        {container.state === 'running' && (
          <ShellButton target={target} label={`Open a shell in ${name}`} hands={hands} />
        )}
        <Switch name={name} up={isUp(container)} hands={hands} runOf={(action) => ({ container: name, action })} />
        <AskIcon
          about={name}
          prompt={`On the Server ${hands.server.name}, look at the container ${name}: how is it doing? Read its status, usage and logs, and tell me what you find.`}
        />
      </Actions>
    </tr>
  );
}

const KUBERNETES_KIND: Record<KubernetesKind, string> = {
  [KubernetesKind.Deployment]: 'Deployment',
  [KubernetesKind.StatefulSet]: 'StatefulSet',
  [KubernetesKind.DaemonSet]: 'DaemonSet',
};

type Cluster = NonNullable<ServerWorkloads['kubernetes']>;

const podTone = ({ status, ready, containers }: Cluster['pods'][number]): Tone => {
  if (status === 'Running') return ready === containers ? 'ok' : 'warn';
  if (status === 'Succeeded' || status === 'Completed') return 'idle';
  return status === 'Pending' || status === 'ContainerCreating' ? 'warn' : 'bad';
};

function Kubernetes({ cluster, hands }: { cluster: Cluster; hands: Hands }) {
  const { problem, nodes, workloads, pods } = cluster;
  return (
    <Block
      title="Kubernetes"
      sub={problem === null ? `${plural(nodes.length, 'node')}, ${plural(pods.length, 'pod')}` : undefined}
      aside={
        <span className="flex flex-wrap gap-1.5">
          {nodes.map((node) => (
            <Pill key={node.name} tone={node.ready ? 'ok' : 'bad'} title={node.ready ? 'Ready' : 'Not ready'}>
              {node.name} {node.version}
            </Pill>
          ))}
        </span>
      }
    >
      {problem !== null && (
        <div className={`px-4 py-3 ${CARD}`}>
          <Failure>kubectl is here and no cluster answered it: {problem}</Failure>
        </div>
      )}
      <div className="flex flex-col gap-2.5">
        {workloads.length > 0 && (
          <Table head={[{ label: 'Workload' }, { label: 'Kind' }, { label: 'Ready' }]}>
            <tbody>
              {ascending(workloads, (one) => `${one.namespace}/${one.name}`).map((one) => {
                const work = { kind: one.kind, namespace: one.namespace, name: one.name };
                return (
                  <tr key={`${one.kind}/${one.namespace}/${one.name}`} aria-label={one.name} className={ROW}>
                    <td className={`${TD} max-w-96`}>
                      <Named
                        name={one.name}
                        under={`${one.namespace} · ${one.images.join(', ')}`}
                        mark={<Mark of={one.images[0] ?? ''} name={one.name} />}
                      />
                    </td>
                    <td className={`${TD} text-xs text-neutral-700`}>{KUBERNETES_KIND[one.kind]}</td>
                    <td className={TD}>
                      <State tone={one.ready >= one.wanted ? 'ok' : one.ready === 0 ? 'bad' : 'warn'}>
                        {one.ready} of {one.wanted}
                      </State>
                    </td>
                    <Actions busy={hands.busy === keyOf({ work })}>
                      <IconButton
                        label={`Restart ${one.name}`}
                        disabled={hands.held}
                        onClick={() =>
                          hands.onAsk({
                            name: one.name,
                            verb: ContainerAction.Restart,
                            text: 'Kubernetes replaces its pods one after another, so it keeps answering when it has more than one.',
                            run: { work },
                          })
                        }
                      >
                        <RestartIcon />
                      </IconButton>
                      <AskIcon
                        about={one.name}
                        prompt={`On the Server ${hands.server.name}, look at the Kubernetes ${one.kind} ${one.name} in the namespace ${one.namespace}: how is it doing? Read its events and logs, and tell me what you find.`}
                      />
                    </Actions>
                  </tr>
                );
              })}
            </tbody>
          </Table>
        )}
        {pods.length > 0 && (
          <Table
            head={[
              { label: 'Pod' },
              { label: 'Status' },
              { label: 'Ready', right: true },
              { label: 'Restarts', right: true },
            ]}
          >
            <tbody>
              {ascending(pods, (pod) => `${pod.namespace}/${pod.name}`).map((pod) => {
                const target = { kind: 'pod' as const, namespace: pod.namespace, name: pod.name };
                return (
                  <tr key={`${pod.namespace}/${pod.name}`} aria-label={pod.name} className={ROW}>
                    <td className={`${TD} max-w-96`}>
                      <Named name={pod.name} under={[pod.namespace, pod.node].filter(Boolean).join(' · ')} />
                    </td>
                    <td className={TD}>
                      <State tone={podTone(pod)}>{pod.status}</State>
                    </td>
                    <td className={NUMBER}>
                      {pod.ready} of {pod.containers}
                    </td>
                    <td className={`${NUMBER} ${pod.restarts > 0 ? 'font-semibold text-warn' : ''}`}>{pod.restarts}</td>
                    <Actions>
                      <LogsButton target={target} hands={hands} />
                      {pod.status === 'Running' && (
                        <ShellButton target={target} label={`Open a shell in ${pod.name}`} hands={hands} />
                      )}
                      <AskIcon
                        about={pod.name}
                        prompt={`On the Server ${hands.server.name}, look at the pod ${pod.name} in the namespace ${pod.namespace}: how is it doing? Read its events and logs, and tell me what you find.`}
                      />
                    </Actions>
                  </tr>
                );
              })}
            </tbody>
          </Table>
        )}
      </div>
    </Block>
  );
}

function Terraform({
  terraform: { programs, folders },
  hands,
}: {
  terraform: NonNullable<ServerWorkloads['terraform']>;
  hands: Hands;
}) {
  return (
    <Block title="Terraform" sub={programs.join(', ') || undefined}>
      {folders.length === 0 ? (
        <div className={CARD}>
          <Empty>The program is installed. No folder this user can read holds a configuration.</Empty>
        </div>
      ) : (
        <Table
          head={[
            { label: 'Folder' },
            { label: 'State' },
            { label: 'Resources', right: true },
            { label: 'Changed', right: true },
          ]}
        >
          <tbody>
            {ascending(folders, (folder) => folder.path).map(
              ({ path, resources, version, backend, workspaces, changed_at: changed }) => (
                <tr key={path} aria-label={path} className={ROW}>
                  <td className={`${TD} max-w-96`}>
                    <Named
                      name={path}
                      under={workspaces.length > 1 ? `workspaces ${workspaces.join(', ')}` : undefined}
                      mark={<Mark of={programs[0] ?? 'terraform'} name="terraform" />}
                    />
                  </td>
                  <td className={`${TD} text-xs text-neutral-700`}>
                    {[backend, version && `written by ${version}`].filter(Boolean).join(', ')}
                  </td>
                  <td
                    className={NUMBER}
                    title={resources === null ? 'The state is kept elsewhere, or may not be read' : undefined}
                  >
                    {resources ?? '–'}
                  </td>
                  <td className={`${TD} text-right text-xs whitespace-nowrap text-neutral-700`}>
                    {changed === null ? '–' : <Ago at={changed} />}
                  </td>
                  <Actions>
                    <ShellButton target={{ kind: 'folder', path }} label={`Open a terminal in ${path}`} hands={hands} />
                    <AskIcon
                      about={path}
                      prompt={`On the Server ${hands.server.name}, look at the Terraform configuration in ${path}. Say what it manages, and run a plan to see whether anything has drifted. Apply nothing.`}
                    />
                  </Actions>
                </tr>
              ),
            )}
          </tbody>
        </Table>
      )}
    </Block>
  );
}

function Pm2({ apps, hands }: { apps: NonNullable<ServerWorkloads['pm2']>; hands: Hands }) {
  return (
    <Block title="PM2" sub={plural(apps.length, 'app')}>
      <Table
        head={[
          { label: 'App' },
          { label: 'Status' },
          { label: 'Restarts', right: true },
          { label: 'CPU', right: true },
          { label: 'Memory', right: true },
        ]}
      >
        <tbody>
          {ascending(apps, (app) => app.name).map((app) => {
            const runOf = (action: ContainerAction): Run => ({ work: { kind: 'pm2', id: app.id, action } });
            return (
              <tr key={app.id} aria-label={app.name} className={ROW}>
                <td className={`${TD} max-w-72`}>
                  <Named name={app.name} mark={<Mark of="pm2" name={app.name} />} />
                </td>
                <td className={TD}>
                  <State tone={app.status === 'online' ? 'ok' : app.status === 'errored' ? 'bad' : 'idle'}>
                    {app.status}
                  </State>
                </td>
                <td className={NUMBER}>{app.restarts}</td>
                <td className={NUMBER}>{app.cpu_percent === null ? '–' : `${app.cpu_percent.toFixed(1)}%`}</td>
                <td className={NUMBER}>{app.memory === null ? '–' : formatBytes(app.memory)}</td>
                <Actions busy={hands.busy === keyOf(runOf(ContainerAction.Start))}>
                  <Switch name={app.name} up={app.status === 'online'} hands={hands} runOf={runOf} />
                  <AskIcon
                    about={app.name}
                    prompt={`On the Server ${hands.server.name}, look at the PM2 app ${app.name}: how is it doing? Read its status and logs, and tell me what you find.`}
                  />
                </Actions>
              </tr>
            );
          })}
        </tbody>
      </Table>
    </Block>
  );
}

type Service = NonNullable<ServerWorkloads['services']>[number];

/** A system has dozens; the ones to look at come first. */
const SERVICES = 12;
const serviceRank = ({ active, own }: Service) => (active === 'failed' ? 0 : own ? 1 : 2);

function Services({ services, hands }: { services: Service[]; hands: Hands }) {
  const [all, setAll] = useState(false);
  const ordered = ascending(services, (one) => one.name).sort((a, b) => serviceRank(a) - serviceRank(b));
  const shown = all ? ordered : ordered.slice(0, SERVICES);
  const failed = services.filter(({ active }) => active === 'failed').length;
  return (
    <Block
      title="Services"
      sub={[
        `${services.filter(({ active }) => active === 'active').length} running under systemd`,
        failed > 0 && `${failed} failed`,
      ]
        .filter(Boolean)
        .join(', ')}
    >
      <Table head={[{ label: 'Service' }, { label: 'State' }, { label: 'Memory', right: true }]}>
        <tbody>
          {shown.map((one) => (
            <tr key={one.name} aria-label={one.name} className={ROW}>
              <td className={`${TD} max-w-96`}>
                <div className="flex min-w-0 items-center gap-2">
                  <Named name={one.name} under={one.description} />
                  {one.own && (
                    <Pill tone="info" title="Set up on this machine by hand, not by a package">
                      Yours
                    </Pill>
                  )}
                </div>
              </td>
              <td className={TD}>
                <State tone={one.active === 'failed' ? 'bad' : one.active === 'active' ? 'ok' : 'idle'}>
                  {one.active === 'failed' ? 'failed' : one.state}
                </State>
              </td>
              <td className={NUMBER}>{one.memory === null ? '–' : formatBytes(one.memory)}</td>
              <Actions busy={hands.busy === `service ${one.name}`}>
                <LogsButton target={{ kind: 'service', name: one.name }} hands={hands} />
                <Switch
                  name={one.name}
                  up={one.active === 'active'}
                  hands={hands}
                  runOf={(action) => ({ work: { kind: 'service', name: one.name, action } })}
                />
                <AskIcon
                  about={one.name}
                  prompt={`On the Server ${hands.server.name}, look at the systemd service ${one.name}: how is it doing? Read its status and journal, and tell me what you find.`}
                />
              </Actions>
            </tr>
          ))}
        </tbody>
      </Table>
      {ordered.length > SERVICES && (
        <button
          type="button"
          onClick={() => setAll(!all)}
          className="mt-2 cursor-pointer border-0 bg-transparent px-1 py-1 text-xs font-semibold text-accent-700 hover:underline"
        >
          {all ? 'Show fewer' : `Show all ${ordered.length}`}
        </button>
      )}
    </Block>
  );
}

function Ports({ ports, containers }: { ports: ServerWorkloads['ports']; containers: ServerContainer[] }) {
  // Docker's own proxy holds a published port, which says nothing: the container behind it does.
  const behind = (port: number) => containers.find((one) => new RegExp(`:${port}->`).test(one.ports))?.name;
  const open = ports.filter(({ local }) => !local).length;
  return (
    <Block title="Ports" sub={`${open} open to the network, ${ports.length - open} to this machine only`}>
      <ul className="m-0 grid list-none grid-cols-[repeat(auto-fill,minmax(220px,1fr))] gap-2 p-0">
        {[...ports]
          .sort((a, b) => Number(a.local) - Number(b.local) || a.port - b.port)
          .map(({ port, local, program }) => (
            <li key={`${port}-${local}`} className={`flex items-center gap-2.5 px-3 py-2 ${CARD}`}>
              <span className="font-mono text-[13px] font-bold tabular-nums">{port}</span>
              <span className="min-w-0 flex-1 truncate text-xs text-neutral-700">
                {behind(port) ?? program ?? 'not known'}
              </span>
              <Pill
                tone={local ? 'idle' : 'info'}
                title={
                  local ? 'Reached from this machine only' : 'It listens on the network. A firewall may still close it.'
                }
              >
                {local ? 'Local' : 'Network'}
              </Pill>
            </li>
          ))}
      </ul>
    </Block>
  );
}

const Tools = ({ tools }: { tools: string[] }) => (
  <Block title="Also installed">
    <ul className="m-0 flex list-none flex-wrap gap-2 p-0">
      {ascending(tools, (tool) => tool).map((tool) => (
        <li key={tool} className={`flex items-center gap-2 py-1.5 pr-3 pl-2 text-xs ${CARD}`}>
          <Mark of={tool} name={tool} />
          {tool}
        </li>
      ))}
    </ul>
  </Block>
);
