// Preview: show the review's text edits *in* the page, as if they were made (design §13.2).
//
// Unlike everything else in Redline this touches the page DOM, so it is built to be
// undone exactly:
// - Text nodes are only ever split (Text.splitText). The original node keeps the left
//   part, so the page's own references (React, Vue…) stay valid; undo appends the
//   right part back and removes the split-off node.
// - Proposed text goes into our own <redline-ins> elements whose text lives in a
//   closed shadow root: it reflows the page like real text, but never shows up in
//   the page's light-DOM text (so anchoring and the page's own text reads ignore it).
// - Clean view hides deleted text by emptying the isolated text node, and restores it.
// Every change pushes its own undo; remove() runs them in reverse.
// Markup leaves the page's text (as read through the light DOM) and its element
// selectors (by tag, :nth-of-type) as they were, so the review tools keep working on it.
// Clean hides text, so it is a read-only view.

import type { Format, Item } from '../core/types';
import type { Anchor } from './anchors';
import { h } from './dom';

export type PreviewMode = 'markup' | 'clean';

const TAG = 'redline-ins';
/** Wraps page text that is to be reformatted. Unlike redline-ins, the text inside stays page text. */
const FMT = 'redline-fmt';

function styleFor(st: CSSStyleDeclaration, f: Format) {
  if (f.bold !== undefined) st.fontWeight = f.bold ? '700' : '400';
  if (f.italic !== undefined) st.fontStyle = f.italic ? 'italic' : 'normal';
  if (f.underline !== undefined) st.textDecorationLine = f.underline ? 'underline' : 'none';
}

const CSS: Record<PreviewMode, string> = {
  markup: `
    :host { all: initial; display: inline; font: inherit; color: inherit; line-height: inherit; letter-spacing: inherit; white-space: pre-wrap; }
    span { color: #1a7f37; background: rgba(26, 127, 55, .09); text-decoration: underline 1.5px #1a7f37; text-underline-offset: 2px; border-radius: 2px; cursor: pointer; }
    span.rep { color: #0b5e2a; }
    .block { display: block; margin: 8px 0; padding: 10px 12px; border: 1.5px dashed #1a7f37; border-radius: 8px; background: rgba(26, 127, 55, .05); color: #1a7f37; font: 500 13px/1.45 system-ui, sans-serif; text-decoration: none; white-space: pre-wrap; }
    .block::before { content: 'Insert: '; font-weight: 700; }
    .pil { color: #1a7f37; opacity: .7; font-weight: 400; text-decoration: none; }
    .para { display: block; height: .7em; }
    .join { color: #d1242f; text-decoration: line-through 1.5px; font-weight: 400; padding: 0 1px; cursor: pointer; }
  `,
  clean: `
    :host { all: initial; display: inline; font: inherit; color: inherit; line-height: inherit; letter-spacing: inherit; white-space: pre-wrap; }
    span { cursor: pointer; }
    span:hover { background: rgba(26, 127, 55, .08); }
    .block { display: block; margin: 8px 0; padding: 10px 12px; border: 1px dashed #8c959f; border-radius: 8px; color: #57606a; font: 13px/1.45 system-ui, sans-serif; white-space: pre-wrap; }
    .pil { display: none; }
    .para { display: block; height: .7em; }
  `,
};

export class Preview {
  mode: PreviewMode | null = null;
  private undo: Array<() => void> = [];
  private ours = new Set<Element>();
  /** Per item: the text nodes showing its proposed text, and where each starts in it ("\n\n" breaks sit between parts). */
  private parts = new Map<string, Array<{ node: Text; start: number; len: number }>>();
  private roots: ShadowRoot[] = [];
  /** Text nodes we split (both halves) or emptied: if the page touches them, rebuild. */
  private touched = new Set<Node>();

  get on() { return this.mode !== null; }

  /** DOM point for offset `k` in an item's proposed text (for the Edit tool's caret). */
  insertionPoint(id: string, k: number): { node: Text; offset: number } | null {
    const ps = this.parts.get(id);
    if (!ps?.length) return null;
    let p = ps[0];
    for (const q of ps) if (q.start <= k) p = q;
    return { node: p.node, offset: Math.max(0, Math.min(k - p.start, p.len)) };
  }

