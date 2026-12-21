import { execFileSync } from 'node:child_process';
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { reposSettingSchema } from '@ops-console/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { McpServersModule } from '../src/mcp/mcp-servers.module';
import { Git, GitFailed } from '../src/repos/git';
import { ReposModule } from '../src/repos/repos.module';
import { type AgentDaemon, api, startAgentDaemon } from './agent-fixtures';
import { FakeFolderPicker } from './fakes/folder-picker';
import { FakeProbe } from './fakes/probe';
import { tempDir } from './helpers';

const running: AgentDaemon[] = [];
afterEach(async () => {
  for (const daemon of running.splice(0)) await daemon.stop();
});

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], { cwd, stdio: 'pipe' });

/** A repository with one commit on `main`, standing in for the one the address names. */
async function makeSource(): Promise<string> {
  const dir = path.join(await tempDir('ops-console-source-'), 'orders');
  await mkdir(dir, { recursive: true });
  git(dir, 'init', '-q', '-b', 'main');
  await writeFile(path.join(dir, 'README.md'), 'hello\n');
  git(dir, 'add', '.');
  git(dir, 'commit', '-q', '-m', 'first');
  return dir;
}

/** Records each address it is asked to clone, and clones `source` for it, so no network is needed. */
class CloneFromSource extends Git {
  urls: string[] = [];
  failWith: string | null = null;
  published: string[] = [];
  publishFails: string | null = null;
  constructor(private readonly source: string) {
    super();
  }
  override async clone(url: string, dir: string, signal?: AbortSignal): Promise<void> {
    this.urls.push(url);
    if (this.failWith !== null) throw new GitFailed(this.failWith);
    await super.clone(this.source, dir, signal);
  }
  override async publishToGithub(_dir: string, name: string): Promise<void> {
    this.published.push(name);
    if (this.publishFails !== null) throw new GitFailed(this.publishFails);
  }
}

async function start(options: { dataDir?: string } = {}) {
  const picker = new FakeFolderPicker();
  const cloner = new CloneFromSource(await makeSource());
  const daemon = await startAgentDaemon({
    ...options,
    modules: [
      McpServersModule.forRoot({ probe: new FakeProbe(), launcher: '/opt/ops-console' }),
      ReposModule.forRoot({ picker, git: cloner }),
    ],
  });
  running.push(daemon);
  return { daemon, picker, cloner };
}

const setFolder = (daemon: AgentDaemon, folder: string | null) =>
  api(daemon).patch('/settings', { repos: { clone_folder: folder } });

describe('the clone folder', () => {
  it('starts as not chosen, so an install from before it reads it as not set', async () => {
    const { daemon } = await start();
    expect((await api(daemon).get('/settings')).body.data.repos).toEqual({ clone_folder: null });
  });

  it('is kept when the daemon starts again on the same data folder', async () => {
    const dataDir = await tempDir('ops-console-data-');
    const folder = await tempDir('ops-console-clones-');
    const first = await start({ dataDir });
    expect((await setFolder(first.daemon, folder)).status).toBe(200);
    await first.daemon.stop();
    running.splice(running.indexOf(first.daemon), 1);

    const second = await start({ dataDir });
    expect((await api(second.daemon).get('/settings')).body.data.repos).toEqual({ clone_folder: folder });
  });

  it('refuses a folder that is not an absolute path, and leaves the saved one as it was', async () => {
    const { daemon } = await start();
    const folder = await tempDir('ops-console-clones-');
    await setFolder(daemon, folder);
    const relative = await setFolder(daemon, 'code/clones');
    expect(relative.status).toBe(400);
    expect((await api(daemon).get('/settings')).body.data.repos).toEqual({ clone_folder: folder });
  });

  it("takes each OS's absolute paths, and no relative one", () => {
    const absolute = (folder: string) => reposSettingSchema.safeParse({ clone_folder: folder }).success;
    expect(['/Users/me/code', 'C:\\Users\\me\\code', 'D:/code', '\\\\server\\share'].map(absolute)).toEqual([
      true,
      true,
      true,
      true,
    ]);
    expect(['code/clones', 'C:code', '~/code'].map(absolute)).toEqual([false, false, false]);
  });
});

describe('the folder dialog', () => {
  it('asks for one folder with its own prompt when told to, and as before with no body', async () => {
    const { daemon, picker } = await start();
    picker.next = ['/Users/me/Code/'];
    const chosen = await api(daemon)
      .post('/repos/pick-folder')
      .send({ multiple: false, prompt: 'Choose the folder to clone into' });
    expect([chosen.status, chosen.body.data]).toEqual([200, { paths: ['/Users/me/Code/'] }]);
    await api(daemon).post('/repos/pick-folder');
    expect(picker.asked).toEqual([{ multiple: false, prompt: 'Choose the folder to clone into' }, {}]);
  });

  it('refuses a body it does not know', async () => {
    const { daemon } = await start();
    expect((await api(daemon).post('/repos/pick-folder').send({ multiple: 'yes' })).status).toBe(400);
  });
});

