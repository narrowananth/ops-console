import { type ListedFile, splitAttachments, splitElementPicks } from '@ops-console/shared';

/** A sent message taken apart: what the operator wrote, the files it listed and the picked-element blocks it carried. */
export type UnpackedMessage = {
  text: string;
  files: ListedFile[];
  picks: { page: string; selector: string; block: string }[];
};

/** A message as the console stored it, without the file list and element blocks it appended. */
export function unpackMessage(message: string): UnpackedMessage {
  const files = splitAttachments(message);
  const { text, picks } = splitElementPicks(files.text);
  return { text, files: files.attachments, picks };
}

/** A size as `fileSize` wrote it (`812 B`, `34 KB`, `1.2 MB`) back to bytes, so the same text comes out again. */
export function bytesOf(label: string | undefined): number {
  const match = /^([\d.]+) (B|KB|MB)$/.exec(label ?? '');
  if (!match) return 0;
  const unit = { B: 1, KB: 1024, MB: 1024 * 1024 }[match[2] as 'B' | 'KB' | 'MB'];
  return Math.round(Number(match[1]) * unit);
}

/** One line for a list: the operator's words with each file as `📎 name`, and how many elements went with it. */
export function previewOf(message: string): string {
  const { text, files, picks } = unpackMessage(message);
  const said = text
    .replace(/\[📎 ([^\]\n]+)\]/g, '📎 $1')
    .replace(/\s+/g, ' ')
    .trim();
  const placed = new Set([...text.matchAll(/\[📎 ([^\]\n]+)\]/g)].map((match) => match[1]));
  const loose = files.filter((file) => !placed.has(file.name)).map((file) => `📎 ${file.name}`);
  const elements = picks.length > 0 ? [`${picks.length} ${picks.length === 1 ? 'element' : 'elements'}`] : [];
  return [said, ...loose, ...elements].filter(Boolean).join(' · ');
}
