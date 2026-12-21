import { QUIT_DOUBLE_PRESS_MS, QUIT_HOLD_MS, type QuitShortcutHint, QuitShortcutMode } from '@ops-console/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeQuitShortcutHandler, type QuitKeyInput } from '../src/quit-hold';

const press = (overrides: Partial<QuitKeyInput> = {}): QuitKeyInput => ({
  type: 'keyDown',
  key: 'q',
  code: 'KeyQ',
  meta: true,
  control: false,
  alt: false,
  shift: false,
  isAutoRepeat: false,
  ...overrides,
});

function harness(
  options: { mode?: QuitShortcutMode; platform?: NodeJS.Platform; getMode?: () => Promise<QuitShortcutMode> } = {},
) {
  const hints: QuitShortcutHint[] = [];
  const concealWindow = vi.fn();
  const quit = vi.fn();
  const preventDefault = vi.fn();
  const handler = makeQuitShortcutHandler({
    platform: options.platform ?? 'darwin',
    getMode: options.getMode ?? (() => Promise.resolve(options.mode ?? QuitShortcutMode.Hold)),
    notify: (hint) => hints.push(hint),
    concealWindow,
    quit,
  });
  const send = async (input: QuitKeyInput) => {
    handler({ preventDefault }, input);
    await Promise.resolve();
    await Promise.resolve();
  };
  /** Key repeats every `every` ms for `ms`. */
  const holdFor = async (ms: number, every = 100) => {
    for (let elapsed = 0; elapsed < ms; elapsed += every) {
      vi.advanceTimersByTime(every);
      await send(press({ isAutoRepeat: true }));
    }
  };
  return { hints, concealWindow, quit, preventDefault, send, holdFor };
}

describe('the quit shortcut', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('Hold: shows the hint, hides the window once held long enough, and quits as Q comes up', async () => {
    const run = harness();
    await run.send(press());
    expect(run.hints).toEqual([{ state: 'down', mode: QuitShortcutMode.Hold }]);
    expect(run.preventDefault).toHaveBeenCalled();
    await run.holdFor(QUIT_HOLD_MS + 200);
    expect(run.concealWindow).toHaveBeenCalledTimes(1);
    expect(run.quit).not.toHaveBeenCalled();
    await run.send(press({ type: 'keyUp' }));
    expect(run.quit).toHaveBeenCalledTimes(1);
  });

  it('Hold: a short press does not quit, and the hint goes when the keys come up', async () => {
    const run = harness();
    await run.send(press());
    await run.holdFor(QUIT_HOLD_MS - 400);
    await run.send(press({ type: 'keyUp' }));
    vi.advanceTimersByTime(5000);
    expect(run.quit).not.toHaveBeenCalled();
    expect(run.hints).toEqual([{ state: 'down', mode: QuitShortcutMode.Hold }, { state: 'up' }]);
  });

  it('Hold: quits after a quiet spell when macOS never sends Q coming up', async () => {
    const run = harness();
    await run.send(press());
    await run.holdFor(QUIT_HOLD_MS + 200);
    await run.send(press({ type: 'keyUp', key: 'Meta', code: 'MetaLeft' }));
    expect(run.quit).not.toHaveBeenCalled();
    vi.advanceTimersByTime(700);
    expect(run.quit).toHaveBeenCalledTimes(1);
  });

  it('Hold: a quick second press does not quit', async () => {
    const run = harness();
    await run.send(press());
    await run.send(press({ type: 'keyUp' }));
    vi.advanceTimersByTime(QUIT_DOUBLE_PRESS_MS - 100);
    await run.send(press());
    await run.send(press({ type: 'keyUp' }));
    expect(run.quit).not.toHaveBeenCalled();
  });

  it('Double press: quits on a second press within 500 ms, not after', async () => {
    const run = harness({ mode: QuitShortcutMode.DoublePress });
    await run.send(press());
    await run.send(press({ type: 'keyUp' }));
    vi.advanceTimersByTime(QUIT_DOUBLE_PRESS_MS - 100);
    await run.send(press());
    expect(run.quit).toHaveBeenCalledTimes(1);
    expect(run.hints).toEqual([{ state: 'down', mode: QuitShortcutMode.DoublePress }, { state: 'up' }]);

    const late = harness({ mode: QuitShortcutMode.DoublePress });
    await late.send(press());
    await late.send(press({ type: 'keyUp' }));
    vi.advanceTimersByTime(QUIT_DOUBLE_PRESS_MS + 100);
    expect(late.hints.at(-1)).toEqual({ state: 'up' });
    await late.send(press());
    expect(late.quit).not.toHaveBeenCalled();
  });

  it('Direct: quits at once, even when the keys come up before the setting is read', async () => {
    let resolve: ((mode: QuitShortcutMode) => void) | undefined;
    const run = harness({ getMode: () => new Promise((settle) => (resolve = settle)) });
    await run.send(press());
    await run.send(press({ type: 'keyUp' }));
    resolve?.(QuitShortcutMode.Direct);
    await Promise.resolve();
    await Promise.resolve();
    expect(run.quit).toHaveBeenCalledTimes(1);
    expect(run.hints).toEqual([]);
  });

  it('drops the setting read of a press a newer one replaced', async () => {
    const resolvers: ((mode: QuitShortcutMode) => void)[] = [];
    const run = harness({ getMode: () => new Promise((settle) => resolvers.push(settle)) });
    await run.send(press());
    await run.send(press({ type: 'keyUp' }));
    vi.advanceTimersByTime(QUIT_DOUBLE_PRESS_MS + 100);
    await run.send(press());
    resolvers[0]?.(QuitShortcutMode.Direct);
    await Promise.resolve();
    await Promise.resolve();
    expect(run.quit).not.toHaveBeenCalled();
    resolvers[1]?.(QuitShortcutMode.Hold);
    await run.holdFor(QUIT_HOLD_MS + 200);
    await run.send(press({ type: 'keyUp' }));
    expect(run.quit).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['й', 'KeyQ', true],
    ['q', 'KeyA', true],
    ['a', 'KeyQ', false],
    ["'", 'KeyQ', false],
  ] as const)('reads Ctrl+%s (%s) by its letter, then by its place', async (key, code, holds) => {
    const run = harness({ platform: 'linux' });
    await run.send(press({ key, code, meta: false, control: true }));
    expect(run.preventDefault).toHaveBeenCalledTimes(holds ? 1 : 0);
    expect(run.hints).toEqual(holds ? [{ state: 'down', mode: QuitShortcutMode.Hold }] : []);
  });

  it.each(['darwin', 'linux'] as const)('leaves the keys alone on %s with another modifier held', async (platform) => {
    const run = harness({ platform, mode: QuitShortcutMode.Direct });
    await run.send(press({ meta: true, control: true }));
    expect(run.preventDefault).not.toHaveBeenCalled();
    expect(run.quit).not.toHaveBeenCalled();
  });
});
