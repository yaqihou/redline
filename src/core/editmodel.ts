// The Edit tool's model (design §13.3). Pure functions, no DOM.
//
// A *segment* is one run of page text (a paragraph, a list item, a button label…).
// Its original text O never changes; the reviewer edits a draft C. The edits are
// kept as ops on O — {s, e, t}: replace O[s, e) with t — which is exactly what the
// review items are (insert: s === e; delete: t === ''; replace: both). After each
// edit the ops are recomputed from a word-level diff of O and C, so retyping a
// phrase in several passes still reads as one "replace X with Y".

export interface Op {
  s: number;
  e: number;
  t: string;
  /** The review item this op came from / maps to. */
  id?: string;
}

/** C = O with the ops applied (ops sorted, non-overlapping). */
export function applyOps(o: string, ops: Op[]): string {
  let out = '';
  let at = 0;
  for (const op of ops) {
    out += o.slice(at, op.s) + op.t;
    at = op.e;
  }
  return out + o.slice(at);
}

/** Sort and drop overlapping ops (keeps the first). */
export function normaliseOps(ops: Op[]): Op[] {
  const sorted = [...ops].sort((a, b) => a.s - b.s || a.e - b.e);
  const out: Op[] = [];
  let end = -1;
  for (const op of sorted) {
    if (op.s < end) continue;
    out.push(op);
    end = Math.max(end, op.e);
  }
  return out;
}

const TOKEN = /\s+|[\p{L}\p{N}_'’-]+|[^\s\p{L}\p{N}_]/gu;

export function tokenize(s: string): string[] {
  return s.match(TOKEN) ?? [];
}

/**
 * Word-level diff of O → C as ops on O. Changes separated only by whitespace are
 * merged ("big cat" → "small dog" is one replacement, not two).
 */
export function diffOps(o: string, c: string): Op[] {
  if (o === c) return [];
  const a = tokenize(o), b = tokenize(c);
  // Common prefix / suffix first: keeps the LCS small for the usual local edit.
  let pre = 0;
  while (pre < a.length && pre < b.length && a[pre] === b[pre]) pre++;
  let suf = 0;
  while (suf < a.length - pre && suf < b.length - pre && a[a.length - 1 - suf] === b[b.length - 1 - suf]) suf++;
  const am = a.slice(pre, a.length - suf), bm = b.slice(pre, b.length - suf);
  // LCS table on the middle.
  const n = am.length, m = bm.length;
  type Step = ['=' | '-' | '+', string];
  const steps: Step[] = [];
  if (n * m > 250_000) {
    for (const t of am) steps.push(['-', t]);
    for (const t of bm) steps.push(['+', t]);
  } else {
    const L = Array.from({ length: n + 1 }, () => new Int32Array(m + 1));
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = am[i] === bm[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
    let i = 0, j = 0;
    while (i < n || j < m) {
      if (i < n && j < m && am[i] === bm[j]) { steps.push(['=', am[i]]); i++; j++; }
      else if (j < m && (i === n || L[i][j + 1] >= L[i + 1][j])) { steps.push(['+', bm[j]]); j++; }
      else { steps.push(['-', am[i]]); i++; }
    }
  }
  // Walk the steps, collecting runs of changes as ops on O. Unchanged text between two
  // changes is folded into one change when it is only whitespace and at most one short
  // word ("absolutely a game changer" → "a big help" is one replacement, not two).
  const ops: Op[] = [];
  let pos = a.slice(0, pre).join('').length;
  let cur: Op | null = null;
  let gap: string[] = [];
  const gapOk = (toks: string[]) => toks.filter((t) => !/^\s+$/.test(t)).length <= 1 && toks.every((t) => /^\s+$/.test(t) || t.length <= 3);
  const flush = () => { if (cur) ops.push(cur); cur = null; gap = []; };
  for (const [kind, tok] of steps) {
    if (kind === '=') {
      if (cur && gapOk([...gap, tok])) { gap.push(tok); pos += tok.length; continue; }
      flush();
      pos += tok.length;
      continue;
    }
    if (!cur) cur = { s: pos, e: pos, t: '' };
    else if (gap.length) { const g = gap.join(''); cur.e += g.length; cur.t += g; gap = []; }
    if (kind === '-') { cur.e = pos + tok.length; pos += tok.length; }
    else cur.t += tok;
  }
  flush();
  return ops.filter((op) => op.s !== op.e || op.t).map((op) => slideInsertion(o, op));
}

/**
 * An insertion whose text could equally go a little later (typing "., more." after "down."
 * diffs as inserting ".¶more" before the "."): move it as far right as the same text allows,
 * which is where the reviewer typed it.
 */
function slideInsertion(o: string, op: Op): Op {
  if (op.s !== op.e || !op.t) return op;
  let { s, t } = op;
  while (s < o.length && t[0] === o[s]) { t = t.slice(1) + o[s]; s++; }
  return { s, e: s, t };
}

/** Give new ops the ids of the old ops they overlap (or touch, for insertions); each id used once. */
export function carryIds(old: Op[], next: Op[]): Op[] {
  const used = new Set<string>();
  return next.map((op) => {
    const hit = old.find((p) => p.id && !used.has(p.id) && (op.s < p.e && p.s < op.e || ((op.s === op.e || p.s === p.e) && op.s <= p.e && p.s <= op.e)));
    if (hit?.id) { used.add(hit.id); return { ...op, id: hit.id }; }
    return { ...op };
  });
}

/** Where C offset `c` is: in original text (at O offset o), or inside op `i`'s inserted text at `k`. */
export type Where = { kind: 'orig'; o: number } | { kind: 'ins'; i: number; k: number };

export function locate(ops: Op[], c: number): Where {
  let o = 0, at = 0;
  for (let i = 0; i < ops.length; i++) {
    const op = ops[i];
    const kept = op.s - o;
    if (c < at + kept || (c === at + kept && !op.t)) return { kind: 'orig', o: o + (c - at) };
    at += kept;
    if (op.t && c <= at + op.t.length) return { kind: 'ins', i, k: c - at };
    at += op.t.length;
    o = op.e;
  }
  return { kind: 'orig', o: o + (c - at) };
}

/** C offset for O offset `o`. Inside (or at the start of) deleted text → just before the op's inserted text. */
export function cAt(ops: Op[], o: number): number {
  let po = 0, at = 0;
  for (const op of ops) {
    if (o <= op.s) return at + (o - po);
    at += op.s - po;
    if (o < op.e) return at;
    at += op.t.length;
    po = op.e;
  }
  return at + (o - po);
}

/** C offset of position `k` inside op `i`'s inserted text. */
export function cAtIns(ops: Op[], i: number, k: number): number {
  let po = 0, at = 0;
  for (let j = 0; j < i; j++) { at += ops[j].s - po + ops[j].t.length; po = ops[j].e; }
  return at + (ops[i].s - po) + Math.min(k, ops[i].t.length);
}

/** Start of the word before `c` (for Ctrl+Backspace / Ctrl+Left). */
export function wordLeft(c: string, at: number): number {
  let i = at;
  while (i > 0 && /\s/.test(c[i - 1])) i--;
  while (i > 0 && !/\s/.test(c[i - 1])) i--;
  return i;
}

/** End of the word after `c` (for Ctrl+Delete / Ctrl+Right). */
export function wordRight(c: string, at: number): number {
  let i = at;
  while (i < c.length && /\s/.test(c[i])) i++;
  while (i < c.length && !/\s/.test(c[i])) i++;
  return i;
}