  /**
   * Offset in an item's proposed text for a DOM point inside it. A point on a paragraph break
   * (its ¶ or the gap after it) counts as the end of the text before the break.
   */
  insertionOffset(id: string, node: Node, offset: number): number | null {
    const ps = this.parts.get(id);
    if (!ps?.length) return null;
    const p = ps.find((q) => q.node === node);
    if (p) return p.start + Math.min(offset, p.len);
    if (node.nodeType !== Node.TEXT_NODE) {
      const next = ps.find((q) => q.node === node.childNodes[offset]);
      if (next) return next.start;
    }
    const at = document.createRange();
    try { at.setStart(node, Math.min(offset, node.nodeType === Node.TEXT_NODE ? (node as Text).length : node.childNodes.length)); } catch { return null; }
    let k: number | null = null;
    for (const q of ps) {
      if (q.node.getRootNode() !== node.getRootNode()) continue;
      if (at.comparePoint(q.node, q.node.length) < 0) k = q.start + q.len; // the part ends before the point
      else break;
    }
    return k ?? ps[0].start;
  }

  /** Ranges covering [k1, k2) of an item's proposed text (for selection rects). */
  insertionRanges(id: string, k1: number, k2: number): Range[] {
    const out: Range[] = [];
    for (const p of this.parts.get(id) ?? []) {
      const lo = Math.max(k1, p.start), hi = Math.min(k2, p.start + p.len);
      if (hi <= lo) continue;
      const r = document.createRange();
      r.setStart(p.node, lo - p.start);
      r.setEnd(p.node, hi - p.start);
      out.push(r);
    }
    return out;
  }

  /** Our shadow roots, for caretPositionFromPoint({ shadowRoots }). */
  get shadowRoots(): ShadowRoot[] { return this.roots; }

  /** Our own inserted elements (so the controller can ignore clicks/hover on them as page content). */
  owns(el: Element): boolean {
    for (const o of this.ours) if (o === el || o.contains(el)) return true;
    return false;
  }

  apply(mode: PreviewMode, items: Item[], anchors: Map<string, Anchor>) {
    this.remove();
    this.mode = mode;
    const edits = items.filter((it) => it.status !== 'resolved' && (it.intent === 'insert' || it.intent === 'replace' || it.intent === 'delete'));
    // Snapshot the boundaries first: live ranges keep up with our own splits, but each
    // edit should be placed against the page as reviewed.
    const plan = edits.map((it) => ({ it, a: anchors.get(it.id) })).filter((p) => p.a);
    const deletions: Range[] = [];
    for (const { it, a } of plan) {
      if (a!.gap && it.intent === 'insert' && it.comment) { this.insertBlock(it, a!); continue; }
      const r = a!.range;
      if (!r) continue;
      if (it.paragraph === 'join') { if (mode === 'markup') this.joinMarker(it, r); continue; }
      if (it.intent === 'insert' && it.newText) this.insertAt(r.endContainer, r.endOffset, it, it.newText, false);
      if (it.intent === 'replace' && it.newText) this.insertAt(r.endContainer, r.endOffset, it, it.newText, true);
      if ((it.intent === 'replace' || it.intent === 'delete') && !r.collapsed) deletions.push(r.cloneRange());
    }
    // Formatting of page text: wrap it (our own split-off text nodes only, see formatRange).
    for (const it of items) {
      if (it.status === 'resolved' || it.intent !== 'comment' || !it.format) continue;
      const r = anchors.get(it.id)?.range;
      if (r && !r.collapsed) this.formatRange(r.cloneRange(), it.format, mode);
    }
    if (mode === 'clean') for (const r of deletions) this.hide(r);
  }

  /**
   * Show `r` reformatted. Each text node in it is split so that the formatted part is a node
   * we created (splitText(0) when it starts the node: the page's node keeps its place, empty),
   * and only that node is moved into a <redline-fmt> wrapper. Undo unwraps, then merges back.
   */
  private formatRange(r: Range, f: Format, mode: PreviewMode) {
    for (const t of this.textNodesIn(r)) {
      const s = t === r.startContainer ? r.startOffset : 0;
      const e = t === r.endContainer ? r.endOffset : t.length;
      if (e <= s) continue;
      if (e < t.length) this.split(t, e);
      const part = this.split(t, s);
      const w = document.createElement(FMT);
      styleFor(w.style, f);
      if (mode === 'markup') { w.style.backgroundColor = 'rgba(47, 111, 235, .10)'; w.style.borderRadius = '2px'; }
      part.before(w);
      w.append(part);
      this.touched.add(w);
      this.undo.push(() => { if (w.parentNode) { w.before(part); w.remove(); } });
    }
  }

