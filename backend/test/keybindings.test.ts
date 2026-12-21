import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  DEFAULT_KEYBINDINGS,
  evaluateWhen,
  type KeybindingRule,
  mergeWithDefaultKeybindings,
  parseKeybindingShortcut,
  parseKeybindingWhenExpression,
  unknownWhenVariables,
  WS_PROTOCOL,
  type WsEvent,
} from '@ops-console/shared';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { KeybindingsModule } from '../src/keybindings/keybindings.module';
import { removeDir, startTestDaemon, type TestDaemon, tempDir } from './helpers';

const running: { daemon: TestDaemon; dataDir: string }[] = [];
afterEach(async () => {
  for (const { daemon, dataDir } of running.splice(0)) {
    await daemon.stop();
    await removeDir(dataDir);
  }
});

async function start(file?: unknown) {
  const dataDir = await tempDir();
  const filePath = path.join(dataDir, 'keybindings.json');
  if (file !== undefined) await writeFile(filePath, typeof file === 'string' ? file : JSON.stringify(file));
  const daemon = await startTestDaemon({ dataDir, modules: [KeybindingsModule.forRoot()] });
  running.push({ daemon, dataDir });
  const auth = (call: request.Test) => call.set('Authorization', `Bearer ${daemon.token}`);
  return {
    daemon,
    filePath,
    onDisk: async () => JSON.parse(await readFile(filePath, 'utf8')) as unknown[],
    get: () => auth(request(daemon.url).get('/api/keybindings')),
    save: (body: object) => auth(request(daemon.url).post('/api/keybindings')).send(body),
    remove: (body: object) => auth(request(daemon.url).post('/api/keybindings/removals')).send(body),
  };
}

const when = (expression: string, context: Record<string, boolean>) => {
  const tree = parseKeybindingWhenExpression(expression);
  if (!tree) throw new Error(`does not parse: ${expression}`);
  return evaluateWhen(tree, context);
};

describe('when clauses and shortcuts', () => {
  it('reads !, && and || with && binding tighter, and parentheses over both', () => {
    expect(when('a || b && c', { a: true, b: false, c: false })).toBe(true);
    expect(when('(a || b) && c', { a: true, b: false, c: false })).toBe(false);
    expect(when('!a && !(b || c)', { a: false, b: false, c: false })).toBe(true);
    expect(when('!!a', { a: true })).toBe(true);
  });

  it('counts a condition nothing provides as false, and names it as unknown', () => {
    expect(when('somethingElse', {})).toBe(false);
    expect(when('!somethingElse', {})).toBe(true);
    expect(unknownWhenVariables(parseKeybindingWhenExpression('terminalFocus && zeta || alpha') ?? undefined)).toEqual([
      'alpha',
      'zeta',
    ]);
  });

  it('refuses a clause that does not parse', () => {
    for (const bad of ['', 'a &&', '(a', 'a)', 'a & b', 'a b', '&&']) {
      expect(parseKeybindingWhenExpression(bad)).toBeNull();
    }
  });

  it('reads modifiers in any order and spelling, and mod++ as the + key', () => {
    expect(parseKeybindingShortcut('Shift+MOD+K')).toEqual({
      key: 'k',
      metaKey: false,
      ctrlKey: false,
      shiftKey: true,
      altKey: false,
      modKey: true,
    });
    expect(parseKeybindingShortcut('cmd+option+esc')).toMatchObject({ key: 'escape', metaKey: true, altKey: true });
    expect(parseKeybindingShortcut('mod++')).toMatchObject({ key: '+', modKey: true });
    expect(parseKeybindingShortcut('mod+')).toBeNull();
    expect(parseKeybindingShortcut('a+b')).toBeNull();
    expect(parseKeybindingShortcut('shift')).toBeNull();
  });

  it('drops every default of a command the operator set, and keeps the newest 256 rules', () => {
    const merged = mergeWithDefaultKeybindings([{ key: 'mod+g', command: 'workspace.focusNext' }]);
    expect(merged.filter((rule) => rule.command === 'workspace.focusNext')).toEqual([
      { key: 'mod+g', command: 'workspace.focusNext' },
    ]);
    expect(merged.at(-1)).toEqual({ key: 'mod+g', command: 'workspace.focusNext' });
    const many: KeybindingRule[] = Array.from({ length: 300 }, (_, at) => ({ key: `f${at}`, command: 'diff.toggle' }));
    const kept = mergeWithDefaultKeybindings(many);
    expect(kept).toHaveLength(256);
    expect(kept.at(-1)?.key).toBe('f299');
  });
});

