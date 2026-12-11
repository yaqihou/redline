// Live gap detection for the Element tool: hovering near the leading/trailing
// edge of a block shows an insertion line between it and its sibling.

import { liveName } from './anchors';
import { isContentElement, nextContentSibling, prevContentSibling, type LiveGap } from '../core/gap';

function isBlockish(el: Element): boolean {
  const d = getComputedStyle(el).display;
  return d !== 'inline' && d !== 'contents' && d !== 'none';
}

function visible(el: Element | null): el is Element {
  if (!el || !isContentElement(el)) return false;
  const r = el.getBoundingClientRect();
  return r.width > 0 || r.height > 0;
}

function visiblePrev(el: Element): Element | null {
  let s = prevContentSibling(el);
  while (s && !visible(s)) s = prevContentSibling(s);
  return s;
}

function visibleNext(el: Element): Element | null {
  let s = nextContentSibling(el);
  while (s && !visible(s)) s = nextContentSibling(s);
  return s;
}

/** Do `el` and its siblings flow left→right (x) or top→bottom (y)? */
export function axisOf(el: Element): 'x' | 'y' {
  const sib = visiblePrev(el) ?? visibleNext(el);
  if (!sib) return 'y';
  const a = el.getBoundingClientRect(), b = sib.getBoundingClientRect();
  const overlap = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
  return overlap > 0.5 * Math.min(a.height, b.height) ? 'x' : 'y';
}

/** The gap the pointer is on, if it is within an edge zone of a block element. */
export function gapAt(target: Element, x: number, y: number): LiveGap | null {
  let el: Element | null = target;
  while (el && !isBlockish(el)) el = el.parentElement;
  if (!el || el === document.body || el === document.documentElement || !el.parentElement) return null;
  const r = el.getBoundingClientRect();
  const axis = axisOf(el);
  const size = axis === 'y' ? r.height : r.width;
  if (size < 16) return null;
  const zone = Math.min(10, size * 0.2);
  const lead = axis === 'y' ? y - r.top : x - r.left;
  const trail = axis === 'y' ? r.bottom - y : r.right - x;
  const parent = el.parentElement;
  if (lead >= 0 && lead < zone) return { parent, prev: visiblePrev(el), next: el, axis };
  if (trail >= 0 && trail < zone) return { parent, prev: el, next: visibleNext(el), axis };
  return null;
}

/** The insertion line to draw for a gap, in viewport coordinates. */
export function gapLine(g: LiveGap): DOMRect | null {
  const T = 3;
  const p = g.prev?.isConnected ? g.prev.getBoundingClientRect() : null;
  const n = g.next?.isConnected ? g.next.getBoundingClientRect() : null;
  if (g.axis === 'y') {
    if (p && n) {
      const y = (p.bottom + n.top) / 2;
      const l = Math.min(p.left, n.left), rr = Math.max(p.right, n.right);
      return new DOMRect(l, y - T / 2, rr - l, T);
    }
    if (p) return new DOMRect(p.left, p.bottom + 1, p.width, T);
    if (n) return new DOMRect(n.left, n.top - T - 1, n.width, T);
  } else {
    if (p && n) {
      const x = (p.right + n.left) / 2;
      const t = Math.min(p.top, n.top), b = Math.max(p.bottom, n.bottom);
      return new DOMRect(x - T / 2, t, T, b - t);
    }
    if (p) return new DOMRect(p.right + 1, p.top, T, p.height);
    if (n) return new DOMRect(n.left - T - 1, n.top, T, n.height);
  }
  if (!g.parent.isConnected) return null;
  const r = g.parent.getBoundingClientRect();
  return new DOMRect(r.left + 4, r.top + 4, Math.max(20, r.width - 8), T);
}

export function gapLabel(g: LiveGap): string {
  if (g.prev && g.next) return `Insert between ${liveName(g.prev, 20)} and ${liveName(g.next, 20)}`;
  if (g.prev) return `Insert after ${liveName(g.prev)}`;
  if (g.next) return `Insert before ${liveName(g.next)}`;
  return `Insert into ${liveName(g.parent)}`;
}
