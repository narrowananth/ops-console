// Everything here enhances a page that reads in full without it. theme.js runs the theme button.
const root = document.documentElement;
const still = window.matchMedia('(prefers-reduced-motion: reduce)');

const node = (tag, text, attrs = {}) => {
  const el = document.createElement(tag);
  if (text) el.textContent = text;
  for (const [key, value] of Object.entries(attrs)) el.setAttribute(key, value);
  return el;
};

/** Writes `text` to the clipboard and says so on `button` for a moment. */
async function copy(button, text) {
  const idle = button.innerHTML;
  try {
    await navigator.clipboard.writeText(text);
    button.textContent = 'Copied';
    button.classList.add('done');
  } catch {
    button.textContent = 'Press ⌘C';
  }
  setTimeout(() => {
    button.innerHTML = idle;
    button.classList.remove('done');
  }, 1600);
}

// A smooth change of colours when the visitor switches theme. Capture runs before theme.js's own click handler.
document.addEventListener(
  'click',
  (event) => {
    if (!(event.target instanceof Element) || !event.target.closest('[data-theme-toggle]') || still.matches) return;
    root.classList.add('theme-fade');
    setTimeout(() => root.classList.remove('theme-fade'), 450);
  },
  true,
);

/**
 * Tabs: a `[role=tablist]` and the panels its tabs control. Arrow keys, Home and End move between tabs. Returns a
 * function that selects a tab by index, for code that drives the tabs itself.
 */
function tabs(list, { onSelect = () => {}, focus = true } = {}) {
  const all = [...list.querySelectorAll('[role="tab"]')];
  const panel = (tab) => document.getElementById(tab.getAttribute('aria-controls') ?? '');
  const select = (index, moveFocus = false) => {
    all.forEach((tab, at) => {
      const on = at === index;
      tab.setAttribute('aria-selected', String(on));
      tab.tabIndex = on ? 0 : -1;
      const target = panel(tab);
      if (target) target.hidden = !on;
    });
    if (moveFocus && focus) all[index]?.focus();
    onSelect(index);
  };
  list.hidden = false;
  list.classList.add('ready');
  for (const [index, tab] of all.entries()) {
    tab.addEventListener('click', () => select(index));
    tab.addEventListener('keydown', (event) => {
      const vertical = list.getAttribute('aria-orientation') === 'vertical';
      const back = vertical ? ['ArrowUp', 'ArrowLeft'] : ['ArrowLeft'];
      const on = vertical ? ['ArrowDown', 'ArrowRight'] : ['ArrowRight'];
      let next = -1;
      if (back.includes(event.key)) next = (index - 1 + all.length) % all.length;
      else if (on.includes(event.key)) next = (index + 1) % all.length;
      else if (event.key === 'Home') next = 0;
      else if (event.key === 'End') next = all.length - 1;
      if (next === -1) return;
      event.preventDefault();
      select(next, true);
    });
  }
  const first = all.findIndex((tab) => tab.getAttribute('aria-selected') === 'true');
  select(Math.max(first, 0));
  return select;
}

// Install commands and the tour of the console.
for (const box of document.querySelectorAll('[data-tabs]')) {
  const list = box.querySelector('[role="tablist"]');
  if (list) tabs(list);
  const button = box.querySelector('[data-copy-from="tabs"]');
  button?.addEventListener('click', () => {
    const shown = [...box.querySelectorAll('[data-copy-text]')].find((panel) => !panel.hidden);
    copy(button, shown?.dataset.copyText ?? '');
  });
}
for (const button of document.querySelectorAll('[data-copy]')) {
  button.addEventListener('click', () => copy(button, button.dataset.copy ?? ''));
}

