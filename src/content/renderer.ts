// In-place rendering without touching the page DOM (design §5.4):
// - text ranges → CSS Custom Highlight API (CSS.highlights), styled by HIGHLIGHT_CSS
// - pins, badges, bubbles, carets, gap lines, relation arrows → our shadow-DOM
//   overlay, in viewport coordinates, repositioned on scroll/resize/mutation.
//   Overlay nodes are keyed and reused so a badge under the pointer survives repaints.

import type { Item } from '../core/types';
import type { Anchor } from './anchors';
import { h } from './dom';
import { gapLine } from './gaps';
import { setPageStyle } from './page-styles';
import { HIGHLIGHT_CSS } from './styles';
import { icon } from './icons';
import type { PreviewMode } from './preview';

const HL_NAMES = ['rl-comment', 'rl-delete', 'rl-replace', 'rl-relate', 'rl-pending', 'rl-draft', 'rl-flash'] as const;

/**
 * What is being created right now (not yet an item): the picked target, a relation's
 * destination, and the pointer while choosing one. Re-measured on every frame, so it
 * stays attached to the page while scrolling.
 */
export interface Draft {
  src?: Anchor;
  dst?: Anchor;
  to?: [number, number];
  tone: 'comment' | 'edit' | 'insert' | 'relate';
}
const SVG = 'http://www.w3.org/2000/svg';

/** Proposed text shorter than this (and on one line) is shown in full next to its origin. */
const SHORT_NOTE = 48;

/**
 * How a long proposed text (a replacement, an insertion) is shown: a small chip at its
 * origin by default, or an open card the reviewer can drag (offset from its origin, so
 * it still scrolls with it) and resize. Kept for the session, per item.
 */
interface NoteState { open: boolean; dx: number; dy: number; w?: number; h?: number }

interface Card { el: HTMLElement; label: HTMLElement; body: HTMLElement; text: string }

function supportsHighlights(): boolean {
  return typeof CSS !== 'undefined' && 'highlights' in CSS && typeof Highlight !== 'undefined';
}

/** Client rects of a range; collapsed ranges (points) fall back to a neighbouring character. */
export function rangeRects(r: Range): DOMRect[] {
  const rects = Array.from(r.getClientRects()).filter((x) => x.width > 0 || x.height > 0);
  if (rects.length) return rects;
  const b = r.getBoundingClientRect();
  if (b.height > 0) return [b];
  const n = r.startContainer;
  if (n.nodeType === 3) {
    const t = n as Text;
    const probe = document.createRange();
    if (r.startOffset < t.length) {
      probe.setStart(t, r.startOffset); probe.setEnd(t, r.startOffset + 1);
      const p = probe.getClientRects()[0];
      if (p) return [new DOMRect(p.left, p.top, 0, p.height)];
    } else if (r.startOffset > 0) {
      probe.setStart(t, r.startOffset - 1); probe.setEnd(t, r.startOffset);
      const p = probe.getClientRects()[0];
      if (p) return [new DOMRect(p.right, p.top, 0, p.height)];
    }
  }
  return [];
}

function union(rs: DOMRect[]): DOMRect | null {
  if (!rs.length) return null;
  let l = Infinity, t = Infinity, r = -Infinity, b = -Infinity;
  for (const x of rs) { l = Math.min(l, x.left); t = Math.min(t, x.top); r = Math.max(r, x.right); b = Math.max(b, x.bottom); }
  return new DOMRect(l, t, r - l, b - t);
}

export function anchorRect(a: Anchor | undefined | null): DOMRect | null {
  if (!a) return null;
  if (a.els) return union(a.els.filter((e) => e.isConnected).map((e) => e.getBoundingClientRect()));
  if (a.el) return a.el.isConnected ? a.el.getBoundingClientRect() : null;
  if (a.gap) return gapLine(a.gap);
  if (a.range) return union(rangeRects(a.range));
  return null;
}

