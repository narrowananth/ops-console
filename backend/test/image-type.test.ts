import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ToolImages } from '../src/agent/tool-images';
import { imageTypeOf, strictBase64 } from '../src/common/image-type';

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

describe('image types', () => {
  it('reads the type from the bytes, never the name', () => {
    expect(imageTypeOf(Buffer.from(PNG, 'base64'))).toBe('image/png');
    expect(imageTypeOf(Buffer.from([0xff, 0xd8, 0xff, 0xe0]))).toBe('image/jpeg');
    expect(imageTypeOf(Buffer.from('GIF89a'))).toBe('image/gif');
    expect(imageTypeOf(Buffer.from('RIFF\0\0\0\0WEBPVP8 '))).toBe('image/webp');
    expect(imageTypeOf(Buffer.from('<svg></svg>'))).toBeNull();
  });

  it('takes base64 only as written', () => {
    expect(strictBase64('aGk=')?.toString()).toBe('hi');
    expect(strictBase64('aGk')).toBeNull();
    expect(strictBase64('a$k=')).toBeNull();
    expect(strictBase64('')).toBeNull();
  });
});

describe('ToolImages', () => {
  it('saves an image once under the hash of its bytes, and skips what is not one', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'ops-console-tool-images-'));
    const images = new ToolImages(dir);
    const name = images.keep(PNG);
    expect(name).toMatch(/^[0-9a-f]{40}\.png$/);
    expect(images.keep(PNG)).toBe(name);
    expect(readFileSync(path.join(dir, 'tool-images', name as string))).toEqual(Buffer.from(PNG, 'base64'));
    expect(images.read(name as string).type).toBe('image/png');
    expect(images.keep(Buffer.from('<svg/>').toString('base64'))).toBeNull();
    expect(images.keep('not base64!')).toBeNull();
    expect(() => images.read('../secrets.png')).toThrow();
  });
});
