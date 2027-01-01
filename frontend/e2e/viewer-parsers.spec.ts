import { expect, test } from '@playwright/test';
import { type Block, type HostRefs, type Inline, parseMarkdown, safeHref } from '../src/components/ui/markdown-parse';
import { parseDelimited, sortRows } from '../src/components/ui/viewer/csv';
import { asOpsResult, parseJson } from '../src/components/ui/viewer/json';
import { blockFile, viewKind } from '../src/components/ui/viewer/kinds';

test.describe('CSV and TSV', () => {
  test('quotes keep a comma, a line break and a doubled quote inside one cell', () => {
    const text = 'name,note\r\n"Smith, Ann","said ""hi""\nthen left"\nBo,plain\n';
    expect(parseDelimited(text, ',')).toEqual([
      ['name', 'note'],
      ['Smith, Ann', 'said "hi"\nthen left'],
      ['Bo', 'plain'],
    ]);
  });

  test('a tab file splits on tabs and leaves commas alone', () => {
    expect(parseDelimited('a\tb,c\n1\t2', '\t')).toEqual([
      ['a', 'b,c'],
      ['1', '2'],
    ]);
  });

  test('a short row is padded to the header and an empty file has no rows', () => {
    expect(parseDelimited('a,b,c\n1', ',')).toEqual([
      ['a', 'b', 'c'],
      ['1', '', ''],
    ]);
    expect(parseDelimited('', ',')).toEqual([]);
  });

  test('sorting compares numbers as numbers, text as text, and none keeps the file order', () => {
    const rows = [['10'], ['9'], ['100']];
    expect(sortRows(rows, 0, 'asc').map((row) => row[0])).toEqual(['9', '10', '100']);
    expect(sortRows(rows, 0, 'desc').map((row) => row[0])).toEqual(['100', '10', '9']);
    expect(sortRows([['b'], ['a'], ['c']], 0, 'asc').map((row) => row[0])).toEqual(['a', 'b', 'c']);
    expect(sortRows(rows, 0, null)).toEqual(rows);
  });
});

test.describe('JSON', () => {
  test('a good file gives its value, and JSON Lines gives one value per line', () => {
    expect(parseJson('{"a":[1,null]}', false)).toEqual({ ok: true, value: { a: [1, null] } });
    expect(parseJson('{"a":1}\n\n{"a":2}\n', true)).toEqual({ ok: true, value: [{ a: 1 }, { a: 2 }] });
  });

  test('a parse error names its line', () => {
    const bad = parseJson('{\n  "a": 1,\n  "b": }\n', false);
    expect(bad).toMatchObject({ ok: false, line: 3 });
  });

  test('a JSON Lines error names the line that failed, counting blank lines', () => {
    const bad = parseJson('{"a":1}\n\n{"a":\n', true);
    expect(bad).toMatchObject({ ok: false, line: 3 });
  });

  test('one ops-result object reads as a result and anything else does not', () => {
    const result = {
      connection: 'orders-db',
      query: 'select 1',
      columns: ['n'],
      rows: [[1], [{ x: 1 }]],
      total: 2,
      ms: 4,
    };
    expect(asOpsResult(result)).toEqual({
      kind: 'result',
      connection: 'orders-db',
      query: 'select 1',
      columns: ['n'],
      rows: [[1], ['{"x":1}']],
      total: 2,
      ms: 4,
    });
    expect(asOpsResult({ connection: 'orders-db' })).toBeNull();
    expect(asOpsResult([result])).toBeNull();
  });
});

test.describe('file kinds', () => {
  test('the name decides the type the daemon serves as bytes', () => {
    const kinds = Object.fromEntries(
      [
        'a.md',
        'a.markdown',
        'a.json',
        'a.jsonl',
        'a.csv',
        'a.tsv',
        'a.mmd',
        'a.mermaid',
        'a.dot',
        'a.gv',
        'a.html',
        'a.svg',
        'a.pdf',
        'a.zip',
        'a.log',
      ].map((name) => [name, viewKind('application/octet-stream', name)]),
    );
    expect(kinds).toEqual({
      'a.md': 'markdown',
      'a.markdown': 'markdown',
      'a.json': 'json',
      'a.jsonl': 'jsonl',
      'a.csv': 'csv',
      'a.tsv': 'tsv',
      'a.mmd': 'mermaid',
      'a.mermaid': 'mermaid',
      'a.dot': 'dot',
      'a.gv': 'dot',
      'a.html': 'html',
      'a.svg': 'svg',
      'a.pdf': 'other',
      'a.zip': 'other',
      'a.log': 'text',
    });
    expect(viewKind('application/pdf', 'a.bin')).toBe('pdf');
    expect(viewKind('image/png', 'a.png')).toBe('image');
  });

  test('a code block of a drawable language gets a file name, any other does not', () => {
    expect(blockFile('json')).toBe('block.json');
    expect(blockFile('JSONL')).toBe('block.jsonl');
    expect(blockFile('markdown')).toBe('block.md');
    expect(blockFile('mermaid')).toBe('block.mmd');
    expect(blockFile('ops-result')).toBe('block.json');
    expect(blockFile('dot')).toBe('block.dot');
    expect(blockFile('ts')).toBeNull();
    expect(blockFile('')).toBeNull();
  });
});

