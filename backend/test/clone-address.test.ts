import { GitHost, parseCloneAddress } from '@ops-console/shared';
import { describe, expect, it } from 'vitest';

const ok = (input: string) => {
  const parsed = parseCloneAddress(input);
  if (!parsed.ok) throw new Error(`refused: ${parsed.reason}`);
  return parsed;
};
const refused = (input: string) => {
  const parsed = parseCloneAddress(input);
  if (parsed.ok) throw new Error(`accepted: ${parsed.url}`);
  return parsed.reason;
};

describe('parseCloneAddress', () => {
  it('reads an SSH address of the `git@host:owner/name.git` form', () => {
    expect(ok('git@github.com:acme/orders.git')).toEqual({
      ok: true,
      url: 'git@github.com:acme/orders.git',
      protocol: 'ssh',
      hostname: 'github.com',
      host: GitHost.Github,
      name: 'orders',
    });
    expect(ok('git@ssh.bitbucket.org:superfans/admin-panel.git')).toMatchObject({
      host: GitHost.Bitbucket,
      name: 'admin-panel',
    });
  });

  it('reads an ssh:// address, with a port', () => {
    expect(ok('ssh://git@git.example.com:2222/platform/billing.git')).toMatchObject({
      protocol: 'ssh',
      hostname: 'git.example.com',
      host: GitHost.Local,
      name: 'billing',
    });
  });

  it('reads an https address with or without .git and a trailing slash', () => {
    expect(ok('https://github.com/acme/orders')).toMatchObject({
      url: 'https://github.com/acme/orders',
      protocol: 'https',
      host: GitHost.Github,
      name: 'orders',
    });
    expect(ok('https://gitlab.com/acme/group/orders.git/')).toMatchObject({
      url: 'https://gitlab.com/acme/group/orders.git',
      host: GitHost.Gitlab,
      name: 'orders',
    });
  });

  it('keeps a user name in an https address, and refuses a password', () => {
    expect(ok('https://ananth@bitbucket.org/superfans/admin-panel.git')).toMatchObject({
      host: GitHost.Bitbucket,
      name: 'admin-panel',
    });
    expect(refused('https://ananth:ghp_secret@github.com/acme/orders.git')).toMatch(/password/i);
    expect(refused('ssh://git:secret@git.example.com/acme/orders.git')).toMatch(/password/i);
  });

  it('turns `host/owner/name` into an https address', () => {
    expect(ok('github.com/acme/orders')).toMatchObject({
      url: 'https://github.com/acme/orders.git',
      protocol: 'https',
      host: GitHost.Github,
      name: 'orders',
    });
    expect(ok('  bitbucket.org/superfans/apis.git  ')).toMatchObject({
      url: 'https://bitbucket.org/superfans/apis.git',
    });
  });

  it('names a host it does not know after the host, as `local`', () => {
    expect(ok('https://git.example.com/platform/billing.git')).toMatchObject({
      hostname: 'git.example.com',
      host: GitHost.Local,
    });
  });

  it.each([
    ['file:///Users/me/orders', /https and ssh/],
    ['git://github.com/acme/orders.git', /https and ssh/],
    ['http://github.com/acme/orders.git', /https and ssh/],
    ['ftp://example.com/acme/orders.git', /https and ssh/],
    ['ext::sh -c id', /https and ssh/],
    ['-oProxyCommand=id', /https and ssh/],
    ['--upload-pack=id', /https and ssh/],
    ['/Users/me/code/orders', /https and ssh/],
    ['~/code/orders', /https and ssh/],
    ['../orders', /https and ssh/],
    ['https://github.com/acme/ orders', /https and ssh/],
  ])('refuses %s', (input, reason) => {
    expect(refused(input)).toMatch(reason);
  });

  it('refuses an address with no owner and name, and no address at all', () => {
    expect(refused('')).toMatch(/Paste/);
    expect(refused('   ')).toMatch(/Paste/);
    expect(refused('https://github.com/acme')).toMatch(/owner and a name/);
    expect(refused('git@github.com')).toMatch(/https and ssh/);
    expect(refused('git@github.com:orders.git')).toMatch(/owner and a name/);
  });

  it('refuses a name that cannot be a folder name', () => {
    expect(refused('https://github.com/acme/.hidden')).toMatch(/folder name/);
    expect(refused('https://github.com/acme/..')).toMatch(/folder name/);
  });

  it('refuses a very long address', () => {
    expect(refused(`https://github.com/acme/${'a'.repeat(600)}`)).toMatch(/too long/);
  });
});
