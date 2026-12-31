import {
  ContainerEngine,
  type Heat,
  type Server,
  type ServerContainer,
  type ServerOverview,
} from '@ops-console/shared';
import { fullestDisk, percentOf, plural } from './figures';
import type { ServerTab } from './server-tabs';

/** Something on a Server the operator may want to act on. */
export type Concern = {
  id: string;
  tone: 'bad' | 'warn' | 'info';
  title: string;
  text: string;
  /** The tab that shows it, when one does. */
  tab: Extract<ServerTab, 'specification' | 'workloads'> | null;
  /** What Ask the agent fills in. */
  prompt: string;
};

const FULL = 90;
const FILLING = 80;

const named = (names: string[]): string =>
  names.length > 3 ? `${names.slice(0, 3).join(', ')} and ${names.length - 3} more` : names.join(', ');

/** How a container ends by itself when its work is done, and how Stop ends one: by SIGTERM, or SIGKILL after a wait. */
const ENDED_WELL = /^Exited \((0|137|143)\)/;
export const failed = ({ state, status }: ServerContainer) =>
  state === 'dead' || (state === 'exited' && !ENDED_WELL.test(status));
const struggling = ({ state, status }: ServerContainer) => state === 'restarting' || status.includes('(unhealthy)');

/** What the last check of a Server says needs a look, worst first. */
export function concernsOf({ name, overview }: Server): Concern[] {
  if (overview === null) return [];
  const all = [
    disk(overview),
    memory(overview),
    load(overview),
    ...heat(overview),
    ...containers(overview),
    services(overview),
    restart(overview),
    updates(overview),
    engine(overview),
  ].filter((one) => one !== null);
  const order = ['bad', 'warn', 'info'];
  return all
    .map((one) => ({ ...one, prompt: `On the Server ${name}: ${one.prompt}` }))
    .sort((a, b) => order.indexOf(a.tone) - order.indexOf(b.tone));
}

function disk(overview: ServerOverview): Concern | null {
  const fullest = fullestDisk(overview);
  const used = fullest === null ? 0 : percentOf(fullest);
  if (fullest === null || used < FILLING) return null;
  return {
    id: 'disk',
    tone: used >= FULL ? 'bad' : 'warn',
    title: `Disk ${fullest.mount} is ${Math.round(used)}% full`,
    text: 'Programs fail when they cannot write.',
    tab: 'specification',
    prompt: `the disk ${fullest.mount} is ${Math.round(used)}% full. Find what takes the space and tell me what is safe to remove.`,
  };
}

function memory({ memory: amount }: ServerOverview): Concern | null {
  if (amount === null || percentOf(amount) < FULL) return null;
  return {
    id: 'memory',
    tone: 'bad',
    title: `Memory is ${Math.round(percentOf(amount))}% used`,
    text: 'The system ends programs when none is left.',
    tab: null,
    prompt: 'memory is nearly full. Find which programs take it and tell me what to do.',
  };
}

/** Over five minutes: one busy moment is no concern. */
function load({ load: averages, cpus }: ServerOverview): Concern | null {
  const five = averages?.[1];
  if (five === undefined || cpus === null || five <= cpus) return null;
  return {
    id: 'load',
    tone: 'warn',
    title: `Load is ${five.toFixed(1)} on ${plural(cpus, 'thread')}`,
    text: 'Work has been waiting for the CPU or a disk for five minutes.',
    tab: null,
    prompt: 'the load is higher than its processor can take. Find what causes it.',
  };
}

export const isHot = (heat: Heat | null): boolean => heat !== null && heat.high !== null && heat.celsius >= heat.high;

function heat({ specification }: ServerOverview): Concern[] {
  if (specification === null) return [];
  const parts = [
    { id: 'heat', name: 'The processor', heat: specification.heat },
    ...specification.drives.map((drive) => ({
      id: `heat-${drive.name}`,
      name: `Drive ${drive.name}`,
      heat: drive.heat,
    })),
  ];
  return parts
    .filter((one) => isHot(one.heat))
    .map(({ id, name, heat: now }) => ({
      id,
      tone: 'warn',
      title: `${name} is at ${now?.celsius} °C`,
      text: `Its maker calls ${now?.high} °C high. It slows down to cool off.`,
      tab: 'specification',
      prompt: `${name.toLowerCase()} is at ${now?.celsius} °C, and its maker calls ${now?.high} °C high. Find what keeps it busy and tell me how to cool it.`,
    }));
}

function containers({ containers: all }: ServerOverview): Concern[] {
  const groups = [
    { id: 'struggling', list: all.filter(struggling), says: 'unhealthy or restarting' },
    { id: 'failed', list: all.filter(failed), says: 'stopped with an error' },
  ];
  return groups
    .filter(({ list }) => list.length > 0)
    .map(({ id, list, says }) => {
      const names = list.map((one) => one.name);
      return {
        id: `containers-${id}`,
        tone: 'bad',
        title: `${plural(list.length, 'container')} ${says}`,
        text: named(names),
        tab: 'workloads',
        prompt: `the ${names.length === 1 ? 'container' : 'containers'} ${named(names)} ${names.length === 1 ? 'is' : 'are'} ${says}. Read the logs and tell me why.`,
      };
    });
}

function services({ failed_services: names }: ServerOverview): Concern | null {
  if (names.length === 0) return null;
  return {
    id: 'services',
    tone: 'warn',
    title: `${plural(names.length, 'service')} failed`,
    text: named(names),
    tab: 'workloads',
    prompt: `the systemd ${names.length === 1 ? 'service' : 'services'} ${named(names)} failed. Read the journal and tell me why.`,
  };
}

function restart({ restart_needed: needed }: ServerOverview): Concern | null {
  if (!needed) return null;
  return {
    id: 'restart',
    tone: 'warn',
    title: 'A restart is needed',
    text: 'An installed update takes effect after the machine restarts.',
    tab: 'specification',
    prompt: 'an update waits for a restart. Tell me which one, and what stops for how long if I restart it now.',
  };
}

function updates({ updates: waiting }: ServerOverview): Concern | null {
  if (waiting === null || waiting === 0) return null;
  return {
    id: 'updates',
    tone: 'info',
    title: `${plural(waiting, 'update')} waiting`,
    text: 'Packages the system can install now.',
    tab: 'specification',
    prompt:
      'list the updates that wait, the security ones first, and tell me which could break something. Install nothing yet.',
  };
}

function engine({ engine: state }: ServerOverview): Concern | null {
  if (state !== ContainerEngine.Denied && state !== ContainerEngine.Stopped) return null;
  const denied = state === ContainerEngine.Denied;
  return {
    id: 'engine',
    tone: 'info',
    title: denied ? 'Containers are hidden from this user' : 'Docker is not running',
    text: denied ? 'The user it signs in with may not use Docker.' : 'Docker is installed, and its service is stopped.',
    tab: 'workloads',
    prompt: denied
      ? 'the user it signs in with may not use Docker. Tell me how to allow it.'
      : 'Docker is installed and not running. Find out why.',
  };
}
