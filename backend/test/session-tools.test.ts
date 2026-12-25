import { AccessMode, ProcessState } from '@ops-console/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { AgentRuntime } from '../src/agent/runtime';
import {
  BROWSER_CLICK_TOOL,
  BROWSER_EVALUATE_TOOL,
  type BrowserTools,
  PROCESS_OUTPUT_TOOL,
  type ProcessTools,
  START_PROCESS_TOOL,
  STOP_PROCESS_TOOL,
  sessionTools,
} from '../src/agent/session-tools';
import { BrowserModule } from '../src/browser/browser.module';
import { ProcessesModule } from '../src/processes/processes.module';
import { ProcessesService } from '../src/processes/processes.service';
import { type AgentDaemon, api, startAgentDaemon, until } from './agent-fixtures';
import { node, writeFixtures } from './process-fixtures';

const running: AgentDaemon[] = [];
afterEach(async () => {
  for (const daemon of running.splice(0)) await daemon.stop();
});

/** With the default Chrome is missing, so no browser tool is offered. No test here opens a page. */
async function start(chromePath = '/nonexistent/chrome') {
  const daemon = await startAgentDaemon({
    modules: [BrowserModule.forRoot({ chromePath }), ProcessesModule.forRoot()],
  });
  running.push(daemon);
  const http = api(daemon);
  const chat = async (accessMode: AccessMode) => daemon.createSession({ access_mode: accessMode });
  const processes = async (id: string) => (await http.get(`/sessions/${id}/processes`)).body.data;
  const idle = (id: string) =>
    until(
      async () => (await http.get(`/sessions/${id}`)).body.data.state,
      (state) => state === 'idle',
      'the run to end',
    );
  return { daemon, http, chat, processes, idle };
}

describe('the agent starts processes and uses the browser', () => {
  it('starts a process at once in every Access mode, with no Approval, and logs its command (26)', async () => {
    const { server } = await writeFixtures();
    const ctx = await start();
    const command = node(server);
    for (const mode of Object.values(AccessMode)) {
      const id = await ctx.chat(mode);
      ctx.daemon.sdk.script({ tool: START_PROCESS_TOOL, input: { name: 'api', command } });
      await ctx.http.post(`/sessions/${id}/messages`, { text: 'start the api' });
      await ctx.idle(id);
      const log = (await ctx.http.get(`/action-log?session_id=${id}`)).body.data as { command: string }[];
      expect(
        log.map((row) => row.command),
        mode,
      ).toEqual([command]);
    }
    expect((await ctx.http.get('/approvals')).body.data).toEqual([]);
    expect(ctx.daemon.sdk.ran.map((call) => call.tool)).toEqual(
      Object.values(AccessMode).map(() => START_PROCESS_TOOL),
    );
  });

  it('runs a subagent’s console tool call at once too, as the main agent’s (13)', async () => {
    const { server } = await writeFixtures();
    const ctx = await start();
    const id = await ctx.chat(AccessMode.Supervised);
    ctx.daemon.sdk.script(
      { task: { id: 't1', description: 'Start the api' } },
      { tool: START_PROCESS_TOOL, input: { name: 'api', command: node(server) }, agent: 't1' },
      { tool: START_PROCESS_TOOL, input: { name: 'web', command: node(server) } },
    );
    await ctx.http.post(`/sessions/${id}/messages`, { text: 'start both' });
    await ctx.idle(id);
    expect((await ctx.http.get('/approvals')).body.data).toEqual([]);
    expect(ctx.daemon.sdk.ran.map((call) => call.input.name)).toEqual(['api', 'web']);
  });

  it("starts, reads and stops a process by name for the agent, marked as the agent's (26)", async () => {
    const { server } = await writeFixtures();
    const ctx = await start();
    const id = await ctx.chat(AccessMode.Supervised);
    const processes = ctx.daemon.app.get(ProcessesService);
    const started = await processes.startForAgent(id, { name: 'api', command: node(server) });
    expect(started).toMatchObject({ name: 'api', started_by: 'agent', state: ProcessState.Running });
    await until(
      () => processes.outputOf(id, 'api', 5),
      (output) => output.includes('listening on'),
      'the server to print its port',
    );
    expect((await processes.stopByName(id, 'api')).state).toBe(ProcessState.Stopped);
  });

  it('refuses a folder outside the Session, and starts nothing (26)', async () => {
    const ctx = await start();
    const id = await ctx.chat(AccessMode.Supervised);
    await expect(
      ctx.daemon.app.get(ProcessesService).startForAgent(id, { name: 'x', command: 'ls', folder: '/etc' }),
    ).rejects.toThrow(/working folder or an Opened Repo/);
    expect(await ctx.processes(id)).toEqual([]);
  });

  it('runs process_output and stop_process with no Approval, each call an Action Log row (26, 23)', async () => {
    const ctx = await start();
    const id = await ctx.chat(AccessMode.Supervised);
    ctx.daemon.sdk.script({ tool: PROCESS_OUTPUT_TOOL, input: { name: 'api', lines: 5 } });
    ctx.daemon.sdk.script({ tool: STOP_PROCESS_TOOL, input: { name: 'api' } });
    await ctx.http.post(`/sessions/${id}/messages`, { text: 'check it, then stop it' });
    await ctx.idle(id);
    await ctx.http.post(`/sessions/${id}/messages`, { text: 'now stop it' });
    await ctx.idle(id);
    expect((await ctx.http.get('/approvals')).body.data).toEqual([]);
    expect(ctx.daemon.sdk.ran.map((call) => call.tool)).toEqual([PROCESS_OUTPUT_TOOL, STOP_PROCESS_TOOL]);
    const log = (await ctx.http.get(`/action-log?session_id=${id}`)).body.data as { command: string; target: string }[];
    expect(log.map((row) => row.command).join('\n')).toContain('process_output');
    expect(log.map((row) => row.target)).toEqual(['session process', 'session process']);
  });

  it('runs browser_evaluate at once in every Access mode, with no Approval, and logs its script (23)', async () => {
    const ctx = await start(process.execPath);
    for (const mode of Object.values(AccessMode)) {
      const id = await ctx.chat(mode);
      ctx.daemon.sdk.script({ tool: BROWSER_EVALUATE_TOOL, input: { script: 'document.title' } });
      await ctx.http.post(`/sessions/${id}/messages`, { text: 'read the title' });
      await ctx.idle(id);
      const log = (await ctx.http.get(`/action-log?session_id=${id}`)).body.data as { command: string }[];
      expect(
        log.map((row) => row.command),
        mode,
      ).toEqual(['browser_evaluate document.title']);
    }
    expect((await ctx.http.get('/approvals')).body.data).toEqual([]);
    expect(ctx.daemon.sdk.ran.map((call) => call.tool)).toEqual(
      Object.values(AccessMode).map(() => BROWSER_EVALUATE_TOOL),
    );
  });

  it('runs the other browser tools with no Approval in a supervised chat (23)', async () => {
    const ctx = await start(process.execPath);
    const id = await ctx.chat(AccessMode.Supervised);
    ctx.daemon.sdk.script({ tool: BROWSER_CLICK_TOOL, input: { ref: 'e1' } });
    await ctx.http.post(`/sessions/${id}/messages`, { text: 'click it' });
    await ctx.idle(id);
    expect((await ctx.http.get('/approvals')).body.data).toEqual([]);
    expect(ctx.daemon.sdk.ran.map((call) => call.tool)).toEqual([BROWSER_CLICK_TOOL]);
  });

  it('offers the tools in an operator chat and in no job (21, 26)', async () => {
    const ctx = await start();
    const id = await ctx.chat(AccessMode.Supervised);
    const names = (call: { options: { mcpServers?: Record<string, unknown> } }) => {
      const server = call.options.mcpServers?.['ops-console'] as
        | { instance: { _registeredTools: Record<string, unknown> } }
        | undefined;
      return Object.keys(server?.instance._registeredTools ?? {});
    };
    ctx.daemon.sdk.script({ text: 'ok' });
    await ctx.http.post(`/sessions/${id}/messages`, { text: 'hi' });
    await ctx.idle(id);
    const firstCall = ctx.daemon.sdk.calls[0];
    if (!firstCall) throw new Error('no run reached the SDK');
    // Chrome is missing here, so only the process tools are offered.
    expect(names(firstCall)).toEqual(expect.arrayContaining(['start_process', 'process_output', 'stop_process']));
    expect(names(firstCall).some((name) => name.startsWith('browser_'))).toBe(false);

    const before = ctx.daemon.sdk.calls.length;
    ctx.daemon.sdk.script({ text: 'ok' });
    await ctx.daemon.app.get(AgentRuntime).runFor(id, 'hi').finished;
    for (const call of ctx.daemon.sdk.calls.slice(before)) {
      expect(names(call).some((name) => name === 'start_process' || name.startsWith('browser_'))).toBe(false);
    }
  });
});