test.describe('Markdown', () => {
  test('only http, https and mailto links are links', () => {
    expect(safeHref('https://example.com/a?b=1')).toBe('https://example.com/a?b=1');
    expect(safeHref('mailto:ops@example.com')).toBe('mailto:ops@example.com');
    for (const bad of [
      'javascript:alert(1)',
      'JaVaScRiPt:alert(1)',
      'data:text/html,x',
      'file:///etc/passwd',
      '/relative',
      '//example.com',
    ])
      expect(safeHref(bad)).toBeNull();
  });
});

test.describe('Markdown on a pull request', () => {
  const REPO = 'https://bitbucket.org/example/checkout-api';
  const refs: HostRefs = {
    commitBase: `${REPO}/commits/`,
    pullBase: `${REPO}/pull-requests/`,
    people: ['Ananth', 'Ananth Samuel'],
    logins: false,
  };
  const SHA = '9c1e4b7d2f0a6e3b8c5d1f4a7e0b3c6d9f2a5e8b';
  const inline = (source: string, readWith = refs): Inline[] => {
    const block = parseMarkdown(source, readWith)[0];
    return block?.t === 'paragraph' ? block.children : [];
  };

  test('a commit hash links to the commit on the host and reads as its first 7 characters', () => {
    expect(inline(`Fixed in ${SHA}.`)).toEqual([
      { t: 'text', text: 'Fixed in ' },
      { t: 'commit', sha: '9c1e4b7', href: `${REPO}/commits/${SHA}` },
      { t: 'text', text: '.' },
    ]);
    expect(inline('See 9c1e4b7 here')[1]).toEqual({ t: 'commit', sha: '9c1e4b7', href: `${REPO}/commits/9c1e4b7` });
  });

  test('a word of only letters or only digits, a short one or part of a longer word is no commit', () => {
    for (const text of [
      'deadbeef',
      '12345678',
      'abc12',
      'x9c1e4b7',
      '9c1e4b7z',
      'id 3f2a1b4c-9d8e-4f7a',
      'see example.com/builds/a1b2c3d4',
    ])
      expect(inline(text).some((node) => node.t === 'commit')).toBe(false);
  });

  test('#123 links to that pull request', () => {
    expect(inline('Follows #12, not a#3.')).toEqual([
      { t: 'text', text: 'Follows ' },
      { t: 'link', href: `${REPO}/pull-requests/12`, children: [{ t: 'text', text: '#12' }] },
      { t: 'text', text: ', not a#3.' },
    ]);
  });

  test('a host address that is not http or https links no hash and no number', () => {
    const text = `Fixed in ${SHA} for #12`;
    expect(inline(text, { ...refs, commitBase: 'javascript:commit/', pullBase: 'javascript:pull/' })).toEqual([
      { t: 'text', text },
    ]);
  });

  test('code spans, fences, raw code tags and links keep hashes and numbers as text', () => {
    const blocks = parseMarkdown(
      `\`${SHA}\` <code>9c1e4b7</code> [#12 and 9c1e4b7](https://example.com) <a href="https://example.com">#4</a>\n\n\`\`\`\n#12 ${SHA}\n\`\`\``,
      refs,
    );
    const nodes = JSON.stringify(blocks);
    expect(nodes).not.toContain('"t":"commit"');
    expect(nodes).not.toContain('pull-requests');
    expect(blocks[1]).toEqual({ t: 'code', lang: '', text: `#12 ${SHA}` });
  });

  test('a package scope is no mention', () => {
    expect(inline('bumps @types/node', { ...refs, logins: true }).some((node) => node.t === 'person')).toBe(false);
  });

  test('@Name of a person on the pull request reads as a mention, the longest name first', () => {
    expect(inline('Thanks @Ananth Samuel and @Ananth, cc me@example.com')).toEqual([
      { t: 'text', text: 'Thanks ' },
      { t: 'person', name: 'Ananth Samuel' },
      { t: 'text', text: ' and ' },
      { t: 'person', name: 'Ananth' },
      { t: 'text', text: ', cc me@example.com' },
    ]);
  });

  test('a GitHub @login reads as a mention only where logins are on', () => {
    expect(inline('ask @octo-cat')).toEqual([{ t: 'text', text: 'ask @octo-cat' }]);
    expect(inline('ask @octo-cat', { ...refs, logins: true })).toEqual([
      { t: 'text', text: 'ask ' },
      { t: 'person', name: 'octo-cat' },
    ]);
  });

  test('with no refs, hashes, numbers and mentions stay text', () => {
    expect(parseMarkdown(`Fixed in ${SHA} for #12, thanks @Ananth`)).toEqual([
      { t: 'paragraph', children: [{ t: 'text', text: `Fixed in ${SHA} for #12, thanks @Ananth` }] },
    ]);
  });
});

