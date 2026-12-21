import { z } from 'zod';

/** How hard one kind of resource is pressed: `severe` is a warning, `elevated` a busy machine that shows nothing. */
export enum PressureLevel {
  None = 'none',
  Elevated = 'elevated',
  Severe = 'severe',
}

/** Most actionable first: memory and disk failures end runs, overload only slows them. */
export const PRESSURE_KINDS = ['memory', 'disk', 'cpu', 'io'] as const;
export type PressureKind = (typeof PRESSURE_KINDS)[number];

const level = z.enum(PressureLevel);

export const resourcesSchema = z.object({
  memory: level,
  cpu: level,
  io: level,
  disk: level,
  /** Free bytes on the data folder's volume, rounded up to an eighth; null when unreadable. */
  disk_free_bytes: z.number().int().nonnegative().nullable(),
  /** Epoch ms each warning began; a kind is absent while it is not severe. */
  severe_since: z.partialRecord(z.enum(PRESSURE_KINDS), z.number().int().nonnegative()),
});
export type Resources = z.infer<typeof resourcesSchema>;

export const CALM_RESOURCES: Resources = {
  memory: PressureLevel.None,
  cpu: PressureLevel.None,
  io: PressureLevel.None,
  disk: PressureLevel.None,
  disk_free_bytes: null,
  severe_since: {},
};

export const reclaimResultSchema = z.object({
  finished_at: z.string(),
  before_bytes: z.number().int().nonnegative(),
  after_bytes: z.number().int().nonnegative(),
  error: z.string().nullable(),
});
export type ReclaimResult = z.infer<typeof reclaimResultSchema>;

export const maintenanceSchema = z.object({
  resources: resourcesSchema,
  keep_awake: z.object({
    /** The `keep_awake_while_agents_work` setting. */
    on: z.boolean(),
    /** This OS has an inhibitor command. */
    supported: z.boolean(),
    /** The inhibitor holds sleep off now. */
    holding: z.boolean(),
  }),
  database: z.object({
    bytes: z.number().int().nonnegative(),
    reclaimable_bytes: z.number().int().nonnegative(),
    /** `reclaimable_bytes` reached `RECLAIM_OFFER_BYTES`. */
    offered: z.boolean(),
    reclaiming: z.boolean(),
    last: reclaimResultSchema.nullable(),
  }),
});
export type Maintenance = z.infer<typeof maintenanceSchema>;

export const KEEP_AWAKE_SETTING = 'keep_awake_while_agents_work';

/** Reclaim is offered, and the doctor recommends it, from this much reclaimable space. */
export const RECLAIM_OFFER_BYTES = 1024 ** 3;

const GiB = 1024 ** 3;
const RANK = { none: 0, elevated: 1, severe: 2 } as const;
/** A level is left only well below where it was entered, so it does not flicker. */
const EXIT_RATIO = 0.4;
const SATURATED_CPU_IDLE = 0.1;
const SHORT_MEMORY_SHARE = 0.1;

/** One reading of the machine; null where this OS, or this reading, has no value. */
export type PressureSample = {
  /** Linux PSI for memory over 10 s, in percent. */
  memorySome: number | null;
  memoryFull: number | null;
  /** Linux MemAvailable over MemTotal. */
  memoryAvailableShare: number | null;
  /** macOS `kern.memorystatus_vm_pressure_level`: 1 normal, 2 warning, 4 critical. */
  darwinMemoryLevel: number | null;
  /** Linux PSI over 60 s, in percent: a minute, so a build's burst is not an overload. */
  cpuSome: number | null;
  ioFull: number | null;
  /** One-minute load average per CPU, where PSI is missing. */
  loadPerCpu: number | null;
  /** Share of CPU time idle since the previous reading. */
  cpuIdle: number | null;
  diskFreeBytes: number | null;
  diskTotalBytes: number | null;
};

export type PressureLevels = Pick<Resources, 'memory' | 'cpu' | 'io' | 'disk'>;

export const CALM_LEVELS: PressureLevels = {
  memory: PressureLevel.None,
  cpu: PressureLevel.None,
  io: PressureLevel.None,
  disk: PressureLevel.None,
};

