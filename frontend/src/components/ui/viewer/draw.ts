export type DiagramKind = 'mermaid' | 'dot';

/** The drawing code is not there: it failed to load, as against a source it could not read. */
export class DrawingUnavailable extends Error {}

/** Runs the loader once and keeps what it gave; a failure is not kept, so the next open tries again. */
function loadOnce<T>(load: () => Promise<T>): () => Promise<T> {
  let kept: Promise<T> | undefined;
  return () => {
    kept ??= load().catch((failure: unknown) => {
      kept = undefined;
      throw new DrawingUnavailable(failure instanceof Error ? failure.message : String(failure));
    });
    return kept;
  };
}

const loadMermaid = loadOnce(async () => {
  const { default: library } = await import('mermaid');
  // Strict level: no click handlers, and no HTML in labels, so the SVG is shapes and text only.
  library.initialize({
    startOnLoad: false,
    securityLevel: 'strict',
    htmlLabels: false,
    flowchart: { htmlLabels: false },
    suppressErrorRendering: true,
  });
  return library;
});

const loadViz = loadOnce(async () => {
  const { instance } = await import('@viz-js/viz');
  return instance();
});

let counter = 0;

/** SVG at its own size: an `<img>` has no page to take a width of 100% from. */
function sized(svg: string): string {
  const doc = new DOMParser().parseFromString(svg, 'image/svg+xml');
  const root = doc.documentElement;
  const box = root
    .getAttribute('viewBox')
    ?.split(/[\s,]+/)
    .map(Number);
  if (box && box.length === 4 && box.every(Number.isFinite)) {
    root.setAttribute('width', String(box[2]));
    root.setAttribute('height', String(box[3]));
    root.removeAttribute('style');
  }
  return new XMLSerializer().serializeToString(root);
}

/** The diagram as an SVG string. The drawing code loads on the first call. Throws what the parser said when the source does not read. */
export async function draw(kind: DiagramKind, source: string): Promise<string> {
  if (kind === 'mermaid') {
    const library = await loadMermaid();
    return sized((await library.render(`diagram-${counter++}`, source)).svg);
  }
  const engine = await loadViz();
  return sized(engine.renderString(source, { format: 'svg' }));
}

/** The drawing as a PNG at twice its size, on white, so it reads on any page it is pasted into. */
export async function pngOf(svg: string): Promise<Blob> {
  const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = image.naturalWidth * 2;
    canvas.height = image.naturalHeight * 2;
    const pen = canvas.getContext('2d');
    if (!pen) throw new Error('The browser has no canvas to draw on');
    pen.fillStyle = '#fff';
    pen.fillRect(0, 0, canvas.width, canvas.height);
    pen.drawImage(image, 0, 0, canvas.width, canvas.height);
    return await new Promise<Blob>((done, fail) =>
      canvas.toBlob((png) => (png ? done(png) : fail(new Error('The drawing is too large for a PNG'))), 'image/png'),
    );
  } finally {
    URL.revokeObjectURL(url);
  }
}