// The walk-through from a failing log line to a pull request. It plays by itself while in view, unless the visitor
// asked for less motion, and stops for good once the visitor picks a step.
const demo = document.querySelector('[data-demo]');
if (demo) {
  const STEP_MS = 6500;
  const list = demo.querySelector('[role="tablist"]');
  const panes = [...demo.querySelectorAll('.demo-pane')];
  const url = demo.querySelector('[data-demo-url]');
  const play = demo.querySelector('[data-demo-play]');
  const prs = demo.querySelector('[data-demo-prs]');
  let current = 0;
  let timer = 0;
  let playing = false;
  let inView = false;
  let held = false;

  const resetMerge = () => {
    demo.querySelector('[data-demo-merged]')?.toggleAttribute('hidden', true);
    demo.querySelector('[data-demo-merge]')?.toggleAttribute('hidden', false);
    const group = demo.querySelector('[data-demo-pr-group]');
    if (group) group.textContent = 'Ready to merge';
    demo.querySelector('[data-demo-pr]')?.classList.remove('merged');
    if (prs) prs.textContent = '4';
  };
  const schedule = () => {
    clearTimeout(timer);
    const bar = list?.querySelector('[aria-selected="true"] .demo-bar');
    if (bar instanceof HTMLElement) {
      bar.style.animation = 'none';
      void bar.offsetWidth;
      bar.style.animation = '';
    }
    if (playing && inView && !held) timer = setTimeout(() => select((current + 1) % panes.length), STEP_MS);
  };
  const show = (index) => {
    current = index;
    const pane = panes[index];
    if (url && pane) url.textContent = pane.dataset.url ?? '';
    for (const item of demo.querySelectorAll('.shot-side [data-nav]')) {
      item.classList.toggle('on', item.getAttribute('data-nav') === pane?.dataset.nav);
    }
    if (index !== 4) resetMerge();
    schedule();
  };
  const select = list ? tabs(list, { onSelect: show, focus: true }) : () => {};
  const setPlaying = (on) => {
    playing = on;
    demo.classList.toggle('playing', on);
    if (play) {
      play.setAttribute('aria-pressed', String(on));
      const label = play.querySelector('.demo-play-label');
      if (label) label.textContent = on ? 'Pause' : 'Play';
    }
    schedule();
  };
  const stop = () => setPlaying(false);
  list?.addEventListener('click', stop);
  list?.addEventListener('keydown', stop);
  for (const button of demo.querySelectorAll('[data-demo-go]')) {
    button.addEventListener('click', () => {
      stop();
      select(Number(button.getAttribute('data-demo-go')) - 1);
    });
  }
  demo.querySelector('[data-demo-merge]')?.addEventListener('click', (event) => {
    stop();
    event.currentTarget.hidden = true;
    demo.querySelector('[data-demo-merged]')?.toggleAttribute('hidden', false);
    const group = demo.querySelector('[data-demo-pr-group]');
    if (group) group.textContent = 'Merged or closed';
    demo.querySelector('[data-demo-pr]')?.classList.add('merged');
    if (prs) prs.textContent = '3';
  });
  if (play) {
    play.hidden = false;
    play.addEventListener('click', () => setPlaying(!playing));
  }
  demo.addEventListener('pointerenter', () => {
    held = true;
    demo.classList.add('held');
    schedule();
  });
  demo.addEventListener('pointerleave', () => {
    held = false;
    demo.classList.remove('held');
    schedule();
  });
  new IntersectionObserver(
    ([entry]) => {
      inView = Boolean(entry?.isIntersecting);
      schedule();
    },
    { threshold: 0.35 },
  ).observe(demo);
  document.addEventListener('visibilitychange', () => {
    inView = inView && !document.hidden;
    schedule();
  });
  setPlaying(!still.matches);
}

// The Connectors explorer: a group at a time, or every Connector whose name or route holds the words typed.
const explorer = document.querySelector('[data-connectors]');
if (explorer) {
  const bar = explorer.querySelector('.cx-bar');
  const input = explorer.querySelector('input');
  const count = explorer.querySelector('.cx-count');
  const empty = explorer.querySelector('.cx-empty');
  const groups = [...explorer.querySelectorAll('.cx-group')];
  const filters = [...explorer.querySelectorAll('[data-filter]')];
  let group = 'all';
  const apply = () => {
    const words = (input?.value ?? '').toLowerCase().split(/\s+/).filter(Boolean);
    let shown = 0;
    let total = 0;
    for (const section of groups) {
      let inGroup = 0;
      const groupOn = group === 'all' || section.getAttribute('data-group') === group;
      for (const card of section.querySelectorAll('.cx-card')) {
        total += 1;
        const name = card.getAttribute('data-name') ?? '';
        const on = groupOn && words.every((word) => name.includes(word));
        card.hidden = !on;
        if (on) inGroup += 1;
      }
      section.hidden = inGroup === 0;
      shown += inGroup;
    }
    if (empty) empty.hidden = shown > 0;
    if (count) count.textContent = shown === total ? `${total} Connectors` : `${shown} of ${total} Connectors`;
  };
  if (bar) bar.hidden = false;
  for (const button of filters) {
    button.addEventListener('click', () => {
      group = button.getAttribute('data-filter') ?? 'all';
      for (const other of filters) other.setAttribute('aria-pressed', String(other === button));
      apply();
    });
  }
  input?.addEventListener('input', apply);
  apply();
}