describe('keybindings.json', () => {
  it('writes the defaults when there is no file, and serves them with the file path', async () => {
    const ctx = await start();
    expect(await ctx.onDisk()).toEqual(DEFAULT_KEYBINDINGS);
    const { status, body } = await ctx.get();
    expect(status).toBe(200);
    expect(body.data).toEqual({ rules: DEFAULT_KEYBINDINGS, issues: [], path: ctx.filePath });
  });

  it('adds new defaults in front of the operator rules, leaving a command they set and a shortcut they took', async () => {
    const own = [
      { key: 'mod+g', command: 'terminal.toggle' },
      // The default for diff.toggle sits on mod+d when !terminalFocus; this takes that very shortcut.
      { key: 'mod+d', command: 'appearance.cycle', when: '!terminalFocus' },
    ];
    const ctx = await start(own);
    const disk = (await ctx.onDisk()) as KeybindingRule[];
    expect(disk.slice(-2)).toEqual(own);
    expect(disk.filter((rule) => rule.command === 'terminal.toggle')).toEqual([own[0]]);
    expect(disk.some((rule) => rule.command === 'diff.toggle')).toBe(false);
    expect(disk.some((rule) => rule.command === 'sidebar.toggle')).toBe(true);

    const rules: KeybindingRule[] = (await ctx.get()).body.data.rules;
    expect(rules.filter((rule) => rule.command === 'terminal.toggle')).toEqual([own[0]]);
  });

  it('ignores and reports invalid entries, adds no defaults then, and keeps them through a save', async () => {
    const typo = { key: 'mod+k', command: 'no.such.command' };
    const badWhen = { key: 'mod+l', command: 'diff.toggle', when: 'a &&' };
    const ctx = await start([typo, { key: 'mod+g', command: 'terminal.toggle' }, badWhen]);
    const { body } = await ctx.get();
    expect(body.data.issues.map((issue: { kind: string; index: number }) => [issue.kind, issue.index])).toEqual([
      ['keybindings.invalid-entry', 0],
      ['keybindings.invalid-entry', 2],
    ]);
    expect(await ctx.onDisk()).toHaveLength(3);
    expect(body.data.rules.filter((rule: KeybindingRule) => rule.command === 'diff.toggle')).toEqual(
      DEFAULT_KEYBINDINGS.filter((rule) => rule.command === 'diff.toggle'),
    );

    await ctx.save({ key: 'mod+shift+s', command: 'session.stop' });
    const disk = await ctx.onDisk();
    expect(disk).toContainEqual(typo);
    expect(disk).toContainEqual(badWhen);
    expect(disk.at(-1)).toEqual({ key: 'mod+shift+s', command: 'session.stop' });
  });

  it('runs on the defaults when the file is not a JSON array, and refuses to save over it', async () => {
    const ctx = await start('{ not json');
    const { body } = await ctx.get();
    expect(body.data.rules).toEqual(DEFAULT_KEYBINDINGS);
    expect(body.data.issues).toEqual([{ kind: 'keybindings.malformed-config', message: expect.any(String) }]);
    const saved = await ctx.save({ key: 'mod+g', command: 'diff.toggle' });
    expect(saved.status).toBe(409);
    expect(saved.body.error.code).toBe('invalid_state');
    expect(await readFile(ctx.filePath, 'utf8')).toBe('{ not json');
  });
});

