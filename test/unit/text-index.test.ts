import { describe, expect, it } from 'vitest';
import { buildTextIndex, offsetsToRange, rangeToOffsets } from '../../src/core/text-index';
import { buildQuote, findQuote } from '../../src/core/text-quote';
import { nearestHeading } from '../../src/core/heading';

function setup(html: string) {
  document.body.innerHTML = html;
  return buildTextIndex(document.body);
}

describe('buildTextIndex', () => {
  it('collapses whitespace and separates blocks', () => {
    const ix = setup(`<h1>Title</h1><p>Hello   <em>brave</em>\n new <a href="#">world</a>.</p><script>var x=1</script><p>Next</p>`);
    expect(ix.text).toBe('Title Hello brave new world. Next');
  });

  it('round-trips a range that crosses inline elements', () => {
    const ix = setup(`<p>Hello   <em>brave</em>\n new <a href="#">world</a>.</p>`);
    const em = document.querySelector('em')!.firstChild!;
    const a = document.querySelector('a')!.firstChild!;
    const r = document.createRange();
    r.setStart(em, 2);   // "ave"
    r.setEnd(a, 3);      // "wor"
    const { start, end } = rangeToOffsets(ix, r);
    expect(ix.text.slice(start, end)).toBe('ave new wor');
    const back = offsetsToRange(ix, start, end)!;
    expect(back.startContainer).toBe(em);
    expect(back.startOffset).toBe(2);
    expect(back.endContainer).toBe(a);
    expect(back.endOffset).toBe(3);
  });

  it('handles element-boundary ranges (triple-click style)', () => {
    const ix = setup(`<p id="a">First para.</p><p id="b">Second.</p>`);
    const r = document.createRange();
    r.selectNodeContents(document.getElementById('a')!);
    const { start, end } = rangeToOffsets(ix, r);
    expect(ix.text.slice(start, end)).toBe('First para.');
  });

  it('skips elements via the skip callback', () => {
    document.body.innerHTML = `<p>keep</p><div id="redline-host">drop</div><p>also</p>`;
    const ix = buildTextIndex(document.body, (el) => el.id === 'redline-host');
    expect(ix.text).toBe('keep also');
  });

  it('re-anchors a quote to a DOM range after the DOM changes', () => {
    let ix = setup(`<p>As everyone knows, static sites are fast.</p>`);
    const s = ix.text.indexOf('everyone');
    const q = buildQuote(ix.text, s, s + 8);
    ix = setup(`<div class="banner">Breaking news</div><p>As <strong>everyone</strong> knows, static sites are fast.</p>`);
    const m = findQuote(ix.text, q)!;
    const r = offsetsToRange(ix, m.start, m.end)!;
    expect(r.toString()).toBe('everyone');
  });

  it('builds a collapsed range for insert points', () => {
    const ix = setup(`<p>ab cd</p>`);
    const r = offsetsToRange(ix, 3, 3)!;
    expect(r.collapsed).toBe(true);
    expect(r.startOffset).toBe(3);
  });
});

describe('nearestHeading', () => {
  it('finds the closest preceding heading with its level', () => {
    document.body.innerHTML = `<h1>Post</h1><p>x</p><section><h2>Build  speed</h2><div><p id="t">y</p></div></section>`;
    expect(nearestHeading(document.getElementById('t')!)).toBe('## Build speed');
    expect(nearestHeading(document.querySelector('p')!)).toBe('# Post');
  });
  it('returns undefined before any heading', () => {
    document.body.innerHTML = `<p id="t">x</p><h2>Later</h2>`;
    expect(nearestHeading(document.getElementById('t')!)).toBeUndefined();
  });
});
