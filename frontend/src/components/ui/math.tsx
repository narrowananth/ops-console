import { useEffect, useState } from 'react';

type Katex = typeof import('katex').default;

let loading: Promise<Katex> | null = null;

/** KaTeX and its stylesheet, loaded with the first formula. */
function loadKatex(): Promise<Katex> {
  loading ??= Promise.all([import('katex'), import('katex/dist/katex.min.css')]).then(([module]) => module.default);
  return loading;
}

const rendered = new Map<string, string | null>();

/** The formula as KaTeX's markup; null when it does not read, which leaves its source showing. */
function render(katex: Katex, tex: string, display: boolean): string | null {
  const key = `${display ? 'D' : 'I'}${tex}`;
  const kept = rendered.get(key);
  if (kept !== undefined) return kept;
  let markup: string | null;
  try {
    markup = katex.renderToString(tex, {
      displayMode: display,
      throwOnError: true,
      // No \href, \url, \htmlClass or any other command that writes active HTML.
      trust: false,
      strict: 'ignore',
      maxSize: 20,
      maxExpand: 1000,
      output: 'htmlAndMathml',
    });
  } catch {
    markup = null;
  }
  rendered.set(key, markup);
  return markup;
}

/**
 * A TeX formula typeset by KaTeX, whose MathML is what a screen reader reads (one `math` per formula). Until KaTeX loads, and when the TeX does not read, the source shows as written.
 * `data-tex` keeps the source for a copy (t3code: copying a formula keeps its TeX).
 */
export function MathFormula({ tex, display }: { tex: string; display: boolean }) {
  const [markup, setMarkup] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    loadKatex().then(
      (katex) => {
        if (live) setMarkup(render(katex, tex, display));
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [tex, display]);
  const source = display ? `$$${tex}$$` : `$${tex}$`;
  const Tag = display ? 'div' : 'span';
  if (markup === null) {
    return (
      <Tag data-tex={source} className={`font-mono text-xs ${display ? 'block overflow-x-auto' : ''}`}>
        {source}
      </Tag>
    );
  }
  return (
    <Tag
      data-tex={source}
      className={display ? 'block max-w-full overflow-x-auto overflow-y-hidden py-1' : 'inline'}
      // KaTeX's own markup from TeX, with `trust: false`: it writes no link, script or handler.
      // biome-ignore lint/security/noDangerouslySetInnerHtml: KaTeX output for a formula, trust off
      dangerouslySetInnerHTML={{ __html: markup }}
    />
  );
}

/**
 * On copy, the formulas in the selection go to the clipboard as their TeX, `$…$` or `$$…$$`, in place of KaTeX's
 * layout text.
 */
export function copyWithTex(event: React.ClipboardEvent<HTMLElement>): void {
  const selection = window.getSelection();
  if (!selection || selection.rangeCount === 0 || selection.isCollapsed) return;
  const fragment = selection.getRangeAt(0).cloneContents();
  const formulas = fragment.querySelectorAll('[data-tex]');
  // A selection inside one formula holds no `[data-tex]` of its own.
  const inside = selection.anchorNode?.parentElement?.closest('[data-tex]');
  if (formulas.length === 0 && !inside) return;
  if (inside && formulas.length === 0) {
    event.clipboardData.setData('text/plain', inside.getAttribute('data-tex') ?? '');
    event.preventDefault();
    return;
  }
  for (const formula of formulas) formula.replaceWith(formula.getAttribute('data-tex') ?? '');
  const holder = document.createElement('div');
  holder.append(fragment);
  event.clipboardData.setData('text/plain', holder.innerText || holder.textContent || '');
  event.preventDefault();
}
