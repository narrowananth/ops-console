import { readFileSync, writeFileSync } from 'node:fs';
import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { type MicrosoftApp, NpxMicrosoft365 } from '../../src/connectors/microsoft-365';
import { writeWhole } from './whole-file.mjs';

export type FakeMicrosoft365State = {
  /** Each app's own saved sign-in, in its own token file. */
  signedIn: Record<MicrosoftApp, boolean>;
  email: string;
  prompt: 'msal' | 'reordered' | 'none';
  /** The device code the next `--login` prints. */
  code: string;
  /** Where the device code message is cut in two writes, and how long apart they come. */
  split: number;
  gap: number;
  /**
   * Set by a test to end a waiting `--login`: signed in, refused by the tenant, signed in but not saved, or `npx`
   * failing to fetch the package.
   */
  finish: null | 'ok' | 'refuse' | 'unsaved' | 'npm';
  /** `graph`: signed in, but Graph did not answer. */
  verify: 'ok' | 'crash' | 'graph' | 'hang';
  logout: 'ok' | 'fail';
  /** Every command ignores SIGTERM. */
  ignoreTerm: boolean;
  /** The arguments of each run of the server's command. */
  runs: string[][];
  /** The token file each run was handed in `MS365_MCP_TOKEN_CACHE_PATH`. */
  tokenFiles: string[];
  /** The process id of each `--login`. */
  logins: number[];
};

/** Softeria's server as `ms-365.mjs` plays it: the real `NpxMicrosoft365` runs that script in place of `npx`. */
export class FakeMicrosoft365 {
  private constructor(
    private readonly file: string,
    readonly cli: NpxMicrosoft365,
    /** The folder the app's token files sit under, in place of the home folder. */
    readonly home: string,
  ) {}

  /** `signInMs` shortens how long a `--login` may wait, `commandMs` any other command. */
  static async start(signInMs?: number, commandMs?: number): Promise<FakeMicrosoft365> {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'fake-ms365-'));
    const file = path.join(dir, 'state.json');
    const state: FakeMicrosoft365State = {
      signedIn: { outlook: false, teams: false },
      email: 'operator@example.com',
      prompt: 'msal',
      code: 'FX7Q2M9KD',
      split: 40,
      gap: 20,
      finish: null,
      verify: 'ok',
      logout: 'ok',
      ignoreTerm: false,
      runs: [],
      tokenFiles: [],
      logins: [],
    };
    writeFileSync(file, JSON.stringify(state));
    const cli = new NpxMicrosoft365({
      command: process.execPath,
      args: [path.join(import.meta.dirname, 'ms-365.mjs')],
      env: { MS365_FAKE_STATE: file },
      home: dir,
      ...(signInMs === undefined ? {} : { signInMs }),
      ...(commandMs === undefined ? {} : { commandMs }),
    });
    return new FakeMicrosoft365(file, cli, dir);
  }

  state(): FakeMicrosoft365State {
    return JSON.parse(readFileSync(this.file, 'utf8'));
  }

  set(patch: Partial<FakeMicrosoft365State>): void {
    writeWhole(this.file, JSON.stringify({ ...this.state(), ...patch }));
  }
}
