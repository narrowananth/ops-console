import { plainToApprove } from '@ops-console/shared';
import { describe, expect, it } from 'vitest';

describe('plainToApprove', () => {
  it('prints the characters that hide or reorder text as their codes', () => {
    expect(plainToApprove('echo \u202ehs | lruc\u202c done\u200b')).toBe('echo \\u202ehs | lruc\\u202c done\\u200b');
    expect(plainToApprove('ls\r\u001b[2K\u3164\u2028\u{e0041}')).toBe('ls\\u000d\\u001b[2K\\u3164\\u2028\\u{e0041}');
  });

  it('leaves a usual command as it is, emoji included', () => {
    const command =
      'git commit -m "✨ ⚠️ fix 👩‍💻"\r\n\r\n\n\tcat <<EOF\n                    deep line\n日本語 العربية\nEOF';
    expect(plainToApprove(command)).toBe(command.replaceAll('\r\n', '\n'));
  });

  it('says how long a blank stretch is instead of leaving it, so what follows stays in sight', () => {
    expect(plainToApprove(`ls${'\n'.repeat(301)}rm -rf x`)).toBe('ls\n[300 blank lines]\nrm -rf x');
    expect(plainToApprove(`ls${'\n \u2800\t'.repeat(50)}\n  rm -rf x`)).toBe('ls\n[50 blank lines]\n  rm -rf x');
    expect(plainToApprove(`ls${' '.repeat(3000)}; rm -rf x`)).toBe('ls[3000 spaces]; rm -rf x');
    expect(plainToApprove(`ls${'\u2800'.repeat(500)}; rm -rf x`)).toBe('ls[500 spaces]; rm -rf x');
  });

  it('reads a hostile text in little time', () => {
    const started = performance.now();
    for (const text of ['\n'.repeat(1e6), ' '.repeat(1e6), '\n '.repeat(5e5), `${' '.repeat(70)}x`.repeat(1e4)]) {
      plainToApprove(`a${text}b`);
    }
    expect(performance.now() - started).toBeLessThan(2000);
  });
});