/** Where the segment from the centre of `r` towards (px, py) leaves `r`. */
function exitPoint(r: DOMRect, px: number, py: number): [number, number] {
  const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
  const dx = px - cx, dy = py - cy;
  if (!dx && !dy) return [cx, cy];
  const sx = dx ? (r.width / 2) / Math.abs(dx) : Infinity;
  const sy = dy ? (r.height / 2) / Math.abs(dy) : Infinity;
  const s = Math.min(sx, sy, 1);
  return [cx + dx * s, cy + dy * s];
}

function arrowPath(from: DOMRect, to: DOMRect): string {
  const [x1, y1] = exitPoint(from, to.left + to.width / 2, to.top + to.height / 2);
  const [x2, y2] = exitPoint(to, x1, y1);
  // Gentle curve so arrows don't hide the text they cross.
  const mx = (x1 + x2) / 2, my = (y1 + y2) / 2;
  const nx = -(y2 - y1), ny = x2 - x1, len = Math.hypot(nx, ny) || 1;
  const bend = Math.min(60, len * 0.15);
  return `M${x1},${y1} Q${mx + (nx / len) * bend},${my + (ny / len) * bend} ${x2},${y2}`;
}

export class Renderer {
  private items: Item[] = [];
  private anchors = new Map<string, Anchor>();
  private refs = new Map<string, Anchor>();
  private flashId: string | null = null;
  private flashTimer = 0;
  private raf = 0;
  private nodes = new Map<string, HTMLElement>();
  private svg: SVGSVGElement;
  private paths = new Map<string, SVGPathElement>();
  private draft: Draft | null = null;
  private notes = new Map<string, NoteState>();
  private cards = new Map<string, Card>();
  /** While the page shows a preview, the proposed text is in the page: no notes; in clean view no strike-through. */
  previewMode: PreviewMode | null = null;
  /** Edit tool: plain text edits (no comment) need no number badge; the markup shows them, and a badge would sit on the caret. */
  quietEdits = false;
  readonly hl = supportsHighlights();

  constructor(private layer: HTMLElement, private onBadge: (id: string) => void, private onJump: (id: string) => void = () => {}) {
    if (this.hl) setPageStyle('highlights', HIGHLIGHT_CSS);
    this.svg = document.createElementNS(SVG, 'svg');
    this.svg.setAttribute('class', 'arrows');
    const defs = document.createElementNS(SVG, 'defs');
    const marker = document.createElementNS(SVG, 'marker');
    for (const [k, v] of Object.entries({ id: 'rl-head', viewBox: '0 0 10 10', refX: '9', refY: '5', markerWidth: '7', markerHeight: '7', orient: 'auto-start-reverse' })) marker.setAttribute(k, v);
    const tri = document.createElementNS(SVG, 'path');
    tri.setAttribute('d', 'M0,0 L10,5 L0,10 z');
    tri.setAttribute('fill', '#7e57c2');
    marker.append(tri);
    defs.append(marker);
    this.svg.append(defs);
    this.layer.append(this.svg);
  }

  update(items: Item[], anchors: Map<string, Anchor>, refs: Map<string, Anchor>) {
    // (Re)set every time: a preview change re-anchors and calls update.
    this.items = items;
    this.anchors = anchors;
    this.refs = refs;
    this.paintHighlights();
    this.schedule();
  }

  /** Blue highlight for the selection while the action bar / popover is open. */
  setPending(range: Range | null) {
    if (!this.hl) return;
    if (range && !range.collapsed) CSS.highlights.set('rl-pending', new Highlight(range));
    else CSS.highlights.delete('rl-pending');
  }

  /** Show (or clear) the target being created; see Draft. */
  setDraft(d: Draft | null) {
    this.draft = d;
    if (this.hl) {
      const ranges = [d?.src?.range, d?.dst?.range].filter((r): r is Range => !!r && !r.collapsed);
      if (ranges.length) CSS.highlights.set('rl-draft', new Highlight(...ranges));
      else CSS.highlights.delete('rl-draft');
    }
    this.schedule();
  }

