// The text can come from any page, so no pattern here may read the same run of characters again from each place in it.
/** A run without spaces up to an `@`, and the password of the URI in it. */
const BEFORE_AT = /(?<![^\s@])[^\s@]+@/g;
const URI_PASSWORD = /(:(?<=\b[a-z][a-z0-9+.-]*:)\/\/[^\s:/@]+:)([^\s@]+)(@)/i;
const PLACEHOLDER_SOURCE = String.raw`\{\{secret:(\d+)\}\}`;
export const PLACEHOLDER = new RegExp(PLACEHOLDER_SOURCE, 'g');
const SPLIT = new RegExp(`(${PLACEHOLDER_SOURCE})`);

/** A run of name characters with a secret word in it. The lookahead reads the run once, however often the word is in it. */
const KEY_NAME = String.raw`(?=[\w.-]*(?:pass(?:word|wd)?|pwd|secret|token|api[_-]?key|private[_-]?key|credentials?|authorization|cookie))[\w.-]*`;
// `"password": "x"`, `PASSWORD='x'`, `token = "x y"`: a quoted value may hold spaces.
const QUOTED_FIELD = new RegExp(
  String.raw`(["']?)(?<![\w.-])(${KEY_NAME})\1(\s*[=:]\s*)(["'])((?:(?!\4)[^\n])+)\4`,
  'gi',
);
// `DB_PASSWORD=x`, `secret_key: x`.
const BARE_FIELD = new RegExp(
  String.raw`(["']?)(?<![\w.-])(${KEY_NAME})\1([ \t]*[=:][ \t]*)(?!["'{[])([^\s"',;}\]#]+)`,
  'gi',
);
const XML_FIELD = new RegExp(String.raw`<(${KEY_NAME})>([^<]+)</\1>`, 'gi');
const PRIVATE_KEY = /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g;
const PRIVATE_KEY_END = /-----END [A-Z ]*PRIVATE KEY(?=(-----))/g;
// `host:port:database:user:password`; a `\:` inside a field is not a separator.
const PGPASS_LINE = /^((?:(?:[^:\\\n]|\\.)*:){4})(.+)$/gm;
const NOT_SECRET = /^(true|false|null|none|yes|no)$/i;
// `credentialModeJson`, `passwordFile`, `tokenUrl`, `AUTH_TOKEN_TYPE`: a setting about the secret, not the secret.
const SETTING_NAME = /(mode|type|kind|method|source|provider|file|path|name|url|length|expiry|expires)(json)?$/i;
const IS_PLACEHOLDER = new RegExp(`^${PLACEHOLDER_SOURCE}$`);

/**
 * Swaps the secrets in a file or a fetched page for `{{secret:<n>}}`: the value of a field whose name says password,
 * secret, token, API key or credential, in .env, JSON, YAML, TOML, INI or XML shape; the password of a URI; a private
 * key block; and the password of each `.pgpass` line. A field named for a setting about the secret, such as
 * `credentialModeJson` or `passwordFile`, keeps its value. A secret in a shape this does not know passes through.
 */
export function maskText(text: string, keep: (value: string) => number, fileName = ''): string {
  const mark = (value: string) =>
    IS_PLACEHOLDER.test(value) || NOT_SECRET.test(value) ? value : `{{secret:${keep(value)}}}`;
  // Past the last END line each open BEGIN line would read on to the end of the text.
  const lastEnd = [...text.matchAll(PRIVATE_KEY_END)].at(-1);
  const keysEnd = lastEnd ? lastEnd.index + lastEnd.join('').length : 0;
  let masked = text.slice(0, keysEnd).replace(PRIVATE_KEY, (block) => mark(block)) + text.slice(keysEnd);
  if (/^(\.pgpass|pgpass\.conf)$/.test(fileName)) {
    masked = masked.replace(PGPASS_LINE, (line: string, head: string, value: string) =>
      line.startsWith('#') ? line : `${head}${mark(value)}`,
    );
  }
  // Each step skips the placeholders already there: the `secret` in one would read as a field name.
  const steps: ((part: string) => string)[] = [
    (part) =>
      part.replace(QUOTED_FIELD, (all, q: string, key: string, joint: string, quote: string, value: string) =>
        SETTING_NAME.test(key) ? all : `${q}${key}${q}${joint}${quote}${mark(value)}${quote}`,
      ),
    (part) =>
      part.replace(BARE_FIELD, (all, q: string, key: string, joint: string, value: string) =>
        SETTING_NAME.test(key) ? all : `${q}${key}${q}${joint}${mark(value)}`,
      ),
    (part) =>
      part.replace(XML_FIELD, (all, key: string, value: string) =>
        SETTING_NAME.test(key) ? all : `<${key}>${mark(value)}</${key}>`,
      ),
    (part) =>
      part.replace(BEFORE_AT, (run) =>
        run.replace(URI_PASSWORD, (_all, head: string, value: string, tail: string) => `${head}${mark(value)}${tail}`),
      ),
  ];
  return steps.reduce((current, step) => outsidePlaceholders(current, step), masked);
}

function outsidePlaceholders(text: string, change: (part: string) => string): string {
  // `split` with two groups puts the placeholder at 1 mod 3 and its digits, dropped, at 2 mod 3.
  return text
    .split(SPLIT)
    .map((part, index) => (index % 3 === 0 ? change(part) : index % 3 === 1 ? part : ''))
    .join('');
}
