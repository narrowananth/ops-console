import { createHash, randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  EXAMPLE_POLICY,
  type LoadedPolicy,
  ManagedPolicyError,
  manageableSettingSchema,
  type PolicyDocument,
  parsePolicyText,
  policyCheckResultSchema,
  policySummarySchema,
  policyTemplates,
  type Runtime,
} from '@ops-console/shared';
import { z } from 'zod';
import { call } from './daemon-call';

const USAGE = `Usage: ops-console policy show | check <file> | settings | templates <folder> [--policy <file>]`;

/** The first 12 hex digits of the document's SHA-256, as the daemon reports the policy it loaded. */
export function policyFingerprint(document: PolicyDocument): string {
  return createHash('sha256').update(JSON.stringify(document)).digest('hex').slice(0, 12);
}

/** A policy as an administrator reads it: who manages, the settings it manages and its limits. */
export function describePolicy(policy: LoadedPolicy): string {
  const { document } = policy;
  const settings = Object.entries(document.settings ?? {});
  const lines = [
    `Managed by ${document.organization} (${policy.source}, fingerprint ${policyFingerprint(document)}).`,
    ...(document.supportUrl === undefined ? [] : [`Support: ${document.supportUrl}`]),
    '',
    settings.length === 0 ? 'No managed settings.' : 'Settings:',
    ...settings.map(
      ([key, entry]) => `  ${key} = ${JSON.stringify(entry.value)} (${entry.locked ? 'locked' : 'default'})`,
    ),
  ];
  if (document.limits !== undefined) lines.push('', 'Limits:', JSON.stringify(document.limits, null, 2));
  return lines.join('\n');
}

export type PolicyCommandDeps = {
  /** The machine's installed policy; throws `ManagedPolicyError` for one the daemon would refuse. */
  installed(): LoadedPolicy | null;
  /** The running daemon, or null. */
  daemon(): Promise<Runtime | null>;
  log(text: string): void;
  error(text: string): void;
};

/** `policy show|check|settings|templates`. Exit codes: 0 fine, 1 a policy that cannot be used, 2 usage. */
export async function policyCommand(args: string[], deps: PolicyCommandDeps): Promise<number> {
  switch (args[0]) {
    case 'show':
      return show(deps);
    case 'check':
      return args[1] === undefined ? usage(deps) : check(args[1], deps);
    case 'settings':
      return settings(deps);
    case 'templates': {
      const folder = args[1];
      const at = args.indexOf('--policy');
      const policyFile = at === -1 ? undefined : args[at + 1];
      if (folder === undefined || folder.startsWith('--') || (at !== -1 && policyFile === undefined)) {
        return usage(deps);
      }
      return templates(folder, policyFile, deps);
    }
    default:
      return usage(deps);
  }
}

function usage(deps: PolicyCommandDeps): number {
  deps.error(USAGE);
  return 2;
}

async function show(deps: PolicyCommandDeps): Promise<number> {
  let installed: LoadedPolicy | null;
  try {
    installed = deps.installed();
  } catch (error) {
    if (!(error instanceof ManagedPolicyError)) throw error;
    deps.error(error.message);
    return 1;
  }
  deps.log(
    installed === null ? 'No managed policy on this machine. Every setting is yours.' : describePolicy(installed),
  );
  deps.log('');
  deps.log(await runningLine(installed, deps));
  return 0;
}

/** Whether the running daemon loaded the installed policy; a policy deployed since it started waits for a restart. */
async function runningLine(installed: LoadedPolicy | null, deps: PolicyCommandDeps): Promise<string> {
  const runtime = await deps.daemon();
  if (runtime === null) return 'The daemon is not running. The installed policy applies when it starts.';
  const answer = await call(runtime, 'GET', '/policy', policySummarySchema);
  const daemon = `The running daemon (pid ${runtime.pid})`;
  if (!answer.ok) return `${daemon} did not say which policy it loaded: ${answer.message}.`;
  const loaded = answer.data.fingerprint;
  const wanted = installed === null ? null : policyFingerprint(installed.document);
  if (loaded === wanted)
    return installed === null ? `${daemon} runs without a policy.` : `${daemon} loaded this policy.`;
  const what =
    loaded === null
      ? 'no policy'
      : `${answer.data.organization}'s policy from ${answer.data.source} (fingerprint ${loaded})`;
  return `${daemon} loaded ${what}. Run ops-console service restart to apply the installed policy.`;
}

/** Reads a draft by path; null, with the reason printed, when it cannot be used. */
function readDraft(file: string, deps: PolicyCommandDeps): PolicyDocument | null {
  if (!existsSync(file)) {
    deps.error(`No policy file at ${file}.`);
    return null;
  }
  try {
    return parsePolicyText(readFileSync(file, 'utf8'), file);
  } catch (error) {
    if (!(error instanceof ManagedPolicyError)) throw error;
    deps.error(error.message);
    return null;
  }
}

async function check(file: string, deps: PolicyCommandDeps): Promise<number> {
  const document = readDraft(file, deps);
  if (document === null) return 1;
  // Settings keys are registered inside the daemon, so only a running one can check the managed settings.
  if (document.settings !== undefined && Object.keys(document.settings).length > 0) {
    const runtime = await deps.daemon();
    if (runtime === null) {
      deps.log(describePolicy({ source: file, document }));
      deps.log('');
      deps.log('The format is valid. Start the daemon and check again to check the managed settings too.');
      return 0;
    }
    const answer = await call(runtime, 'POST', '/policy/check', policyCheckResultSchema, {
      text: readFileSync(file, 'utf8'),
    });
    if (!answer.ok) {
      deps.error(`The daemon could not check the managed settings: ${answer.message}.`);
      return 1;
    }
    if (!answer.data.ok) {
      deps.error(new ManagedPolicyError(file, answer.data.reason ?? 'it cannot be used').message);
      return 1;
    }
  }
  deps.log(describePolicy({ source: file, document }));
  deps.log('');
  deps.log('This policy is valid.');
  return 0;
}

async function settings(deps: PolicyCommandDeps): Promise<number> {
  const runtime = await deps.daemon();
  if (runtime === null) {
    deps.error('The daemon is not running. Run `ops-console start`: it lists the settings it knows.');
    return 1;
  }
  const answer = await call(runtime, 'GET', '/policy/settings', z.array(manageableSettingSchema));
  if (!answer.ok) {
    deps.error(`Could not read the settings: ${answer.message}.`);
    return 1;
  }
  for (const setting of answer.data) deps.log(`${setting.key} = ${JSON.stringify(setting.default)}`);
  return 0;
}

async function templates(folder: string, policyFile: string | undefined, deps: PolicyCommandDeps): Promise<number> {
  // An empty folder name would write into the current folder, which nobody named.
  if (folder.trim() === '') return usage(deps);
  let document = EXAMPLE_POLICY;
  if (policyFile !== undefined) {
    const draft = readDraft(policyFile, deps);
    if (draft === null) return 1;
    document = draft;
  }
  const written = policyTemplates(document, { profile: randomUUID(), payload: randomUUID() });
  const files: [string, string][] = [
    [path.join(folder, 'windows', 'OpsConsole.admx'), written.admx],
    [path.join(folder, 'windows', 'en-US', 'OpsConsole.adml'), written.adml],
    [path.join(folder, 'macos', 'OpsConsole.mobileconfig'), written.mobileconfig],
  ];
  for (const [file, text] of files) {
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, text);
    deps.log(file);
  }
  return 0;
}
