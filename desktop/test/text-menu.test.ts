import { describe, expect, it, vi } from 'vitest';
import { AltMenu } from '../src/alt-menu';
import {
  type ContextMenuParams,
  readTextMenuAction,
  runTextMenuAction,
  spellLanguages,
  textMenuFacts,
} from '../src/text-menu';

const params = (patch: Partial<ContextMenuParams> = {}): ContextMenuParams => ({
  x: 10,
  y: 20,
  isEditable: true,
  misspelledWord: 'teh',
  dictionarySuggestions: ['the', 'tea', 'ten', 'tech', 'tel', 'Ted'],
  editFlags: { canCut: true, canCopy: true, canPaste: true, canSelectAll: true },
  linkURL: '',
  selectionText: '',
  ...patch,
});

describe('the text-field menu', () => {
  it('in a field gives the misspelled word, five suggestions and what can be edited', () => {
    expect(textMenuFacts(params())).toEqual({
      x: 10,
      y: 20,
      editable: true,
      misspelled: 'teh',
      suggestions: ['the', 'tea', 'ten', 'tech', 'tel'],
      canCut: true,
      canCopy: true,
      canPaste: true,
      canSelectAll: true,
      link: '',
      selection: '',
    });
  });

  it('outside a field opens only on a link or selected text', () => {
    const outside = { isEditable: false, misspelledWord: '', dictionarySuggestions: [] };
    expect(textMenuFacts(params(outside))).toBeNull();
    expect(textMenuFacts(params({ ...outside, linkURL: 'https://example.com' }))).toMatchObject({
      editable: false,
      link: 'https://example.com',
    });
    expect(textMenuFacts(params({ ...outside, selectionText: ' words ' }))).toMatchObject({ selection: 'words' });
  });

  it('takes only the actions it offers, and runs each on the window', () => {
    expect(readTextMenuAction({ action: 'replace', word: 'the' })).toEqual({ action: 'replace', word: 'the' });
    expect(readTextMenuAction({ action: 'copyLink', url: 'javascript:alert(1)' })).toBeNull();
    expect(readTextMenuAction({ action: 'print' })).toBeNull();
    const target = {
      replaceMisspelling: vi.fn(),
      learn: vi.fn(),
      cut: vi.fn(),
      copy: vi.fn(),
      paste: vi.fn(),
      selectAll: vi.fn(),
      writeClipboard: vi.fn(),
    };
    runTextMenuAction(target, { action: 'replace', word: 'the' });
    runTextMenuAction(target, { action: 'learn', word: 'teh' });
    runTextMenuAction(target, { action: 'paste' });
    runTextMenuAction(target, { action: 'copyLink', url: 'https://example.com' });
    expect(target.replaceMisspelling).toHaveBeenCalledWith('the');
    expect(target.learn).toHaveBeenCalledWith('teh');
    expect(target.paste).toHaveBeenCalled();
    expect(target.writeClipboard).toHaveBeenCalledWith('https://example.com');
  });
});

describe('spell-check languages', () => {
  const available = ['de-DE', 'en-GB', 'en-US', 'fr-FR', 'ja', 'pt-BR', 'sv-SE'];

  it('puts the UI language first, then the OS’s, each with a dictionary, three at most', () => {
    expect(spellLanguages('de', ['en-GB', 'fr-CA', 'sv-SE'], available)).toEqual(['de-DE', 'en-GB', 'fr-FR']);
    expect(spellLanguages('en', ['de-AT'], available)).toEqual(['en-US', 'de-DE']);
    expect(spellLanguages('pt-BR', ['pt-BR'], available)).toEqual(['pt-BR']);
  });

  it('skips a language with no dictionary', () => {
    expect(spellLanguages('ko', ['ko-KR', 'sv'], available)).toEqual(['sv-SE']);
    expect(spellLanguages(null, [], available)).toEqual([]);
  });
});

describe('the Alt menu', () => {
  it('opens when Alt alone is pressed and let go', () => {
    const alt = new AltMenu();
    expect(alt.key({ type: 'keyDown', key: 'Alt' })).toBe(false);
    expect(alt.key({ type: 'keyDown', key: 'Alt', isAutoRepeat: true })).toBe(false);
    expect(alt.key({ type: 'keyUp', key: 'Alt' })).toBe(true);
    expect(alt.key({ type: 'keyUp', key: 'Alt' })).toBe(false);
  });

  it('opens nothing for Alt with another key or the mouse', () => {
    const alt = new AltMenu();
    alt.key({ type: 'keyDown', key: 'Alt' });
    alt.key({ type: 'keyDown', key: 'f' });
    expect(alt.key({ type: 'keyUp', key: 'Alt' })).toBe(false);
    alt.key({ type: 'keyDown', key: 'Alt' });
    alt.pointer();
    expect(alt.key({ type: 'keyUp', key: 'Alt' })).toBe(false);
  });
});
