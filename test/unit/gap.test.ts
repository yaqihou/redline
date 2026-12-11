import { beforeEach, describe, expect, it } from 'vitest';
import { gapTarget, resolveGap } from '../../src/core/gap';

describe('gaps', () => {
  beforeEach(() => {
    document.body.innerHTML = `
      <div class="grid" data-section="cards">
        <div class="card" data-testid="speed"><h3>Speed</h3></div>
        <div class="card" data-testid="size"><h3>Size</h3></div>
        <div class="card" data-testid="dx"><h3>DX</h3></div>
      </div>
      <section id="empty"></section>`;
  });
  const $ = (s: string) => document.querySelector(s)!;

  it('captures parent and neighbours', () => {
    const t = gapTarget({ parent: $('.grid'), prev: $('[data-testid=size]'), next: $('[data-testid=dx]'), axis: 'x' });
    expect(t.parent.selector).toBe('div[data-section="cards"]');
    expect(t.prev?.selector).toBe('div[data-testid="size"]');
    expect(t.next?.textSnippet).toBe('DX');
  });

  it('resolves when both neighbours remain adjacent', () => {
    const t = gapTarget({ parent: $('.grid'), prev: $('[data-testid=size]'), next: $('[data-testid=dx]'), axis: 'x' });
    const g = resolveGap(document, t)!;
    expect(g.prev).toBe($('[data-testid=size]'));
    expect(g.next).toBe($('[data-testid=dx]'));
  });

  it('survives losing one neighbour', () => {
    const t = gapTarget({ parent: $('.grid'), prev: $('[data-testid=size]'), next: $('[data-testid=dx]'), axis: 'x' });
    $('[data-testid=dx]').remove();
    let g = resolveGap(document, t)!;
    expect(g.prev).toBe($('[data-testid=size]'));
    expect(g.next).toBeNull();
    document.body.innerHTML = `<div class="grid" data-section="cards"><div class="card" data-testid="dx"><h3>DX</h3></div></div>`;
    g = resolveGap(document, t)!;
    expect(g.prev).toBeNull();
    expect(g.next).toBe($('[data-testid=dx]'));
  });

  it('handles the end of a container and empty containers', () => {
    const end = gapTarget({ parent: $('.grid'), prev: $('[data-testid=dx]'), next: null, axis: 'x' });
    expect(resolveGap(document, end)?.next).toBeNull();
    const empty = gapTarget({ parent: $('#empty'), prev: null, next: null, axis: 'y' });
    expect(resolveGap(document, empty)?.parent).toBe($('#empty'));
  });

  it('is orphaned when nothing remains', () => {
    const t = gapTarget({ parent: $('.grid'), prev: $('[data-testid=size]'), next: $('[data-testid=dx]'), axis: 'x' });
    document.body.innerHTML = '<p>gone</p>';
    expect(resolveGap(document, t)).toBeNull();
  });
});
