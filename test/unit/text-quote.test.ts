import { describe, expect, it } from 'vitest';
import { asciiForm, buildQuote, findQuote } from '../../src/core/text-quote';

const TEXT = 'Build times dropped to 4s, which was absolutely a game changer for my workflow. ' +
  'As everyone knows, static sites are fast. The game changer for me was islands.';

describe('buildQuote', () => {
  it('captures exact text and up to 32 chars of context', () => {
    const s = TEXT.indexOf('which was');
    const e = s + 'which was absolutely a game changer'.length;
    const qq = buildQuote(TEXT, s, e);
    expect(qq.exact).toBe('which was absolutely a game changer');
    expect(qq.prefix).toBe('Build times dropped to 4s, ');
    expect(qq.suffix).toHaveLength(32);
    expect(qq.suffix.startsWith(' for my workflow.')).toBe(true);
  });
});

describe('findQuote', () => {
  it('re-anchors an exact quote', () => {
    const s = TEXT.indexOf('static sites');
    const q = buildQuote(TEXT, s, s + 12);
    expect(findQuote(TEXT, q)).toEqual({ start: s, end: s + 12, fuzzy: false });
  });

  it('uses prefix/suffix to pick among duplicates', () => {
    const second = TEXT.lastIndexOf('game changer');
    const q = buildQuote(TEXT, second, second + 12);
    expect(findQuote(TEXT, q)?.start).toBe(second);
    const first = TEXT.indexOf('game changer');
    const q1 = buildQuote(TEXT, first, first + 12);
    expect(findQuote(TEXT, q1)?.start).toBe(first);
  });

  it('uses the position hint when context is equal', () => {
    const t = 'aaa X aaa X aaa';
    expect(findQuote(t, { exact: 'X', prefix: '', suffix: '' }, 10)?.start).toBe(10);
    expect(findQuote(t, { exact: 'X', prefix: '', suffix: '' }, 4)?.start).toBe(4);
  });

  it('still anchors when the page text shifts', () => {
    const s = TEXT.indexOf('static sites');
    const q = buildQuote(TEXT, s, s + 12);
    const shifted = 'NEW INTRO PARAGRAPH. ' + TEXT;
    expect(findQuote(shifted, q, s)?.start).toBe(s + 21);
  });

  it('anchors collapsed insert points by prefix+suffix', () => {
    const at = TEXT.indexOf('static');
    const q = buildQuote(TEXT, at, at);
    expect(q.exact).toBe('');
    expect(findQuote(TEXT, q)).toEqual({ start: at, end: at, fuzzy: false });
  });

  it('folds smart quotes and case', () => {
    const t = 'He said “Hello World” loudly.';
    const m = findQuote(t, { exact: '"hello world"', prefix: 'He said ', suffix: ' loudly.' });
    expect(m).toMatchObject({ start: 8, end: 21, fuzzy: true });
  });

  it('falls back to prefix…suffix when the exact text was edited', () => {
    const s = TEXT.indexOf('which was');
    const q = buildQuote(TEXT, s, s + 'which was absolutely a game changer'.length);
    const edited = TEXT.replace('which was absolutely a game changer', 'which was a big change');
    const m = findQuote(edited, q)!;
    expect(edited.slice(m.start, m.end)).toBe('which was a big change');
    expect(m.fuzzy).toBe(true);
  });

  it('returns null when nothing matches', () => {
    expect(findQuote(TEXT, { exact: 'not on the page', prefix: 'zzzzzzzz', suffix: 'yyyyyyyy' })).toBeNull();
  });
});

describe('asciiForm', () => {
  it('maps typography to ASCII', () => expect(asciiForm('“It’s” — done…')).toBe('"It\'s" -- done...'));
});
