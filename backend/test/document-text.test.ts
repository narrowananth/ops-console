import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { documentText } from '../src/agent/document-text';
import { zipOf } from './fakes/zip';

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

  it('gives nothing for a damaged document or a file of another kind', async () => {
    expect(await textOf('broken.docx', 'not a zip')).toBeNull();
    expect(await textOf('notes.txt', 'plain')).toBeNull();
  });
});
