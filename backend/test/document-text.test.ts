import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { documentText } from '../src/agent/document-text';
import { zipOf } from './fakes/zip';
import { cpuTime } from './helpers';

let dir = '';
beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'document-text-'));
});
afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

async function textOf(name: string, body: Buffer | string) {
  const file = path.join(dir, name);
  await writeFile(file, body);
  return documentText(file);
}

describe('documentText', () => {
  it('reads a Word document: paragraphs, tabs, breaks and table rows', async () => {
    const xml = `<?xml version="1.0"?><w:document xmlns:w="w"><w:body>
      <w:p><w:r><w:t>Refund &amp; returns</w:t></w:r></w:p>
      <w:p><w:r><w:t xml:space="preserve">Step </w:t></w:r><w:r><w:tab/><w:t>one</w:t><w:br/><w:t>two</w:t></w:r></w:p>
      <w:tbl><w:tr><w:tc><w:p><w:r><w:t>Order</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Total</w:t></w:r></w:p></w:tc></w:tr></w:tbl>
    </w:body></w:document>`;
    const text = await textOf('plan.docx', zipOf({ 'word/document.xml': xml }));
    expect(text).toContain('Refund & returns');
    expect(text).toContain('Step \tone\ntwo');
    expect(text).toContain('Order');
    expect(text).toContain('Total');
  });

  it('reads a workbook sheet by sheet, shared strings, numbers and booleans in their columns', async () => {
    const text = await textOf(
      'sheet.xlsx',
      zipOf({
        'xl/workbook.xml': '<workbook><sheets><sheet name="Orders" sheetId="1" r:id="rId1"/></sheets></workbook>',
        'xl/_rels/workbook.xml.rels':
          '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml" Type="x"/></Relationships>',
        'xl/sharedStrings.xml': '<sst><si><t>Shop</t></si><si><r><t>example</t></r><r><t>.com</t></r></si></sst>',
        'xl/worksheets/sheet1.xml':
          '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1" t="b"><v>1</v></c></row><row r="2"><c r="A2" t="s"><v>1</v></c><c r="B2"><v>42.5</v></c></row></sheetData></worksheet>',
      }),
    );
    expect(text).toBe('## Sheet: Orders\n\nShop\t\tTRUE\nexample.com\t42.5');
  });

  it('reads slides in order, with their notes', async () => {
    const slide = (words: string) => `<p:sld><a:p><a:r><a:t>${words}</a:t></a:r></a:p></p:sld>`;
    const text = await textOf(
      'deck.pptx',
      zipOf({
        'ppt/slides/slide10.xml': slide('Last'),
        'ppt/slides/slide2.xml': slide('First'),
        'ppt/notesSlides/notesSlide2.xml': '<p:notes><a:p><a:r><a:t>Say hello</a:t></a:r></a:p></p:notes>',
      }),
    );
    expect(text).toBe('## Slide 2\n\nFirst\n\nNotes:\nSay hello\n\n## Slide 10\n\nLast');
  });

  it('reads an OpenDocument text, an RTF, an EPUB and a notebook', async () => {
    const odt = await textOf(
      'memo.odt',
      zipOf({
        'content.xml':
          '<office:document-content><office:body><office:text><text:h>Memo</text:h><text:p>a<text:s text:c="2"/>b<text:tab/>c</text:p></office:text></office:body></office:document-content>',
      }),
    );
    expect(odt).toBe('Memo\na  b\tc');

    const rtf = await textOf(
      'note.rtf',
      "{\\rtf1\\ansi{\\fonttbl{\\f0 Helvetica;}}{\\*\\generator Writer;}\\f0 Caf\\'e9 \\u8364? price\\par Next\\tab line}",
    );
    expect(rtf).toBe('Café € price\nNext\tline');

    const epub = await textOf(
      'book.epub',
      zipOf({
        'META-INF/container.xml':
          '<container><rootfiles><rootfile full-path="OEBPS/book.opf"/></rootfiles></container>',
        'OEBPS/book.opf':
          '<package><manifest><item id="c2" href="two.xhtml"/><item id="c1" href="one.xhtml"/></manifest><spine><itemref idref="c1"/><itemref idref="c2"/></spine></package>',
        'OEBPS/one.xhtml':
          '<html><head><title>x</title><style>p{}</style></head><body><h1>One</h1><p>Start.</p></body></html>',
        'OEBPS/two.xhtml': '<html><body><p>End.</p></body></html>',
      }),
    );
    expect(epub).toBe('# One\n\nStart.\n\nEnd.');

    const notebook = await textOf(
      'run.ipynb',
      JSON.stringify({
        metadata: { kernelspec: { language: 'python' } },
        cells: [
          { cell_type: 'markdown', source: ['# Load\n'] },
          { cell_type: 'code', source: 'print(1)', outputs: [{ output_type: 'stream', text: ['1\n'] }] },
        ],
      }),
    );
    expect(notebook).toBe(
      '## Cell 1 (markdown)\n\n# Load\n\n## Cell 2 (code)\n\n```python\nprint(1)\n```\n\nOutput:\n\n```\n1\n```',
    );
  });

  /** A workbook of one sheet with these rows. */
  const workbook = (rows: string, strings = '') =>
    zipOf({
      'xl/workbook.xml': '<workbook><sheets><sheet name="Far" sheetId="1" r:id="rId1"/></sheets></workbook>',
      'xl/_rels/workbook.xml.rels':
        '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>',
      'xl/sharedStrings.xml': `<sst><si><t>${strings}</t></si></sst>`,
      'xl/worksheets/sheet1.xml': `<worksheet><sheetData>${rows}</sheetData></worksheet>`,
    });

  it('reads a cell in the last column of a sheet, and skips one past it', async () => {
    const last = await textOf('last.xlsx', workbook('<row><c r="XFD1"><v>7</v></c></row>'));
    expect(last).toBe(`## Sheet: Far\n\n${'\t'.repeat(16_383)}7`);

    const past = '<c r="XFE1"><v>8</v></c><c r="AAAAAAA1"><v>9</v></c>';
    const first = await textOf('past.xlsx', workbook(`<row><c r="A1"><v>7</v></c>${past}</row>`));
    expect(first).toBe('## Sheet: Far\n\n7');
  });

  it('stops reading a workbook at the text limit', async () => {
    const files = {
      'columns.xlsx': workbook('<row><c r="XFD1"><v>7</v></c></row>'.repeat(5000)),
      'empty.xlsx': workbook('<row><c r="A1"><v>7</v></c><c r="XFD1"/></row>'.repeat(5000)),
      'strings.xlsx': workbook(`<row>${'<c t="s"><v>0</v></c>'.repeat(10_000)}</row>`, 'word '.repeat(10_000)),
    };
    for (const [name, body] of Object.entries(files)) {
      let text: string | null = null;
      expect(
        await cpuTime(async () => {
          text = await textOf(name, body);
        }),
        name,
      ).toBeLessThan(1500);
      expect(text, name).toMatch(
        name === 'empty.xlsx' ? /^## Sheet: Far(\n+7)+$/ : /\[Text cut at 2000000 characters\]$/,
      );
    }
  });

  it('reads long runs of spaces, tabs and unclosed marks in a moment', async () => {
    const odt = (body: string) => zipOf({ 'content.xml': `<office:body>${body}` });
    const files = {
      'spaces.odt': odt(`<text:p>${' '.repeat(100_000)}x</text:p>`),
      'spaces.rtf': `{\\rtf1 ${' '.repeat(100_000)}x}`,
      'cells.odt': odt(`${'<table:table-cell/>'.repeat(100_000)}<text:p>x</text:p>`),
      'counted.odt': odt('<text:p>x<text:s text:c="500000000"/></text:p>'),
      'comments.odt': odt(`<text:p>x</text:p>${'<!--a>'.repeat(100_000)}`),
      'tags.odt': odt(`<text:p>x</text:p>${'<a '.repeat(100_000)}`),
      'declarations.odt': odt(`<text:p>x</text:p>${'<?'.repeat(100_000)}`),
    };
    for (const [name, body] of Object.entries(files)) {
      let text: string | null = null;
      expect(
        await cpuTime(async () => {
          text = await textOf(name, body);
        }),
        name,
      ).toBeLessThan(1000);
      expect(text, name).toMatch(/^x/);
    }
  });

  it('leaves out a document that names one inner file very many times, in a moment', async () => {
    const epub = (page: string, times: number) =>
      zipOf({
        'META-INF/container.xml': '<rootfile full-path="book.opf"/>',
        'book.opf': `<item id="c1" href="one.xhtml"/>${'<itemref idref="c1"/>'.repeat(times)}`,
        'one.xhtml': page,
      });
    const blank = `<p>word</p>${' '.repeat(1_000_000)}`;
    const files = {
      'sheets.xlsx': zipOf({
        'xl/workbook.xml': '<sheet name="Same" r:id="rId1"/>'.repeat(5000),
        'xl/_rels/workbook.xml.rels': '<Relationship Id="rId1" Target="sheet1.xml"/>',
        'xl/sheet1.xml': blank,
      }),
      'chapters.epub': epub(blank, 5000),
      'small.epub': epub('<p>word</p>', 200_000),
    };
    for (const [name, body] of Object.entries(files)) {
      let text: string | null = '';
      const spent = await cpuTime(async () => {
        text = await textOf(name, body);
      });
      expect(text, name).toBeNull();
      expect(spent, name).toBeLessThan(2000);
    }
  });

  it('stops at the text limit in an RTF and an EPUB, and at a file no program wrote', async () => {
    const book = zipOf({
      'META-INF/container.xml': '<rootfile full-path="book.opf"/>',
      'book.opf': `<item id="c1" href="one.xhtml"/>${'<itemref idref="c1"/>'.repeat(50)}`,
      'one.xhtml': '<p>word</p>'.repeat(200_000),
    });
    const files: Record<string, [Buffer | string, RegExp | null]> = {
      'long.rtf': [`{\\rtf1 ${'a'.repeat(20_000_000)}}`, /^a+\n\n\[Text cut at 2000000 characters\]$/],
      'deep.rtf': [`{\\rtf1${'{'.repeat(10_000_000)}`, null],
      'long.epub': [book, /\[Text cut at 2000000 characters\]$/],
      'cells.ipynb': [`{"cells":[${'{},'.repeat(1_000_000)}{}]}`, null],
      'large.ipynb': ['['.repeat(17 * 1024 * 1024), null],
    };
    for (const [name, [body, expected]] of Object.entries(files)) {
      let text: string | null = null;
      const spent = await cpuTime(async () => {
        text = await textOf(name, body);
      });
      if (expected === null) expect(text, name).toBeNull();
      else expect(text, name).toMatch(expected);
      expect(spent, name).toBeLessThan(1500);
    }
  });

  it('skips a cell whose reference is very long', async () => {
    const reference = 'A'.repeat(60_000_000);
    const row = `<row><c r="A1"><v>7</v></c><c r="${reference}1"><v>8</v></c></row>`;
    expect(await textOf('reference.xlsx', workbook(row))).toBe('## Sheet: Far\n\n7');
  });

  it('lets the daemon answer while it reads a dense document', async () => {
    const files = {
      'tags.docx': zipOf({ 'word/document.xml': '<a>'.repeat(4_000_000) }),
      'entities.docx': zipOf({ 'word/document.xml': `<w:t>${'&amp;'.repeat(3_000_000)}` }),
      'words.rtf': `{\\rtf1 ${'\\a'.repeat(6_000_000)}}`,
    };
    for (const [name, body] of Object.entries(files)) {
      // The most CPU time spent between two turns of the event loop: a busy machine does not lengthen it.
      let longest = 0;
      let reading = true;
      let last = process.cpuUsage();
      const turn = () => {
        const { user, system } = process.cpuUsage(last);
        longest = Math.max(longest, (user + system) / 1000);
        last = process.cpuUsage();
        if (reading) setImmediate(turn);
      };
      setImmediate(turn);
      await textOf(name, body);
      reading = false;
      turn();
      expect(longest, name).toBeLessThan(200);
    }
  });

  it('keeps every sign of a text with entities', async () => {
    const xml = '<w:p><w:t>a&amp;b &lt;c&gt; &unknown; d & e &</w:t></w:p>';
    expect(await textOf('signs.docx', zipOf({ 'word/document.xml': xml }))).toBe('a&b <c> &unknown; d & e &');
  });

  it('gives nothing for a damaged document or a file of another kind', async () => {
    expect(await textOf('broken.docx', 'not a zip')).toBeNull();
    expect(await textOf('notes.txt', 'plain')).toBeNull();
  });
});
