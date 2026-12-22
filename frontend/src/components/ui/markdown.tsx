import DOMPurify from 'dompurify';
import { createElement, Fragment, memo, type ReactNode, useMemo } from 'react';
import { TextLink } from '../../agents/inline-text';
import { FileLink, SessionLinkChip, sessionIdOfHref, useIsFileRef } from '../../agents/reply-links';
import { ReplyImage } from '../../agents/session-image';
import { Checkbox } from './checkbox';
import { FencedBlock, StillStreaming } from './fenced-block';
import { MarkdownDetails, MarkdownTable } from './markdown-blocks';
import { copyAsMarkdown } from './markdown-copy';
import {
  type Block,
  type HostRefs,
  type Inline,
  localImagePath,
  parseMarkdown,
  safeHref,
  safeImageSrc,
} from './markdown-parse';
import { MathFormula } from './math';

/**
 * The HTML GitHub lets through in a comment, minus what styles or scripts the page. Anything else is dropped and its
 * text kept (a `<relative-time>` shows its text); script, style and iframe go with their contents.
 */
const ALLOWED_TAGS = [
  'a',
  'abbr',
  'b',
  'blockquote',
  'br',
  'caption',
  'code',
  'dd',
  'del',
  'details',
  'div',
  'dl',
  'dt',
  'em',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'hr',
  'i',
  'img',
  'ins',
  'kbd',
  'li',
  'mark',
  'ol',
  'p',
  'picture',
  'pre',
  'q',
  's',
  'samp',
  'small',
  'source',
  'span',
  'strike',
  'strong',
  'sub',
  'summary',
  'sup',
  'table',
  'tbody',
  'td',
  'tfoot',
  'th',
  'thead',
  'tr',
  'tt',
  'ul',
  'var',
];
const ALLOWED_ATTR = [
  'align',
  'alt',
  'colspan',
  'data-lang',
  'data-math',
  'data-person',
  'data-ref',
  'data-task',
  'height',
  'href',
  'media',
  'open',
  'rowspan',
  'src',
  'srcset',
  'start',
  'title',
  'width',
];

