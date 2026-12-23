import type { BrowserContext, Page } from 'playwright-core';

/** A recording stops at this size, as t3code's does. */
export const MAX_RECORDING_BYTES = 50 * 1024 * 1024;
/** The widest a recording is drawn: a Retina panel's frames are halved. */
const MAX_WIDTH = 1920;
/** The bytes read back from the encoder page per call. */
const CHUNK = 4 * 1024 * 1024;

export type RecordingMark =
  | { kind: 'click'; x: number; y: number }
  | { kind: 'key'; label: string }
  | { kind: 'agent'; x: number; y: number };

/**
 * The encoder, run in a page of the Session's Chrome that no tab shows: it draws each frame on a canvas, marks clicks,
 * keys and the agent's pointer when asked, and records the canvas with the page's own MediaRecorder as WebM. The page
 * redraws at the frame rate, so a page that stands still still makes a video of its length.
 */
const ENCODER = `(({ fps, maxBytes, maxWidth, marks: showMarks }) => {
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d');
  const chunks = [];
  const marks = [];
  let size = 0;
  let full = false;
  let image = null;
  let page = null;
  let recorder = null;
  let timer = null;
  let bytes = null;
  const draw = () => {
    if (!image) return;
    context.fillStyle = '#000';
    context.fillRect(0, 0, canvas.width, canvas.height);
    const fit = Math.min(canvas.width / image.width, canvas.height / image.height);
    const width = image.width * fit;
    const height = image.height * fit;
    const left = (canvas.width - width) / 2;
    const top = (canvas.height - height) / 2;
    context.drawImage(image, left, top, width, height);
    const scale = width / page.width;
    const now = performance.now();
    for (let i = marks.length - 1; i >= 0; i--) {
      const mark = marks[i];
      const age = (now - mark.at) / (mark.kind === 'key' ? 1200 : 600);
      if (age >= 1) { marks.splice(i, 1); continue; }
      context.globalAlpha = 1 - age;
      if (mark.kind === 'click') {
        context.beginPath();
        context.arc(left + mark.x * scale, top + mark.y * scale, (8 + 18 * age) * Math.max(1, scale), 0, Math.PI * 2);
        context.strokeStyle = '#3b82f6';
        context.lineWidth = 3 * Math.max(1, scale);
        context.stroke();
      } else if (mark.kind === 'agent') {
        const x = left + mark.x * scale;
        const y = top + mark.y * scale;
        const unit = 1.2 * Math.max(1, scale);
        context.beginPath();
        context.moveTo(x, y);
        context.lineTo(x + 14 * unit, y + 6 * unit);
        context.lineTo(x + 7 * unit, y + 8 * unit);
        context.lineTo(x + 5 * unit, y + 15 * unit);
        context.closePath();
        context.fillStyle = '#f97316';
        context.fill();
        context.strokeStyle = '#fff';
        context.lineWidth = 1.5 * unit;
        context.stroke();
      } else {
        const fontSize = Math.round(canvas.height / 24);
        context.font = '600 ' + fontSize + 'px system-ui, sans-serif';
        const text = mark.label;
        const textWidth = context.measureText(text).width;
        const x = (canvas.width - textWidth) / 2;
        const y = canvas.height - fontSize * 1.6;
        context.fillStyle = 'rgba(17,17,17,0.85)';
        context.fillRect(x - fontSize * 0.6, y - fontSize, textWidth + fontSize * 1.2, fontSize * 1.5);
        context.fillStyle = '#fff';
        context.fillText(text, x, y + fontSize * 0.2);
      }
      context.globalAlpha = 1;
    }
  };
  const start = () => {
    const stream = canvas.captureStream(fps);
    const type = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'].find((t) => MediaRecorder.isTypeSupported(t));
    recorder = new MediaRecorder(stream, { mimeType: type, videoBitsPerSecond: 4000000 });
    recorder.ondataavailable = (event) => {
      if (event.data.size === 0) return;
      chunks.push(event.data);
      size += event.data.size;
      if (size >= maxBytes && recorder.state !== 'inactive') {
        full = true;
        recorder.stop();
      }
    };
    recorder.start(1000);
    timer = setInterval(draw, 1000 / fps);
  };
  window.__opsConsoleRecorder = {
    async frame(base64, width, height) {
      const data = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
      const next = await createImageBitmap(new Blob([data], { type: 'image/jpeg' }));
      if (!recorder) {
        const shrink = Math.min(1, maxWidth / next.width);
        canvas.width = Math.max(2, Math.round((next.width * shrink) / 2) * 2);
        canvas.height = Math.max(2, Math.round((next.height * shrink) / 2) * 2);
      }
      image?.close();
      image = next;
      page = { width, height };
      draw();
      if (!recorder) start();
      return { size, full };
    },
    mark(mark) {
      if (showMarks || mark.kind === 'agent') marks.push({ ...mark, at: performance.now() });
    },
    async stop() {
      clearInterval(timer);
      if (recorder && recorder.state !== 'inactive') {
        await new Promise((resolve) => {
          recorder.onstop = resolve;
          recorder.stop();
        });
      }
      bytes = new Uint8Array(await new Blob(chunks, { type: 'video/webm' }).arrayBuffer());
      return bytes.length;
    },
    read(from, length) {
      const part = bytes.subarray(from, from + length);
      let text = '';
      for (let i = 0; i < part.length; i += 0x8000) text += String.fromCharCode(...part.subarray(i, i + 0x8000));
      return btoa(text);
    },
  };
})`;