// Sections fade in as they scroll into view. Anything already on screen stays as it is, so nothing flashes.
if (!still.matches && 'IntersectionObserver' in window) {
  const seen = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        entry.target.classList.add('in');
        seen.unobserve(entry.target);
      }
    },
    { rootMargin: '0px 0px -8% 0px' },
  );
  const targets = document.querySelectorAll(
    '.section-head, .demo, .tour, .features, .rules, .cx-group, .split.local, .cta-box, .card-group, .release',
  );
  for (const target of targets) {
    if (target.getBoundingClientRect().top < window.innerHeight) continue;
    target.classList.add('reveal');
    seen.observe(target);
  }
}

// The figures under the hero count up once they are in view.
if (!still.matches) {
  const counted = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      counted.unobserve(entry.target);
      const end = Number(entry.target.getAttribute('data-count'));
      const start = performance.now();
      const tick = (now) => {
        const done = Math.min((now - start) / 900, 1);
        entry.target.textContent = String(Math.round(end * (1 - (1 - done) ** 3)));
        if (done < 1) requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    }
  });
  for (const figure of document.querySelectorAll('[data-count]')) counted.observe(figure);
}

// Docs: an anchor link on each heading, a copy button on each code block, and the open page in view in the sidebar.
const article = document.querySelector('.docs .prose');
if (article) {
  for (const heading of article.querySelectorAll('h2[id], h3[id], h4[id]')) {
    const link = node('a', '#', {
      class: 'anchor',
      href: `#${heading.id}`,
      'aria-label': `Link to ${heading.textContent}`,
    });
    heading.append(link);
  }
  for (const pre of article.querySelectorAll('pre')) {
    const wrap = node('div', '', { class: 'code' });
    pre.replaceWith(wrap);
    wrap.append(pre);
    const button = node('button', 'Copy', { type: 'button', class: 'code-copy', 'aria-label': 'Copy the code' });
    button.addEventListener('click', () => copy(button, pre.textContent ?? ''));
    wrap.append(button);
  }
}
const current = document.querySelector('.docs-side a[aria-current="page"]');
const side = current?.closest('.docs-side');
if (current && side && side.scrollWidth > side.clientWidth) {
  side.scrollLeft = current.offsetLeft - 16;
}

// On this page: the section being read is marked, and only its own subsections are listed.
const toc = document.querySelector('.docs-toc');
if (toc && article) {
  const links = [...toc.querySelectorAll('a[href^="#"]:not(.toc-top)')];
  const targets = links
    .map((link) => document.getElementById(decodeURIComponent(link.hash.slice(1))))
    .filter((target) => target instanceof HTMLElement);
  toc.classList.add('spy');
  const mark = () => {
    const line = 120;
    let active = targets[0];
    for (const target of targets) if (target.getBoundingClientRect().top <= line) active = target;
    if (window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 4) active = targets.at(-1);
    for (const link of links) {
      const on = active !== undefined && link.hash === `#${active.id}`;
      link.classList.toggle('active', on);
      if (on) link.setAttribute('aria-current', 'location');
      else link.removeAttribute('aria-current');
    }
    const activeLink = links.find((link) => link.classList.contains('active'));
    const group = activeLink?.classList.contains('toc-h3')
      ? activeLink.closest('.toc-subs')
      : activeLink?.nextElementSibling;
    for (const subs of toc.querySelectorAll('.toc-subs')) subs.classList.toggle('open', subs === group);
    const parent = group?.previousElementSibling;
    for (const link of toc.querySelectorAll('.toc-h2'))
      link.classList.toggle('parent', link === parent && link !== activeLink);
  };
  let queued = false;
  window.addEventListener(
    'scroll',
    () => {
      if (queued) return;
      queued = true;
      requestAnimationFrame(() => {
        queued = false;
        mark();
      });
    },
    { passive: true },
  );
  mark();
}

