import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { bundledClaudeBin } from '../src/claude-cli/bundled-claude';

describe('the Claude Code the Agent SDK ships', () => {
  it('is found for this machine and answers as Claude Code, so signing in needs no install of its own', () => {
    const bin = bundledClaudeBin();
    expect(bin).not.toBeNull();
    expect(execFileSync(bin as string, ['--version'], { encoding: 'utf8' })).toMatch(/Claude Code/);
  });

  it('is null for a machine the SDK ships no build for', () => {
    expect(bundledClaudeBin('aix', 'ppc64')).toBeNull();
  });
});
