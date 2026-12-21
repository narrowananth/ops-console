/**
 * A drawn Markdown table as text for the clipboard, in the formats t3code's table menu offers: Markdown, CSV, HTML,
 * aligned columns for chat apps, and a PNG. A formula in a cell copies as its TeX (`data-tex`).
 */

/** One slot of the table's grid: the cell's text, or empty where a span covers it. */
type Slot = { text: string; cell: Element };

/** A cell's text on one line, each formula as its TeX and each `<br>` or block edge as a space. */
function cellText(cell: Element): string {
  const parts: string[] = [];
  const walk = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      parts.push(node.textContent ?? '');
      return;
    }
    if (!(node instanceof Element)) return;
    const tex = node.getAttribute('data-tex');
    if (tex !== null) {
      parts.push(tex);
      return;
    }
    if (node.localName === 'br') {
      parts.push(' ');
      return;
    }
    for (const child of node.childNodes) walk(child);
    if (/^(p|div|li|pre|ul|ol)$/.test(node.localName)) parts.push(' ');
  };
  walk(cell);
  return parts.join('').replace(/\s+/g, ' ').trim();
}

const span = (cell: Element, name: string) => {
  const value = Number.parseInt(cell.getAttribute(name) ?? '', 10);
  return Number.isFinite(value) && value > 0 ? Math.min(value, 100) : 1;
};

/** The rows the table draws, each cell laid on the grid so a value after a span stays under its header. */
export function tableGrid(table: Element): Slot[][] {
  const rows = [...table.querySelectorAll('tr')].filter((row) => row.closest('table') === table);
  const grid: Slot[][] = rows.map(() => []);
  rows.forEach((row, at) => {
    let column = 0;
    for (const cell of row.children) {
      if (cell.localName !== 'th' && cell.localName !== 'td') continue;
      const slots = grid[at] ?? [];
      while (slots[column]) column++;
      const text = cellText(cell);
      const across = span(cell, 'colspan');
      const down = Math.min(span(cell, 'rowspan'), rows.length - at);
      for (let y = 0; y < down; y++)
        for (let x = 0; x < across; x++) {
          const line = grid[at + y];
          if (line) line[column + x] = { text: y === 0 && x === 0 ? text : '', cell };
        }
      column += across;
    }
  });
  return grid.filter((row) => row.length > 0);
}

const width = (grid: Slot[][]) => grid.reduce((most, row) => Math.max(most, row.length), 0);
const texts = (grid: Slot[][]) =>
  grid.map((row) => Array.from({ length: width(grid) }, (_, at) => row[at]?.text ?? ''));

function alignOf(cell: Element | undefined): string {
  if (!cell) return '';
  const align = cell.getAttribute('data-align') ?? cell.getAttribute('align') ?? '';
  if (align) return align;
  const className = cell.getAttribute('class') ?? '';
  return /\btext-right\b/.test(className) ? 'right' : /\btext-center\b/.test(className) ? 'center' : '';
}

/** A GitHub Markdown table: the first row as the header, `|` escaped in cells, alignment kept. */
export function tableToMarkdown(table: Element): string {
  const grid = tableGrid(table);
  if (grid.length === 0) return '';
  const [head = [], ...body] = texts(grid);
  const row = (cells: string[]) => `| ${cells.map((cell) => cell.replace(/\|/g, '\\|')).join(' | ')} |`;
  const rule = head.map((_, at) => {
    const align = alignOf(grid[0]?.[at]?.cell);
    return align === 'center' ? ':---:' : align === 'right' ? '---:' : align === 'left' ? ':---' : '---';
  });
  return [row(head), `| ${rule.join(' | ')} |`, ...body.map(row)].join('\n');
}

