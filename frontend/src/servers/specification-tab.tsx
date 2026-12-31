import {
  DriveKind,
  type Heat,
  MachineKind,
  type Server,
  type ServerOverview,
  type ServerSpecification,
} from '@ops-console/shared';
import type { ReactNode } from 'react';
import { Empty } from '../components/ui/empty';
import { formatBytes } from '../lib/bytes';
import { concernsOf, isHot } from './attention';
import { Attention } from './attention-list';
import { memoryText, percentOf, plural, uptime } from './figures';
import { Reading } from './reading';
import { Ago, Block, CARD, isOnline, Meter, Pill, Row, Tile } from './server-parts';
import type { OpenTab } from './server-tabs';

const KIND: Record<MachineKind, string> = {
  [MachineKind.Desktop]: 'Desktop',
  [MachineKind.Laptop]: 'Laptop',
  [MachineKind.Server]: 'Server hardware',
  [MachineKind.Board]: 'Single-board computer',
  [MachineKind.Virtual]: 'Virtual machine',
  [MachineKind.Container]: 'Container',
};

const DRIVE: Record<DriveKind, string> = {
  [DriveKind.Nvme]: 'NVMe SSD',
  [DriveKind.Ssd]: 'SSD',
  [DriveKind.Hdd]: 'Hard disk',
  [DriveKind.Card]: 'Memory card',
  [DriveKind.Virtual]: 'Virtual drive',
};

/** What the machine is, and the state it is in. */
export function SpecificationTab({ server, onTab }: { server: Server; onTab: OpenTab }) {
  return (
    <Reading server={server}>
      {(overview, readAt) => {
        const { specification } = overview;
        const concerns = concernsOf(server).filter(({ tab }) => tab !== 'workloads');
        return (
          <>
            <Condition
              server={server}
              overview={overview}
              readAt={readAt}
              problems={concerns.filter(({ tone }) => tone !== 'info').length}
            />
            {concerns.length > 0 && <Attention concerns={concerns} current="specification" onTab={onTab} />}
            {specification && (
              <div className="mt-7 grid grid-cols-1 gap-x-6 gap-y-7 lg:grid-cols-2">
                <Machine specification={specification} />
                <System server={server} overview={overview} specification={specification} readAt={readAt} />
                <Processor overview={overview} specification={specification} />
                <Memory overview={overview} specification={specification} />
                <Storage overview={overview} specification={specification} />
                <Network specification={specification} />
              </div>
            )}
          </>
        );
      }}
    </Reading>
  );
}

function Condition({
  server,
  overview,
  readAt,
  problems,
}: {
  server: Server;
  overview: ServerOverview;
  readAt: string;
  problems: number;
}) {
  const { uptime_s: up, updates, restart_needed: restart, specification } = overview;
  const heat = specification?.heat ?? null;
  const heatRead = heat !== null || specification?.drives.some((drive) => drive.heat !== null);
  const online = isOnline(server);
  return (
    <section aria-label="Condition" className="grid grid-cols-2 gap-2.5 xl:grid-cols-4">
      <Tile
        label="Condition"
        value={online ? (problems === 0 ? 'Good' : plural(problems, 'problem')) : 'Offline'}
        hot={!online || problems > 0}
        sub={[
          !online
            ? 'these are its last values'
            : problems === 0
              ? `disks, memory${heatRead ? ', load and heat' : ' and load'} are fine`
              : 'listed below',
        ]}
      />
      <Tile
        label="Processor temperature"
        value={heat ? `${heat.celsius} °C` : '–'}
        hot={isHot(heat)}
        sub={[heat ? heat.high !== null && `high from ${heat.high} °C` : 'this machine does not say']}
      />
      <Tile
        label="Up for"
        value={up === null ? '–' : uptime(up)}
        sub={[
          up !== null &&
            `since ${new Date(Date.parse(readAt) - up * 1000).toLocaleDateString(undefined, { dateStyle: 'medium' })}`,
        ]}
      />
      <Tile
        label="Updates waiting"
        value={updates === null ? '–' : String(updates)}
        sub={[
          updates === null && 'not known on this system',
          restart !== null && (restart ? 'a restart is needed' : 'no restart needed'),
        ]}
      />
    </section>
  );
}

/** A titled card of facts. */
const Facts = ({ title, sub, children }: { title: string; sub?: ReactNode; children: ReactNode }) => (
  <Block title={title} sub={sub} level>
    <dl className={`m-0 divide-y divide-line text-[13px] ${CARD}`}>{children}</dl>
  </Block>
);

const UNKNOWN = <span className="text-neutral-700">Not said by this machine</span>;

function Machine({ specification: { model, kind, graphics, firmware } }: { specification: ServerSpecification }) {
  return (
    <Facts title="Machine">
      <Row label="Model">{model ?? UNKNOWN}</Row>
      <Row label="Kind">{kind === null ? UNKNOWN : KIND[kind]}</Row>
      {graphics.length > 0 && <Row label="Graphics">{graphics.join(', ')}</Row>}
      {firmware && <Row label="Firmware">{firmware}</Row>}
    </Facts>
  );
}

