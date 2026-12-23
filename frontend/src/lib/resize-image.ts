import { z } from 'zod';
import { RESIZE_IMAGES_KEY } from './composer-settings';
import { readStored } from './remember';

/** Settings › Chat › Resize image attachments: the longest edge an attached image keeps (t3code's limit). */
export const MAX_IMAGE_EDGE = 2000;

/** Pictures the browser can redraw without losing what they are: an animated GIF or an SVG goes as it is. */
const RESIZABLE = new Set(['image/png', 'image/jpeg', 'image/webp']);

/**
 * The file to upload: with Resize image attachments on, a PNG, JPEG or WebP over 2000 pixels on its longest edge is
 * scaled down to 2000, in its own format; anything else, or an image the browser cannot read, goes as it is.
 */
export async function resizedForUpload(file: File): Promise<File> {
  if (!RESIZABLE.has(file.type) || !readStored(RESIZE_IMAGES_KEY, z.boolean(), true)) return file;
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    return file;
  }
  const edge = Math.max(bitmap.width, bitmap.height);
  if (edge <= MAX_IMAGE_EDGE) {
    bitmap.close();
    return file;
  }
  const scale = MAX_IMAGE_EDGE / edge;
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext('2d')?.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, file.type, 0.9));
  return blob ? new File([blob], file.name, { type: file.type, lastModified: file.lastModified }) : file;
}