  /** Move the pointer end of the draft arrow. */
  pointDraft(to: [number, number] | undefined) {
    if (!this.draft) return;
    this.draft = { ...this.draft, to };
    this.schedule();
  }

  get draftState() { return this.draft; }

  flash(id: string) {
    this.flashId = id;
    const a = this.anchors.get(id);
    if (this.hl && a?.range && !a.range.collapsed) {
      const hl = new Highlight(a.range);
      hl.priority = 10;
      CSS.highlights.set('rl-flash', hl);
    }
    clearTimeout(this.flashTimer);
    this.flashTimer = window.setTimeout(() => {
      this.flashId = null;
      if (this.hl) CSS.highlights.delete('rl-flash');
      this.schedule();
    }, 1400);
    this.schedule();
  }

  schedule() {
    if (this.raf) return;
    this.raf = requestAnimationFrame(() => { this.raf = 0; this.paintOverlay(); });
  }

  private paintHighlights() {
    if (!this.hl) return;
    const groups: Record<string, Range[]> = { 'rl-comment': [], 'rl-delete': [], 'rl-replace': [], 'rl-relate': [] };
    const add = (name: string, r?: Range) => { if (r && !r.collapsed) groups[name].push(r); };
    for (const it of this.items) {
      const r = this.anchors.get(it.id)?.range;
      if (this.previewMode === 'clean' && (it.intent === 'delete' || it.intent === 'replace')) continue;
      if (this.previewMode && it.format && it.intent === 'comment' && !it.comment) continue; // the preview shows it
      const name = it.intent === 'delete' ? 'rl-delete' : it.intent === 'replace' ? 'rl-replace' : it.intent === 'relate' ? 'rl-relate' : 'rl-comment';
      add(name, r);
      if (it.intent === 'relate') add('rl-relate', this.refs.get(it.id)?.range);
    }
    for (const [name, ranges] of Object.entries(groups)) {
      if (ranges.length) CSS.highlights.set(name, new Highlight(...ranges));
      else CSS.highlights.delete(name);
    }
  }