const ENTITIES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' };
const escapeHtml = (text: string) => text.replace(/[&<>"]/g, (char) => ENTITIES[char] ?? char);

function inlineHtml(nodes: Inline[]): string {
  return nodes
    .map((node) => {
      if (node.t === 'text') return escapeHtml(node.text);
      if (node.t === 'html') return node.html;
      if (node.t === 'code') return `<code>${escapeHtml(node.text)}</code>`;
      if (node.t === 'link') return `<a href="${escapeHtml(node.href)}">${inlineHtml(node.children)}</a>`;
      if (node.t === 'ref') return `<a data-ref="${escapeHtml(node.href)}">${inlineHtml(node.children)}</a>`;
      if (node.t === 'image') return `<img src="${escapeHtml(node.src)}" alt="${escapeHtml(node.alt)}">`;
      if (node.t === 'commit') return `<a href="${escapeHtml(node.href)}"><tt>${escapeHtml(node.sha)}</tt></a>`;
      if (node.t === 'person') return `<span data-person="">@${escapeHtml(node.name)}</span>`;
      if (node.t === 'math')
        return `<span data-math="${node.display ? 'display' : 'inline'}">${escapeHtml(node.tex)}</span>`;
      return `<${node.t}>${inlineHtml(node.children)}</${node.t}>`;
    })
    .join('');
}

/** The tree as one HTML string, so raw HTML that opens in one block and closes in another nests as GitHub nests it. */
function blockHtml(blocks: Block[], tight = false): string {
  return blocks
    .map((block) => {
      if (block.t === 'html') return `${block.html}\n`;
      if (block.t === 'heading') return `<h${block.level}>${inlineHtml(block.children)}</h${block.level}>`;
      if (block.t === 'paragraph') return tight ? inlineHtml(block.children) : `<p>${inlineHtml(block.children)}</p>`;
      if (block.t === 'rule') return '<hr>';
      if (block.t === 'math') return `<div data-math="display">${escapeHtml(block.tex)}</div>`;
      if (block.t === 'quote') return `<blockquote>${blockHtml(block.children)}</blockquote>`;
      if (block.t === 'code')
        return `<pre data-lang="${escapeHtml(block.lang)}"><code>${escapeHtml(block.text)}</code></pre>`;
      if (block.t === 'list') {
        const items = block.items
          .map((item) => {
            const task = item.checked === null ? '' : ` data-task="${item.checked ? 'done' : 'todo'}"`;
            return `<li${task}>${blockHtml(item.children, true)}</li>`;
          })
          .join('');
        return block.ordered ? `<ol start="${block.start}">${items}</ol>` : `<ul>${items}</ul>`;
      }
      const row = (cells: Inline[][], tag: 'th' | 'td') =>
        `<tr>${cells
          .map((cell, at) => {
            const align = block.align[at];
            return `<${tag}${align ? ` align="${align}"` : ''}>${inlineHtml(cell)}</${tag}>`;
          })
          .join('')}</tr>`;
      return `<table><thead>${row(block.head, 'th')}</thead><tbody>${block.rows.map((cells) => row(cells, 'td')).join('')}</tbody></table>`;
    })
    .join('');
}

/**
 * The source as sanitised nodes. DOMPurify parses in a document of its own with no window, so nothing in it runs or
 * loads before it is drawn.
 */
function sanitized(source: string, refs: HostRefs | null, math: boolean): Node[] {
  const fragment = DOMPurify.sanitize(blockHtml(parseMarkdown(source, refs, math)), {
    ALLOWED_TAGS,
    ALLOWED_ATTR,
    ALLOW_DATA_ATTR: false,
    ALLOW_ARIA_ATTR: false,
    RETURN_DOM_FRAGMENT: true,
  });
  return Array.from(fragment.childNodes);
}

const HEADING_CLASS = [
  'text-lg font-semibold',
  'text-[15px] font-semibold',
  'text-sm font-semibold',
  'text-[13px] font-semibold',
  'text-xs font-semibold',
  'text-xs font-semibold',
];
const CODE = 'rounded bg-neutral-200 px-1 font-mono text-xs';
/** A person mentioned, drawn as Bitbucket and GitHub draw one. */
const PERSON = 'rounded-full bg-neutral-200 px-1.5 py-px font-medium text-text';
const CELL = 'border border-line px-2.5 py-1.5 align-top';
const ALIGN: Record<string, string> = { left: 'text-left', center: 'text-center', right: 'text-right' };

/** Tags drawn as themselves with no attribute, each with its look. */
const PLAIN: Record<string, string> = {
  abbr: '',
  b: '',
  br: '',
  caption: 'py-1 text-left text-neutral-700',
  dd: 'ml-5',
  del: '',
  dl: 'm-0',
  dt: 'font-semibold',
  em: '',
  hr: 'm-0 border-0 border-t border-line',
  i: '',
  ins: '',
  kbd: 'rounded border border-line bg-surface px-1 font-mono text-xs',
  mark: '',
  q: '',
  s: '',
  samp: 'font-mono text-xs',
  small: 'text-xs',
  span: '',
  strike: '',
  strong: '',
  sub: '',
  summary: 'cursor-pointer',
  sup: '',
  tbody: '',
  tfoot: '',
  thead: 'bg-surface',
  tr: '',
  tt: 'font-mono text-xs',
  var: '',
};
const TABLE_PARTS = new Set(['table', 'thead', 'tbody', 'tfoot', 'tr', 'ul', 'ol']);

/** `srcset` with each address written out, when every one is http or https. */
function safeSrcset(srcset: string | null): string | undefined {
  if (!srcset) return undefined;
  const candidates = srcset.split(',').map((candidate) => {
    const [address = '', ...descriptor] = candidate.trim().split(/\s+/);
    const src = safeImageSrc(address);
    return src === null ? null : [src, ...descriptor].join(' ');
  });
  return candidates.every((candidate) => candidate !== null) ? candidates.join(', ') : undefined;
}

const size = (value: string | null) => (value !== null && /^\d{1,5}%?$/.test(value) ? value : undefined);

/**
 * A sanitised node drawn as React. Each tag picks the attributes it keeps, so what reaches the page is only what this
 * function writes.
 */
function draw(node: Node, key: number): ReactNode {
  if (node.nodeType === Node.TEXT_NODE) return node.textContent;
  if (!(node instanceof Element)) return null;
  const tag = node.localName;
  const attr = (name: string) => node.getAttribute(name);
  const kids = () =>
    Array.from(node.childNodes)
      // A table or list holds no text of its own; React warns on the whitespace between its rows.
      .filter((child) => !(TABLE_PARTS.has(tag) && child.nodeType === Node.TEXT_NODE && !child.textContent?.trim()))
      .map((child, at) => draw(child, at));

  if (tag === 'a') {
    const ref = attr('data-ref');
    if (ref !== null) {
      const session = sessionIdOfHref(ref);
      return session ? (
        <SessionLinkChip key={key} sessionId={session}>
          {kids()}
        </SessionLinkChip>
      ) : (
        <FileLink key={key} refText={ref}>
          {kids()}
        </FileLink>
      );
    }
    const href = safeHref(attr('href') ?? '');
    const session = href ? sessionIdOfHref(href) : null;
    if (session)
      return (
        <SessionLinkChip key={key} sessionId={session}>
          {kids()}
        </SessionLinkChip>
      );
    return href ? (
      <TextLink key={key} href={href}>
        {kids()}
      </TextLink>
    ) : (
      <span key={key}>{kids()}</span>
    );
  }
  if (tag === 'img') {
    const src = safeImageSrc(attr('src') ?? '');
    // A path in the Session's folder (`shots/home.png`), read with the console's credential.
    const local = src === null ? localImagePath(attr('src') ?? '') : null;
    if (local !== null) return <ReplyImage key={key} src={local} alt={attr('alt') ?? ''} />;
    if (src === null) return null;
    return (
      <img
        key={key}
        src={src}
        alt={attr('alt') ?? ''}
        title={attr('title') ?? undefined}
        width={size(attr('width'))}
        height={size(attr('height'))}
        loading="lazy"
        referrerPolicy="no-referrer"
        className="inline h-auto max-w-full align-middle"
      />
    );
  }
  if (tag === 'source') {
    const srcset = safeSrcset(attr('srcset'));
    return srcset ? <source key={key} srcSet={srcset} media={attr('media') ?? undefined} /> : null;
  }
  if (tag === 'picture') return <picture key={key}>{kids()}</picture>;
  const math = attr('data-math');
  // Only the parser writes `data-math` where math is on; raw HTML that carries it only typesets, with `trust` off.
  if ((tag === 'span' || tag === 'div') && (math === 'inline' || math === 'display'))
    return <MathFormula key={key} tex={node.textContent ?? ''} display={math === 'display'} />;
  if (tag === 'pre') {
    return (
      <FencedBlock
        key={key}
        lang={attr('data-lang') ?? ''}
        text={node.textContent ?? ''}
        className="m-0 overflow-auto rounded-lg bg-code p-3 font-mono text-xs text-code-text"
      />
    );
  }
  if (tag === 'code') {
    // A link around it already says where it goes.
    if (node.parentElement?.closest('a'))
      return (
        <code key={key} className={CODE}>
          {kids()}
        </code>
      );
    return <InlineCode key={key} text={node.textContent ?? ''} />;
  }
  const heading = /^h([1-6])$/.exec(tag);
  if (heading) {
    const level = Number(heading[1]);
    // Markdown sits under the page's own headings, so its `#` is an h2.
    return createElement(
      `h${Math.min(level + 1, 6)}`,
      { key, className: `m-0 mt-1 ${HEADING_CLASS[level - 1]}` },
      kids(),
    );
  }
  if (tag === 'p' || tag === 'div') {
    // `<p align="center">` centres a README's badges.
    return createElement(tag, { key, className: `m-0 ${ALIGN[attr('align') ?? ''] ?? ''}` }, kids());
  }
  if (tag === 'blockquote') {
    return (
      <blockquote key={key} className="m-0 flex flex-col gap-2 border-l-3 border-line pl-3 text-neutral-700">
        {kids()}
      </blockquote>
    );
  }
  if (tag === 'ul' || tag === 'ol') {
    const start = Number.parseInt(attr('start') ?? '', 10);
    return createElement(
      tag,
      {
        key,
        start: tag === 'ol' && Number.isFinite(start) ? start : undefined,
        className: `m-0 flex flex-col gap-1 pl-5 ${tag === 'ol' ? 'list-decimal' : 'list-disc'}`,
      },
      kids(),
    );
  }
  if (tag === 'li') {
    const task = attr('data-task');
    if (task !== 'done' && task !== 'todo') return <li key={key}>{kids()}</li>;
    return (
      <li key={key} className="list-none">
        <Checkbox
          checked={task === 'done'}
          disabled
          onChange={() => {}}
          label={task === 'done' ? 'Done' : 'Not done'}
          className="mr-1.5 -ml-5 align-middle"
        />
        {kids()}
      </li>
    );
  }
  if (tag === 'table') return <MarkdownTable key={key}>{kids()}</MarkdownTable>;
  if (tag === 'th' || tag === 'td') {
    const span = (name: string) => {
      const value = Number.parseInt(attr(name) ?? '', 10);
      return Number.isFinite(value) && value > 1 ? Math.min(value, 100) : undefined;
    };
    return createElement(
      tag,
      {
        key,
        colSpan: span('colspan'),
        rowSpan: span('rowspan'),
        // Kept for Copy as Markdown, which writes the column's `:---` from it.
        align: ALIGN[attr('align') ?? ''] ? (attr('align') ?? undefined) : undefined,
        className: `${CELL} ${ALIGN[attr('align') ?? ''] ?? 'text-left'} ${tag === 'th' ? 'font-semibold' : ''}`,
      },
      kids(),
    );
  }
  if (tag === 'details') {
    const children = Array.from(node.childNodes);
    const summary = children.find((child) => child instanceof Element && child.localName === 'summary');
    return (
      <MarkdownDetails
        key={key}
        open={node.hasAttribute('open')}
        summary={summary ? Array.from(summary.childNodes).map((child, at) => draw(child, at)) : 'Details'}
      >
        {children.filter((child) => child !== summary).map((child, at) => draw(child, at))}
      </MarkdownDetails>
    );
  }
  if (tag === 'span' && node.hasAttribute('data-person')) {
    return (
      <span key={key} className={PERSON}>
        {kids()}
      </span>
    );
  }
  if (tag === 'br' || tag === 'hr') return createElement(tag, { key, className: PLAIN[tag] || undefined });
  if (tag in PLAIN) return createElement(tag, { key, className: PLAIN[tag] || undefined }, kids());
  return <Fragment key={key}>{kids()}</Fragment>;
}

/**
 * Markdown drawn the way GitHub draws it, with the HTML GitHub allows in a comment: tables, links, images, folds. No
 * script runs, no style applies, and only http and https images load. Parsed once per text, drawn again only when it
 * or `refs` changes; `refs` turns on a pull request's commit, `#123` and mention links.
 */
export const Markdown = memo(function Markdown({
  source,
  className = '',
  refs = null,
  math = false,
  streaming = false,
}: {
  source: string;
  className?: string;
  refs?: HostRefs | null;
  /** `$…$`, `$$…$$`, `\(…\)`, `\[…\]` and `math` fences typeset (Settings › Chat › Render math). */
  math?: boolean;
  /** The text still grows: code blocks hold their Mermaid diagram and Run button until it stops. */
  streaming?: boolean;
}) {
  const nodes = useMemo(() => sanitized(source, refs, math), [source, refs, math]);
  return (
    <div
      onCopy={copyAsMarkdown}
      className={`flex min-w-0 flex-col gap-2.5 text-[13px] leading-relaxed wrap-anywhere ${className}`}
    >
      <StillStreaming.Provider value={streaming}>
        {nodes.map((node, index) => draw(node, index))}
      </StillStreaming.Provider>
    </div>
  );
});

/** Inline code; a path in it (`src/a.ts:12`) opens the file when a Session's conversation draws it. */
function InlineCode({ text }: { text: string }) {
  const code = <code className={CODE}>{text}</code>;
  return useIsFileRef(text) ? <FileLink refText={text}>{code}</FileLink> : code;
}
