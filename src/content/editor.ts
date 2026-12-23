// The Edit tool (design §13.3): type, delete and select in the page as in a word
// processor, while the page itself is never edited. Our own caret and selection are
// drawn over the markup preview; keystrokes go to a hidden textarea (so IME, paste
// and dead keys work); every change is turned into ops on the original text
// (core/editmodel.ts), which the controller stores as ordinary review items.

import { applyOps, carryIds, cAt, cAtIns, diffOps, locate, normaliseOps, wordLeft, wordRight, type Op } from '../core/editmodel';
import { closestBlock, indexAt, offsetsToRange, pointAfter, pointAt, rangeToOffsets, type TextIndex } from '../core/text-index';
import type { Item } from '../core/types';
import { textIndex, type Anchor } from './anchors';
import { h } from './dom';
import { rangeRects } from './renderer';
import { pageContext, typedInto, type SuggestContext } from '../core/suggest';

/** A run of page text in one block, as normalised index offsets [s, e) (trimmed). */
export interface Seg { s: number; e: number; block: Element }
/** A position: a segment (by its block and start) and an offset in its edited text. */
export interface Pos { block: Element; s: number; c: number }

/** A selection inside one insertion's (or replacement's) proposed text: the item and the selected words. */
export interface InsSel { id: string; sub: string }

/** One segment's change: the ops before and after (ids carried over). */
export interface SegChange { seg: Seg; before: Op[]; after: Op[] }

export interface EditorHost {
  root: ShadowRoot;
  items(): Item[];
  anchors(): Map<string, Anchor>;
  pageUrl(): string;
  insertionPoint(id: string, k: number): { node: Text; offset: number } | null;
  insertionOffset(id: string, node: Node, offset: number): number | null;
  insertionRanges(id: string, k1: number, k2: number): Range[];
  /** Is there a "join with the previous paragraph" item at the start of this segment? */
  hasJoin(seg: Seg): boolean;
  shadowRoots(): ShadowRoot[];
  /** Store the changes as review items (and re-render). `typing` lets the host merge undo steps. */
  apply(changes: SegChange[], kind: 'type' | 'delete' | 'other', joins?: Array<{ seg: Seg; on: boolean }>): void;
  /** Ctrl+B / I / U: format page text [start, end), or (itemId) the proposed text of one insertion. */
  format(key: 'bold' | 'italic' | 'underline', start: number, end: number, itemId?: string): void;
  /** Ctrl+K: change / add / remove a link for the selection or the link at the caret (absolute offsets). */
  link(start: number, end: number): void;
  /** After typing: ask for a suggestion; `show` gets it if the caret is still there. */
  suggest(context: () => SuggestContext | null, show: (text: string, id: string) => void): void;
  cancelSuggest(): void;
  acceptedSuggestion(id: string): void;
  undo(): void;
  redo(): void;
  /** Ctrl+Alt+M: comment on the selection (absolute offsets) or at the caret; `ins`: on part of the reviewer's own proposed text. */
  comment(start: number, end: number, ins?: InsSel): void;
  /** Selection made / cleared (the host may show a small bar). `ins`: the selection lies inside one item's proposed text. */
  selectionChanged(range: Range | null, ins?: InsSel): void;
}

const EDIT_INTENTS = new Set(['insert', 'delete', 'replace']);

const blockCache = new WeakMap<TextIndex, Array<Element | null>>();
function blocksOf(ix: TextIndex): Array<Element | null> {
  let b = blockCache.get(ix);
  if (!b) { b = ix.nodes.map((n) => closestBlock(n, document.body)); blockCache.set(ix, b); }
  return b;
}

/** The segment of `block` around normalised index `i` (raw bounds too, for stepping). */
function segAround(ix: TextIndex, i: number, block: Element | null): (Seg & { rs: number; re: number }) | null {
  const n = ix.text.length;
  if (!n) return null;
  const blocks = blocksOf(ix);
  const at = (j: number) => blocks[ix.nodeOf[j]];
  i = Math.max(0, Math.min(i, n - 1));
  if (block && at(i) !== block && i > 0 && at(i - 1) === block) i--;
  const b = block && at(i) === block ? block : at(i);
  if (!b) return null;
  let l = i, r = i;
  while (l > 0 && at(l - 1) === b) l--;
  while (r < n && at(r) === b) r++;
  const rs = l, re = r;
  while (l < r && ix.text[l] === ' ') l++;
  while (r > l && ix.text[r - 1] === ' ') r--;
  return { s: l, e: r, block: b, rs, re };
}

