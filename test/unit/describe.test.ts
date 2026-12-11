import { describe, expect, it } from 'vitest';
import { humanElement, humanTarget } from '../../src/core/describe';
import type { ElementRef } from '../../src/core/types';

const ref = (tag: string, textSnippet = '', attrs?: Record<string, string>) => ({ tag, textSnippet, selector: 'x', xpath: '/x', attrs } as ElementRef & { attrs?: Record<string, string> });

describe('humanElement', () => {
  it('names common elements by role and text', () => {
    expect(humanElement(ref('button', 'Subscribe'))).toBe('button “Subscribe”');
    expect(humanElement(ref('h2', 'Build speed'))).toBe('heading “Build speed”');
    expect(humanElement(ref('div', 'Speed Builds in 4s instead of 90s. And much more text here'))).toBe('box “Speed Builds in 4s instead of 90s. And…”');
  });
  it('prefers role, aria-label and alt; never shows selectors', () => {
    expect(humanElement(ref('div', 'x', { role: 'button', 'aria-label': 'Close dialog' }))).toBe('button “Close dialog”');
    expect(humanElement(ref('img', '', { alt: 'Team photo', src: 'a.png' }))).toBe('image “Team photo”');
    expect(humanElement(ref('div'))).toBe('box');
  });
});

describe('humanTarget', () => {
  it('describes text, points, gaps, groups and pages', () => {
    expect(humanTarget({ kind: 'text', quote: { exact: 'game changer', prefix: 'a ', suffix: ' for' }, containerSelector: 'p' })).toBe('“game changer”');
    expect(humanTarget({ kind: 'text', quote: { exact: '', prefix: 'before my coffee cools down. ', suffix: 'The other' }, containerSelector: 'p' }))
      .toBe("the spot after “…before my coffee cools down.”");
    expect(humanTarget({ kind: 'gap', axis: 'x', parent: ref('div'), prev: ref('div', 'DX Hot reload') })).toBe('after box “DX Hot reload”');
    expect(humanTarget({ kind: 'gap', axis: 'y', parent: ref('ul'), prev: ref('li', 'One'), next: ref('li', 'Two') })).toBe('between list item “One” and list item “Two”');
    expect(humanTarget({ kind: 'page' })).toBe('this page');
  });
});
