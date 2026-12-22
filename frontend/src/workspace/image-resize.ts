import { IMAGE_MAX_EDGE } from '../lib/composer-settings';

/** Image types the browser can draw and write back; a GIF would lose its frames, an SVG has no pixels to scale. */
const RESIZABLE = new Set(['image/png', 'image/jpeg', 'image/webp']);

/** The size an image of `width` by `height` takes to fit `max` on its long edge; null when it fits already. */
export function fitWithin(
  width: number,
  height: number,
  max = IMAGE_MAX_EDGE,
): { width: number; height: number } | null {
  const long = Math.max(width, height);
  if (long <= max || long === 0) return null;
  const scale = max / long;
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/**
 * `file` scaled down to fit `max` on its long edge, in its own type and under its own name (Settings › Chat › Resize
 * image attachments). Anything else, a smaller image, or one the browser cannot read, comes back as it was.
 */
export async function resizeImage(file: File, max = IMAGE_MAX_EDGE): Promise<File> {
  if (!RESIZABLE.has(file.type) || typeof createImageBitmap === 'undefined') return file;
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    return file;
  }
  const size = fitWithin(bitmap.width, bitmap.height, max);
  if (size === null) {
    bitmap.close();
    return file;
  }
  const canvas = document.createElement('canvas');
  canvas.width = size.width;
  canvas.height = size.height;
  const context = canvas.getContext('2d');
  if (!context) return file;
  context.imageSmoothingQuality = 'high';
  context.drawImage(bitmap, 0, 0, size.width, size.height);
  bitmap.close();
  const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, file.type, 0.92));
  return blob ? new File([blob], file.name, { type: file.type, lastModified: file.lastModified }) : file;
}