function nextSeg(ix: TextIndex, seg: { rs: number; re: number }, dir: 1 | -1): (Seg & { rs: number; re: number }) | null {
  let i = dir > 0 ? seg.re : seg.rs - 1;
  while (i >= 0 && i < ix.text.length) {
    const g = segAround(ix, i, null);
    if (!g) return null;
    if (g.e > g.s && !isSkipped(g.block)) return g;
    i = dir > 0 ? g.re : g.rs - 1;
  }
  return null;
}

/** Text the reviewer can't edit here: page form controls and editable regions. */
function isSkipped(el: Element): boolean {
  return !!el.closest('input, textarea, select, [contenteditable=""], [contenteditable="true"]');
}

type CaretPos = { offsetNode: Node; offset: number };

export class Editor {
  private anchor: Pos | null = null;
  private focus: Pos | null = null;
  private goalX: number | null = null;
  private layer: HTMLElement;
  private caretEl: HTMLElement;
  private ime: HTMLTextAreaElement;
  private composing = false;
  /** A suggestion shown in grey at the caret; Tab takes it. */
  private ghost: { text: string; id: string } | null = null;
  private ghostEl: HTMLElement;

  constructor(private host: EditorHost) {
    this.layer = h('div', { class: 'edit-layer' });
    this.caretEl = h('div', { class: 'edit-caret', style: 'display:none' });
    this.ime = h('textarea', { class: 'ime', 'aria-label': 'Edit the page text', autocomplete: 'off', spellcheck: 'false', autocapitalize: 'off' }) as HTMLTextAreaElement;
    this.ghostEl = h('div', { class: 'edit-ghost', 'aria-hidden': 'true', style: 'display:none' });
    this.layer.append(this.caretEl, this.ghostEl);
    host.root.append(this.layer, this.ime);
    this.ime.addEventListener('keydown', (e) => this.onKey(e));
    this.ime.addEventListener('input', () => { if (!this.composing) this.flushInput(); });
    this.ime.addEventListener('compositionstart', () => { this.composing = true; });
    this.ime.addEventListener('compositionend', () => { this.composing = false; this.flushInput(); });
    this.ime.addEventListener('copy', (e) => this.onCopy(e, false));
    this.ime.addEventListener('cut', (e) => this.onCopy(e, true));
  }

  get active(): boolean { return !!this.focus; }

  destroy() { this.layer.remove(); this.ime.remove(); }

  clear() {
    this.dropGhost();
    this.anchor = this.focus = null;
    this.goalX = null;
    this.ime.blur();
    this.render();
    this.host.selectionChanged(null);
  }

  // ------------------------------------------------------------ segments & ops

  private seg(p: Pos): Seg | null {
    const g = segAround(textIndex(), p.s, p.block);
    return g && g.e > g.s ? g : null;
  }

  /** The edit ops inside a segment, from the current review items. */
  private ops(seg: Seg): Op[] {
    const ix = textIndex();
    const url = this.host.pageUrl();
    const anchors = this.host.anchors();
    const out: Op[] = [];
    for (const it of this.host.items()) {
      if (!EDIT_INTENTS.has(it.intent) || it.target.kind !== 'text' || it.page.url !== url || it.status === 'resolved' || it.paragraph || it.link) continue;
      const r = anchors.get(it.id)?.range;
      if (!r) continue;
      const { start, end } = rangeToOffsets(ix, r);
      const s = it.intent === 'insert' ? end : start;
      if (s < seg.s || end > seg.e) continue;
      out.push({ s: s - seg.s, e: end - seg.s, t: it.intent === 'delete' ? '' : it.newText ?? '', id: it.id });
    }
    return normaliseOps(out);
  }

  private text(seg: Seg, ops = this.ops(seg)): string {
    return applyOps(textIndex().text.slice(seg.s, seg.e), ops);
  }

  // ------------------------------------------------------------ DOM ↔ positions

