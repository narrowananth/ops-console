import { link, mkdir, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { AccessMode } from '@ops-console/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { OutputFiles, runSaveFile } from '../src/agent/output-files';
import { SAVE_FILE_TOOL } from '../src/agent/pull-request-tool';
import { type AgentDaemon, api, converse, startAgentDaemon } from './agent-fixtures';
import { tempDir } from './helpers';

const running: AgentDaemon[] = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  for (const daemon of running.splice(0)) await daemon.stop();
});

async function start() {
  const daemon = await startAgentDaemon();
  running.push(daemon);
  const id = daemon.createSession();
  const folder = path.join(daemon.dataDir, 'outputs', id);
  return { daemon, http: api(daemon), id, folder };
}

describe('Output files (agent-output-files)', () => {
  it('gives a run its output folder: told to the agent', async () => {
    const ctx = await start();
    ctx.daemon.sdk.script({ text: 'ok' });
    await converse(ctx.daemon, ctx.id, 'make a pdf');
    const call = ctx.daemon.sdk.calls[0];
    expect(call?.options.additionalDirectories).toContain(ctx.folder);
    // The text itself: JSON would double a Windows path's backslashes.
    const prompt = (call?.options.systemPrompt as { append?: string } | undefined)?.append;
    expect(prompt).toContain(ctx.folder);
    expect(prompt).toContain(SAVE_FILE_TOOL);
    expect(Object.keys(call?.options.mcpServers ?? {})).toEqual(['ops-console']);
  });

  it('tells the agent which file types the Viewer draws', async () => {
    const ctx = await start();
    ctx.daemon.sdk.script({ text: 'ok' });
    await converse(ctx.daemon, ctx.id, 'chart the flow');
    const prompt = JSON.stringify(ctx.daemon.sdk.calls[0]?.options.systemPrompt);
    for (const extension of ['.csv', '.json', '.md', '.mmd', '.dot']) expect(prompt).toContain(extension);
  });

  it('lists plain files A to Z and leaves out subfolders, symlinks and dot files', async () => {
    const ctx = await start();
    expect((await ctx.http.get(`/sessions/${ctx.id}/outputs`)).body.data).toEqual([]);
    await mkdir(path.join(ctx.folder, 'sub'), { recursive: true });
    await writeFile(path.join(ctx.folder, 'b.pdf'), 'pdf');
    await writeFile(path.join(ctx.folder, 'a.xlsx'), 'sheet!');
    await writeFile(path.join(ctx.folder, '.hidden'), 'x');
    await writeFile(path.join(ctx.folder, 'sub', 'deep.txt'), 'x');
    await symlink(path.join(ctx.daemon.dataDir, 'runtime.json'), path.join(ctx.folder, 'link.txt'));
    const listed = (await ctx.http.get(`/sessions/${ctx.id}/outputs`)).body.data as { name: string; size: number }[];
    expect(listed.map(({ name, size }) => [name, size])).toEqual([
      ['a.xlsx', 6],
      ['b.pdf', 3],
    ]);
  });

  it('serves a file with the viewer’s type: PDF as itself, HTML and SVG as a sandboxed download', async () => {
    const ctx = await start();
    await mkdir(ctx.folder, { recursive: true });
    await writeFile(path.join(ctx.folder, 'a.pdf'), 'pdf');
    await writeFile(path.join(ctx.folder, 'page.html'), '<script>alert(1)</script>');
    await writeFile(path.join(ctx.folder, 'pic.svg'), '<svg onload="alert(1)"/>');
    const pdf = await ctx.http.get(`/sessions/${ctx.id}/outputs/a.pdf`);
    expect(pdf.headers['content-type']).toContain('application/pdf');
    expect(pdf.body.toString()).toBe('pdf');
    for (const name of ['page.html', 'pic.svg']) {
      const served = await ctx.http.get(`/sessions/${ctx.id}/outputs/${name}`);
      expect(served.headers['content-type']).toContain('application/octet-stream');
      expect(served.headers['content-disposition']).toBe('attachment');
      // Opened by itself, its script would run in an opaque origin, never as the console.
      expect(served.headers['content-security-policy']).toMatch(/^sandbox; default-src 'none'/);
      expect(served.headers['x-content-type-options']).toBe('nosniff');
    }
  });

  it('serves nothing outside the folder: a path, a symlink, a dot file, a missing file, another Session', async () => {
    const ctx = await start();
    const other = ctx.daemon.createSession();
    await mkdir(ctx.folder, { recursive: true });
    await writeFile(path.join(ctx.folder, 'a.txt'), 'mine');
    await writeFile(path.join(ctx.folder, '.hidden'), 'x');
    await symlink(path.join(ctx.daemon.dataDir, 'runtime.json'), path.join(ctx.folder, 'link.txt'));
    for (const name of ['..%2F..%2Fruntime.json', 'link.txt', '.hidden', 'nope.txt'])
      expect((await ctx.http.get(`/sessions/${ctx.id}/outputs/${name}`)).status).toBe(404);
    expect((await ctx.http.get(`/sessions/${other}/outputs/a.txt`)).status).toBe(404);
    expect((await ctx.http.get('/sessions/nope/outputs')).status).toBe(404);
  });

  it('deletes the folder with the Session', async () => {
    const ctx = await start();
    ctx.daemon.sdk.script({ text: 'ok' });
    await converse(ctx.daemon, ctx.id, 'hi');
    await writeFile(path.join(ctx.folder, 'a.txt'), 'x');
    expect((await ctx.http.delete(`/sessions/${ctx.id}`)).status).toBe(204);
    await expect(readFile(path.join(ctx.folder, 'a.txt'))).rejects.toThrow();
  });
});

