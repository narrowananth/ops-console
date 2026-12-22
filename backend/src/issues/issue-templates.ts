import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import type { IssueTemplate } from '@ops-console/shared';
import { load } from 'js-yaml';
import { z } from 'zod';

/** The folders a Git host reads issue templates from, relative to the Repo. */
const FOLDERS = [
  '.github/ISSUE_TEMPLATE',
  '.gitlab/issue_templates',
  '.gitea/ISSUE_TEMPLATE',
  '.gitea/issue_template',
  '.forgejo/ISSUE_TEMPLATE',
  '.forgejo/issue_template',
];
/** A Repo's one template, where a host reads it with no folder. */
const SINGLE = ['.github/ISSUE_TEMPLATE.md', '.github/issue_template.md'];
const MAX_TEMPLATES = 50;
const MAX_BYTES = 256 * 1024;

/** A list written either way YAML allows, or as GitHub's comma-separated string. */
const names = z
  .union([z.array(z.union([z.string(), z.number()])), z.string(), z.null()])
  .optional()
  .transform((value) => {
    if (value === undefined || value === null) return [];
    const all = Array.isArray(value) ? value.map(String) : value.split(',');
    return all.map((one) => one.trim()).filter(Boolean);
  });

const frontSchema = z.looseObject({
  name: z.string().optional(),
  about: z.string().optional(),
  description: z.string().optional(),
  title: z.union([z.string(), z.null()]).optional(),
  labels: names,
  assignees: names,
});

/** One field of a GitHub issue form; its label becomes a heading, its text or default the words under it. */
const formItem = z.looseObject({
  type: z.string(),
  attributes: z
    .looseObject({
      label: z.string().optional(),
      description: z.string().optional(),
      value: z.string().optional(),
      placeholder: z.string().optional(),
      options: z.array(z.union([z.string(), z.looseObject({ label: z.string() })])).optional(),
    })
    .optional(),
});

const formSchema = frontSchema.extend({ body: z.array(formItem).optional() });

/** Front matter between `---` lines at the top of a Markdown template, and the text after it. */
function splitFront(text: string): { front: unknown; body: string } {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text);
  if (!match) return { front: {}, body: text };
  try {
    return { front: load(match[1] ?? '') ?? {}, body: match[2] ?? '' };
  } catch {
    return { front: {}, body: text };
  }
}

const stem = (file: string) => path.basename(file).replace(/\.(md|ya?ml)$/i, '');

/** A Markdown template: GitHub's and Gitea's front matter, or GitLab's plain text named by its file. */
export function markdownTemplate(file: string, text: string): IssueTemplate {
  const { front, body } = splitFront(text);
  const parsed = frontSchema.safeParse(front);
  const meta = parsed.success ? parsed.data : frontSchema.parse({});
  return {
    file,
    name: meta.name ?? stem(file),
    about: meta.about ?? meta.description ?? null,
    title: meta.title ?? '',
    body: body.trim(),
    labels: meta.labels,
    assignees: meta.assignees,
  };
}

/** A GitHub issue form written out as Markdown: each field's label as a heading. Null when it is not a form. */
export function formTemplate(file: string, text: string): IssueTemplate | null {
  let raw: unknown;
  try {
    raw = load(text);
  } catch {
    return null;
  }
  const parsed = formSchema.safeParse(raw);
  if (!parsed.success || parsed.data.body === undefined) return null;
  const form = parsed.data;
  const parts = (form.body ?? []).flatMap((item) => {
    const at = item.attributes ?? {};
    if (item.type === 'markdown') return [];
    const options = (at.options ?? []).map((one) => `- [ ] ${typeof one === 'string' ? one : one.label}`).join('\n');
    const words = at.value ?? options ?? '';
    return at.label ? [`### ${at.label}\n\n${words || at.placeholder || ''}`.trim()] : [];
  });
  return {
    file,
    name: form.name ?? stem(file),
    about: form.description ?? form.about ?? null,
    title: form.title ?? '',
    body: parts.join('\n\n'),
    labels: form.labels,
    assignees: form.assignees,
  };
}

async function readSmall(file: string): Promise<string | null> {
  try {
    const text = await readFile(file, 'utf8');
    return text.length > MAX_BYTES ? null : text;
  } catch {
    return null;
  }
}

/** The issue templates a Repo keeps in its folder, by name; a host's `config.yml` and unreadable files are left out. */
export async function readIssueTemplates(repoDir: string): Promise<IssueTemplate[]> {
  const found: IssueTemplate[] = [];
  for (const folder of FOLDERS) {
    let entries: string[];
    try {
      entries = (await readdir(path.join(repoDir, folder))).sort();
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (found.length >= MAX_TEMPLATES) break;
      const file = `${folder}/${entry}`;
      if (/^config\.ya?ml$/i.test(entry)) continue;
      const text = /\.(md|ya?ml)$/i.test(entry) ? await readSmall(path.join(repoDir, file)) : null;
      if (text === null) continue;
      const template = /\.md$/i.test(entry) ? markdownTemplate(file, text) : formTemplate(file, text);
      if (template) found.push(template);
    }
  }
  for (const file of SINGLE) {
    const text = await readSmall(path.join(repoDir, file));
    if (text !== null) found.push(markdownTemplate(file, text));
  }
  return found.sort((a, b) => a.name.localeCompare(b.name));
}
