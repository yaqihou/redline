// W3C TextQuoteSelector-style anchoring over a plain (already normalised) string.
// Pure functions: the DOM side lives in text-index.ts.

import type { TextQuote } from './types';

export const CONTEXT_CHARS = 32;

export function buildQuote(text: string, start: number, end: number, ctx = CONTEXT_CHARS): TextQuote {
  return {
    exact: text.slice(start, end),
    prefix: text.slice(Math.max(0, start - ctx), start),
    suffix: text.slice(end, end + ctx),
  };
}

export interface QuoteMatch { start: number; end: number; fuzzy: boolean }

/** Map typographic characters to ASCII 1:1 (length-preserving) and lower-case. */
export function foldText(s: string): string {
  return s
    .replace(/[‘’‚‛′]/g, "'")
    .replace(/[“”„‟″]/g, '"')
    .replace(/[‐-―−]/g, '-')
    .replace(/ /g, ' ')
    .toLowerCase();
}

/** Typographic → ASCII for display (smart quotes, dashes, ellipsis); may change length. */
export function asciiForm(s: string): string {
  return s
    .replace(/[‘’‚‛′]/g, "'")
    .replace(/[“”„‟″]/g, '"')
    .replace(/[–−]/g, '-')
    .replace(/—/g, '--')
    .replace(/…/g, '...')
    .replace(/ /g, ' ');
}

function allIndexes(hay: string, needle: string): number[] {
  const out: number[] = [];
  if (!needle) return out;
  for (let i = hay.indexOf(needle); i !== -1; i = hay.indexOf(needle, i + 1)) out.push(i);
  return out;
}

/** Length of the common suffix of a and b. */
function commonSuffix(a: string, b: string): number {
  let n = 0;
  while (n < a.length && n < b.length && a[a.length - 1 - n] === b[b.length - 1 - n]) n++;
  return n;
}

/** Length of the common prefix of a and b. */
function commonPrefix(a: string, b: string): number {
  let n = 0;
  while (n < a.length && n < b.length && a[n] === b[n]) n++;
  return n;
}

function contextScore(text: string, start: number, end: number, q: TextQuote): number {
  const before = text.slice(Math.max(0, start - q.prefix.length), start);
  const after = text.slice(end, end + q.suffix.length);
  return commonSuffix(before, q.prefix) + commonPrefix(after, q.suffix);
}

function pickBest(text: string, cands: Array<{ start: number; end: number }>, q: TextQuote, hint?: number) {
  let best: { start: number; end: number } | null = null;
  let bestScore = -Infinity;
  for (const c of cands) {
    // Context dominates; distance to the stored position breaks ties.
    const dist = hint === undefined ? 0 : Math.abs(c.start - hint) / (text.length + 1);
    const score = contextScore(text, c.start, c.end, q) - dist;
    if (score > bestScore) { bestScore = score; best = c; }
  }
  return best;
}

function exactPass(text: string, q: TextQuote, hint?: number): { start: number; end: number } | null {
  if (q.exact) {
    const cands = allIndexes(text, q.exact).map((i) => ({ start: i, end: i + q.exact.length }));
    return pickBest(text, cands, q, hint);
  }
  // Insert point (collapsed): the boundary between prefix and suffix.
  if (!q.prefix && !q.suffix) return null;
  let cands = allIndexes(text, q.prefix + q.suffix).map((i) => i + q.prefix.length);
  if (!cands.length && q.prefix) cands = allIndexes(text, q.prefix).map((i) => i + q.prefix.length);
  if (!cands.length && q.suffix) cands = allIndexes(text, q.suffix);
  return pickBest(text, cands.map((i) => ({ start: i, end: i })), q, hint);
}

/** Exact text gone: find prefix … suffix and take what lies between, if its length is plausible. */
function contextPass(text: string, q: TextQuote, hint?: number): { start: number; end: number } | null {
  if (!q.exact) return null;
  for (const ctx of [CONTEXT_CHARS, 12]) {
    const pre = q.prefix.slice(-ctx);
    const suf = q.suffix.slice(0, ctx);
    if (pre.length < 6 || suf.length < 6) continue;
    const maxLen = Math.max(q.exact.length * 2, q.exact.length + CONTEXT_CHARS);
    const cands: Array<{ start: number; end: number }> = [];
    for (const p of allIndexes(text, pre)) {
      const start = p + pre.length;
      const s = text.indexOf(suf, start);
      if (s !== -1 && s - start <= maxLen && s > start) cands.push({ start, end: s });
    }
    if (cands.length) {
      const byLen = cands.sort((a, b) => Math.abs(a.end - a.start - q.exact.length) - Math.abs(b.end - b.start - q.exact.length));
      return pickBest(text, byLen.slice(0, 3), q, hint);
    }
  }
  return null;
}

/**
 * Re-anchor a quote in `text`. Order: exact match (scored by prefix/suffix
 * agreement, then proximity to `hint`); the same on case/typography-folded text;
 * finally a prefix…suffix search for text that was edited in place.
 */
export function findQuote(text: string, q: TextQuote, hint?: number): QuoteMatch | null {
  const a = exactPass(text, q, hint);
  if (a) return { ...a, fuzzy: false };
  const ft = foldText(text);
  if (ft.length !== text.length) return null; // folding must be length-preserving to map offsets back
  const fq = { exact: foldText(q.exact), prefix: foldText(q.prefix), suffix: foldText(q.suffix) };
  const b = exactPass(ft, fq, hint);
  if (b) return { ...b, fuzzy: true };
  const c = contextPass(ft, fq, hint);
  if (c) return { ...c, fuzzy: true };
  return null;
}
