import { beforeEach, describe, expect, it } from 'vitest';
import { looksHashed, resolveElement, uniqueSelector, xpathFor } from '../../src/core/selector';

function $(sel: string) { return document.querySelector(sel)!; }

describe('looksHashed', () => {
  it.each(['css-1x2y3z', 'sc-AxjAm', 'jsx-123456', 'Button_root__3xYz1', 'kGYhLr', 'a1b2c3d4', 'md:flex', 'w-[300px]', '_3fGh2'])(
    'flags %s', (c) => expect(looksHashed(c)).toBe(true));
  it.each(['hero-title', 'card', 'post__meta', 'navItem', 'btn-primary', 'h1', 'col-6', 'isOpenNow'])(
    'keeps %s', (c) => expect(looksHashed(c)).toBe(false));
});

describe('uniqueSelector', () => {
  beforeEach(() => {
    document.body.innerHTML = `
      <main>
        <article class="post css-9fz3k2">
          <header><h1 class="hero-title sc-AxjAm">Title</h1></header>
          <p>one</p><p>two</p><p class="lead">three</p>
          <button data-testid="save">Save</button>
          <button aria-label="Close dialog">×</button>
          <div data-section="pricing"><span>a</span><span>b</span></div>
          <p id="intro">intro</p>
          <p id="r1x9k2a7">hashed id</p>
        </article>
        <article class="post css-9fz3k2"><p>other</p></article>
      </main>`;
  });

  it('prefers a stable id', () => expect(uniqueSelector($('#intro'))).toBe('#intro'));
  it('uses data-testid', () => expect(uniqueSelector($('[data-testid=save]'))).toBe('button[data-testid="save"]'));
  it('uses aria-label', () => expect(uniqueSelector($('[aria-label]'))).toBe('button[aria-label="Close dialog"]'));
  it('uses a stable class and drops hashed ones', () => {
    const s = uniqueSelector($('h1'));
    expect(s).toBe('h1.hero-title');
    expect(s).not.toContain('sc-');
  });
  it('anchors on a data-* ancestor', () => {
    const s = uniqueSelector($('[data-section] span:nth-of-type(2)'));
    expect(s).toBe('div[data-section="pricing"] > span:nth-of-type(2)');
  });
  it('ignores hashed ids', () => {
    const el = $('[id=r1x9k2a7]');
    const s = uniqueSelector(el);
    expect(s).not.toContain('r1x9k2a7');
    expect(document.querySelectorAll(s)).toHaveLength(1);
    expect(document.querySelector(s)).toBe(el);
  });
  it('is always unique and resolves to the element', () => {
    for (const el of Array.from(document.body.querySelectorAll('*'))) {
      const s = uniqueSelector(el);
      const found = document.querySelectorAll(s);
      expect(found, s).toHaveLength(1);
      expect(found[0], s).toBe(el);
    }
  });
});

describe('xpathFor', () => {
  it('builds positional xpaths', () => {
    document.body.innerHTML = '<div><p>a</p><p>b</p></div><div><span>c</span></div>';
    expect(xpathFor(document.querySelectorAll('p')[1])).toBe('/html/body/div[1]/p[2]');
    expect(xpathFor($('span'))).toBe('/html/body/div[2]/span');
  });
  it('resolveElement falls back to the selector or xpath', () => {
    document.body.innerHTML = '<div><p>a</p><p>b</p></div>';
    const p = document.querySelectorAll('p')[1];
    expect(resolveElement(document, 'div > p:nth-of-type(2)', '/nope')).toBe(p);
  });
});