// Docs search: the index is fetched on first open. Every word typed must appear in a section for it to match.
const dialog = document.querySelector('dialog.search');
const opener = document.querySelector('[data-search-open]');
if (dialog instanceof HTMLDialogElement && opener) {
  const input = dialog.querySelector('input');
  const results = dialog.querySelector('.search-results');
  const status = dialog.querySelector('.search-status');
  let index = null;
  let active = -1;
  const load = async () => {
    if (index) return index;
    const response = await fetch(dialog.dataset.search ?? '/search.json');
    if (!response.ok) throw new Error(String(response.status));
    index = (await response.json()).flatMap((page) =>
      page.sections.map((section) => ({
        page,
        section,
        haystack: `${page.title} ${section.heading} ${section.text}`.toLowerCase(),
      })),
    );
    return index;
  };
  const marked = (text, words) => {
    const out = document.createDocumentFragment();
    const pattern = new RegExp(`(${words.map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`, 'gi');
    for (const [at, part] of text.split(pattern).entries()) {
      out.append(at % 2 === 1 ? node('mark', part) : document.createTextNode(part));
    }
    return out;
  };
  const snippet = (text, word) => {
    const at = text.toLowerCase().indexOf(word);
    if (at === -1) return text.slice(0, 140) + (text.length > 140 ? '…' : '');
    const start = Math.max(0, at - 50);
    return `${start > 0 ? '…' : ''}${text.slice(start, start + 150)}${start + 150 < text.length ? '…' : ''}`;
  };
  const choose = (next) => {
    const options = [...results.querySelectorAll('[role="option"]')];
    if (options.length === 0) return;
    active = (next + options.length) % options.length;
    for (const [at, option] of options.entries()) option.setAttribute('aria-selected', String(at === active));
    input.setAttribute('aria-activedescendant', options[active].id);
    options[active].scrollIntoView({ block: 'nearest' });
  };
  let latest = 0;
  const render = async () => {
    const words = input.value.toLowerCase().split(/\s+/).filter(Boolean);
    const run = ++latest;
    results.replaceChildren();
    active = -1;
    input.removeAttribute('aria-activedescendant');
    if (words.length === 0) {
      input.setAttribute('aria-expanded', 'false');
      status.textContent = 'Type to search every docs page.';
      return;
    }
    let entries;
    try {
      entries = await load();
    } catch {
      status.textContent = 'The search index could not load. The docs home lists every page.';
      return;
    }
    // A later keystroke started its own search while this one waited for the index.
    if (run !== latest) return;
    const scored = [];
    for (const entry of entries) {
      if (!words.every((word) => entry.haystack.includes(word))) continue;
      const heading = `${entry.page.title} ${entry.section.heading}`.toLowerCase();
      let score = 0;
      for (const word of words) {
        if (entry.section.heading.toLowerCase().includes(word)) score += 10;
        if (heading.includes(word)) score += 4;
        score += Math.min(entry.haystack.split(word).length - 1, 5);
      }
      scored.push({ entry, score });
    }
    scored.sort((a, b) => b.score - a.score);
    for (const [at, { entry }] of scored.slice(0, 12).entries()) {
      const { page, section } = entry;
      const href = section.id ? `${page.url}#${section.id}` : page.url;
      const option = node('li', '', { role: 'option', id: `search-option-${at}`, 'aria-selected': 'false' });
      const link = node('a', '', { href, tabindex: '-1' });
      const where = node('span', '', { class: 'search-where' });
      where.append(`${page.group} › ${page.title}`);
      const title = node('b');
      title.append(marked(section.heading || page.title, words));
      const text = node('span', '', { class: 'search-text' });
      text.append(marked(snippet(section.text, words[0]), words));
      link.append(where, title, text);
      link.addEventListener('click', () => dialog.close());
      option.append(link);
      option.addEventListener('pointermove', () => choose(at));
      results.append(option);
    }
    input.setAttribute('aria-expanded', String(scored.length > 0));
    status.textContent =
      scored.length === 0
        ? `Nothing matches “${input.value.trim()}”.`
        : `${scored.length} ${scored.length === 1 ? 'section matches' : 'sections match'}${scored.length > 12 ? ', the best 12 shown' : ''}.`;
    if (scored.length > 0) choose(0);
  };
  const open = () => {
    if (dialog.open) return;
    dialog.showModal();
    input.select();
    load().catch(() => {});
  };
  opener.hidden = false;
  opener.addEventListener('click', open);
  dialog.querySelector('[data-search-close]')?.addEventListener('click', () => dialog.close());
  dialog.addEventListener('click', (event) => {
    if (event.target === dialog) dialog.close();
  });
  input.addEventListener('input', render);
  input.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      choose(active + (event.key === 'ArrowDown' ? 1 : -1));
    } else if (event.key === 'Enter') {
      const link = results.querySelector('[aria-selected="true"] a');
      if (link instanceof HTMLAnchorElement) {
        dialog.close();
        window.location.href = link.href;
      }
    }
  });
  document.addEventListener('keydown', (event) => {
    const typing = event.target instanceof HTMLElement && event.target.closest('input, textarea, [contenteditable]');
    if ((event.key === 'k' && (event.metaKey || event.ctrlKey)) || (event.key === '/' && !typing)) {
      event.preventDefault();
      open();
    }
  });
}

