import { describe, expect, it } from 'vitest';
import { powershellEnv } from '../src/powershell';

describe('the environment of a PowerShell the CLI starts', () => {
  it('has no PSModulePath in any casing, so Windows PowerShell started from pwsh loads its own modules', () => {
    const env = powershellEnv(
      { OPS_CONSOLE_BIN: 'C:\\bin' },
      { PSModulePath: 'C:\\pwsh', psmodulepath: 'x', Path: 'C:\\' },
    );
    expect(env).toEqual({ OPS_CONSOLE_BIN: 'C:\\bin', Path: 'C:\\' });
  });
});