  /** Position for a DOM point (in page text, at one of our insertions, or inside one). */
  posFromDom(node: Node, offset: number): Pos | null {
    const ix = textIndex();
    // Inside an insertion (a text node in one of our shadow roots).
    const root = node.getRootNode();
    if (root instanceof ShadowRoot && root.host.localName === 'redline-ins') {
      const host = root.host;
      // A join marker is not text: treat it as the spot right after it (the start of the paragraph).
      if (host.hasAttribute('data-join')) return this.posFromDom(host.parentNode!, Array.prototype.indexOf.call(host.parentNode!.childNodes, host) + 1);
      const id = host.getAttribute('data-redline') ?? '';
      // (Preview maps any point inside, a paragraph break's ¶ and gap included, to an offset.)
      const k = this.host.insertionOffset(id, node, offset);
      return this.posInInsertion(id, k ?? Infinity);
    }
    // Next to one of our insertion hosts.
    if (node.nodeType === 1) {
      const isIns = (el?: Element) => el?.localName === 'redline-ins' && !el.hasAttribute('data-join');
      const before = node.childNodes[offset] as Element | undefined, after = node.childNodes[offset - 1] as Element | undefined;
      if (isIns(before)) return this.posInInsertion(before!.getAttribute('data-redline'), 0);
      if (isIns(after)) return this.posInInsertion(after!.getAttribute('data-redline'), Infinity);
    }
    const block = closestBlock(node, document.body);
    if (!block || isSkipped(block)) return null;
    const i = indexAt(ix, node, offset);
    const g = segAround(ix, i, block);
    if (!g || g.e <= g.s) return null;
    const o = Math.max(0, Math.min(i - g.s, g.e - g.s));
    return { block: g.block, s: g.s, c: cAt(this.ops(g), o) };
  }

  private posInInsertion(id: string | null, k: number): Pos | null {
    if (!id) return null;
    const r = this.host.anchors().get(id)?.range;
    if (!r) return null;
    const ix = textIndex();
    const { end } = rangeToOffsets(ix, r);
    const g = segAround(ix, end, closestBlock(r.endContainer, document.body));
    if (!g || g.e <= g.s) return null;
    const ops = this.ops(g);
    const i = ops.findIndex((op) => op.id === id);
    if (i < 0) return null;
    return { block: g.block, s: g.s, c: cAtIns(ops, i, k) };
  }

  posFromPoint(x: number, y: number): Pos | null {
    const d = document as unknown as { caretPositionFromPoint?(x: number, y: number, o?: { shadowRoots: ShadowRoot[] }): CaretPos | null };
    const p = d.caretPositionFromPoint?.(x, y, { shadowRoots: this.host.shadowRoots() });
    if (p) return this.posFromDom(p.offsetNode, p.offset);
    const r = document.caretRangeFromPoint?.(x, y);
    return r ? this.posFromDom(r.startContainer, r.startOffset) : null;
  }

  /** A collapsed DOM range for a position (for the caret). */
  private domPoint(p: Pos): Range | null {
    const seg = this.seg(p);
    if (!seg) return null;
    const ix = textIndex();
    const ops = this.ops(seg);
    const w = locate(ops, Math.min(p.c, this.text(seg, ops).length));
    const r = document.createRange();
    if (w.kind === 'ins') {
      const pt = this.host.insertionPoint(ops[w.i].id ?? '', w.k);
      if (pt) { r.setStart(pt.node, pt.offset); r.collapse(true); return r; }
      return offsetsToRange(ix, seg.s + ops[w.i].e, seg.s + ops[w.i].e);
    }
    const len = seg.e - seg.s;
    const S = seg.s + w.o;
    const pt = w.o >= len ? pointAfter(ix, seg.e - 1) : pointAt(ix, S);
    if (!pt) return null;
    r.setStart(pt.node, pt.offset);
    r.collapse(true);
    return r;
  }

  private caretRect(p: Pos): DOMRect | null {
    const r = this.domPoint(p);
    if (!r) return null;
    // Right after a line break (Shift+Enter in the reviewer's own text), a collapsed range
    // measures at the end of the line before: the caret belongs at the start of the next one.
    const n = r.startContainer, o = r.startOffset;
    if (n.nodeType === 3 && o > 0 && (n as Text).data[o - 1] === '\n') {
      const probe = document.createRange();
      if (o < (n as Text).length && (n as Text).data[o] !== '\n') {
        probe.setStart(n, o); probe.setEnd(n, o + 1);
        const b = Array.from(probe.getClientRects()).find((x) => x.height > 0);
        if (b) return new DOMRect(b.left, b.top, 0, b.height);
      } else {
        // An empty line (the break ends the text, or another follows): one line below the break.
        probe.setStart(n, o - 1); probe.setEnd(n, o);
        const b = Array.from(probe.getClientRects()).find((x) => x.height > 0);
        const line = this.lineStart(n as Text);
        if (b) return new DOMRect(line ?? b.left, b.bottom, 0, b.height);
      }
    }
    return rangeRects(r)[0] ?? null;
  }

