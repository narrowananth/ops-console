/** Where a probe names a file or folder at any depth of the path (`/blog/wp-login.php`). */
const ANYWHERE = new Set([
  'wp-admin',
  'wp-login.php',
  'wp-content',
  'xmlrpc.php',
  '.git',
  '.aws',
  '.ssh',
  '.ds_store',
  'phpmyadmin',
  'cgi-bin',
  'eval-stdin.php',
  'jmx-console',
]);

/** Where a word is a probe only as the first segment: deeper it is an ordinary route name (`/api/server-status`). */
const FIRST = new Set(['pma', 'shell', 'server-status', 'solr', 'boot.ini']);

/** Segments that name a probe together, next to each other at any depth. */
const SEQUENCES = [
  ['vendor', 'phpunit'],
  ['etc', 'passwd'],
  ['manager', 'html'],
];

const COMMANDS = '(?:cat|ls|id|whoami|uname|wget|curl|nc|sh|bash|ping|echo|sleep)';

const INJECTION = new RegExp(
  [
    /['"]\s*or\s+1\s*=\s*1/,
    /\bunion\s+(?:all\s+)?select\b/,
    /\binformation_schema\b/,
    /\b(?:pg_)?sleep\s*\(\s*\d/,
    /\bbenchmark\s*\(\s*\d/,
    /<\s*script/,
    /javascript\s*:/,
    /\bonerror\s*=/,
    /\$\{(?:(?!\$\{)[^}])*jndi\s*:/,
    /\{\{\s*\d+\s*\*\s*\d+\s*\}\}/,
    /;\s*cat\s+\/etc/,
    /\|\s*(?:sh|bash)\b/,
    new RegExp(`\\$\\(\\s*${COMMANDS}\\b`),
    new RegExp(`\`\\s*${COMMANDS}\\b[^\`]*\``),
  ]
    .map((pattern) => pattern.source)
    .join('|'),
);

function decoded(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

/** The text as written, and decoded once and twice (`%252e` is `%2e` is `.`), lower case. */
function forms(text: string): string[] {
  // Nothing in it to decode, as in nearly every log message.
  if (!/[%+]/.test(text)) return [text.toLowerCase()];
  const once = decoded(text);
  const twice = decoded(once);
  return [...new Set([text, once, twice].flatMap((form) => [form, form.replaceAll('+', ' ')]))].map((form) =>
    form.toLowerCase(),
  );
}

function isProbe(path: string): boolean {
  const segments = (path.split(/[?#]/, 1)[0] ?? '').split('/').filter((segment) => segment !== '');
  if (segments.some((segment) => ANYWHERE.has(segment) || segment === '.env' || segment.startsWith('.env.'))) {
    return true;
  }
  if (FIRST.has(segments[0] ?? '')) return true;
  return SEQUENCES.some((sequence) =>
    segments.some((_, at) => sequence.every((word, offset) => segments[at + offset] === word)),
  );
}

/**
 * Why a request looks like an attack probe, or null. Only a label: the Alert is read and ranked the same either way.
 * Matches on the path and the log message; rare words in prose and ordinary routes do not match.
 */
export function suspicionOf({
  path,
  message,
}: {
  method?: string | null;
  path: string;
  message: string;
}): string | null {
  const paths = forms(path);
  if (paths.some((form) => form.includes('../') || form.includes('..\\') || form.includes('%2e%2e'))) {
    return 'Path traversal';
  }
  if (paths.some(isProbe)) return 'Known probe path';
  if ([...paths, ...forms(message)].some((form) => INJECTION.test(form))) {
    return 'Injection attempt';
  }
  return null;
}
