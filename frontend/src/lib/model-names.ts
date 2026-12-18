import { AGENT_MODELS } from '@ops-console/shared';

/** A model the models endpoint named, for an id the console's own list lacks. */
type Named = { id: string; name: string };

/** `gpt-6.3-astra` as `GPT 6.3 Astra`, `claude-opus-5-5` as `Claude Opus 5.5`: an id no list names, made readable. */
function tidy(id: string): string {
  const claude = /^claude-([a-z]+)-(\d+)-(\d+)/.exec(id);
  if (claude?.[1]) return `Claude ${claude[1].charAt(0).toUpperCase()}${claude[1].slice(1)} ${claude[2]}.${claude[3]}`;
  return id
    .split('-')
    .filter(Boolean)
    .map((word) =>
      /^gpt$/i.test(word) ? 'GPT' : /^\d/.test(word) ? word : word.charAt(0).toUpperCase() + word.slice(1),
    )
    .join(' ');
}

/**
 * A model's name wherever the console shows one: the console's own list, then the models endpoint's names, then the
 * id made readable. Never the raw id: an endpoint name written as an id (Codex's `GPT-5.6-Luna`) is made readable too.
 */
export function modelFullName(id: string, served: readonly Named[] = []): string {
  const listed = AGENT_MODELS.find((one) => one.id === id)?.name;
  if (listed) return listed;
  const name = served.find((one) => one.id === id)?.name;
  return name && /\s/.test(name) ? name : tidy(name ?? id);
}

/** The name without its maker where the maker is the agent's own: `Sonnet 5.5`, `GPT 6.0 Luna`. */
export const modelShortName = (id: string, served: readonly Named[] = []): string =>
  modelFullName(id, served).replace(/^Claude /, '');

/**
 * A model as the lists name it: Claude's by family (`Opus`), as they always have; any other model by its short name
 * (`GPT 6.0 Luna`).
 */
export function modelFamily(id: string): string {
  const family = /^claude-([a-z]+)/.exec(id)?.[1];
  if (family) return family.charAt(0).toUpperCase() + family.slice(1);
  const loose = ['opus', 'sonnet', 'haiku', 'fable'].find((word) => id.toLowerCase().includes(word));
  return loose ? loose.charAt(0).toUpperCase() + loose.slice(1) : modelShortName(id);
}