// Release notes, read from GitHub: newest first on a timeline, the newest three open, and a filter over all of them.
const releaseList = document.getElementById('releases');
if (releaseList) {
  const repo = releaseList.dataset.repo;
  const status = releaseList.querySelector('.status');
  const filter = document.querySelector('.release-filter');
  const ago = (date) => {
    const days = Math.round((Date.now() - date.getTime()) / 86_400_000);
    if (days < 1) return 'today';
    if (days === 1) return 'yesterday';
    if (days < 60) return `${days} days ago`;
    return `${Math.round(days / 30)} months ago`;
  };
  fetch(`https://api.github.com/repos/${repo}/releases?per_page=30`, {
    headers: { accept: 'application/vnd.github+json' },
  })
    .then((response) => {
      if (!response.ok) throw new Error(String(response.status));
      return response.json();
    })
    .then((releases) => {
      status?.remove();
      const shown = releases.filter((item) => !item.draft);
      for (const [at, release] of shown.entries()) {
        const card = node('article', '', { class: 'release', id: release.tag_name });
        const head = node('div', '', { class: 'release-head' });
        const title = node('h2');
        title.append(node('a', release.name || release.tag_name, { href: release.html_url, class: 'release-name' }));
        head.append(title);
        if (at === 0) head.append(node('span', 'Latest', { class: 'badge' }));
        if (release.published_at) {
          const when = new Date(release.published_at);
          const time = node('time', when.toLocaleDateString('en', { year: 'numeric', month: 'long', day: 'numeric' }), {
            datetime: release.published_at,
          });
          head.append(time, node('span', ago(when), { class: 'release-ago' }));
        }
        card.append(head);
        const items = node('ul');
        for (const line of (release.body || '').split('\n')) {
          const match =
            /^\s*[*-]\s+(.*?)(?:\s+by\s+@\S+)?(?:\s+in\s+(https:\/\/github\.com\/\S+\/pull\/(\d+)))?\s*$/.exec(line);
          if (!match) continue;
          const row = node('li', match[1]);
          if (match[2]) {
            row.append(' (');
            row.append(node('a', `#${match[3]}`, { href: match[2] }));
            row.append(')');
          }
          items.append(row);
        }
        const downloads = node('p', '', { class: 'downloads' });
        for (const asset of release.assets || []) {
          if (asset.name.endsWith('.tar.gz'))
            downloads.append(node('a', asset.name, { href: asset.browser_download_url }));
        }
        const body = [];
        if (items.childElementCount > 0) body.push(items);
        if (downloads.childElementCount > 0) body.push(downloads);
        if (at < 3 || body.length === 0) {
          card.append(...body);
        } else {
          const more = node('details');
          const count = items.childElementCount;
          more.append(
            node('summary', count > 0 ? `${count} ${count === 1 ? 'change' : 'changes'}` : 'Downloads'),
            ...body,
          );
          card.append(more);
        }
        card.dataset.text = card.textContent?.toLowerCase() ?? '';
        releaseList.append(card);
      }
      const input = filter?.querySelector('input');
      if (filter && input && shown.length > 1) {
        filter.hidden = false;
        const none = node('p', 'No release note matches.', { class: 'status', hidden: '' });
        releaseList.append(none);
        input.addEventListener('input', () => {
          const words = input.value.toLowerCase().split(/\s+/).filter(Boolean);
          let any = false;
          for (const card of releaseList.querySelectorAll('.release')) {
            const on = words.every((word) => (card.dataset.text ?? '').includes(word));
            card.hidden = !on;
            any ||= on;
            const more = card.querySelector('details');
            if (more) more.open = on && words.length > 0;
          }
          none.hidden = any;
        });
      }
    })
    .catch(() => {
      if (status) {
        status.textContent = 'The list could not load. ';
        status.append(node('a', 'See the releases on GitHub.', { href: `https://github.com/${repo}/releases` }));
      }
    });
}
