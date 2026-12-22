/** A Jupyter notebook's cell, read to draw: Markdown as Markdown, code with what it printed and drew. */
export type NotebookCell =
  | { type: 'markdown'; source: string }
  | { type: 'raw'; source: string }
  | { type: 'code'; source: string; count: number | null; outputs: NotebookOutput[] };

export type NotebookOutput =
  | { type: 'text'; text: string; error: boolean }
  | { type: 'markdown'; text: string }
  | { type: 'image'; src: string; alt: string };

export type Notebook = { language: string | null; cells: NotebookCell[] };

type Json = Record<string, unknown>;

/** nbformat keeps multi-line strings as a list of lines. */
const joined = (value: unknown): string =>
  Array.isArray(value) ? value.map(String).join('') : typeof value === 'string' ? value : '';

/** Terminal colours in a traceback, which a page cannot draw. */
// biome-ignore lint/suspicious/noControlCharactersInRegex: matching the escape character is the point
const ANSI = /\u001b\[[0-9;]*[A-Za-z]/g;

const isObject = (value: unknown): value is Json => typeof value === 'object' && value !== null;

/** A rich output's best view: an image, then Markdown, then plain text. HTML is never drawn; its plain text is. */
function richOutput(data: Json): NotebookOutput | null {
  for (const type of ['image/png', 'image/jpeg', 'image/gif']) {
    const body = joined(data[type]).replace(/\s/g, '');
    if (body) return { type: 'image', src: `data:${type};base64,${body}`, alt: joined(data['text/plain']) || type };
  }
  const svg = joined(data['image/svg+xml']);
  // An SVG in an `<img>` runs no script and loads nothing.
  if (svg)
    return {
      type: 'image',
      src: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`,
      alt: joined(data['text/plain']) || 'SVG',
    };
  const markdown = joined(data['text/markdown']);
  if (markdown) return { type: 'markdown', text: markdown };
  const text = joined(data['text/plain']);
  return text ? { type: 'text', text, error: false } : null;
}

function output(value: unknown): NotebookOutput | null {
  if (!isObject(value)) return null;
  if (value.output_type === 'stream') return { type: 'text', text: joined(value.text), error: value.name === 'stderr' };
  if (value.output_type === 'error') {
    const trace = Array.isArray(value.traceback) ? value.traceback.map(String).join('\n') : '';
    return { type: 'text', text: (trace || `${value.ename}: ${value.evalue}`).replace(ANSI, ''), error: true };
  }
  return isObject(value.data) ? richOutput(value.data) : null;
}

/** Reads an `.ipynb`; throws when the text is not a notebook. */
export function readNotebook(text: string): Notebook {
  const value: unknown = JSON.parse(text);
  if (!isObject(value) || !Array.isArray(value.cells)) throw new Error('The file is not a Jupyter notebook');
  const metadata = isObject(value.metadata) ? value.metadata : {};
  const language =
    (isObject(metadata.language_info) && typeof metadata.language_info.name === 'string'
      ? metadata.language_info.name
      : null) ??
    (isObject(metadata.kernelspec) && typeof metadata.kernelspec.language === 'string'
      ? metadata.kernelspec.language
      : null);
  const cells = value.cells.filter(isObject).map((cell): NotebookCell => {
    const source = joined(cell.source);
    if (cell.cell_type === 'markdown') return { type: 'markdown', source };
    if (cell.cell_type === 'raw') return { type: 'raw', source };
    return {
      type: 'code',
      source,
      count: typeof cell.execution_count === 'number' ? cell.execution_count : null,
      outputs: (Array.isArray(cell.outputs) ? cell.outputs : [])
        .map(output)
        .filter((shown): shown is NotebookOutput => shown !== null),
    };
  });
  return { language, cells };
}