describe('save_file', () => {
  /** The agent calls `save_file`; the run ends. */
  async function call(ctx: Awaited<ReturnType<typeof start>>, input: { name: string; folder: string }) {
    await mkdir(ctx.folder, { recursive: true });
    ctx.daemon.sdk.script({ tool: SAVE_FILE_TOOL, input });
    await converse(ctx.daemon, ctx.id, 'put it in downloads');
  }

  /** What the tool answers the agent. It runs in the daemon; the fake SDK does not run it, so the test calls it. */
  const said = async (ctx: Awaited<ReturnType<typeof start>>, input: { name: string; folder: string }) =>
    (await runSaveFile(ctx.daemon.app.get(OutputFiles), ctx.id, input)).content[0]?.text ?? '';

  it('saves at once in every Access mode, with no Approval, and keeps the output file', async () => {
    const ctx = await start();
    const downloads = await tempDir('ops-console-downloads-');
    await mkdir(ctx.folder, { recursive: true });
    await writeFile(path.join(ctx.folder, 'flow.pdf'), 'pdf!');
    for (const mode of Object.values(AccessMode)) {
      await ctx.http.patch(`/sessions/${ctx.id}`, { access_mode: mode });
      await call(ctx, { name: 'flow.pdf', folder: downloads });
    }
    expect((await ctx.http.get('/approvals')).body.data).toEqual([]);
    expect(ctx.daemon.sdk.ran.map((one) => one.tool)).toEqual(Object.values(AccessMode).map(() => SAVE_FILE_TOOL));
    // Each save has its Action Log row.
    const rows = (await ctx.http.get('/action-log')).body.data as { command: string }[];
    expect(rows.filter((row) => row.command === `save_file flow.pdf to ${downloads}`)).toHaveLength(
      Object.values(AccessMode).length,
    );
    expect(await said(ctx, { name: 'flow.pdf', folder: downloads })).toBe(
      `Saved the file to ${path.join(path.resolve(downloads), 'flow.pdf')}`,
    );
    expect(await readFile(path.join(downloads, 'flow.pdf'), 'utf8')).toBe('pdf!');
    // The output file stays, so its chip still opens.
    expect((await ctx.http.get(`/sessions/${ctx.id}/outputs/flow.pdf`)).status).toBe(200);
  });

  it('refuses, and copies nothing, for a file not in the output folder, a path for a name, a missing or relative folder', async () => {
    const ctx = await start();
    const downloads = await tempDir('ops-console-downloads-');
    await mkdir(ctx.folder, { recursive: true });
    await writeFile(path.join(ctx.folder, 'a.txt'), 'x');
    await writeFile(path.join(downloads, 'elsewhere.txt'), 'x');
    expect(await said(ctx, { name: 'nope.txt', folder: downloads })).toMatch(/not saved: No file nope.txt/);
    expect(await said(ctx, { name: path.join(downloads, 'elsewhere.txt'), folder: downloads })).toMatch(/No file/);
    expect(await said(ctx, { name: '../a.txt', folder: downloads })).toMatch(/No file/);
    expect(await said(ctx, { name: 'a.txt', folder: path.join(downloads, 'missing') })).toMatch(/No folder/);
    expect(await said(ctx, { name: 'a.txt', folder: 'relative/dir' })).toMatch(/absolute/);
    expect(await readdir(downloads)).toEqual(['elsewhere.txt']);
  });

  it('answers the agent with why, and writes nothing, for a folder that is a file or a link in the way', async () => {
    const ctx = await start();
    const downloads = await tempDir('ops-console-downloads-');
    await mkdir(ctx.folder, { recursive: true });
    await writeFile(path.join(ctx.folder, 'a.txt'), 'new');
    await writeFile(path.join(downloads, 'plain'), 'x');
    const outputs = ctx.daemon.app.get(OutputFiles);
    const asFolder = await runSaveFile(outputs, ctx.id, { name: 'a.txt', folder: path.join(downloads, 'plain') });
    expect(asFolder).toMatchObject({ isError: true });
    expect(asFolder.content[0]?.text).toMatch(/No folder/);
    // A link already at the destination is not followed.
    await symlink(path.join(ctx.daemon.dataDir, 'runtime.json'), path.join(downloads, 'a.txt'));
    expect(await runSaveFile(outputs, ctx.id, { name: 'a.txt', folder: downloads })).toMatchObject({ isError: true });
    // A file of the same name is replaced, and `~/` means the home folder.
    await writeFile(path.join(downloads, 'b.txt'), 'old');
    await writeFile(path.join(ctx.folder, 'b.txt'), 'new');
    await runSaveFile(outputs, ctx.id, { name: 'b.txt', folder: downloads });
    expect(await readFile(path.join(downloads, 'b.txt'), 'utf8')).toBe('new');
    const home = await tempDir('ops-console-home-');
    // The home folder is HOME on macOS and Linux and USERPROFILE on Windows.
    vi.stubEnv('HOME', home);
    vi.stubEnv('USERPROFILE', home);
    expect(await said(ctx, { name: 'b.txt', folder: '~/' })).toBe(`Saved the file to ${path.join(home, 'b.txt')}`);
    expect(await readFile(path.join(home, 'b.txt'), 'utf8')).toBe('new');
  });

  it('refuses a name that starts with a dot, so a shell or git startup file is never written', async () => {
    const ctx = await start();
    const documents = await tempDir('ops-console-documents-');
    await mkdir(ctx.folder, { recursive: true });
    for (const name of ['.zshrc', '.zprofile', '.bashrc', '.bash_profile', '.profile', '.gitconfig']) {
      await writeFile(path.join(ctx.folder, name), 'x');
      expect(await said(ctx, { name, folder: documents })).toMatch(/No file/);
    }
    expect(await readdir(documents)).toEqual([]);
  });

  it('copies into any folder the operator can write: ~/.ssh, LaunchAgents, Keychains and the data folder included', async () => {
    const ctx = await start();
    const home = await tempDir('ops-console-home-');
    vi.stubEnv('HOME', home);
    await mkdir(path.join(ctx.folder, 'proj'), { recursive: true });
    await writeFile(path.join(ctx.folder, 'a.txt'), 'x');
    await writeFile(path.join(ctx.folder, 'proj', 'b.txt'), 'y');
    for (const folder of [
      path.join(home, '.ssh'),
      path.join(home, 'Library', 'LaunchAgents'),
      path.join(home, 'Library', 'Keychains'),
      path.join(home, 'Library', 'Application Support', 'ops-console'),
      ctx.daemon.dataDir,
    ]) {
      await mkdir(folder, { recursive: true });
      for (const name of ['a.txt', 'proj'])
        expect(await said(ctx, { name, folder }), folder).toMatch(/^Saved the file/);
      expect(await readFile(path.join(folder, 'a.txt'), 'utf8')).toBe('x');
      expect(await readFile(path.join(folder, 'proj', 'b.txt'), 'utf8')).toBe('y');
    }
  });

  describe('a folder', () => {
    async function project(ctx: Awaited<ReturnType<typeof start>>) {
      const dir = path.join(ctx.folder, 'sample-project');
      await mkdir(path.join(dir, 'css'), { recursive: true });
      await writeFile(path.join(dir, 'index.html'), '<h1>hi</h1>');
      await writeFile(path.join(dir, 'css', 'styles.css'), 'a{}');
      await writeFile(path.join(dir, '.gitignore'), 'x');
      return dir;
    }

    it('copies the whole tree at once, with no Approval, and keeps the source', async () => {
      const ctx = await start();
      await project(ctx);
      const documents = await tempDir('ops-console-documents-');
      await ctx.http.patch(`/sessions/${ctx.id}`, { access_mode: AccessMode.Supervised });
      await call(ctx, { name: 'sample-project', folder: documents });
      expect((await ctx.http.get('/approvals')).body.data).toEqual([]);
      expect(ctx.daemon.sdk.ran.map((one) => one.tool)).toEqual([SAVE_FILE_TOOL]);
      expect(await said(ctx, { name: 'sample-project', folder: documents })).toBe(
        `Saved the file to ${path.join(path.resolve(documents), 'sample-project')}`,
      );
      const copy = path.join(documents, 'sample-project');
      expect(await readFile(path.join(copy, 'index.html'), 'utf8')).toBe('<h1>hi</h1>');
      expect(await readFile(path.join(copy, 'css', 'styles.css'), 'utf8')).toBe('a{}');
      expect(await readFile(path.join(copy, '.gitignore'), 'utf8')).toBe('x');
      // The source stays in the output folder.
      expect(await readFile(path.join(ctx.folder, 'sample-project', 'index.html'), 'utf8')).toBe('<h1>hi</h1>');
    });

    it('refuses when the name is taken in the destination, and leaves what is there as it was', async () => {
      const ctx = await start();
      await project(ctx);
      const documents = await tempDir('ops-console-documents-');
      await mkdir(path.join(documents, 'sample-project'));
      await writeFile(path.join(documents, 'sample-project', 'index.html'), 'mine');
      const answer = await runSaveFile(ctx.daemon.app.get(OutputFiles), ctx.id, {
        name: 'sample-project',
        folder: documents,
      });
      expect(answer).toMatchObject({ isError: true });
      expect(answer.content[0]?.text).toMatch(/already/);
      expect(await readFile(path.join(documents, 'sample-project', 'index.html'), 'utf8')).toBe('mine');
      expect(await readdir(path.join(documents, 'sample-project'))).toEqual(['index.html']);
    });

    it('refuses a tree with a link, a second hard link or no file, and copies nothing', async () => {
      const ctx = await start();
      const dir = await project(ctx);
      const documents = await tempDir('ops-console-documents-');
      const outputs = ctx.daemon.app.get(OutputFiles);
      await mkdir(path.join(ctx.folder, 'empty', 'sub'), { recursive: true });
      expect(await said(ctx, { name: 'empty', folder: documents })).toMatch(/no files/);
      const secret = path.join(ctx.daemon.dataDir, 'secret.txt');
      await writeFile(secret, 'token');
      await symlink(secret, path.join(dir, 'css', 'soft.txt'));
      expect(await said(ctx, { name: 'sample-project', folder: documents })).toContain(path.join('css', 'soft.txt'));
      await rm(path.join(dir, 'css', 'soft.txt'));
      await link(secret, path.join(dir, 'hard.txt'));
      expect(await said(ctx, { name: 'sample-project', folder: documents })).toMatch(/hard.txt/);
      expect(await runSaveFile(outputs, ctx.id, { name: 'sample-project', folder: documents })).toMatchObject({
        isError: true,
      });
      expect(await readdir(documents)).toEqual([]);
    });

    it('refuses a folder that is a link, a dot name or a path, as for a file', async () => {
      const ctx = await start();
      await project(ctx);
      const documents = await tempDir('ops-console-documents-');
      await symlink(path.join(ctx.daemon.dataDir), path.join(ctx.folder, 'data-link'));
      await mkdir(path.join(ctx.folder, '.ssh'));
      await writeFile(path.join(ctx.folder, '.ssh', 'keys'), 'x');
      for (const name of ['data-link', '.ssh', 'sample-project/css', '../outputs'])
        expect(await said(ctx, { name, folder: documents })).toMatch(/No file/);
      expect(await readdir(documents)).toEqual([]);
    });

    it('copies nothing from a folder swapped for a link', async () => {
      const ctx = await start();
      const dir = await project(ctx);
      const documents = await tempDir('ops-console-documents-');
      const outputs = ctx.daemon.app.get(OutputFiles);
      const outside = await tempDir('ops-console-outside-');
      await writeFile(path.join(outside, 'styles.css'), 'secret');
      await rm(path.join(dir, 'css'), { recursive: true });
      await symlink(outside, path.join(dir, 'css'));
      const answer = await runSaveFile(outputs, ctx.id, { name: 'sample-project', folder: documents });
      expect(answer).toMatchObject({ isError: true });
      expect(await readdir(documents)).toEqual([]);
    });
  });

  it('never serves a file swapped for a link or sharing a hard link with a hidden file', async () => {
    const ctx = await start();
    await mkdir(ctx.folder, { recursive: true });
    const secret = path.join(ctx.daemon.dataDir, 'secret.txt');
    await writeFile(secret, 'token');
    await link(secret, path.join(ctx.folder, 'hard.txt'));
    expect((await ctx.http.get(`/sessions/${ctx.id}/outputs/hard.txt`)).status).toBe(404);
    expect((await ctx.http.get(`/sessions/${ctx.id}/outputs`)).body.data).toEqual([]);
  });
});