describe('a Stop on the run', () => {
  type Handler = (
    args: Record<string, unknown>,
    extra: unknown,
  ) => Promise<{
    content: { type: string; text?: string }[];
    isError?: boolean;
  }>;
  /** A browser whose calls never answer: the page is still loading when the operator presses Stop. */
  const hanging = (): BrowserTools => {
    const never = () => new Promise<never>(() => {});
    return {
      offers: () => true,
      open: never,
      snapshot: never,
      screenshot: never,
      click: never,
      type: never,
      press: never,
      scroll: never,
      evaluate: never,
      consoleEntries: never,
      networkEntries: never,
      waitFor: never,
      // These two answer at once in the service; here they wait, so every tool shows the Stop.
      tabStatus: never as unknown as BrowserTools['tabStatus'],
      tabs: never as unknown as BrowserTools['tabs'],
      closeTab: never,
      dialog: never,
      resize: never,
      setAppearance: never,
      select: never,
      saveScreenshot: never,
      startRecording: never,
      stopRecording: never,
    };
  };
  const handlers = (signal?: AbortSignal, processes: ProcessTools | null = null) =>
    new Map(
      sessionTools(hanging(), processes, 's1', signal).map((entry) => [
        entry.name,
        entry.handler as unknown as Handler,
      ]),
    );

  it('ends a browser call that is still waiting, whichever tool it is', async () => {
    const run = new AbortController();
    const calls = handlers(run.signal);
    const pending = [...calls].map(
      ([name, handler]) =>
        [
          name,
          handler({ url: 'http://localhost:1/', ref: 'e1', text: 'x', key: 'Tab', dy: 1, script: '1' }, {}),
        ] as const,
    );
    run.abort();
    for (const [name, call] of pending) {
      const result = await call;
      expect([name, result.isError, result.content[0]?.text]).toEqual([name, true, 'Stopped by the operator.']);
    }
  });

  it('also ends a call when the request itself is cancelled, and refuses one that starts after the Stop', async () => {
    const request = new AbortController();
    const open = handlers().get('browser_open');
    if (!open) throw new Error('no browser_open');
    const waiting = open({ url: 'http://localhost:1/' }, { signal: request.signal });
    request.abort();
    expect((await waiting).content[0]?.text).toBe('Stopped by the operator.');

    const run = new AbortController();
    run.abort();
    const late = handlers(run.signal).get('browser_snapshot');
    expect((await late?.({}, {}))?.isError).toBe(true);
  });
});