describe('POST /repos/clone', () => {
  it('asks the operator to choose a clone folder first', async () => {
    const { daemon, cloner } = await start();
    const res = await api(daemon).post('/repos/clone').send({ url: 'git@github.com:acme/orders.git' });
    expect([res.status, res.body.error.code, res.body.error.message]).toEqual([
      400,
      'validation_failed',
      'Choose a clone folder first',
    ]);
    expect(cloner.urls).toEqual([]);
  });

  it('clones into the clone folder, imports the folder, and answers the Repo', async () => {
    const { daemon, cloner } = await start();
    const folder = await tempDir('ops-console-clones-');
    await setFolder(daemon, folder);
    const res = await api(daemon).post('/repos/clone').send({ url: 'git@github.com:acme/orders.git' });
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({ name: 'orders', branch: 'main', missing: false });
    expect(await readFile(path.join(res.body.data.path, 'README.md'), 'utf8')).toBe('hello\n');
    expect(res.body.data.path.endsWith(`${path.sep}orders`)).toBe(true);
    expect(cloner.urls).toEqual(['git@github.com:acme/orders.git']);
    expect((await api(daemon).get('/repos')).body.data.map((repo: { name: string }) => repo.name)).toEqual(['orders']);
  });

  it('reads host/owner/name as an https address, and takes the folder name from the request when given', async () => {
    const { daemon, cloner } = await start();
    const folder = await tempDir('ops-console-clones-');
    await setFolder(daemon, folder);
    const res = await api(daemon).post('/repos/clone').send({ url: 'github.com/acme/orders', name: 'orders-copy' });
    expect(res.status).toBe(201);
    expect(res.body.data.name).toBe('orders-copy');
    expect(cloner.urls).toEqual(['https://github.com/acme/orders.git']);
  });

  it('refuses a folder name that is a path, and a folder that already holds something', async () => {
    const { daemon, cloner } = await start();
    const folder = await tempDir('ops-console-clones-');
    await setFolder(daemon, folder);
    const url = 'git@github.com:acme/orders.git';
    for (const name of ['../orders', 'a/b', '.hidden', '-x']) {
      expect((await api(daemon).post('/repos/clone').send({ url, name })).status).toBe(400);
    }
    await mkdir(path.join(folder, 'orders'), { recursive: true });
    await writeFile(path.join(folder, 'orders', 'keep.txt'), 'mine');
    const taken = await api(daemon).post('/repos/clone').send({ url });
    expect([taken.status, taken.body.error.code]).toEqual([409, 'duplicate']);
    expect(await readFile(path.join(folder, 'orders', 'keep.txt'), 'utf8')).toBe('mine');
    expect(cloner.urls).toEqual([]);
  });

  it.each([
    'file:///etc',
    'git://github.com/acme/orders.git',
    'http://github.com/acme/orders.git',
    'https://ananth:ghp_secret@github.com/acme/orders.git',
    'ext::sh -c id',
    '--upload-pack=id',
    '/Users/me/code/orders',
    'https://github.com/acme',
  ])('refuses %s before git runs', async (url) => {
    const { daemon, cloner } = await start();
    await setFolder(daemon, await tempDir('ops-console-clones-'));
    const res = await api(daemon).post('/repos/clone').send({ url });
    expect([res.status, res.body.error.code]).toEqual([400, 'validation_failed']);
    expect(cloner.urls).toEqual([]);
  });

  it('never repeats a password from the address in its answer', async () => {
    const { daemon } = await start();
    await setFolder(daemon, await tempDir('ops-console-clones-'));
    const res = await api(daemon)
      .post('/repos/clone')
      .send({ url: 'https://ananth:ghp_secret@github.com/acme/orders.git' });
    expect(JSON.stringify(res.body)).not.toContain('ghp_secret');
  });

  it("answers git's own reason when the clone fails, and imports nothing", async () => {
    const { daemon, cloner } = await start();
    await setFolder(daemon, await tempDir('ops-console-clones-'));
    cloner.failWith = 'Permission denied (publickey).';
    const res = await api(daemon).post('/repos/clone').send({ url: 'git@github.com:acme/orders.git' });
    expect([res.status, res.body.error.code, res.body.error.message]).toEqual([
      502,
      'upstream_failed',
      'Could not clone: Permission denied (publickey).',
    ]);
    expect((await api(daemon).get('/repos')).body.data).toEqual([]);
  });
});

