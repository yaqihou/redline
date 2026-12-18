// DOM side of anchoring: build targets from live elements / ranges, and
// re-anchor stored targets onto the current DOM (selector → XPath → text quote).

import { nearestHeading } from '../core/heading';
import { describeAttrs, resolveElement, uniqueSelector, xpathFor } from '../core/selector';
import { buildTextIndex, closestBlock, indexAt, offsetsToRange, rangeToOffsets, type TextIndex } from '../core/text-index';
import { buildQuote, findQuote } from '../core/text-quote';
import { gapTarget, resolveGap, type LiveGap } from '../core/gap';
import { STYLE_PROPS, summarizeStyles } from '../core/styles';
import { humanElement } from '../core/describe';
import type { ElementTarget, Env, GapTarget, GroupTarget, Target, TextTarget } from '../core/types';

/** Our own UI must never be indexed or picked. */
export let isOurs: (el: Element) => boolean = () => false;
export function setOwnership(fn: (el: Element) => boolean) { isOurs = fn; }

let cached: TextIndex | null = null;
export function textIndex(): TextIndex {
  // A site's own review UI (a thread badge's number) is not reading text (docs/review-threads.md §3.2).
  if (!cached) cached = buildTextIndex(document.body, (el) => isOurs(el) || el.hasAttribute('data-review-ui'));
  return cached;
}
export function invalidateTextIndex() { cached = null; }

export function currentEnv(): Env {
  return {
    viewport: [window.innerWidth, window.innerHeight],
    dpr: Math.round(window.devicePixelRatio * 100) / 100,
    scrollY: Math.round(window.scrollY),
    colorScheme: window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light',
  };
}

export function currentPage() {
  return { url: location.origin + location.pathname + location.search, title: document.title };
}

function snippet(el: Element): string {
  const t = ((el as HTMLElement).innerText ?? el.textContent ?? '').replace(/\s+/g, ' ').trim();
  return t.length > 160 ? t.slice(0, 159) + '…' : t;
}

/** Plain-language name of a live element: "button “Subscribe”". */
export function liveName(el: Element, n = 40): string {
  return humanElement({ tag: el.localName, textSnippet: snippet(el), attrs: describeAttrs(el) }, n);
}

export function captureStyles(el: Element): Record<string, string> {
  const cs = getComputedStyle(el);
  const raw: Record<string, string> = {};
  for (const p of STYLE_PROPS) raw[p] = cs.getPropertyValue(p);
  return summarizeStyles(raw);
}

export function elementTarget(el: Element): ElementTarget {
  const r = el.getBoundingClientRect();
  return {
    kind: 'element',
    selector: uniqueSelector(el),
    xpath: xpathFor(el),
    tag: el.localName,
    textSnippet: snippet(el),
    attrs: describeAttrs(el),
    bbox: { x: Math.round(r.left + scrollX), y: Math.round(r.top + scrollY), w: Math.round(r.width), h: Math.round(r.height) },
    nearestHeading: nearestHeading(el, isOurs),
    styles: captureStyles(el),
  };
}

export function groupTarget(els: Element[]): GroupTarget {
  return { kind: 'group', elements: els.map(elementTarget) };
}

export function liveGapTarget(g: LiveGap): GapTarget {
  return gapTarget(g, nearestHeading(g.next ?? g.prev ?? g.parent, isOurs));
}

/** Normalised offsets of a live range, optionally trimmed of surrounding spaces. */
export function rangeOffsets(range: Range, trim: boolean) {
  const ix = textIndex();
  let { start, end } = rangeToOffsets(ix, range);
  if (trim) {
    while (start < end && ix.text[start] === ' ') start++;
    while (end > start && ix.text[end - 1] === ' ') end--;
  }
  return { start, end };
}

export function textTarget(start: number, end: number): TextTarget {
  const ix = textIndex();
  const range = offsetsToRange(ix, start, end);
  const container = range ? closestBlock(range.startContainer, document.body) : document.body;
  return {
    kind: 'text',
    quote: buildQuote(ix.text, start, end),
    position: { start, end },
    containerSelector: container && container !== document.body ? uniqueSelector(container) : 'body',
    containerTag: container?.localName ?? 'body',
    containerXpath: container ? xpathFor(container) : '/html/body',
    nearestHeading: range ? nearestHeading(range.startContainer, isOurs) : undefined,
  };
}

export function rangeFor(start: number, end: number): Range | null {
  return offsetsToRange(textIndex(), start, end);
}

export interface Anchor { el?: Element; els?: Element[]; range?: Range; gap?: LiveGap; start?: number; fuzzy?: boolean }

export function anchorElement(t: ElementTarget): Anchor | null {
  const el = resolveElement(document, t.selector, t.xpath);
  if (!el || isOurs(el)) return null;
  return { el, start: indexAt(textIndex(), el, 0) };
}

export function anchorText(t: TextTarget): Anchor | null {
  const ix = textIndex();
  const m = findQuote(ix.text, t.quote, t.position?.start);
  if (!m) return null;
  const range = offsetsToRange(ix, m.start, m.end);
  return range ? { range, start: m.start, fuzzy: m.fuzzy } : null;
}

/** Whitespace-normalised text of a range, to check whether a live range still says what we stored. */
export function normalisedRangeText(r: Range): string {
  return r.toString().replace(/[\s ]+/g, ' ');
}

export function anchorGap(t: GapTarget): Anchor | null {
  const gap = resolveGap(document, t);
  if (!gap) return null;
  const ix = textIndex();
  const start = gap.next ? indexAt(ix, gap.next, 0) : indexAt(ix, gap.parent, gap.parent.childNodes.length);
  return { gap, start };
}

export function anchorGroup(t: GroupTarget): Anchor | null {
  const els = t.elements.map((e) => anchorElement(e)?.el).filter((e): e is Element => !!e);
  if (!els.length) return null;
  return { el: els[0], els, start: indexAt(textIndex(), els[0], 0) };
}

/** Re-anchor any stored target on the current DOM. */
export function anchorTarget(t: Target): Anchor | null {
  switch (t.kind) {
    case 'element': return anchorElement(t);
    case 'text': return anchorText(t);
    case 'gap': return anchorGap(t);
    case 'group': return anchorGroup(t);
    case 'page': return { start: -1 };
  }
}