  /** The left edge of the first line of the text node's box (where a new line starts). */
  private lineStart(t: Text): number | null {
    const probe = document.createRange();
    probe.selectNodeContents(t);
    const rs = Array.from(probe.getClientRects()).filter((x) => x.height > 0);
    return rs.length ? Math.min(...rs.map((x) => x.left)) : null;
  }

  /** Viewport rects covering the edited text between two positions (ordered). */
  private selRects(a: Pos, b: Pos): DOMRect[] {
    const ix = textIndex();
    const out: DOMRect[] = [];
    let seg: (Seg & { rs?: number; re?: number }) | null = this.seg(a);
    const last = this.seg(b);
    if (!seg || !last) return out;
    for (let guard = 0; seg && guard < 500; guard++) {
      const ops = this.ops(seg);
      const C = this.text(seg, ops);
      const c1 = seg.s === a.s ? a.c : 0, c2 = seg.s === last.s ? b.c : C.length;
      // Walk the edited text: original parts and inserted parts.
      let o = 0, at = 0;
      const pieces: Array<['o', number, number] | ['i', number, number, number]> = [];
      for (let i = 0; i <= ops.length; i++) {
        const kept = (i < ops.length ? ops[i].s : seg.e - seg.s) - o;
        pieces.push(['o', o, kept]);
        at += kept;
        if (i === ops.length) break;
        pieces.push(['i', i, at, ops[i].t.length]);
        at += ops[i].t.length;
        o = ops[i].e;
      }
      let cAtStart = 0;
      for (const pc of pieces) {
        if (pc[0] === 'o') {
          const [, o0, len] = pc;
          const lo = Math.max(c1, cAtStart), hi = Math.min(c2, cAtStart + len);
          if (hi > lo) { const r = offsetsToRange(ix, seg.s + o0 + (lo - cAtStart), seg.s + o0 + (hi - cAtStart)); if (r) out.push(...Array.from(r.getClientRects())); }
          cAtStart += len;
        } else {
          const [, i, , len] = pc;
          const lo = Math.max(c1, cAtStart), hi = Math.min(c2, cAtStart + len);
          if (hi > lo) for (const r of this.host.insertionRanges(ops[i].id ?? '', lo - cAtStart, hi - cAtStart)) out.push(...Array.from(r.getClientRects()));
          cAtStart += len;
        }
      }
      if (seg.s === last.s) break;
      const full = segAround(ix, seg.s, seg.block);
      seg = full ? nextSeg(ix, full, 1) : null;
      if (seg && seg.s > last.s) break;
    }
    return out.filter((r) => r.width > 0 && r.height > 0);
  }

  // ------------------------------------------------------------ placing

  /** Place the caret at a page point (a click). Returns false when it isn't on editable text. */
  placeAt(x: number, y: number): boolean {
    this.dropGhost();
    const p = this.posFromPoint(x, y);
    if (!p) return false;
    this.anchor = this.focus = p;
    this.goalX = null;
    this.render();
    this.grabFocus();
    this.host.selectionChanged(null);
    return true;
  }

  /** Shift+click: extend the selection to a page point. */
  extendTo(x: number, y: number) {
    const p = this.posFromPoint(x, y);
    if (!p || !this.anchor) return;
    this.setFocus(p, true);
  }

  /** Take over a native selection (a drag or double-click) as ours. */
  takeSelection(sel: Selection): boolean {
    if (!sel.rangeCount) return false;
    this.dropGhost();
    const a = this.posFromDom(sel.anchorNode!, sel.anchorOffset);
    const f = this.posFromDom(sel.focusNode!, sel.focusOffset);
    if (!a || !f) return false;
    this.anchor = a;
    this.focus = f;
    this.goalX = null;
    sel.removeAllRanges();
    this.render();
    this.grabFocus();
    this.reportSelection();
    return true;
  }

  private ordered(): [Pos, Pos] | null {
    if (!this.anchor || !this.focus) return null;
    const a = this.anchor, f = this.focus;
    return a.s < f.s || (a.s === f.s && a.c <= f.c) ? [a, f] : [f, a];
  }

  private get collapsed(): boolean {
    return !this.anchor || !this.focus || (this.anchor.s === this.focus.s && this.anchor.c === this.focus.c);
  }