function System({
  server,
  overview,
  specification: { host, kernel, architecture },
  readAt,
}: {
  server: Server;
  overview: ServerOverview;
  specification: ServerSpecification;
  readAt: string;
}) {
  return (
    <Facts title="System">
      <Row label="System">{overview.system}</Row>
      {kernel && <Row label="Kernel">{[kernel, architecture].filter(Boolean).join(', ')}</Row>}
      {host && <Row label="Host name">{host}</Row>}
      <Row label="Last read">
        <Ago at={readAt} />
        {server.latency_ms !== null && `, took ${(server.latency_ms / 1000).toFixed(1)} s`}
      </Row>
    </Facts>
  );
}

function Processor({
  overview: { cpus },
  specification: { processor },
}: {
  overview: ServerOverview;
  specification: ServerSpecification;
}) {
  const { model = null, sockets = null, cores = null, max_mhz: speed = null } = processor ?? {};
  return (
    <Facts title="Processor">
      <Row label="Model">
        {model ?? UNKNOWN}
        {sockets !== null && sockets > 1 && `, ${sockets} of them`}
      </Row>
      <Row label="Cores">
        {[cores !== null && plural(cores, 'core'), cpus !== null && plural(cpus, 'thread')]
          .filter(Boolean)
          .join(', ') || UNKNOWN}
      </Row>
      {speed !== null && <Row label="Top speed">{(speed / 1000).toFixed(1)} GHz</Row>}
    </Facts>
  );
}

function Memory({
  overview: { memory, swap },
  specification: { memory_modules: modules, memory_slots: slots },
}: {
  overview: ServerOverview;
  specification: ServerSpecification;
}) {
  return (
    <Facts title="Memory">
      {modules.length > 0 && <Row label="Installed">{memoryText(modules)}</Row>}
      {slots !== null && (
        <Row label="Slots">
          {slots - modules.length} of {slots} free
        </Row>
      )}
      <Row label="Usable by the system">{memory ? formatBytes(memory.total) : UNKNOWN}</Row>
      <Row label="Swap">{swap ? `${formatBytes(swap.used)} used of ${formatBytes(swap.total)}` : 'None'}</Row>
    </Facts>
  );
}

const Temperature = ({ heat }: { heat: Heat }) => (
  <span className={isHot(heat) ? 'font-semibold text-accent-700' : ''}>{heat.celsius} °C</span>
);

/** The drives in the machine, then the file systems on them. */
function Storage({
  overview: { disks },
  specification: { drives },
}: {
  overview: ServerOverview;
  specification: ServerSpecification;
}) {
  const inUse = disks.reduce((sum, { total }) => sum + total, 0);
  // Of one drive alone: over several, a mirror would read as space left. Under a tenth is what partitions take.
  const [drive] = drives;
  const rest = drive && drives.length === 1 && drive.size - inUse > drive.size / 10 ? drive.size - inUse : 0;
  return (
    <Block title="Storage" sub={drives.length > 0 && plural(drives.length, 'drive')} level>
      <div className={`divide-y divide-line ${CARD}`}>
        {drives.map((one) => (
          <Part
            key={one.name}
            name={one.model ?? one.name}
            says={
              <>
                {DRIVE[one.kind]}, {formatBytes(one.size)}
                {one.heat && (
                  <>
                    , <Temperature heat={one.heat} />
                  </>
                )}
              </>
            }
            aside={<span className="font-mono text-xs text-neutral-700">{one.name}</span>}
          />
        ))}
        <div className="flex flex-col gap-4 px-4 py-3.5">
          {disks.map((disk) => (
            <Meter key={disk.mount} label={disk.mount} percent={percentOf(disk)}>
              {formatBytes(disk.used)} of {formatBytes(disk.total)}
            </Meter>
          ))}
          {disks.length === 0 && (
            <span className="text-[13px] text-neutral-700">This system does not list its file systems.</span>
          )}
          {disks.length > 0 && rest > 0 && (
            <p className="m-0 text-xs text-neutral-700">
              {formatBytes(rest)} of the drive is outside these file systems.
            </p>
          )}
        </div>
      </div>
    </Block>
  );
}

function Network({ specification: { cards } }: { specification: ServerSpecification }) {
  return (
    <Block title="Network" sub={cards.length > 0 && plural(cards.length, 'card')} level>
      <div className={`divide-y divide-line ${CARD}`}>
        {cards.map((card) => (
          <Part
            key={card.name}
            name={card.model ?? card.name}
            says={[
              card.wireless ? 'Wi-Fi' : 'Wired',
              card.speed_mbps !== null &&
                (card.speed_mbps < 1000 ? `${card.speed_mbps} Mbit/s` : `${card.speed_mbps / 1000} Gbit/s`),
              card.address,
            ]
              .filter(Boolean)
              .join(', ')}
            aside={
              <>
                <span className="font-mono text-xs text-neutral-700">{card.name}</span>
                <Pill tone={card.up ? 'ok' : 'idle'}>{card.up ? 'Connected' : 'Not connected'}</Pill>
              </>
            }
          />
        ))}
        {cards.length === 0 && <Empty>This machine does not list its network cards.</Empty>}
      </div>
    </Block>
  );
}

/** A part of the machine: what it is called, what it is, and its name on the system. */
const Part = ({ name, says, aside }: { name: string; says: ReactNode; aside: ReactNode }) => (
  <div className="flex items-center gap-3 px-4 py-2.5">
    <div className="min-w-0 flex-1">
      <div className="truncate text-[13px]" title={name}>
        {name}
      </div>
      <div className="mt-0.5 text-xs text-neutral-700">{says}</div>
    </div>
    <div className="flex flex-none items-center gap-2">{aside}</div>
  </div>
);