const worst = (levels: PressureLevel[]): PressureLevel =>
  levels.reduce((left, right) => (RANK[right] > RANK[left] ? right : left), PressureLevel.None);

function grade(previous: PressureLevel, value: number | null, elevated: number, severe: number): PressureLevel {
  if (value === null) return PressureLevel.None;
  const holds = (at: PressureLevel, threshold: number) =>
    value >= (RANK[previous] >= RANK[at] ? threshold * EXIT_RATIO : threshold);
  if (holds(PressureLevel.Severe, severe)) return PressureLevel.Severe;
  return holds(PressureLevel.Elevated, elevated) ? PressureLevel.Elevated : PressureLevel.None;
}

/** Waiting work counts as overload only while the CPUs are nearly all busy, with the same hysteresis. */
function whileCpusBusy(previous: PressureLevel, at: PressureLevel, idle: number): PressureLevel {
  const busy = (level: PressureLevel) =>
    idle < (RANK[previous] >= RANK[level] ? SATURATED_CPU_IDLE / EXIT_RATIO : SATURATED_CPU_IDLE);
  if (at === PressureLevel.Severe && busy(PressureLevel.Severe)) return PressureLevel.Severe;
  return at !== PressureLevel.None && busy(PressureLevel.Elevated) ? PressureLevel.Elevated : PressureLevel.None;
}

/** Free space on a volume: severe below the lower of 5 GiB and 5%, elevated below the lower of 20 GiB and 15%. */
export function diskLevel(previous: PressureLevel, free: number, total: number): PressureLevel {
  const below = (at: PressureLevel, limit: number) => free < (RANK[previous] >= RANK[at] ? limit * 1.25 : limit);
  if (below(PressureLevel.Severe, Math.min(5 * GiB, total * 0.05))) return PressureLevel.Severe;
  return below(PressureLevel.Elevated, Math.min(20 * GiB, total * 0.15)) ? PressureLevel.Elevated : PressureLevel.None;
}

/**
 * The levels after one reading. Host memory PSI counts only while memory is short: a cgroup stalled at its own limit
 * raises it too. A kind this reading could not read keeps its level.
 */
export function nextPressureLevels(previous: PressureLevels, sample: PressureSample): PressureLevels {
  const memoryRead = sample.memorySome !== null || sample.memoryFull !== null || sample.darwinMemoryLevel !== null;
  const hostMemoryCounts = sample.memoryAvailableShare === null || sample.memoryAvailableShare < SHORT_MEMORY_SHARE;
  const memory = memoryRead
    ? worst([
        hostMemoryCounts ? grade(previous.memory, sample.memorySome, 10, Number.POSITIVE_INFINITY) : PressureLevel.None,
        hostMemoryCounts ? grade(previous.memory, sample.memoryFull, 2, 10) : PressureLevel.None,
        sample.darwinMemoryLevel === null
          ? PressureLevel.None
          : sample.darwinMemoryLevel >= 4
            ? PressureLevel.Severe
            : sample.darwinMemoryLevel >= 2
              ? PressureLevel.Elevated
              : PressureLevel.None,
      ])
    : previous.memory;
  const cpu =
    sample.cpuSome !== null
      ? sample.cpuIdle === null
        ? grade(previous.cpu, sample.cpuSome, 25, 60)
        : whileCpusBusy(previous.cpu, grade(previous.cpu, sample.cpuSome, 25, 60), sample.cpuIdle)
      : sample.loadPerCpu !== null && sample.cpuIdle !== null
        ? whileCpusBusy(previous.cpu, grade(previous.cpu, sample.loadPerCpu, 1.5, 3), sample.cpuIdle)
        : previous.cpu;
  const io = sample.ioFull === null ? previous.io : grade(previous.io, sample.ioFull, 10, 30);
  const disk =
    sample.diskFreeBytes === null || sample.diskTotalBytes === null
      ? previous.disk
      : diskLevel(previous.disk, sample.diskFreeBytes, sample.diskTotalBytes);
  return { memory, cpu, io, disk };
}

/** The kinds at `severe`, most actionable first. */
export function warningKinds(resources: Resources): PressureKind[] {
  return PRESSURE_KINDS.filter((kind) => resources[kind] === PressureLevel.Severe);
}