  private reportSelection() {
    const o = this.ordered();
    if (!o || this.collapsed) { this.host.selectionChanged(null); return; }
    const ins = this.insideInsertion(o[0], o[1]);
    if (ins) {
      const rs = this.host.insertionRanges(ins.id, ins.k1, ins.k2);
      if (rs.length) {
        const r = document.createRange();
        r.setStart(rs[0].startContainer, rs[0].startOffset);
        r.setEnd(rs[rs.length - 1].endContainer, rs[rs.length - 1].endOffset);
        const sub = ins.text.slice(ins.k1, ins.k2).trim();
        this.host.selectionChanged(sub ? r : null, sub ? { id: ins.id, sub } : undefined);
        return;
      }
    }
    const [s, e] = this.absolute(o[0], o[1]);
    this.host.selectionChanged(offsetsToRange(textIndex(), s, e));
  }

  /** The span between two positions, if it lies inside one insertion's proposed text (insert or replace). */
  private insideInsertion(a: Pos, b: Pos): { id: string; k1: number; k2: number; text: string } | null {
    if (a.s !== b.s) return null;
    const seg = this.seg(a);
    if (!seg) return null;
    const ops = this.ops(seg);
    const wa = locate(ops, a.c), wb = locate(ops, b.c);
    if (wa.kind !== 'ins' || wb.kind !== 'ins' || wa.i !== wb.i) return null;
    const op = ops[wa.i];
    return op.id ? { id: op.id, k1: wa.k, k2: wb.k, text: op.t } : null;
  }

  /** Absolute (original text) offsets for a span between two positions; inserted text maps to its spot. */
  private absolute(a: Pos, b: Pos): [number, number] {
    const abs = (p: Pos) => {
      const seg = this.seg(p);
      if (!seg) return p.s;
      const ops = this.ops(seg);
      const w = locate(ops, p.c);
      return seg.s + (w.kind === 'orig' ? w.o : ops[w.i].e);
    };
    return [abs(a), Math.max(abs(a), abs(b))];
  }

  // ------------------------------------------------------------ rendering

  render() {
    this.layer.querySelectorAll('.edit-sel').forEach((n) => n.remove());
    this.ghostEl.style.display = 'none';
    if (!this.focus) { this.caretEl.style.display = 'none'; return; }
    if (!this.seg(this.focus)) { this.anchor = this.focus = null; this.caretEl.style.display = 'none'; return; }
    const r = this.caretRect(this.focus);
    if (r) {
      this.caretEl.setAttribute('style', `display:block;left:${r.left - 1}px;top:${r.top}px;height:${r.height}px`);
      // Restart the blink so the caret is solid right after moving.
      this.caretEl.classList.remove('blink'); void this.caretEl.offsetWidth; this.caretEl.classList.add('blink');
      this.ime.style.left = `${r.left}px`;
      this.ime.style.top = `${r.top}px`;
      if (this.ghost && this.collapsed) this.placeGhost(this.ghost.text, r);
    } else this.caretEl.style.display = 'none';
    if (!this.collapsed) {
      const [a, b] = this.ordered()!;
      for (const x of this.selRects(a, b)) this.layer.append(h('div', { class: 'edit-sel', style: `left:${x.left}px;top:${x.top}px;width:${x.width}px;height:${x.height}px` }));
    }
  }

  /** Take keyboard focus (only on the reviewer's own action: a re-render must never steal it mid-drag). */
  private grabFocus() {
    if (this.host.root.activeElement !== this.ime) this.ime.focus({ preventScroll: true });
  }

  // ------------------------------------------------------------ editing

  private flushInput() {
    const v = this.ime.value;
    this.ime.value = '';
    if (!v) return;
    const old = this.ghost;
    const rest = old && this.collapsed ? typedInto(old.text, v) : null;
    this.dropGhost();
    this.replaceSelection(v.replace(/\r\n?/g, '\n'), 'type');
    if (rest) { this.ghost = { text: rest, id: old!.id }; this.render(); } else this.askGhost();
  }

  // ------------------------------------------------------------ suggestions

  private askGhost() {
    this.host.suggest(() => this.around(), (text, id) => {
      if (!this.focus || !this.collapsed) return;
      this.ghost = { text, id };
      this.render();
    });
  }

  /** The text around the caret: this paragraph as edited, the page's own text before and after it. */
  private around(): SuggestContext | null {
    const p = this.focus, seg = p && this.collapsed ? this.seg(p) : null;
    if (!p || !seg) return null;
    const ix = textIndex(), C = this.text(seg);
    if (C.slice(0, p.c).trim().length < 3) return null;
    return pageContext(document.title, `${ix.text.slice(Math.max(0, seg.s - 3000), seg.s).trim()}\n\n${C.slice(0, p.c)}`, C.slice(p.c));
  }

