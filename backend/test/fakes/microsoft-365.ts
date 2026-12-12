import { readFileSync, writeFileSync } from 'node:fs';
import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { NpxMicrosoft365 } from '../../src/connectors/microsoft-365';

export type FakeMicrosoft365State = {
  signedIn: boolean;
  email: string;
  prompt: 'msal' | 'reordered' | 'none';
  /** Set by a test to end a waiting `--login`: signed in, or refused by the tenant. */
  finish: null | 'ok' | 'refuse';
  verify: 'ok' | 'crash';
  logout: 'ok' | 'fail';
  /** The arguments of each run of the server's command. */
  runs: string[][];
};

/** Softeria's server as `ms-365.mjs` plays it: the real `NpxMicrosoft365` runs that script in place of `npx`. */
export class FakeMicrosoft365 {
  private constructor(
    private readonly file: string,
    readonly cli: NpxMicrosoft365,
  ) {}

  /** `signInMs` shortens how long a `--login` may wait. */
  static async start(signInMs?: number): Promise<FakeMicrosoft365> {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'fake-ms365-'));
    const file = path.join(dir, 'state.json');
    const state: FakeMicrosoft365State = {
      signedIn: false,
      email: 'operator@example.com',
      prompt: 'msal',
      finish: null,
      verify: 'ok',
      logout: 'ok',
      runs: [],
    };
    writeFileSync(file, JSON.stringify(state));
    const cli = new NpxMicrosoft365({
      command: process.execPath,
      args: [path.join(import.meta.dirname, 'ms-365.mjs')],
      env: { MS365_FAKE_STATE: file },
      ...(signInMs === undefined ? {} : { signInMs }),
    });
    return new FakeMicrosoft365(file, cli);
  }

  state(): FakeMicrosoft365State {
    return JSON.parse(readFileSync(this.file, 'utf8'));
  }

  set(patch: Partial<FakeMicrosoft365State>): void {
    writeFileSync(this.file, JSON.stringify({ ...this.state(), ...patch }));
  }
}