/** Up to an eighth coarser, so ordinary growth does not send an update every reading. */
export function roundCoarsely(bytes: number): number {
  if (!Number.isFinite(bytes) || bytes <= 0) return 0;
  const step = 2 ** Math.max(20, Math.floor(Math.log2(bytes)) - 3);
  return Math.ceil(bytes / step) * step;
}

/** Bytes as the doctor and Settings print them; the unit is picked after rounding, so just under 1 GiB reads 1.00 GiB. */
export function formatBytes(bytes: number): string {
  const mebibytes = (bytes / 1024 ** 2).toFixed(1);
  const kibibytes = Math.ceil(bytes / 1024);
  return Number(mebibytes) >= 1024
    ? `${(bytes / GiB).toFixed(2)} GiB`
    : kibibytes >= 1024
      ? `${mebibytes} MiB`
      : `${kibibytes} KiB`;
}

/**
 * The free space a reclaim needs. `VACUUM` copies the live pages to a temporary file, then writes them again through
 * the write-ahead log beside the database.
 */
export function reclaimSpaceNeeded(liveBytes: number, sameVolume: boolean): { database: number; temp: number } {
  const copy = Math.ceil(liveBytes * 1.1);
  return sameVolume ? { database: 2 * copy, temp: 0 } : { database: copy, temp: copy };
}

/** Where SQLite looks for its temporary folder, in order (`unixTempFileDir`); Windows uses the OS temp folder. */
export function sqliteTempCandidates(
  platform: string,
  env: Record<string, string | undefined>,
  osTemp: string,
): string[] {
  if (platform === 'win32') return [osTemp];
  return [env.SQLITE_TMPDIR, env.TMPDIR, '/var/tmp', '/usr/tmp', '/tmp'].filter(
    (dir): dir is string => dir !== undefined && dir !== '',
  );
}

/** The message a reclaim stops with when the disk is short. */
export function reclaimSpaceMessage(directory: string, neededBytes: number, freeBytes: number): string {
  return `Reclaiming needs ${formatBytes(neededBytes)} of free disk space in ${directory}. ${formatBytes(freeBytes)} is free.`;
}

/** One warning hidden in this browser. */
export const resourceHideSchema = z.object({
  kind: z.enum(PRESSURE_KINDS),
  /** The episode's start; a hide until it clears covers that episode only. */
  since: z.number().nullable(),
  /** When it may show again, epoch ms; null hides it until the episode ends. */
  until: z.number().nullable(),
});
export type ResourceHide = z.infer<typeof resourceHideSchema>;
export const resourceHidesSchema = z.array(resourceHideSchema);

export type HideChoice = 'untilClear' | 'hour' | 'tomorrow';

const HOUR_MS = 3_600_000;

/** The warnings not hidden: a timed hide lasts until its time, one until it clears lasts the episode it saw. */
export function shownWarnings(hides: ResourceHide[], resources: Resources, now: number): PressureKind[] {
  return warningKinds(resources).filter(
    (kind) =>
      !hides.some(
        (hide) =>
          hide.kind === kind &&
          (hide.until === null ? hide.since === (resources.severe_since[kind] ?? null) : now < hide.until),
      ),
  );
}

/** 9:00 the next local day. */
function tomorrowMorning(now: number): number {
  const date = new Date(now);
  // Hour first: advancing a late time can land in a DST gap and roll into the day after.
  date.setHours(9, 0, 0, 0);
  date.setDate(date.getDate() + 1);
  return date.getTime();
}

/**
 * Hides the kinds the notice showed, replacing their older hides and dropping hides that ran out. The kinds come from
 * what was drawn: a hide running out between render and press would otherwise hide a kind never seen.
 */
export function hideWarnings(
  hides: ResourceHide[],
  shown: PressureKind[],
  resources: Resources,
  choice: HideChoice,
  now: number,
): ResourceHide[] {
  const added = shown.map((kind): ResourceHide => {
    const since = resources.severe_since[kind] ?? null;
    return {
      kind,
      since,
      until: choice === 'tomorrow' ? tomorrowMorning(now) : choice === 'hour' || since === null ? now + HOUR_MS : null,
    };
  });
  return [
    ...hides.filter((hide) => !shown.includes(hide.kind) && (hide.until === null ? true : now < hide.until)),
    ...added,
  ];
}