const csvCell = (value: string) => (/[",\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value);

/** RFC 4180 CSV: a spanned slot stays an empty field, so later values stay under their headers. */
export function tableToCsv(table: Element): string {
  return texts(tableGrid(table))
    .map((row) => row.map(csvCell).join(','))
    .join('\n');
}

const ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' };
const escapeHtml = (text: string) => text.replace(/[&<>"]/g, (char) => ESCAPES[char] ?? char);

/** Inline styles only: mail clients and editors drop style sheets, and a copy from the dark theme must read on white. */
const CELL_STYLE = 'border:1px solid #d0d7de;padding:6px 12px;vertical-align:top';
const HEAD_STYLE = `${CELL_STYLE};background-color:#f6f8fa;color:#1f2328;font-weight:600`;

/** A plain HTML table with its own styles, which a mail, a document or a wiki pastes as a table. */
export function tableToHtml(table: Element): string {
  const rows = [...table.querySelectorAll('tr')].filter((row) => row.closest('table') === table);
  if (rows.length === 0) return '';
  const lines = rows.map((row) => {
    const cells = [...row.children]
      .filter((cell) => cell.localName === 'th' || cell.localName === 'td')
      .map((cell) => {
        const tag = cell.localName;
        const spans = ['colspan', 'rowspan']
          .filter((name) => span(cell, name) > 1)
          .map((name) => ` ${name}="${span(cell, name)}"`)
          .join('');
        const align = alignOf(cell);
        const style = `${tag === 'th' ? HEAD_STYLE : CELL_STYLE}${align ? `;text-align:${align}` : ''}`;
        return `<${tag}${spans} style="${style}">${escapeHtml(cellText(cell))}</${tag}>`;
      });
    return `<tr>${cells.join('')}</tr>`;
  });
  return ['<table style="border-collapse:collapse">', ...lines, '</table>'].join('\n');
}

/** Emoji and wide East Asian characters: two columns in a chat app's monospace font. */
const WIDE = /\p{Emoji_Presentation}|[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\uff00-\uff60]/u;

/** Columns a monospace chat font gives the text: wide East Asian characters and emoji take two. */
function columns(text: string): number {
  if (/^[ -~]*$/.test(text)) return text.length;
  let count = 0;
  for (const { segment } of new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text))
    count += WIDE.test(segment) ? 2 : 1;
  return count;
}

function pad(text: string, to: number, align: string): string {
  const gap = Math.max(0, to - columns(text));
  if (align === 'right') return ' '.repeat(gap) + text;
  if (align === 'center') return ' '.repeat(Math.floor(gap / 2)) + text + ' '.repeat(gap - Math.floor(gap / 2));
  return text + ' '.repeat(gap);
}

/**
 * Columns lined up with spaces for chat apps: the plain text is a code fence, which Slack and WhatsApp show
 * monospaced; the HTML flavour is a `<pre>` for apps that paste rich text.
 */
export function tableForChat(table: Element): { text: string; html: string } {
  const grid = tableGrid(table);
  if (grid.length === 0) return { text: '', html: '' };
  const rows = texts(grid);
  const widths = Array.from({ length: width(grid) }, (_, at) =>
    rows.reduce((most, row) => Math.max(most, columns(row[at] ?? '')), 1),
  );
  const aligns = widths.map((_, at) => alignOf(grid[0]?.[at]?.cell));
  const line = (row: string[]) =>
    widths
      .map((to, at) => pad(row[at] ?? '', to, aligns[at] ?? ''))
      .join('  ')
      .trimEnd();
  const [head = [], ...body] = rows;
  const aligned = [line(head), widths.map((to) => '-'.repeat(to)).join('  '), ...body.map(line)].join('\n');
  const fence = aligned.includes('```') ? '````' : '```';
  return { text: `${fence}\n${aligned}\n${fence}`, html: `<meta charset="utf-8"><pre>${escapeHtml(aligned)}</pre>` };
}

/** The table drawn on a white canvas at twice the screen's scale, as a PNG: header band, grid lines, cell text. */
export async function tableToPng(table: Element): Promise<Blob> {
  const rows = texts(tableGrid(table));
  const scale = 2;
  const font = '13px system-ui, -apple-system, "Segoe UI", sans-serif';
  const bold = `600 ${font}`;
  const padX = 12;
  const rowHeight = 30;
  const measure = document.createElement('canvas').getContext('2d');
  if (!measure) throw new Error('No canvas to draw the table on');
  const widths = Array.from({ length: rows[0]?.length ?? 0 }, (_, at) =>
    rows.reduce((most, row, y) => {
      measure.font = y === 0 ? bold : font;
      return Math.max(most, Math.ceil(measure.measureText(row[at] ?? '').width) + padX * 2);
    }, 40),
  );
  const total = widths.reduce((sum, one) => sum + one, 0) + 1;
  const canvas = document.createElement('canvas');
  canvas.width = total * scale;
  canvas.height = (rows.length * rowHeight + 1) * scale;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('No canvas to draw the table on');
  context.scale(scale, scale);
  context.fillStyle = '#ffffff';
  context.fillRect(0, 0, total, rows.length * rowHeight + 1);
  context.fillStyle = '#f6f8fa';
  context.fillRect(0, 0, total, rowHeight);
  context.strokeStyle = '#d0d7de';
  context.textBaseline = 'middle';
  rows.forEach((row, y) => {
    let x = 0.5;
    widths.forEach((cellWidth, at) => {
      context.strokeRect(x, y * rowHeight + 0.5, cellWidth, rowHeight);
      context.fillStyle = '#1f2328';
      context.font = y === 0 ? bold : font;
      context.fillText(row[at] ?? '', x + padX, y * rowHeight + rowHeight / 2);
      x += cellWidth;
    });
  });
  return new Promise((resolve, reject) =>
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('The table did not draw'))), 'image/png'),
  );
}
