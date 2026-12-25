import { describe, expect, it } from 'vitest';
import { openTarget, pagePath } from '../src/open-policy';

const origin = 'http://127.0.0.1:4545';

describe('where a link from a console page opens', () => {
  it("opens the console's own pages in a window of the app", () => {
    expect(openTarget('/session-window/s1', origin)).toBe('app');
    expect(openTarget(`${origin}/browser-window/s1/t1`, origin)).toBe('app');
  });

  it("opens web pages in the operator's browser, another port of this machine included", () => {
    expect(openTarget('https://github.com/narrowananth/ops-console/pull/1', origin)).toBe('browser');
    expect(openTarget('http://127.0.0.1:3000/', origin)).toBe('browser');
  });

  it.each(['about:blank', 'file:///etc/passwd', 'javascript:alert(1)', 'vscode://file/x', 'ops-console://sessions/s1'])(
    'opens %s nowhere',
    (url) => {
      expect(openTarget(url, origin)).toBe('nowhere');
    },
  );
});

describe('the page an address shows', () => {
  it('is its path and query, without the token', () => {
    expect(pagePath(`${origin}/sessions/s1?message=m1#token=t`)).toBe('/sessions/s1?message=m1');
  });

  it.each(['data:text/html;charset=utf-8,%3Ch1%3ECould%20not%20start', 'about:blank', ''])(
    'is no console page for %j',
    (url) => {
      expect(pagePath(url)).toBeNull();
    },
  );
});
