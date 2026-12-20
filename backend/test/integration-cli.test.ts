import { describe, expect, it } from 'vitest';
import { cliEnv } from '../src/agent/integration-cli';

describe('cliEnv', () => {
  it('passes the CLI its home and PATH and nothing of the daemon', () => {
    const env = cliEnv(
      {
        HOME: '/home/a',
        PATH: '/usr/bin',
        OPS_CONSOLE_TOKEN: 's3cret',
        GH_TOKEN: 'x',
        AWS_SECRET_ACCESS_KEY: 'y',
      },
      'darwin',
    );
    expect(env.HOME).toBe('/home/a');
    expect(env.PATH).toContain('/usr/bin');
    expect(env.PATH).toContain('/opt/homebrew/bin');
    expect(Object.keys(env)).not.toContain('OPS_CONSOLE_TOKEN');
    expect(Object.keys(env)).not.toContain('GH_TOKEN');
    expect(Object.keys(env)).not.toContain('AWS_SECRET_ACCESS_KEY');
    // Linux has no Homebrew folders to add; the user's own bin folder instead.
    const linux = cliEnv({ HOME: '/home/a', PATH: '/usr/bin', GH_TOKEN: 'x' }, 'linux');
    expect(linux.PATH).toContain('/home/a/.local/bin');
    expect(linux.PATH).not.toContain('/opt/homebrew/bin');
    expect(Object.keys(linux)).not.toContain('GH_TOKEN');
  });
});
