import { desktopPairingLink, desktopPullRequestLink, desktopSessionLink, readDesktopLink } from '@ops-console/shared';
import { describe, expect, it } from 'vitest';

describe('a desktop link', () => {
  it('opens a Session, a message in it, or a pull request on the page the console shows them on', () => {
    expect(readDesktopLink(desktopSessionLink('s_01HZ'))).toEqual({ kind: 'page', path: '/sessions?session=s_01HZ' });
    expect(readDesktopLink('ops-console://sessions/s1?message=m2')).toEqual({
      kind: 'page',
      path: '/sessions?session=s1&message=m2',
    });
    expect(readDesktopLink(desktopPullRequestLink('repo-1', 42))).toEqual({
      kind: 'page',
      path: '/pull-requests?pr=repo-1%2F42',
    });
  });

  it('carries a pairing link to another console through, fragment and all', () => {
    const pairing = 'https://devbox.example-tailnet.ts.net/pair#code=abc';
    expect(readDesktopLink(desktopPairingLink(pairing))).toEqual({ kind: 'pair', url: pairing });
    expect(readDesktopLink(desktopPairingLink('http://192.0.2.10:4546/pair#code=abc'))).toEqual({
      kind: 'pair',
      url: 'http://192.0.2.10:4546/pair#code=abc',
    });
  });

  it.each([
    'https://example.com/sessions/s1',
    'ops-console://settings',
    'ops-console://sessions/',
    'ops-console://sessions/a/b',
    'ops-console://sessions/..%2Fpull-requests',
    'ops-console://sessions/s1?message=..%2F',
    'ops-console://pull-requests/repo-1/0',
    'ops-console://pull-requests/repo-1/12abc',
    'ops-console://pair',
    'ops-console://pair?url=javascript:alert(1)',
    'ops-console://pair?url=file:///etc/passwd',
    'ops-console://pair?url=https://example.com/settings',
    'ops-console://pair?url=https://user:pass@example.com/pair',
    'not a link',
  ])('opens nothing for %s', (value) => {
    expect(readDesktopLink(value)).toBeNull();
  });
});