describe('saving from Settings › Keybindings', () => {
  it('unassigns one default and keeps the command’s other defaults', async () => {
    const ctx = await start([]);
    const { status, body } = await ctx.save({
      key: 'f6',
      command: 'workspace.focusNext',
      when: 'false',
      replace: { key: 'f6', command: 'workspace.focusNext' },
    });
    expect(status).toBe(200);
    const next = body.data.rules.filter((rule: KeybindingRule) => rule.command === 'workspace.focusNext');
    expect(next).toEqual([
      { key: 'mod+f6', command: 'workspace.focusNext' },
      { key: 'f6', command: 'workspace.focusNext', when: 'false' },
    ]);
  });

  it('writes a command’s other defaults beside its first saved rule, so they stay in force', async () => {
    // An unreadable entry stops the start from writing the defaults into the file.
    const ctx = await start([{ key: 'mod+k', command: 'no.such.command' }]);
    await ctx.save({
      key: 'f6',
      command: 'workspace.focusNext',
      when: 'false',
      replace: { key: 'f6', command: 'workspace.focusNext' },
    });
    const { body } = await ctx.get();
    expect(body.data.rules.filter((rule: KeybindingRule) => rule.command === 'workspace.focusNext')).toEqual([
      { key: 'mod+f6', command: 'workspace.focusNext' },
      { key: 'f6', command: 'workspace.focusNext', when: 'false' },
    ]);
  });

  it('replaces a rule however it is spelled, and resets it to the default', async () => {
    const ctx = await start([{ key: 'cmd+g', command: 'terminal.toggle', when: 'a&&b' }]);
    await ctx.save({
      key: 'mod+h',
      command: 'terminal.toggle',
      replace: { key: 'meta+g', command: 'terminal.toggle', when: 'a && b' },
    });
    const terminal = (await ctx.onDisk()).filter((rule) => (rule as KeybindingRule).command === 'terminal.toggle');
    expect(terminal).toEqual([{ key: 'mod+h', command: 'terminal.toggle' }]);

    await ctx.save({ key: 'mod+j', command: 'terminal.toggle', replace: { key: 'mod+h', command: 'terminal.toggle' } });
    const { body } = await ctx.get();
    expect(body.data.rules.filter((rule: KeybindingRule) => rule.command === 'terminal.toggle')).toEqual([
      { key: 'mod+j', command: 'terminal.toggle' },
    ]);
  });

  it('removes a rule the operator added', async () => {
    const ctx = await start([{ key: 'mod+g', command: 'terminal.toggle' }]);
    const { body } = await ctx.remove({ key: 'mod+g', command: 'terminal.toggle' });
    expect(body.data.rules.filter((rule: KeybindingRule) => rule.command === 'terminal.toggle')).toEqual(
      DEFAULT_KEYBINDINGS.filter((rule) => rule.command === 'terminal.toggle'),
    );
  });

  it("takes a shortcut for a Repo's Action as script.<id>.run", async () => {
    const ctx = await start([]);
    const answer = await ctx.save({ key: 'mod+shift+d', command: 'script.dev.run' });
    expect(answer.status).toBe(200);
    expect(await ctx.onDisk()).toContainEqual({ key: 'mod+shift+d', command: 'script.dev.run' });
  });

  it('refuses a key or clause it cannot read, and a command it does not know', async () => {
    const ctx = await start([]);
    for (const body of [
      { key: 'mod+', command: 'diff.toggle' },
      { key: 'mod+g', command: 'diff.toggle', when: '(a' },
      { key: 'mod+g', command: 'nothing.here' },
      { key: 'mod+g', command: 'script.Dev Server.run' },
      { key: 'mod+g', command: 'script.a-very-long-action-id-past-24.run' },
    ]) {
      const answer = await ctx.save(body);
      expect(answer.status).toBe(400);
      expect(answer.body.error.code).toBe('validation_failed');
    }
    expect(await ctx.onDisk()).toEqual(DEFAULT_KEYBINDINGS);
  });
});

describe('edits by hand', () => {
  it('apply once saved, and the browsers hear of them', async () => {
    const ctx = await start([]);
    const socket = new WebSocket(`${ctx.daemon.url.replace('http', 'ws')}/ws`, [WS_PROTOCOL, ctx.daemon.token]);
    const heard: WsEvent[] = [];
    socket.on('message', (raw) => heard.push(JSON.parse(String(raw))));
    await new Promise((resolve) => socket.once('open', resolve));

    await writeFile(ctx.filePath, JSON.stringify([{ key: 'mod+g', command: 'diff.toggle' }]));
    await expect
      .poll(async () =>
        (await ctx.get()).body.data.rules.filter((rule: KeybindingRule) => rule.command === 'diff.toggle'),
      )
      .toEqual([{ key: 'mod+g', command: 'diff.toggle' }]);
    await expect.poll(() => heard.some((event) => event.event === 'keybindings.changed')).toBe(true);
    socket.close();
  });
});
