import { expect, test } from '@playwright/test';
import { findLinks } from '../src/components/ui/terminal-links';

/** What a line links, as the operator reads it: each link's text and where it leads. */
const links = (line: string) =>
  findLinks(line).map((link) =>
    link.kind === 'url' ? { text: link.text, url: link.url } : { text: link.text, file: link.targets[0] },
  );

test.describe('addresses', () => {
  test('end before the punctuation of a sentence and a bracket they did not open', () => {
    expect(links('Local:   http://localhost:5173/.')).toEqual([
      { text: 'http://localhost:5173/', url: 'http://localhost:5173/' },
    ]);
    expect(links('(see https://example.com/docs)')).toEqual([
      { text: 'https://example.com/docs', url: 'https://example.com/docs' },
    ]);
    expect(links('https://en.example.com/wiki/Go_(lang)')[0]?.text).toBe('https://en.example.com/wiki/Go_(lang)');
  });

  test('of other schemes and Git remotes link nothing, not even their tails', () => {
    expect(links('redis://cache.example.com/0')).toEqual([]);
    expect(links('remote: git@github.com:acme/widgets.git')).toEqual([]);
  });
});

test.describe('files', () => {
  test('with a position, relative, rooted or on Windows', () => {
    expect(links('src/app.ts:12:5 is wrong')).toEqual([
      { text: 'src/app.ts:12:5', file: { path: 'src/app.ts', line: 12, column: 5 } },
    ]);
    expect(links('./a.js:12:function f() {')).toEqual([{ text: './a.js:12', file: { path: './a.js', line: 12 } }]);
    expect(links('see /usr/local/etc/nginx.conf.')).toEqual([
      { text: '/usr/local/etc/nginx.conf', file: { path: '/usr/local/etc/nginx.conf' } },
    ]);
    expect(links('C:\\src\\App.cs(3,5): error CS1002: ; expected')).toEqual([
      { text: 'C:\\src\\App.cs(3,5)', file: { path: 'C:\\src\\App.cs', line: 3, column: 5 } },
    ]);
    expect(links('main.go:7: undefined: x')).toEqual([{ text: 'main.go:7', file: { path: 'main.go', line: 7 } }]);
  });

  test('that could be words, routes or versions link nothing', () => {
    expect(links('read README.md and/or ask')).toEqual([]);
    expect(links('GET /api/users 200 in 3ms')).toEqual([]);
    expect(links('node v24.1.0, 12:30:45')).toEqual([]);
  });

  test('quoted or escaped, spaces and all', () => {
    expect(links("cat 'my dir/notes.md':4")).toEqual([
      { text: "'my dir/notes.md':4", file: { path: 'my dir/notes.md', line: 4 } },
    ]);
    expect(links('open my\\ dir/a.ts:3')).toEqual([
      { text: 'my\\ dir/a.ts:3', file: { path: 'my dir/a.ts', line: 3 } },
    ]);
  });

  test('in the formats test runners, compilers, linters and stack traces print', () => {
    const cases: [string, string, { path: string; line: number; column?: number }][] = [
      [
        ' ❯ tests/my dir/a.test.ts:3:13',
        'tests/my dir/a.test.ts:3:13',
        { path: 'tests/my dir/a.test.ts', line: 3, column: 13 },
      ],
      [
        'rspec ./spec/my dir/a_spec.rb:2 # A eq',
        './spec/my dir/a_spec.rb:2',
        { path: './spec/my dir/a_spec.rb', line: 2 },
      ],
      ['In my dir/build.sh line 3:', 'my dir/build.sh line 3', { path: 'my dir/build.sh', line: 3 }],
      [
        '/w/my dir/t.swift:1:11: warning: Trailing Semicolon Violation: Lines should not have trailing semicolons',
        '/w/my dir/t.swift:1:11',
        { path: '/w/my dir/t.swift', line: 1, column: 11 },
      ],
      [
        'my dir/t.rb:2:3: W: [Correctable] Lint/UselessAssignment: Useless assignment to variable - x.',
        'my dir/t.rb:2:3',
        { path: 'my dir/t.rb', line: 2, column: 3 },
      ],
      ['    at run (/w/my dir/a.js:3:9)', '/w/my dir/a.js:3:9', { path: '/w/my dir/a.js', line: 3, column: 9 }],
      [
        '  File "/w/my dir/app.py", line 3, in main',
        '"/w/my dir/app.py", line 3',
        { path: '/w/my dir/app.py', line: 3 },
      ],
      [' --> src/main.rs:2:18', 'src/main.rs:2:18', { path: 'src/main.rs', line: 2, column: 18 }],
      [
        'src/my dir/a.ts(3,5): error TS2322: Type string is not assignable',
        'src/my dir/a.ts(3,5)',
        { path: 'src/my dir/a.ts', line: 3, column: 5 },
      ],
      [
        './my dir/run.sh: line 3: foo: command not found',
        './my dir/run.sh: line 3',
        { path: './my dir/run.sh', line: 3 },
      ],
    ];
    for (const [line, text, file] of cases) expect(links(line), line).toEqual([{ text, file }]);
  });

  test('in formats no rule names: the marker ends the path and every start is a reading, longest first', () => {
    expect(links('At C:\\My Repo\\build.ps1:3 char:5')).toEqual([
      { text: 'C:\\My Repo\\build.ps1:3', file: { path: 'C:\\My Repo\\build.ps1', line: 3 } },
    ]);
    expect(links('PHP Fatal error:  Oops in /w/my dir/a.php on line 3')).toEqual([
      { text: '/w/my dir/a.php on line 3', file: { path: '/w/my dir/a.php', line: 3 } },
    ]);
    expect(links('Died at /w/my dir/app.pl line 3.')[0]?.file).toEqual({ path: '/w/my dir/app.pl', line: 3 });
    const [link] = findLinks('error: cannot open src/my dir/a.ts:3');
    expect(link?.kind === 'file' && link.targets.map((one) => one.path)).toEqual([
      'cannot open src/my dir/a.ts',
      'open src/my dir/a.ts',
      'src/my dir/a.ts',
      'dir/a.ts',
    ]);
  });

  test('beside an address on the same line each keep their own link', () => {
    expect(links('src/server.ts:4 listening on http://127.0.0.1:3000')).toEqual([
      { text: 'src/server.ts:4', file: { path: 'src/server.ts', line: 4 } },
      { text: 'http://127.0.0.1:3000', url: 'http://127.0.0.1:3000' },
    ]);
  });
});
