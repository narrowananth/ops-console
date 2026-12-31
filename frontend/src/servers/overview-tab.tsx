import { ContainerEngine, type Server, type ServerOverview, type ServerProgram } from '@ops-console/shared';
import { useState } from 'react';
import { Empty } from '../components/ui/empty';
import { Segmented } from '../components/ui/segmented';
import { formatBytes } from '../lib/bytes';
import { concernsOf } from './attention';
import { Attention } from './attention-list';
import { fullestDisk, percentOf, plural } from './figures';
import { Reading } from './reading';
import { Block, CARD, TD, TH, Tile } from './server-parts';
import type { OpenTab } from './server-tabs';
import { Trends } from './trends';

/** What the Server does: what it uses now, what needs a look, how it did over time and what keeps it busy. */
export function OverviewTab({ server, onTab }: { server: Server; onTab: OpenTab }) {
  return (
    <Reading server={server}>
      {(overview) => (
        <>
          <Now overview={overview} />
          <Attention
            concerns={concernsOf(server)}
            current="overview"
            fine="Nothing. Its disks, memory, load, services and containers are fine."
            onTab={onTab}
          />
          <Trends server={server} />
          <div className="mt-7 grid grid-cols-1 items-start gap-x-6 gap-y-7 lg:grid-cols-2">
            <Programs programs={overview.programs} />
            <Containers overview={overview} onTab={onTab} />
          </div>
        </>
      )}
    </Reading>
  );
}

function Now({ overview }: { overview: ServerOverview }) {
  const { cpus, cpu_percent: cpu, load, memory, network } = overview;
  const disk = fullestDisk(overview);
  return (
    <section aria-label="Usage" className="grid grid-cols-2 gap-2.5 xl:grid-cols-4">
      <Tile
        label="CPU"
        percent={cpu}
        sub={[cpus !== null && plural(cpus, 'thread'), load?.[0] !== undefined && `load ${load[0].toFixed(2)}`]}
      />
      <Tile
        label="Memory"
        percent={memory && percentOf(memory)}
        sub={[memory && `${formatBytes(memory.used)} of ${formatBytes(memory.total)}`]}
      />
      <Tile
        label={disk && overview.disks.length > 1 ? `Fullest disk, ${disk.mount}` : 'Disk'}
        percent={disk && percentOf(disk)}
        sub={[disk && `${formatBytes(disk.total - disk.used)} free of ${formatBytes(disk.total)}`]}
      />
      <Tile
        label="Network in"
        value={network ? `${formatBytes(Math.round(network.received))}/s` : '–'}
        sub={[network && `${formatBytes(Math.round(network.sent))}/s out`]}
      />
    </section>
  );
}

const SORTS = [
  { value: 'cpu', label: 'CPU' },
  { value: 'memory', label: 'Memory' },
];
/** Enough to see what keeps the machine busy. */
const PROGRAMS = 8;

function Programs({ programs }: { programs: ServerProgram[] }) {
  const [by, setBy] = useState('cpu');
  const weight = (one: ServerProgram) => (by === 'cpu' ? one.cpu_percent : one.memory);
  const top = [...programs].sort((a, b) => weight(b) - weight(a) || b.memory - a.memory).slice(0, PROGRAMS);
  const most = Math.max(...top.map(weight), 0);
  return (
    <Block
      title="Busiest programs"
      level
      aside={<Segmented label="Sort by" hideLabel value={by} options={SORTS} onChange={setBy} />}
    >
      <div className={`overflow-x-auto ${CARD}`}>
        {top.length === 0 ? (
          <Empty>This system does not list its programs.</Empty>
        ) : (
          <table className="w-full border-collapse text-[13px]">
            <thead>
              <tr className="border-b border-line">
                <th className={TH}>Program</th>
                <th className={`${TH} w-1/4`} aria-hidden />
                <th className={`${TH} text-right`}>CPU</th>
                <th className={`${TH} text-right`}>Memory</th>
              </tr>
            </thead>
            <tbody>
              {top.map((one) => (
                <tr key={one.name} className="border-t border-line first:border-t-0">
                  <td className={`${TD} max-w-60`}>
                    <div className="truncate font-mono text-xs" title={one.name}>
                      {one.name}
                    </div>
                    {one.processes > 1 && <div className="text-[11px] text-neutral-700">{one.processes} processes</div>}
                  </td>
                  <td className={TD} aria-hidden>
                    <span className="block h-1.5 overflow-hidden rounded-full bg-neutral-200">
                      <span
                        className="block h-1.5 rounded-full bg-info"
                        style={{ width: `${most > 0 ? (weight(one) / most) * 100 : 0}%` }}
                      />
                    </span>
                  </td>
                  <td className={`${TD} text-right font-mono text-xs tabular-nums`}>{one.cpu_percent.toFixed(1)}%</td>
                  <td className={`${TD} text-right font-mono text-xs whitespace-nowrap tabular-nums`}>
                    {formatBytes(one.memory)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </Block>
  );
}

/** The containers that use the most. The rest, and what can be done to them, is in Workloads. */
function Containers({ overview: { engine, containers }, onTab }: { overview: ServerOverview; onTab: OpenTab }) {
  if (engine !== ContainerEngine.Docker && engine !== ContainerEngine.Podman) return null;
  const running = containers.filter(({ state }) => state === 'running');
  const top = [...running]
    .sort((a, b) => (b.cpu_percent ?? 0) - (a.cpu_percent ?? 0) || (b.memory ?? 0) - (a.memory ?? 0))
    .slice(0, PROGRAMS);
  return (
    <Block
      title="Busiest containers"
      sub={`${running.length} of ${containers.length} running`}
      level
      aside={
        <button
          type="button"
          onClick={() => onTab('workloads')}
          className="cursor-pointer border-0 bg-transparent px-1.5 py-1 text-xs font-semibold text-accent-700 hover:underline"
        >
          Show all
        </button>
      }
    >
      <div className={`overflow-x-auto ${CARD}`}>
        {top.length === 0 ? (
          <Empty>No container runs.</Empty>
        ) : (
          <table className="w-full border-collapse text-[13px]">
            <thead>
              <tr className="border-b border-line">
                <th className={TH}>Container</th>
                <th className={`${TH} text-right`}>CPU</th>
                <th className={`${TH} text-right`}>Memory</th>
              </tr>
            </thead>
            <tbody>
              {top.map((one) => (
                <tr key={one.id} className="border-t border-line first:border-t-0">
                  <td className={`${TD} max-w-60`}>
                    <div className="truncate font-mono text-xs" title={one.name}>
                      {one.name}
                    </div>
                    {one.project && <div className="truncate text-[11px] text-neutral-700">{one.project}</div>}
                  </td>
                  <td className={`${TD} text-right font-mono text-xs tabular-nums`}>
                    {one.cpu_percent === null ? '–' : `${one.cpu_percent.toFixed(1)}%`}
                  </td>
                  <td className={`${TD} text-right font-mono text-xs whitespace-nowrap tabular-nums`}>
                    {one.memory === null ? '–' : formatBytes(one.memory)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </Block>
  );
}