/**
 * One recording of one tab. The tab hands it the frames Chrome sends; it passes at most one per frame interval to the
 * encoder, and drops a frame while the last one is still being drawn.
 */
export class TabRecorder {
  private lastSent = 0;
  private busy = false;
  private stopped = false;
  readonly startedAt = new Date();
  /** Set once the encoder reported its size cap. */
  full = false;

  private constructor(
    private readonly page: Page,
    private readonly fps: number,
    private readonly onFull: () => void,
  ) {}

  static async start(
    context: BrowserContext,
    options: { fps: number; showInput: boolean; maxBytes?: number },
    onFull: () => void,
  ): Promise<TabRecorder> {
    const page = await context.newPage();
    await page.evaluate(
      `${ENCODER}(${JSON.stringify({
        fps: options.fps,
        maxBytes: options.maxBytes ?? MAX_RECORDING_BYTES,
        maxWidth: MAX_WIDTH,
        marks: options.showInput,
      })})`,
    );
    return new TabRecorder(page, options.fps, onFull);
  }

  frame(base64: string, size: { width: number; height: number }): void {
    const now = Date.now();
    if (this.stopped || this.busy || now - this.lastSent < 1000 / this.fps) return;
    this.lastSent = now;
    this.busy = true;
    void this.page
      .evaluate(
        ([data, width, height]) =>
          (
            globalThis as unknown as {
              __opsConsoleRecorder: { frame(d: string, w: number, h: number): Promise<{ full: boolean }> };
            }
          ).__opsConsoleRecorder.frame(data, width, height),
        [base64, size.width, size.height] as const,
      )
      .then(
        ({ full }) => {
          if (full && !this.full) {
            this.full = true;
            this.onFull();
          }
        },
        () => {},
      )
      .finally(() => {
        this.busy = false;
      });
  }

  mark(mark: RecordingMark): void {
    if (this.stopped) return;
    void this.page
      .evaluate(
        (one) =>
          (globalThis as unknown as { __opsConsoleRecorder: { mark(m: unknown): void } }).__opsConsoleRecorder.mark(
            one,
          ),
        mark,
      )
      .catch(() => {});
  }

  /** Ends the recording and answers its WebM bytes; the encoder page closes. */
  async stop(): Promise<Buffer> {
    this.stopped = true;
    try {
      const size = (await this.page.evaluate('(async () => window.__opsConsoleRecorder.stop())()')) as number;
      const parts: Buffer[] = [];
      for (let from = 0; from < size; from += CHUNK) {
        const base64 = (await this.page.evaluate(`window.__opsConsoleRecorder.read(${from}, ${CHUNK})`)) as string;
        parts.push(Buffer.from(base64, 'base64'));
      }
      return Buffer.concat(parts);
    } finally {
      await this.page.close().catch(() => {});
    }
  }
}
