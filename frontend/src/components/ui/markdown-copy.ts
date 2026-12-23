import { tableToMarkdown } from './table-copy';

/**
 * Drawn Markdown back to its source, for a copy of selected reply text (t3code's markdown clipboard): bold, italics,
 * code, links, file links, lists, quotes, headings, code blocks, tables and formulas come out as Markdown, not as the
 * page's plain text.
 */
export function markdownOf(root: Node): string {
  return tidy(blocks(root, ''));
}

const tidy = (text: string) =>
  text
    .replace(/\n{3,}/g, '\n\n')
    .replace(/[ \t]+\n/g, '\n')
    .trim();

/** The Markdown heading level of a drawn heading: the renderer draws `#` as h2. */
const headingLevel = (tag: string) => Math.max(1, Number(tag.slice(1)) - 1);

function blocks(node: Node, indent: string): string {
  let out = '';
  for (const child of node.childNodes) out += block(child, indent);
  return out;
}

function block(node: Node, indent: string): string {
  if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? '';
  if (!(node instanceof Element)) return '';
  if (node.hasAttribute('data-find-ignore') || node.getAttribute('aria-hidden') === 'true') return '';
  const tag = node.localName;
  // A message of the conversation is a list item of the page, not of the text.
  if (node.hasAttribute('data-message-id')) return `\n\n${tidy(blocks(node, ''))}\n\n`;
  const fence = node.getAttribute('data-code-block');
  if (fence !== null) {
    const code = node.querySelector('pre code')?.textContent ?? node.querySelector('pre')?.textContent ?? '';
    const lang = fence === 'text' ? '' : fence;
    return `\n\n${indent}\`\`\`${lang}\n${code.replace(/\n$/, '')}\n${indent}\`\`\`\n\n`;
  }
  if (tag === 'pre') return `\n\n\`\`\`\n${(node.textContent ?? '').replace(/\n$/, '')}\n\`\`\`\n\n`;
  if (tag === 'table') return `\n\n${tableToMarkdown(node)}\n\n`;
  if (/^h[1-6]$/.test(tag)) return `\n\n${'#'.repeat(headingLevel(tag))} ${inline(node).trim()}\n\n`;
  if (tag === 'p') return `\n\n${inline(node).trim()}\n\n`;
  if (tag === 'hr') return '\n\n---\n\n';
  if (tag === 'blockquote') {
    const inner = tidy(blocks(node, ''));
    return `\n\n${inner
      .split('\n')
      .map((line) => (line === '' ? '>' : `> ${line}`))
      .join('\n')}\n\n`;
  }
  if (tag === 'ul' || tag === 'ol') {
    const start = Number.parseInt(node.getAttribute('start') ?? '1', 10) || 1;
    const items = [...node.children].filter((child) => child.localName === 'li');
    const lines = items.map((item, at) => {
      const box = item.querySelector(':scope > input[type=checkbox]');
      const task = box instanceof HTMLInputElement ? (box.checked ? '[x] ' : '[ ] ') : '';
      const marker = tag === 'ol' ? `${start + at}. ` : '- ';
      const body = tidy(blocks(item, `${indent}${' '.repeat(marker.length)}`));
      const [first = '', ...rest] = body.split('\n');
      return [
        `${indent}${marker}${task}${first}`,
        ...rest.map((line) => (line === '' ? '' : `${indent}${' '.repeat(marker.length)}${line.trimStart()}`)),
      ].join('\n');
    });
    return `\n\n${lines.join('\n')}\n\n`;
  }
  if (tag === 'li') return `\n${indent}- ${tidy(blocks(node, indent))}\n`;
  if (tag === 'details') return `\n\n${tidy(blocks(node, indent))}\n\n`;
  if (tag === 'div' && node.getAttribute('data-tex') !== null) return `\n\n$$${node.getAttribute('data-tex')}$$\n\n`;
  if (tag === 'div' || tag === 'section' || tag === 'summary') {
    const hasBlocks = [...node.children].some((child) =>
      /^(p|ul|ol|pre|table|blockquote|h[1-6]|hr|div|details)$/.test(child.localName),
    );
    return hasBlocks ? blocks(node, indent) : `\n\n${inline(node).trim()}\n\n`;
  }
  return inline(node);
}