  private textNodesIn(r: Range): Text[] {
    const root = r.commonAncestorContainer;
    if (root.nodeType === Node.TEXT_NODE) return [root as Text];
    const out: Text[] = [];
    const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let n = w.nextNode(); n; n = w.nextNode()) if (r.intersectsNode(n)) out.push(n as Text);
    return out;
  }

  remove() {
    for (const u of this.undo.reverse()) { try { u(); } catch { /* the page re-rendered that part */ } }
    this.undo = [];
    this.ours.clear();
    this.touched.clear();
    this.parts.clear();
    this.roots = [];
    this.mode = null;
  }

  /**
   * Did these page mutations disturb the preview (our nodes removed, or a text node we
   * split changed by the page)? If not, the preview can stay as it is: in markup the page
   * text and element selectors read the same with or without it.
   */
  disturbedBy(records: MutationRecord[]): boolean {
    if (!this.on) return false;
    for (const r of records) {
      if (r.type === 'characterData' && this.touched.has(r.target)) return true;
      if (r.type === 'childList') {
        for (const n of Array.from(r.removedNodes)) {
          if (this.touched.has(n) || (n instanceof Element && (this.ours.has(n) || [...this.ours].some((o) => n.contains(o))))) return true;
        }
      }
    }
    for (const o of this.ours) if (!o.isConnected) return true;
    return false;
  }

  private element(it: Item, block: boolean, text: string, replacement: boolean): HTMLElement {
    const host = document.createElement(TAG);
    host.setAttribute('data-redline', it.id);
    host.style.display = block ? 'block' : 'inline';
    const root = host.attachShadow({ mode: 'closed' });
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(CSS[this.mode!]);
    root.adoptedStyleSheets = [sheet];
    const s = document.createElement(block ? 'div' : 'span');
    if (block) s.className = 'block';
    else if (replacement) s.className = 'rep';
    if (!block && it.format) styleFor(s.style, it.format);
    if (block) s.textContent = text;
    else {
      // "\n\n" is a paragraph break: a pilcrow (markup) and a block gap, so what follows starts a new paragraph.
      const parts: Array<{ node: Text; start: number; len: number }> = [];
      let start = 0;
      text.split('\n\n').forEach((chunk, i) => {
        if (i > 0) {
          s.append(h('b', { class: 'pil', text: '¶' }), h('i', { class: 'para' }));
          start += 2;
        }
        // An empty part still needs a measurable node for the caret: a zero-width space.
        const node = document.createTextNode(chunk || '\u200b');
        s.append(node);
        parts.push({ node, start, len: chunk.length });
        start += chunk.length;
      });
      this.parts.set(it.id, parts);
    }
    this.roots.push(root);
    s.title = `#${it.n}: click to edit`;
    root.append(s);
    this.ours.add(host);
    return host;
  }

  /** Put `node` at a DOM point, splitting a text node if the point is inside one. */
  private place(container: Node, offset: number, node: Node) {
    if (container.nodeType === Node.TEXT_NODE) {
      const t = container as Text;
      if (offset <= 0) t.before(node);
      else if (offset >= t.length) t.after(node);
      else this.split(t, offset).before(node);
    } else {
      container.insertBefore(node, container.childNodes[offset] ?? null);
    }
    this.undo.push(() => (node as ChildNode).remove());
  }

  private insertAt(container: Node, offset: number, it: Item, text: string, replacement: boolean) {
    this.place(container, offset, this.element(it, false, text, replacement));
  }

  /** Markup: a struck-out pilcrow where a paragraph break is to be removed. */
  private joinMarker(it: Item, r: Range) {
    const host = this.element(it, false, '', false);
    host.setAttribute('data-join', '');
    this.place(r.startContainer, r.startOffset, host);
    this.parts.delete(it.id);
    // Replace the empty proposed text with the marker.
    const root = this.lastRoot;
    root?.querySelector('span')?.replaceChildren(h('s', { class: 'join', text: '¶', title: `#${it.n}: join with the previous paragraph` }));
  }

  private get lastRoot(): ShadowRoot | undefined { return this.roots[this.roots.length - 1]; }

  private insertBlock(it: Item, a: Anchor) {
    const g = a.gap!;
    const el = this.element(it, true, it.comment!, false);
    if (g.next?.isConnected) g.next.before(el);
    else if (g.prev?.isConnected) g.prev.after(el);
    else g.parent.append(el);
    this.undo.push(() => el.remove());
  }

  /** Split `t` at `offset`; the original keeps the left part. Returns the new right part. */
  private split(t: Text, offset: number): Text {
    const right = t.splitText(offset);
    this.touched.add(t); this.touched.add(right);
    this.undo.push(() => {
      if (right.isConnected && t.isConnected) t.appendData(right.data);
      right.remove();
    });
    return right;
  }

  /** Clean view: empty the text inside `r`, isolating it into its own text nodes first. */
  private hide(r: Range) {
    for (let t of this.textNodesIn(r)) {
      const s = t === r.startContainer ? r.startOffset : 0;
      const e = t === r.endContainer ? r.endOffset : t.length;
      if (e <= s) continue;
      if (e < t.length) this.split(t, e);
      if (s > 0) t = this.split(t, s);
      const data = t.data;
      this.touched.add(t);
      t.data = '';
      this.undo.push(() => { t.data = data; });
    }
  }
}
