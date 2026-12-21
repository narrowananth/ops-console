import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { dropdown, pick } from './dropdown';
import { DAEMON_FILE } from './global-setup';

const daemon: { url: string; token: string } = JSON.parse(readFileSync(DAEMON_FILE, 'utf8'));

/** Records each note the page plays in place of the speaker. */
const STUB_AUDIO = () => {
  const played: number[] = [];
  const peaks: number[] = [];
  (window as unknown as { played: number[]; peaks: number[] }).played = played;
  (window as unknown as { peaks: number[] }).peaks = peaks;
  class Param {
    value = 0;
    setValueAtTime() {}
    linearRampToValueAtTime(value: number) {
      peaks.push(value);
    }
    exponentialRampToValueAtTime() {}
  }
  class Node {
    connect(next: unknown) {
      return next;
    }
  }
  class Oscillator extends Node {
    type = 'sine';
    frequency = new Param();
    start() {
      played.push(this.frequency.value);
    }
    stop() {}
  }
  class Gain extends Node {
    gain = new Param();
  }
  (window as unknown as { AudioContext: unknown }).AudioContext = class {
    state = 'running';
    currentTime = 0;
    destination = new Node();
    createOscillator() {
      return new Oscillator();
    }
    createGain() {
      return new Gain();
    }
    async resume() {}
  };
};

test('Volume sets how loud the sounds are, is kept in the browser, and is off limits in a mode without sound', async ({
  page,
}) => {
  await page.addInitScript(STUB_AUDIO);
  await page.addInitScript(() => {
    if (!localStorage.getItem('ops-console:notify.mode')) localStorage.setItem('ops-console:notify.mode', '"sound"');
  });
  await page.goto(`${daemon.url}/settings?tab=notifications#token=${daemon.token}`);
  const peaks = () => page.evaluate(() => (window as unknown as { peaks: number[] }).peaks);
  const volume = page.getByRole('slider', { name: 'Volume' });
  await expect(volume).toHaveValue('100');

  await page.getByRole('button', { name: 'Play' }).click();
  await expect.poll(peaks).toEqual([0.5, 0.5]);

  await volume.focus();
  for (let press = 0; press < 10; press++) await volume.press('ArrowLeft');
  await expect(volume).toHaveValue('50');
  await expect.poll(() => page.evaluate(() => localStorage.getItem('ops-console:notify.volume'))).toBe('50');
  await page.getByRole('button', { name: 'Play' }).click();
  await expect.poll(async () => (await peaks()).slice(-2)).toEqual([0.25, 0.25]);

  await page.reload();
  await expect(page.getByRole('slider', { name: 'Volume' })).toHaveValue('50');
  await pick(dropdown(page, 'Session notifications'), 'Off');
  await expect(page.getByRole('slider', { name: 'Volume' })).toBeDisabled();
});