  /** Take the grey text away (Esc, or the caret moves). True when there was some. */
  dropGhost(): boolean {
    this.host.cancelSuggest();
    const had = !!this.ghost;
    this.ghost = null;
    this.ghostEl.style.display = 'none';
    return had;
  }

  /**
   * At the end of a paragraph, when it fits on the line: in place, in the page's own font. Else in a
   * small box under the caret, since our layer can't push the page's text aside.
   */
  private placeGhost(text: string, r: DOMRect) {
    const seg = this.seg(this.focus!)!;
    const g = this.ghostEl;
    g.replaceChildren(h('span', { text }), h('kbd', { class: 'ghost-key', text: 'Tab' }));
    const cs = getComputedStyle(seg.block);
    g.className = 'edit-ghost inline';
    g.setAttribute('style', `left:${r.right + 1}px;top:${r.top}px;line-height:${r.height}px`);
    for (const p of ['fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'letterSpacing'] as const) g.style[p] = cs[p];
    const fits = r.right + g.offsetWidth < Math.min(innerWidth, seg.block.getBoundingClientRect().right + 40);
    if (this.focus!.c === this.text(seg).length && !text.includes('\n') && fits) return;
    g.className = 'edit-ghost box rl';
    g.setAttribute('style', '');
    const left = Math.max(8, Math.min(r.left, innerWidth - g.offsetWidth - 8));
    const below = r.bottom + 6;
    g.setAttribute('style', `left:${left}px;top:${below + g.offsetHeight > innerHeight - 8 ? r.top - g.offsetHeight - 6 : below}px`);
  }

  /** Replace the selection (or insert at the caret) with `text`. */
  private replaceSelection(text: string, kind: 'type' | 'delete' | 'other') {
    const o = this.ordered();
    if (!o) return;
    const [a, b] = o;
    const ix = textIndex();
    const changes: SegChange[] = [];
    const joins: Array<{ seg: Seg; on: boolean }> = [];
    let seg: (Seg & { rs: number; re: number }) | null = segAround(ix, a.s, a.block);
    const lastSeg = this.seg(b);
    if (!seg || !lastSeg) return;
    for (let guard = 0; seg && guard < 2000; guard++) {
      if (seg.e > seg.s) {
        const before = this.ops(seg);
        const C = this.text(seg, before);
        const first = seg.s === a.s, last = seg.s === lastSeg.s;
        const c1 = first ? a.c : 0, c2 = last ? b.c : C.length;
        const next = C.slice(0, c1) + (first ? text : '') + C.slice(c2);
        if (next !== C) changes.push({ seg, before, after: carryIds(before, diffOps(ix.text.slice(seg.s, seg.e), next)) });
        // A selection across paragraphs, replaced: what is left of them becomes one paragraph.
        if (!first && !this.host.hasJoin(seg)) joins.push({ seg, on: true });
        if (last) break;
      }
      seg = nextSeg(ix, seg, 1);
      if (seg && seg.s > lastSeg.s) break;
    }
    const caret: Pos = { block: a.block, s: a.s, c: a.c + text.length };
    this.anchor = this.focus = caret;
    this.goalX = null;
    if (changes.length || joins.length) this.host.apply(changes, kind, joins);
    else this.render();
    this.host.selectionChanged(null);
  }

  private deleteDir(dir: -1 | 1, word: boolean) {
    if (!this.collapsed) { this.replaceSelection('', 'delete'); return; }
    const p = this.focus!;
    const seg = this.seg(p);
    if (!seg) return;
    const C = this.text(seg);
    const to = dir < 0 ? (word ? wordLeft(C, p.c) : p.c - 1) : (word ? wordRight(C, p.c) : p.c + 1);
    if (to < 0 || to > C.length) {
      // At a paragraph edge: the first Backspace / Delete joins the paragraphs; the next one
      // goes on deleting in the neighbouring paragraph, as in a word processor.
      const ix = textIndex();
      const full = segAround(ix, seg.s, seg.block);
      const other = full && nextSeg(ix, full, dir);
      if (!other) return;
      const second = dir < 0 ? seg : other; // the paragraph that would join the one before it
      if (!this.host.hasJoin(second)) { this.host.apply([], 'other', [{ seg: second, on: true }]); return; }
      this.anchor = this.focus = { block: other.block, s: other.s, c: dir < 0 ? this.text(other).length : 0 };
      this.deleteDir(dir, word);
      return;
    }
    this.anchor = { ...p, c: to };
    this.replaceSelection('', 'delete');
  }

  private move(key: string, shift: boolean, word: boolean) {
    const p = this.focus;
    if (!p) return;
    const ix = textIndex();
    const seg = this.seg(p);
    if (!seg) return;
    const C = this.text(seg);
    let next: Pos | null = null;
    if (!shift && !this.collapsed && (key === 'ArrowLeft' || key === 'ArrowRight')) {
      const [a, b] = this.ordered()!;
      next = key === 'ArrowLeft' ? a : b;
    } else if (key === 'ArrowLeft') {
      if (p.c > 0) next = { ...p, c: word ? wordLeft(C, p.c) : p.c - 1 };
      else {
        const full = segAround(ix, seg.s, seg.block);
        const g = full && nextSeg(ix, full, -1);
        if (g) next = { block: g.block, s: g.s, c: this.text(g).length };
      }
    } else if (key === 'ArrowRight') {
      if (p.c < C.length) next = { ...p, c: word ? wordRight(C, p.c) : p.c + 1 };
      else {
        const full = segAround(ix, seg.s, seg.block);
        const g = full && nextSeg(ix, full, 1);
        if (g) next = { block: g.block, s: g.s, c: 0 };
      }
    } else if (key === 'Home' || key === 'End') {
      if (word) next = { ...p, c: key === 'Home' ? 0 : C.length };
      else {
        const r = this.caretRect(p);
        const box = seg.block.getBoundingClientRect();
        next = r ? this.posFromPoint(key === 'Home' ? box.left + 1 : box.right - 1, r.top + r.height / 2) : null;
        if (next && next.s !== p.s) next = { ...p, c: key === 'Home' ? 0 : C.length };
      }
    } else if (key === 'ArrowUp' || key === 'ArrowDown') {
      const r = this.caretRect(p);
      if (r) {
        this.goalX ??= r.left;
        const keep = this.goalX;
        next = this.lineStep(p, r, keep, key === 'ArrowUp' ? -1 : 1);
        if (next) { this.setFocus(next, shift); this.goalX = keep; }
        return;
      }
    }
    if (next) this.setFocus(next, shift);
  }

  /**
   * The position one visual line up or down from `p`, at x = goalX. Probe further and further
   * from the caret's line until a probe lands on a position whose caret is really on another line:
   * the gap of a paragraph break (in the reviewer's own text, or between page paragraphs) or
   * the line height of a heading must not swallow the step, nor send the caret back where it was.
   */
  private lineStep(p: Pos, r: DOMRect, goalX: number, dir: -1 | 1): Pos | null {
    const mid = r.top + r.height / 2;
    const h = Math.max(8, r.height);
    for (let d = h * 0.75; d <= h * 6; d += h / 3) {
      const y = mid + dir * d;
      if (y < 0 || y > innerHeight) break;
      const q = this.posFromPoint(goalX, y);
      if (!q || (q.s === p.s && q.c === p.c)) continue;
      const qr = this.caretRect(q);
      if (!qr) continue;
      const qmid = qr.top + qr.height / 2;
      if (dir < 0 ? qmid < mid - h / 3 : qmid > mid + h / 3) return q;
    }
    return null;
  }

  private setFocus(p: Pos, shift: boolean) {
    this.focus = p;
    if (!shift) this.anchor = p;
    this.goalX = null;
    this.render();
    this.reportSelection();
  }

  private selectAll() {
    const p = this.focus;
    const seg = p && this.seg(p);
    if (!p || !seg) return;
    this.anchor = { ...p, c: 0 };
    this.focus = { ...p, c: this.text(seg).length };
    this.render();
    this.reportSelection();
  }

  private formatSelection(key: 'bold' | 'italic' | 'underline') {
    const o = this.ordered();
    if (!o) return;
    const [a, b] = o;
    if (this.collapsed) { this.host.format(key, 0, 0); return; }
    // Entirely inside one insertion: format that proposed text.
    const ins = this.insideInsertion(a, b);
    if (ins) { this.host.format(key, 0, 0, ins.id); return; }
    const [s, e] = this.absolute(a, b);
    this.host.format(key, s, e);
  }

  private selectedText(): string {
    const o = this.ordered();
    if (!o || this.collapsed) return '';
    const [a, b] = o;
    if (a.s === b.s) { const seg = this.seg(a); return seg ? this.text(seg).slice(a.c, b.c) : ''; }
    const ix = textIndex();
    const parts: string[] = [];
    let seg: (Seg & { rs: number; re: number }) | null = segAround(ix, a.s, a.block);
    for (let guard = 0; seg && guard < 2000; guard++) {
      const C = this.text(seg);
      parts.push(C.slice(seg.s === a.s ? a.c : 0, seg.s === b.s ? b.c : C.length));
      if (seg.s >= b.s) break;
      seg = nextSeg(ix, seg, 1);
    }
    return parts.join('\n');
  }

  private onCopy(e: ClipboardEvent, cut: boolean) {
    const t = this.selectedText();
    if (!t) return;
    e.preventDefault();
    e.clipboardData?.setData('text/plain', t);
    if (cut) this.replaceSelection('', 'delete');
  }

  private onKey(e: KeyboardEvent) {
    if (e.isComposing || this.composing) return;
    const mod = e.ctrlKey || e.metaKey;
    const k = e.key;
    const stop = () => { e.preventDefault(); e.stopPropagation(); };
    if (this.ghost && k === 'Tab' && !e.shiftKey && !mod && !e.altKey) {
      stop();
      const { text, id } = this.ghost;
      this.dropGhost();
      this.replaceSelection(text, 'other'); // (its own undo step)
      this.host.acceptedSuggestion(id);
      this.askGhost();
      return;
    }
    // Typing decides for itself (flushInput); any other key ends the suggestion.
    if ((k.length > 1 || mod) && !['Shift', 'Control', 'Alt', 'Meta', 'CapsLock'].includes(k)) this.dropGhost();
    if (mod && !e.altKey && (k === 'z' || k === 'Z')) { stop(); if (e.shiftKey) this.host.redo(); else this.host.undo(); return; }
    if (mod && !e.altKey && (k === 'y' || k === 'Y')) { stop(); this.host.redo(); return; }
    if (mod && !e.altKey && (k === 'a' || k === 'A')) { stop(); this.selectAll(); return; }
    const fmtKey = ({ KeyB: 'bold', KeyI: 'italic', KeyU: 'underline' } as const)[e.code as 'KeyB'];
    if (mod && !e.altKey && !e.shiftKey && fmtKey) {
      stop();
      this.formatSelection(fmtKey);
      return;
    }
    if (mod && !e.altKey && e.code === 'KeyK') {
      stop();
      const o = this.ordered();
      if (o) { const [s, end] = this.absolute(o[0], o[1]); this.host.link(s, end); }
      return;
    }
    if (mod && e.altKey && (e.code === 'KeyM')) {
      stop();
      const o = this.ordered();
      if (!o) return;
      const ins = this.collapsed ? null : this.insideInsertion(o[0], o[1]);
      const sub = ins?.text.slice(ins.k1, ins.k2).trim();
      if (ins && sub) { this.host.comment(0, 0, { id: ins.id, sub }); return; }
      const [s, end] = this.absolute(o[0], o[1]);
      this.host.comment(s, end);
      return;
    }
    switch (k) {
      case 'Backspace': stop(); this.deleteDir(-1, mod || e.altKey); return;
      case 'Delete': stop(); this.deleteDir(1, mod || e.altKey); return;
      case 'Enter': {
        stop();
        if (e.shiftKey) { this.replaceSelection('\n', 'type'); return; }
        // Enter at the start of a paragraph that was joined: un-join it.
        const p = this.focus, seg = p && this.collapsed ? this.seg(p) : null;
        if (seg && p!.c === 0 && this.host.hasJoin(seg)) { this.host.apply([], 'other', [{ seg, on: false }]); return; }
        this.replaceSelection('\n\n', 'type');
        return;
      }
      case 'Tab': stop(); return;
      case 'ArrowLeft': case 'ArrowRight': case 'ArrowUp': case 'ArrowDown': case 'Home': case 'End':
        stop(); this.move(k, e.shiftKey, mod || (e.altKey && (k === 'ArrowLeft' || k === 'ArrowRight'))); return;
    }
  }

  // ------------------------------------------------------------ history support

  get position(): { anchor: Pos | null; focus: Pos | null } { return { anchor: this.anchor, focus: this.focus }; }

  restore(p: { anchor: Pos | null; focus: Pos | null }) {
    this.dropGhost();
    this.anchor = p.anchor;
    this.focus = p.focus;
    this.render();
    if (this.focus) this.grabFocus();
  }
}
