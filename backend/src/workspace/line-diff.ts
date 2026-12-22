import type { PrFile } from '@ops-console/shared';

/** Files longer than this on either side show their counts only: the diff below is quadratic. */
const MAX_LINES = 4000;
const CONTEXT = 3;

type Line = PrFile['lines'][number];

/**
 * A unified diff of two texts, as `parseDiff` gives a file: hunk headers as context lines that start with `@@`, then
 * three lines of context around each change. For a host whose API serves file versions but no diff (Azure DevOps).
 */
export function lineDiff(name: string, before: string | null, after: string | null): PrFile {
  const old = splitLines(before);
  const now = splitLines(after);
  if (old.length > MAX_LINES || now.length > MAX_LINES) {
    return { name, additions: Math.max(0, now.length - old.length), deletions: 0, lines: [] };
  }
  const ops = editScript(old, now);
  const additions = ops.filter((op) => op.sign === '+').length;
  const deletions = ops.filter((op) => op.sign === '-').length;
  return { name, additions, deletions, lines: hunks(ops) };
}

function splitLines(text: string | null): string[] {
  if (text === null || text === '') return [];
  const lines = text.split('\n');
  if (lines.at(-1) === '') lines.pop();
  return lines;
}

type Op = { sign: '+' | '-' | ' '; text: string; oldAt: number; newAt: number };

/** The longest common subsequence's edit script, by dynamic programming over the lines between a shared head and tail. */
function editScript(a: string[], b: string[]): Op[] {
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  const x = a.slice(head, a.length - tail);
  const y = b.slice(head, b.length - tail);
  const width = y.length + 1;
  const table = new Uint32Array((x.length + 1) * width);
  for (let i = x.length - 1; i >= 0; i--) {
    for (let j = y.length - 1; j >= 0; j--) {
      table[i * width + j] =
        x[i] === y[j]
          ? (table[(i + 1) * width + j + 1] ?? 0) + 1
          : Math.max(table[(i + 1) * width + j] ?? 0, table[i * width + j + 1] ?? 0);
    }
  }
  const ops: Op[] = [];
  for (let k = 0; k < head; k++) ops.push({ sign: ' ', text: a[k] as string, oldAt: k, newAt: k });
  let i = 0;
  let j = 0;
  while (i < x.length || j < y.length) {
    if (i < x.length && j < y.length && x[i] === y[j]) {
      ops.push({ sign: ' ', text: x[i] as string, oldAt: head + i, newAt: head + j });
      i++;
      j++;
    } else if (
      j < y.length &&
      (i === x.length || (table[i * width + j + 1] ?? 0) >= (table[(i + 1) * width + j] ?? 0))
    ) {
      ops.push({ sign: '+', text: y[j] as string, oldAt: head + i, newAt: head + j });
      j++;
    } else {
      ops.push({ sign: '-', text: x[i] as string, oldAt: head + i, newAt: head + j });
      i++;
    }
  }
  for (let k = 0; k < tail; k++) {
    const oldAt = a.length - tail + k;
    ops.push({ sign: ' ', text: a[oldAt] as string, oldAt, newAt: b.length - tail + k });
  }
  return ops;
}

/** The changed ops with their context, cut into hunks under `@@ -a,b +c,d @@` headers. */
function hunks(ops: Op[]): Line[] {
  const keep = new Array<boolean>(ops.length).fill(false);
  ops.forEach((op, at) => {
    if (op.sign === ' ') return;
    for (let k = Math.max(0, at - CONTEXT); k <= Math.min(ops.length - 1, at + CONTEXT); k++) keep[k] = true;
  });
  const out: Line[] = [];
  let at = 0;
  while (at < ops.length) {
    if (!keep[at]) {
      at++;
      continue;
    }
    let end = at;
    while (end < ops.length && keep[end]) end++;
    const part = ops.slice(at, end);
    const first = part[0] as Op;
    const oldCount = part.filter((op) => op.sign !== '+').length;
    const newCount = part.filter((op) => op.sign !== '-').length;
    out.push({ sign: ' ', text: `@@ -${first.oldAt + 1},${oldCount} +${first.newAt + 1},${newCount} @@` });
    for (const op of part) out.push({ sign: op.sign, text: op.text });
    at = end;
  }
  return out;
}
