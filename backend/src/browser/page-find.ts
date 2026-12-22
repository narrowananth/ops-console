import type { FindBody, FindResult } from '@ops-console/shared';
import type { Page } from 'playwright-core';

/**
 * Find in page, run in the page itself. Matches are marked with the CSS Custom Highlight API, which paints over the text
 * without touching the page's DOM, so the page's own script sees nothing change. The state lives in a closure under a
 * symbol on `window`; a navigation drops it with the document.
 */
const FIND_SCRIPT = `(({ query, direction, matchCase }) => {
  const key = Symbol.for('ops-console.find');
  const state = (window[key] ??= { query: null, matchCase: false, ranges: [], active: -1 });
  if (!globalThis.CSS?.highlights) return { matches: 0, active: 0 };
  if (!document.getElementById('ops-console-find-style')) {
    const style = document.createElement('style');
    style.id = 'ops-console-find-style';
    style.textContent = '::highlight(ops-console-find){background:#fde68a;color:inherit}::highlight(ops-console-find-active){background:#f97316;color:#fff}';
    (document.head ?? document.documentElement).append(style);
  }
  const clear = () => {
    CSS.highlights.delete('ops-console-find');
    CSS.highlights.delete('ops-console-find-active');
  };
  if (query === null) {
    clear();
    window[key] = undefined;
    return { matches: 0, active: 0 };
  }
  if (direction === 'first' || state.query !== query || state.matchCase !== matchCase) {
    const ranges = [];
    if (query !== '') {
      const needle = matchCase ? query : query.toLowerCase();
      const walker = document.createTreeWalker(document.body ?? document.documentElement, NodeFilter.SHOW_TEXT, {
        acceptNode: (node) => {
          const parent = node.parentElement;
          if (!parent || /^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE)$/.test(parent.tagName)) return NodeFilter.FILTER_REJECT;
          const box = parent.getClientRects();
          return box.length === 0 ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT;
        },
      });
      for (let node = walker.nextNode(); node && ranges.length < 1000; node = walker.nextNode()) {
        const text = matchCase ? node.data : node.data.toLowerCase();
        for (let at = text.indexOf(needle); at !== -1 && ranges.length < 1000; at = text.indexOf(needle, at + needle.length)) {
          const range = new Range();
          range.setStart(node, at);
          range.setEnd(node, at + needle.length);
          ranges.push(range);
        }
      }
    }
    Object.assign(state, { query, matchCase, ranges, active: ranges.length > 0 ? 0 : -1 });
  } else if (state.ranges.length > 0) {
    const step = direction === 'previous' ? -1 : 1;
    state.active = (state.active + step + state.ranges.length) % state.ranges.length;
  }
  clear();
  if (state.ranges.length > 0) {
    CSS.highlights.set('ops-console-find', new Highlight(...state.ranges));
    const current = state.ranges[state.active];
    CSS.highlights.set('ops-console-find-active', new Highlight(current));
    current.startContainer.parentElement?.scrollIntoView({ block: 'center', inline: 'nearest' });
  }
  return { matches: state.ranges.length, active: state.active + 1 };
})`;

/** Finds `query` in the page and marks every match, the current one apart; `null` clears the marks. */
export async function findInPage(page: Page, body: FindBody | null): Promise<FindResult> {
  const args = body
    ? { query: body.query, direction: body.direction, matchCase: body.match_case }
    : { query: null, direction: 'first', matchCase: false };
  return page.evaluate(`${FIND_SCRIPT}(${JSON.stringify(args)})`) as Promise<FindResult>;
}