function inline(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? '';
  if (!(node instanceof Element)) return '';
  if (node.getAttribute('aria-hidden') === 'true') return '';
  const tag = node.localName;
  const tex = node.getAttribute('data-tex');
  if (tex !== null) return node.localName === 'div' ? `$$${tex}$$` : `$${tex}$`;
  const kids = () => [...node.childNodes].map(inline).join('');
  const fileRef = node.getAttribute('data-file-ref');
  if (fileRef !== null) {
    const shown = kids();
    if (node.querySelector('code') && node.childNodes.length === 1) return shown;
    return shown === fileRef ? `\`${fileRef}\`` : `[${shown}](${fileRef})`;
  }
  if (tag === 'strong' || tag === 'b') return wrap('**', kids());
  if (tag === 'em' || tag === 'i') return wrap('*', kids());
  if (tag === 'del' || tag === 's' || tag === 'strike') return wrap('~~', kids());
  if (tag === 'code') {
    const text = node.textContent ?? '';
    const ticks = text.includes('`') ? '``' : '`';
    return `${ticks}${text}${ticks}`;
  }
  if (tag === 'a') {
    const href = node.getAttribute('href');
    const text = kids();
    if (!href || href.startsWith('#')) return text;
    return text === href ? `<${href}>` : `[${text}](${href})`;
  }
  if (tag === 'img') return `![${node.getAttribute('alt') ?? ''}](${node.getAttribute('src') ?? ''})`;
  if (tag === 'br') return '\n';
  if (tag === 'input') return '';
  return kids();
}

/** `**text**` with the spaces a selection caught kept outside the markers, where Markdown needs them. */
function wrap(marker: string, text: string): string {
  const body = text.trim();
  if (body === '') return text;
  const before = text.slice(0, text.indexOf(body));
  const after = text.slice(text.indexOf(body) + body.length);
  return `${before}${marker}${body}${marker}${after}`;
}

/** The agent's tool steps and file changes, which a selection across them leaves out, and what a closed fold hides. */
const TOOL_WORK = '[data-tool-work], [hidden]';

/**
 * On copy of a selection across the conversation: when it runs over tool steps, only what was said is copied. A
 * selection inside one step, or with none in it, copies as the page would.
 */
export function copyConversation(event: React.ClipboardEvent<HTMLElement>): void {
  const selection = window.getSelection();
  if (event.isDefaultPrevented() || !selection || selection.rangeCount === 0) return;
  if (selection.getRangeAt(0).cloneContents().querySelector(TOOL_WORK) !== null) copyAsMarkdown(event);
}

/**
 * On copy inside drawn Markdown: the selection goes to the clipboard as Markdown, beside its HTML. A selection inside
 * one formula copies that formula's TeX.
 */
export function copyAsMarkdown(event: React.ClipboardEvent<HTMLElement>): void {
  const selection = window.getSelection();
  if (!selection || selection.rangeCount === 0 || selection.isCollapsed) return;
  const range = selection.getRangeAt(0);
  const inside = selection.anchorNode?.parentElement?.closest('[data-tex]');
  if (inside && inside === selection.focusNode?.parentElement?.closest('[data-tex]')) {
    event.clipboardData.setData('text/plain', inside.getAttribute('data-tex') ?? '');
    event.preventDefault();
    return;
  }
  const fragment = range.cloneContents();
  // A selection that starts inside a list item or a code block is cloned with that item or block around it.
  const holder = document.createElement('div');
  holder.append(fragment);
  for (const work of holder.querySelectorAll(TOOL_WORK)) work.remove();
  const markdown = markdownOf(holder);
  if (markdown === '') return;
  event.clipboardData.setData('text/plain', markdown);
  event.clipboardData.setData('text/html', holder.innerHTML);
  event.preventDefault();
}
