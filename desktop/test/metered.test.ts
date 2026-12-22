import { describe, expect, it } from 'vitest';
import { isMetered, networkManagerIsMetered, windowsCostIsMetered } from '../src/metered';

describe('metered connections', () => {
  it("reads Windows' connection cost: Fixed and Variable are metered", () => {
    expect(windowsCostIsMetered('Fixed\r\n')).toBe(true);
    expect(windowsCostIsMetered('Variable')).toBe(true);
    expect(windowsCostIsMetered('Unrestricted')).toBe(false);
    expect(windowsCostIsMetered('Unknown')).toBe(false);
  });

  it("reads NetworkManager's Metered: yes and guess-yes are metered", () => {
    expect(networkManagerIsMetered('u 1\n')).toBe(true);
    expect(networkManagerIsMetered('u 3')).toBe(true);
    for (const other of ['u 0', 'u 2', 'u 4', '']) expect(networkManagerIsMetered(other)).toBe(false);
  });

  it('counts macOS and a failed read as unmetered', async () => {
    expect(await isMetered('darwin', async () => 'u 1')).toBe(false);
    expect(
      await isMetered('linux', async () => {
        throw new Error('no busctl');
      }),
    ).toBe(false);
    expect(await isMetered('win32', async () => 'Variable')).toBe(true);
  });
});