test.describe('Markdown limits', () => {
  const SIZE = 2 * 1024 * 1024;
  const backtickRuns = (() => {
    let text = '';
    for (let size = 1; text.length < SIZE; size++) text += `${'`'.repeat(size)}a`;
    return text;
  })();
  // What a 2 MB file the Viewer accepts could hold to stall the page: each is a loop with no end to find.
  const hostile: Record<string, string> = {
    'a line of quote marks': '>'.repeat(SIZE),
    'a line of list markers': `${'- '.repeat(SIZE / 2)}x`,
    'emphasis that never closes': '*a '.repeat(SIZE / 3),
    'bold that never closes': '**a '.repeat(SIZE / 4),
    'underscores that never close': '_a '.repeat(SIZE / 3),
    'strike that never closes': '~~a '.repeat(SIZE / 4),
    'backtick runs of every length': backtickRuns,
    'one run of backticks': '`'.repeat(SIZE),
    'brackets with no link': `${'[a '.repeat(SIZE / 3)}]`,
    'images with no link': `${'![a '.repeat(SIZE / 4)}]`,
    'addresses that are not links': 'http://['.repeat(SIZE / 8),
    'an address ending in a long run of punctuation': `http://a${'.'.repeat(SIZE)}x`,
    'a heading with a long run of spaces': `# a${' '.repeat(SIZE)}b`,
    'a table rule line of spaces': `a|b\n${' '.repeat(SIZE)}x`,
    'half a million list items': '- a\n'.repeat(SIZE / 4),
    'tags that never close': '<a '.repeat(SIZE / 3),
    'attributes with an open quote': '<a b="'.repeat(SIZE / 6),
    'attributes with mixed open quotes': `<a b="${"<a c='d ".repeat(SIZE / 9)}`,
    'comments that never close': '<!--'.repeat(SIZE / 4),
    'a line of HTML block openers': '<div>\n'.repeat(SIZE / 6),
  };
  // The time the parser itself works: on a busy machine the clock also counts the time other programs have the CPU.
  const parserMs = (parse: () => void): number => {
    const started = process.threadCpuUsage();
    parse();
    const { user, system } = process.threadCpuUsage(started);
    return (user + system) / 1000;
  };
  for (const [name, source] of Object.entries(hostile))
    test(`${name} parses in under a second`, () => {
      expect(parserMs(() => parseMarkdown(source))).toBeLessThan(1000);
    });

  const pullRequest: HostRefs = {
    commitBase: 'https://github.com/example/app/commit/',
    pullBase: 'https://github.com/example/app/pull/',
    people: ['Ananth', 'Ananth Samuel'],
    logins: true,
  };
  const onPullRequest: Record<string, string> = {
    'one long run of hex': 'a1'.repeat(SIZE / 2),
    'hex words': 'a1b2c3d4 '.repeat(SIZE / 9),
    'mentions with no name': '@ '.repeat(SIZE / 2),
    'pull numbers': '#1 '.repeat(SIZE / 3),
  };
  for (const [name, source] of Object.entries(onPullRequest))
    test(`${name} on a pull request parses in under a second`, () => {
      expect(parserMs(() => parseMarkdown(source, pullRequest))).toBeLessThan(1000);
    });

  test('quotes nested deeper than 8 levels keep the rest as text', () => {
    const levels = (blocks: Block[]): number =>
      blocks.reduce((deepest, block) => Math.max(deepest, block.t === 'quote' ? 1 + levels(block.children) : 0), 0);
    expect(levels(parseMarkdown(`${'>'.repeat(30)} deep`))).toBe(8);
    expect(levels(parseMarkdown('> > two'))).toBe(2);
  });
});