describe('Git.clone', () => {
  it('clones into a folder that does not exist yet, below folders that do not exist either', async () => {
    const source = await makeSource();
    const target = path.join(await tempDir('ops-console-clones-'), 'not', 'yet', 'there', 'orders');
    await new Git().clone(source, target);
    expect(await readFile(path.join(target, 'README.md'), 'utf8')).toBe('hello\n');
  });

  it('says Cancelled, and leaves no folder, when it is stopped', async () => {
    const source = await makeSource();
    const target = path.join(await tempDir('ops-console-clones-'), 'orders');
    const stop = new AbortController();
    stop.abort();
    await expect(new Git().clone(source, target, stop.signal)).rejects.toThrow('Cancelled');
    await expect(readFile(path.join(target, 'README.md'))).rejects.toThrow();
  });

  it('gives git’s last line when the address cannot be reached', async () => {
    const target = path.join(await tempDir('ops-console-clones-'), 'orders');
    await expect(new Git().clone(path.join(target, 'no-such-source'), target)).rejects.toBeInstanceOf(GitFailed);
  });
});

describe('the command palette’s Local folder', () => {
  it('lists the folders inside a folder by name, marks repositories, and leaves out files and hidden folders', async () => {
    const { daemon } = await start();
    const root = await tempDir('ops-console-browse-');
    await mkdir(path.join(root, 'zeta'));
    await mkdir(path.join(root, '.cache'));
    await writeFile(path.join(root, 'notes.txt'), 'hi\n');
    git(root, 'init', '-q', 'alpha');
    const listed = await api(daemon).get(`/repos/browse?path=${encodeURIComponent(root)}`);
    expect(listed.status).toBe(200);
    expect(listed.body.data).toEqual({
      path: root,
      parent: path.dirname(root),
      entries: [
        { name: 'alpha', path: path.join(root, 'alpha'), repo: true },
        { name: 'zeta', path: path.join(root, 'zeta'), repo: false },
      ],
    });
    expect((await api(daemon).get('/repos/browse?path=code/clones')).status).toBe(400);
    expect((await api(daemon).get(`/repos/browse?path=${encodeURIComponent(path.join(root, 'gone'))}`)).status).toBe(
      404,
    );
  });
});

describe('a new Repo', () => {
  const identity = {
    GIT_AUTHOR_NAME: 'Test',
    GIT_AUTHOR_EMAIL: 'test@example.com',
    GIT_COMMITTER_NAME: 'Test',
    GIT_COMMITTER_EMAIL: 'test@example.com',
  };
  const saved: Record<string, string | undefined> = {};
  beforeEach(() => {
    for (const [key, value] of Object.entries(identity)) {
      saved[key] = process.env[key];
      process.env[key] = value;
    }
  });
  afterEach(() => {
    for (const key of Object.keys(identity)) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  });

  it('is made in the clone folder with a README and a first commit, then imported', async () => {
    const { daemon } = await start();
    expect((await api(daemon).post('/repos/new').send({ name: 'scratch' })).body.error.message).toBe(
      'Choose a clone folder first',
    );
    const folder = await tempDir('ops-console-clones-');
    await setFolder(daemon, folder);
    const made = await api(daemon).post('/repos/new').send({ name: 'scratch' });
    expect(made.status).toBe(201);
    expect(made.body.data.publish_error).toBeNull();
    // The Repo's path is git's own top folder, which resolves the temp folder's links.
    expect(made.body.data.repo).toMatchObject({
      name: 'scratch',
      path: await realpath(path.join(folder, 'scratch')),
      branch: 'main',
    });
    expect(await readFile(path.join(folder, 'scratch', 'README.md'), 'utf8')).toBe('# scratch\n');
    expect(execFileSync('git', ['log', '--format=%s'], { cwd: path.join(folder, 'scratch') }).toString()).toBe(
      'Initial commit\n',
    );
    expect((await api(daemon).post('/repos/new').send({ name: 'scratch' })).status).toBe(409);
    expect((await api(daemon).post('/repos/new').send({ name: 'no/slash' })).status).toBe(400);
  });

  it('stays imported when publishing to GitHub fails, and says why', async () => {
    const { daemon, cloner } = await start();
    await setFolder(daemon, await tempDir('ops-console-clones-'));
    cloner.publishFails = 'gh: not logged in';
    const made = await api(daemon).post('/repos/new').send({ name: 'shared', publish: true });
    expect(made.status).toBe(201);
    expect(cloner.published).toEqual(['shared']);
    expect(made.body.data.publish_error).toBe('Not published to GitHub: gh: not logged in');
    expect(made.body.data.repo.name).toBe('shared');
  });
});
