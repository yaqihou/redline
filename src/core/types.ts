// Data model, design §6 (+ §13 for the v0.2a additions).

import type { PendingThreadAction } from './threads';

export type Intent = 'comment' | 'delete' | 'replace' | 'insert' | 'relate';

/** Two-anchor requests (Relate tool): `target` → `ref`. */
export type Relation = 'move' | 'swap' | 'match-style' | 'link' | 'same-as';

export interface Bbox { x: number; y: number; w: number; h: number }

/** Minimal description of an element, used inside gaps. */
export interface ElementRef {
  selector: string;
  xpath: string;
  tag: string;
  textSnippet: string;
}

export interface ElementTarget extends ElementRef {
  kind: 'element';
  attrs: Record<string, string>;  // id, data-*, aria-label, role, href, src, alt
  bbox: Bbox;                     // document coordinates
  nearestHeading?: string;
  /** A compact summary of computed styles (font, colour, spacing…), see core/styles.ts. */
  styles?: Record<string, string>;
}

export interface TextQuote { exact: string; prefix: string; suffix: string }

export interface TextTarget {
  kind: 'text';
  /** W3C TextQuoteSelector, ~32-char context, whitespace-normalised. `exact: ""` is a point (caret). */
  quote: TextQuote;
  /** Offsets in the whitespace-normalised text of <body> (see core/text-index.ts). */
  position?: { start: number; end: number };
  containerSelector: string;      // closest block element (p, li, h*, blockquote…)
  containerTag?: string;
  containerXpath?: string;
  nearestHeading?: string;
}

/**
 * A gap between sibling elements ("insert a card here"). Anchored like a text
 * quote: by its neighbours, so either one alone still locates it.
 */
export interface GapTarget {
  kind: 'gap';
  parent: ElementRef;
  prev?: ElementRef;              // element just before the gap (absent: start of parent)
  next?: ElementRef;              // element just after the gap (absent: end of parent)
  axis: 'x' | 'y';                // siblings flow horizontally or vertically
  nearestHeading?: string;
}

/** Several elements sharing one comment. */
export interface GroupTarget {
  kind: 'group';
  elements: ElementTarget[];
}

/** A note about the page as a whole (not tied to any element). */
export interface PageTarget {
  kind: 'page';
}

export type Target = ElementTarget | TextTarget | GapTarget | GroupTarget | PageTarget;

export interface Env {
  viewport: [number, number];
  dpr: number;
  scrollY: number;
  colorScheme: 'light' | 'dark';
}

export interface Format { bold?: boolean; italic?: boolean; underline?: boolean }
export type FormatKey = keyof Format;

/** "bold, italic" / "remove underline" — for titles and exports. */
export function formatWords(f: Format): { make: string[]; remove: string[] } {
  const make: string[] = [], remove: string[] = [];
  for (const k of ['bold', 'italic', 'underline'] as const) {
    if (f[k] === true) make.push(k);
    else if (f[k] === false) remove.push(k);
  }
  return { make, remove };
}

export interface Tags {
  question?: boolean;             // expects an answer, not a code change
  priority?: 'must' | 'nice';
}

export interface Item {
  id: string;
  n: number;
  page: { url: string; title: string };
  target: Target;
  intent: Intent;
  newText?: string;               // replace / insert (text)
  /** intent 'delete' at a point (start of a paragraph): remove the paragraph break, joining it to the previous one. */
  paragraph?: 'join';
  /** intent 'comment' on link text: change the link's address (`from` '' = add a link, `to` '' = remove it). */
  link?: { from: string; to: string };
  /**
   * Formatting: on a comment item over page text ("make this bold"), or on an insert /
   * replace item (format the new text). true = apply, false = remove.
   */
  format?: Format;
  comment?: string;
  /** insert / replace: the comment is about this part of the proposed text (absent: about the whole edit). */
  commentOn?: string;
  relation?: Relation;            // intent 'relate'
  ref?: Target;                   // intent 'relate': the second anchor
  tags?: Tags;
  env: Env;
  createdAt: string;
  updatedAt?: string;
  exportedAt?: string;            // last time this item was included in an export
  status: 'open' | 'resolved';
}

export interface Session {
  id: string;
  origin: string;
  createdAt: string;
  updatedAt: string;
  exportedAt?: string;
  generalNote?: string;
  items: Item[];
  /** Thread replies / resolves / new threads made while the site couldn't record them (docs/review-threads.md §6.3). */
  threadActions?: PendingThreadAction[];
}

export const RELATION_LABEL: Record<Relation, string> = {
  move: 'Move',
  swap: 'Swap',
  'match-style': 'Match style',
  link: 'Link',
  'same-as': 'Make consistent',
};

export const INTENT_ICON: Record<Intent, string> = {
  comment: '💬',
  delete: '⌫',
  replace: '✎',
  insert: '⁺',
  relate: '⤳',
};

export function isPoint(t: Target): boolean {
  return t.kind === 'text' && t.quote.exact === '';
}

/** New since the last export, or edited after it. */
export function isNew(it: Item): boolean {
  return !it.exportedAt || (!!it.updatedAt && it.updatedAt > it.exportedAt);
}