  private node(key: string, cls: string, style: string, text?: string, title?: string, onClick?: () => void): HTMLElement {
    let el = this.nodes.get(key);
    if (!el) {
      el = h('div');
      if (onClick) {
        el.addEventListener('mousedown', (e) => { e.preventDefault(); e.stopPropagation(); });
        el.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); onClick(); });
      }
      this.nodes.set(key, el);
      this.layer.append(el);
    }
    if (el.className !== cls) el.className = cls;
    if (el.getAttribute('style') !== style) el.setAttribute('style', style);
    if (text !== undefined && el.textContent !== text) el.textContent = text;
    if (title !== undefined && el.title !== title) el.title = title;
    return el;
  }

  private path(key: string, d: string, cls: 'arrow' | 'arrow rubber' | 'leader' = 'arrow') {
    let p = this.paths.get(key);
    if (!p) {
      p = document.createElementNS(SVG, 'path');
      if (cls !== 'leader') p.setAttribute('marker-end', 'url(#rl-head)');
      this.svg.append(p);
      this.paths.set(key, p);
    }
    p.setAttribute('d', d);
    p.setAttribute('class', cls);
  }

  private noteState(id: string): NoteState {
    let st = this.notes.get(id);
    if (!st) { st = { open: false, dx: 0, dy: 0 }; this.notes.set(id, st); }
    return st;
  }

  /** Open or collapse the card of one item, or of all items (id omitted). */
  setNotesOpen(open: boolean, id?: string) {
    if (id) this.noteState(id).open = open;
    else for (const it of this.items) if (it.intent === 'replace' || it.intent === 'insert') this.noteState(it.id).open = open;
    this.schedule();
  }

  get openNotes(): number { return [...this.notes.values()].filter((n) => n.open).length; }

  /** The floating card for a long proposed text: drag by its header, resize from its corner. */
  private card(key: string, it: Item): Card {
    let c = this.cards.get(key);
    if (c) return c;
    const st = this.noteState(it.id);
    const btn = (ic: Parameters<typeof icon>[0], title: string, fn: () => void) => {
      const b = h('button', { title, 'aria-label': title }, icon(ic, 14));
      b.addEventListener('pointerdown', (e) => e.stopPropagation());
      b.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); fn(); });
      return b;
    };
    const label = h('span', { class: 'nlabel' });
    const head = h('div', { class: 'nhead', title: 'Drag to move' }, label,
      btn('jump', 'Go to its place in the page', () => this.onJump(it.id)),
      btn('edit', 'Edit', () => this.onBadge(it.id)),
      btn('minimize', 'Collapse', () => { st.open = false; this.schedule(); }));
    const body = h('div', { class: 'nbody' });
    const el = h('div', { class: 'note-card' }, head, body);
    head.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      head.setPointerCapture(e.pointerId);
      const sx = e.clientX - st.dx, sy = e.clientY - st.dy;
      const move = (ev: PointerEvent) => { st.dx = ev.clientX - sx; st.dy = ev.clientY - sy; this.schedule(); };
      const up = () => { head.removeEventListener('pointermove', move); head.removeEventListener('pointerup', up); };
      head.addEventListener('pointermove', move);
      head.addEventListener('pointerup', up);
    });
    head.addEventListener('dblclick', () => { st.dx = 0; st.dy = 0; this.schedule(); });
    // Native corner resize: remember the size the reviewer gave it.
    el.addEventListener('pointerdown', (e) => {
      const r = el.getBoundingClientRect();
      if (e.clientX < r.right - 18 || e.clientY < r.bottom - 18) return;
      const up = () => {
        window.removeEventListener('pointerup', up, true);
        st.w = el.offsetWidth; st.h = el.offsetHeight;
      };
      window.addEventListener('pointerup', up, true);
    });
    c = { el, label, body, text: '' };
    this.cards.set(key, c);
    this.layer.append(el);
    return c;
  }

  /**
   * The proposed text next to its origin: in full when short; otherwise a chip that
   * opens into a movable, resizable card linked back to the origin by a leader line.
   */
  private drawNote(key: string, it: Item, text: string, prefix: string, x: number, y: number, origin: DOMRect, put: (k: string, cls: string, style: string, text?: string, title?: string, onClick?: () => void) => void, seenCards: Set<string>, seenPaths: Set<string>) {
    if (this.previewMode) return;
    const vw = window.innerWidth;
    const short = text.length <= SHORT_NOTE && !text.includes('\n');
    if (short) {
      put(`${key}:bubble`, `bubble ${it.intent}`, `left:${Math.min(x, vw - 120)}px;top:${y}px`, prefix + text, `#${it.n}: click to edit`, () => this.onBadge(it.id));
      return;
    }
    const st = this.noteState(it.id);
    if (!st.open) {
      const first = text.split('\n')[0];
      put(`${key}:chip`, `bubble chip ${it.intent}`, `left:${Math.min(x, vw - 220)}px;top:${y}px`,
        `${prefix}${clip(first, 28)}  ⤢`, `${clip(text, 400)}\n\nClick to open`, () => { st.open = true; this.schedule(); });
      return;
    }
    const c = this.card(key, it);
    seenCards.add(key);
    const lbl = `#${it.n} ${it.intent === 'replace' ? 'Replace with' : 'Insert'}`;
    if (c.label.textContent !== lbl) c.label.textContent = lbl;
    if (c.text !== text) { c.body.textContent = text; c.text = text; }
    c.el.className = `note-card ${it.intent}`;
    const size = st.w ? `width:${st.w}px;height:${st.h}px;max-height:none;` : '';
    // Follows its origin vertically (so it scrolls with it) but never leaves the viewport sideways.
    const w = st.w ?? (c.el.offsetWidth || 300);
    const left = Math.max(4, Math.min(Math.min(x, vw - 320) + st.dx, vw - w - 4));
    c.el.setAttribute('style', `left:${left}px;top:${y + st.dy}px;${size}`);
    if (st.dx || st.dy) {
      const r = c.el.getBoundingClientRect();
      const [x1, y1] = exitPoint(r, origin.left + origin.width / 2, origin.top + origin.height / 2);
      const [x2, y2] = exitPoint(origin, x1, y1);
      this.path(`${key}:leader`, `M${x1},${y1} L${x2},${y2}`, 'leader');
      seenPaths.add(`${key}:leader`);
    }
  }

  private paintOverlay() {
    const seen = new Set<string>();
    const seenPaths = new Set<string>();
    const seenCards = new Set<string>();
    const put = (key: string, cls: string, style: string, text?: string, title?: string, onClick?: () => void) => {
      seen.add(key);
      this.node(key, cls, style, text, title, onClick);
    };
    const used: Array<[number, number]> = [];
    const place = (x: number, y: number): [number, number] => {
      while (used.some(([ux, uy]) => Math.abs(ux - x) < 18 && Math.abs(uy - y) < 14)) x += 20;
      used.push([x, y]);
      return [x, y];
    };
    const flavour = (it: Item) => (it.intent === 'relate' ? 'relate' : it.intent === 'insert' ? 'insert' : it.intent === 'comment' ? 'comment' : 'edit');

    /** Draw one anchor; returns its rect (for arrows), or null when it can't be drawn. */
    const drawAnchor = (key: string, it: Item, a: Anchor, withBadge: boolean, flashing: boolean): DOMRect | null => {
      const tip = `#${it.n} ${it.intent}${it.relation ? ' ' + it.relation : ''}${it.comment ? ': ' + it.comment : it.newText ? ': ' + it.newText : ''}`;
      const badgeCls = `badge ${flavour(it)}`;
      const fl = flashing ? ' flash' : '';
      if (a.els || a.el) {
        const els = (a.els ?? [a.el!]).filter((e) => e.isConnected);
        els.forEach((e, k) => {
          const r = e.getBoundingClientRect();
          if (r.width === 0 && r.height === 0) return;
          put(`${key}:pin${k}`, `pin-box ${flavour(it)}${fl}`, box(r));
          if (withBadge) {
            const [bx, by] = place(r.left, r.top);
            put(`${key}:badge${k}`, badgeCls, `left:${bx}px;top:${by}px`, String(it.n), tip, () => this.onBadge(it.id));
          }
        });
        return anchorRect(a);
      }
      if (a.gap) {
        const line = gapLine(a.gap);
        if (!line) return null;
        put(`${key}:gap`, `gap-line ${flavour(it)}${fl}`, box(line));
        if (withBadge) {
          const [bx, by] = place(line.left, line.top + line.height / 2);
          put(`${key}:badge`, badgeCls, `left:${bx}px;top:${by}px`, String(it.n), tip, () => this.onBadge(it.id));
          if (it.intent === 'insert' && it.comment) {
            this.drawNote(key, it, it.comment, '+ ', line.left + 14, line.top + line.height / 2 - 11, line, put, seenCards, seenPaths);
          }
        }
        return line;
      }
      if (!a.range) return null;
      const rects = rangeRects(a.range);
      if (!rects.length) return null;
      const first = rects[0], last = rects[rects.length - 1];
      if (!this.hl) rects.forEach((r, k) => put(`${key}:line${k}`, `pin-box${fl}`, box(r)));
      // (In a preview the inserted text / join marker is in the page itself: no tick needed.)
      if (a.range.collapsed && !(this.previewMode && (it.intent === 'insert' || it.paragraph))) {
        put(`${key}:caret`, `caret ${flavour(it)}${fl}`, `left:${first.left - 1}px;top:${first.top}px;height:${first.height}px`);
      }
      if (withBadge) {
        const [bx, by] = place(first.left, first.top);
        put(`${key}:badge`, badgeCls, `left:${bx}px;top:${by}px`, String(it.n), tip, () => this.onBadge(it.id));
        const u = union(rects)!;
        if (it.intent === 'insert') {
          this.drawNote(key, it, it.newText ?? '', '+ ', first.left + 4, first.bottom + 2, u, put, seenCards, seenPaths);
        } else if (it.intent === 'replace') {
          this.drawNote(key, it, it.newText ?? '', '→ ', last.right + 4, last.top - 2, u, put, seenCards, seenPaths);
        }
      }
      return union(rects);
    };

    for (const it of this.items) {
      const a = this.anchors.get(it.id);
      if (!a) continue;
      const flashing = this.flashId === it.id;
      const quiet = (this.quietEdits || this.previewMode === 'clean') && !it.comment && it.target.kind === 'text' && (it.intent === 'insert' || it.intent === 'delete' || it.intent === 'replace' || !!it.format);
      const src = drawAnchor(it.id, it, a, !quiet, flashing);
      if (it.intent === 'relate') {
        const ra = this.refs.get(it.id);
        const dst = ra ? drawAnchor(`${it.id}:ref`, it, ra, false, flashing) : null;
        if (src && dst) {
          this.path(it.id, arrowPath(src, dst));
          seenPaths.add(it.id);
        }
      }
    }
    if (this.draft) {
      const d = this.draft;
      const drawDraft = (key: string, a: Anchor): DOMRect | null => {
        if (a.els || a.el) {
          const els = (a.els ?? [a.el!]).filter((e) => e.isConnected);
          els.forEach((e, k) => put(`${key}:pin${k}`, `pin-box draft ${d.tone}`, box(e.getBoundingClientRect())));
          return anchorRect(a);
        }
        if (a.gap) {
          const line = gapLine(a.gap);
          if (line) put(`${key}:gap`, `gap-line draft ${d.tone}`, box(line));
          return line;
        }
        if (a.range) {
          const rects = rangeRects(a.range);
          if (!rects.length) return null;
          if (a.range.collapsed) put(`${key}:caret`, `caret draft ${d.tone}`, `left:${rects[0].left - 1}px;top:${rects[0].top}px;height:${rects[0].height}px`);
          return union(rects);
        }
        return null;
      };
      const from = d.src ? drawDraft('draft:src', d.src) : null;
      const to = d.dst ? drawDraft('draft:dst', d.dst) : d.to ? new DOMRect(d.to[0], d.to[1], 0, 0) : null;
      if (from && to && d.tone === 'relate') {
        this.path('rubber', arrowPath(from, to), 'arrow rubber');
        seenPaths.add('rubber');
      }
    }
    for (const [key, el] of this.nodes) if (!seen.has(key)) { el.remove(); this.nodes.delete(key); }
    for (const [key, c] of this.cards) if (!seenCards.has(key)) { c.el.remove(); this.cards.delete(key); }
    for (const [key, p] of this.paths) if (!seenPaths.has(key)) { p.remove(); this.paths.delete(key); }
  }

  destroy() {
    cancelAnimationFrame(this.raf);
    clearTimeout(this.flashTimer);
    if (this.hl) for (const n of HL_NAMES) CSS.highlights.delete(n);
    setPageStyle('highlights', null);
    this.layer.replaceChildren();
    this.nodes.clear();
    this.paths.clear();
    this.cards.clear();
  }
}

function clip(s: string, n: number) { return s.length > n ? s.slice(0, n - 1) + '…' : s; }

export function box(r: DOMRect | { left: number; top: number; width: number; height: number }): string {
  return `left:${r.left}px;top:${r.top}px;width:${r.width}px;height:${r.height}px`;
}
