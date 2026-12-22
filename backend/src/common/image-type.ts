/** Most bytes an image in a reply or a tool result may have to be shown. */
export const IMAGE_LIMIT = 20 * 1024 * 1024;

const EXTENSIONS: Record<string, string> = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/gif': '.gif',
  'image/webp': '.webp',
};

/**
 * An image's type from its first bytes, never from its name: PNG, JPEG, GIF or WebP. Null for anything else, SVG
 * included, so a file named `.png` that holds a page is never sent as an image.
 */
export function imageTypeOf(bytes: Uint8Array): string | null {
  const starts = (...head: number[]) => head.every((byte, at) => bytes[at] === byte);
  if (starts(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return 'image/png';
  if (starts(0xff, 0xd8, 0xff)) return 'image/jpeg';
  if (starts(0x47, 0x49, 0x46, 0x38)) return 'image/gif';
  if (starts(0x52, 0x49, 0x46, 0x46) && String.fromCharCode(...bytes.subarray(8, 12)) === 'WEBP') return 'image/webp';
  return null;
}

/** The extension an image of `type` is saved with. */
export function imageExtension(type: string): string | null {
  return EXTENSIONS[type] ?? null;
}

/** Base64 as written, padding and all: null for text with anything else in it, rather than the partial bytes Node reads. */
export function strictBase64(data: string): Buffer | null {
  const text = data.replace(/\s+/g, '');
  if (text.length === 0 || text.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(text)) return null;
  return Buffer.from(text, 'base64');
}
