// Gaps between sibling elements ("insert something here"), anchored by their
// neighbours like a text quote is by its prefix/suffix.

import type { ElementRef, GapTarget } from './types';
import { resolveElement, uniqueSelector, xpathFor } from './selector';

const SKIP = new Set(['script', 'style', 'template', 'noscript', 'link', 'meta', 'br', 'redline-review', 'redline-ins', 'redline-fmt']);

export function isContentElement(el: Element | null): boolean {
  return !!el && !SKIP.has(el.localName);
}

export function prevContentSibling(el: Element): Element | null {
  let s = el.previousElementSibling;
  while (s && !isContentElement(s)) s = s.previousElementSibling;
  return s;
}

export function nextContentSibling(el: Element): Element | null {
  let s = el.nextElementSibling;
  while (s && !isContentElement(s)) s = s.nextElementSibling;
  return s;
}

function snippetOf(el: Element): string {
  const t = ((el as HTMLElement).innerText ?? el.textContent ?? '').replace(/\s+/g, ' ').trim();
  return t.length > 80 ? t.slice(0, 79) + '…' : t;
}

export function elementRef(el: Element): ElementRef {
  return { selector: uniqueSelector(el), xpath: xpathFor(el), tag: el.localName, textSnippet: snippetOf(el) };
}

export interface LiveGap { parent: Element; prev: Element | null; next: Element | null; axis: 'x' | 'y' }

export function gapTarget(g: LiveGap, nearestHeading?: string): GapTarget {
  return {
    kind: 'gap',
    parent: elementRef(g.parent),
    prev: g.prev ? elementRef(g.prev) : undefined,
    next: g.next ? elementRef(g.next) : undefined,
    axis: g.axis,
    nearestHeading,
  };
}

/**
 * Re-locate a stored gap: both neighbours (and adjacent) → that gap; otherwise
 * whichever neighbour still exists; otherwise an empty parent. null = orphaned.
 */
export function resolveGap(doc: Document, t: GapTarget): LiveGap | null {
  const find = (r?: ElementRef) => (r ? resolveElement(doc, r.selector, r.xpath) : null);
  const prev = find(t.prev);
  const next = find(t.next);
  if (prev && next && nextContentSibling(prev) === next) return { parent: prev.parentElement!, prev, next, axis: t.axis };
  if (prev && prev.parentElement) return { parent: prev.parentElement, prev, next: nextContentSibling(prev), axis: t.axis };
  if (next && next.parentElement) return { parent: next.parentElement, prev: prevContentSibling(next), next, axis: t.axis };
  if (!t.prev && !t.next) {
    const parent = find(t.parent);
    if (parent) return { parent, prev: null, next: null, axis: t.axis };
  }
  return null;
}
