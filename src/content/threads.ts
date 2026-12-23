// Review threads on the page (docs/review-threads.md §6.2): find the page's thread endpoint,
// highlight each open thread's passage with a numbered comment badge, and open a thread card to read,
// reply, resolve or reopen. Writes go to the site's own endpoint (same origin, loopback); when
// it can't take them, they are kept with the review as pending actions for the export (§6.3).

import { findQuote } from '../core/text-quote';
import {
  endpointFor, parseThreadResponse, parseThreadsDoc, sortThreads, summarize, threadNumber, waitingOn,
  type PendingThreadAction, type Thread, type ThreadsDoc, type ThreadsSummary,
} from '../core/threads';
import type { TextQuote } from '../core/types';
import { offsetsToRange } from '../core/text-index';
import { textIndex } from './anchors';
import { h } from './dom';
import { icon } from './icons';
import { rangeRects } from './renderer';

const POLL_MS = 5000;

export interface ThreadsHost {
  root: ShadowRoot;
  /** The threads list or a thread changed: re-render the drawer. */
  changed(): void;
  /** Pending thread actions kept with the review (§6.3). */
  pending(): PendingThreadAction[];
  addPending(a: PendingThreadAction): void;
  /** A write is about to change the site's source: the page may reload, so save and arrange to come back. */
  beforeReload(thread?: string): void;
  /** The write did not reload the page after all. */
  noReload(): void;
  toast(msg: string, actions?: Array<[string, () => void]>, ms?: number): void;
  drawerOpen(): boolean;
  /** Where the free page area ends on the right (the review list, when open, covers the rest). */
  rightEdge(): number;
  /** The card's unsent text changed (sent, cleared, closed): see Controller.updateBusy. */
  busyChanged(): void;
}

/** One row of the drawer's Threads section. */
export interface ThreadRow {
  id: string;
  n: string;
  quote?: string;
  status: Thread['status'];
  waiting: ReturnType<typeof waitingOn>;
  last?: string;
  count: number;
  found: boolean;
  pending: number;
}

type Op = 'add' | 'reply' | 'resolve' | 'reopen';


function when(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.replace('T', ' ');
  const sameDay = d.toDateString() === new Date().toDateString();
  return sameDay ? d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : d.toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

/** The passage between a thread's milestones (§3.2), if the page has them in order. */
function milestoneRange(id: string): Range | null {
  const s = document.querySelector(`[data-review-thread-start="${CSS.escape(id)}"]`);
  const e = document.querySelector(`[data-review-thread-end="${CSS.escape(id)}"]`);
  if (!s || !e || !(s.compareDocumentPosition(e) & Node.DOCUMENT_POSITION_FOLLOWING)) return null;
  const r = document.createRange();
  r.setStartAfter(s);
  r.setEndBefore(e);
  return r.collapsed ? null : r;
}

export class ThreadsView {
  endpoint: URL | null = null;
  doc: ThreadsDoc | null = null;
  error = '';
  private etag = '';
  private ranges = new Map<string, Range>();
  private layer: HTMLElement;
  private badges = new Map<string, HTMLElement>();
  private card: HTMLElement | null = null;
  private cardSig = '';
  private openId: string | null = null;
  private raf = 0;
  private poll = 0;
  private busy = false;
  private announced = false;
  private readonly hl = typeof CSS !== 'undefined' && 'highlights' in CSS && typeof Highlight !== 'undefined';

  constructor(private host: ThreadsHost) {
    this.layer = h('div', { class: 'layer threads-layer rl' });
    host.root.append(this.layer);
    document.addEventListener('visibilitychange', this.onVisible);
    document.addEventListener('review-threads:query', this.onQuery);
  }

  /** A site's thread UI that starts after us asks whether someone shows the threads (§6.2). */
  private onQuery = () => { if (this.announced) this.announce(); };

  private announce() {
    document.dispatchEvent(new CustomEvent('review-threads:host', { detail: 'redline' }));
  }

  /** Whether this page takes part in threads at all (it names an endpoint Redline may use). */
  get active() { return !!this.endpoint; }
  get writable() { return !!this.doc?.writable; }
  get isOpen() { return !!this.card; }
  get openThread() { return this.openId; }

  /** Typed reply text we'd lose by closing the card. */
  isDirty(): boolean { return !!this.card?.querySelector('textarea')?.value.trim(); }

  async start(): Promise<void> {
    const link = document.querySelector<HTMLLinkElement>('link[rel~="review-threads" i]');
    this.endpoint = endpointFor(location.href, link?.getAttribute('href'));
    if (!this.endpoint) return;
    // Say so at once, so a site's own thread UI steps aside before the document has loaded
    // rather than showing next to ours meanwhile (load() gives it back if the threads can't load).
    this.announced = true;
    this.announce();
    await this.load();
    this.poll = window.setInterval(() => {
      if (!document.hidden && (this.card || this.host.drawerOpen())) void this.load();
    }, POLL_MS);
  }

  private onVisible = () => { if (!document.hidden && this.endpoint) void this.load(); };

  /** GET the document (§4.2); a 304 keeps what we have. */
  async load(): Promise<void> {
    if (!this.endpoint) return;
    try {
      const res = await fetch(this.endpoint, {
        cache: 'no-store', credentials: 'same-origin',
        headers: this.etag ? { 'If-None-Match': this.etag, Accept: 'application/json' } : { Accept: 'application/json' },
      });
      if (res.status === 304) return;
      if (!res.ok) throw new Error(`the site answered ${res.status}`);
      const parsed = parseThreadsDoc(await res.json());
      if (!parsed.ok) throw new Error(parsed.error);
      this.etag = res.headers.get('ETag') ?? '';
      this.doc = parsed.doc;
      this.error = '';
      if (!this.announced) {
        this.announced = true;
        // A site's own thread UI may step aside while Redline shows the threads (§6.2).
        this.announce();
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (this.error !== msg) this.error = `Threads unavailable: ${msg}`;
      if (!this.doc) {
        if (this.announced) { this.announced = false; document.dispatchEvent(new CustomEvent('review-threads:release', { detail: 'redline' })); }
        this.host.changed();
        return;
      }
    }
    this.relocate();
    if (this.card && this.openId) this.renderCard(this.openId, true);
    this.host.changed();
  }

  /** Find each thread's passage on the page again: milestones first, then the quote (§3.2). */
  relocate() {
    this.ranges.clear();
    if (!this.doc) return this.paint();
    const ix = textIndex();
    for (const t of this.doc.threads) {
      let r = milestoneRange(t.id);
      if (!r && t.quote) {
        const q: TextQuote = { exact: t.quote.replace(/\s+/g, ' ').trim(), prefix: t.prefix ?? '', suffix: t.suffix ?? '' };
        const m = findQuote(ix.text, q);
        r = m ? offsetsToRange(ix, m.start, m.end) : null;
      }
      if (r) this.ranges.set(t.id, r);
    }
    this.paint();
  }

  private thread(id: string) { return this.doc?.threads.find((t) => t.id === id); }

  rows(): ThreadRow[] {
    if (!this.doc) return [];
    const pend = this.host.pending().filter((a) => a.doc === this.doc!.doc);
    const rows: ThreadRow[] = sortThreads(this.doc.threads).map((t) => {
      const last = t.messages[t.messages.length - 1];
      return {
        id: t.id, n: threadNumber(t.id), quote: t.quote, status: t.status, waiting: waitingOn(t),
        last: last ? `${this.who(last)}: ${last.text || (last.action === 'resolve' ? 'resolved' : last.action === 'reopen' ? 'reopened' : '')}` : undefined,
        count: t.messages.length, found: !t.quote || this.ranges.has(t.id), pending: pend.filter((a) => a.id === t.id).length,
      };
    });
    // New threads waiting for the export (no id yet).
    for (const a of pend.filter((x) => x.op === 'add')) {
      rows.push({ id: '', n: '+', quote: a.quote, status: 'open', waiting: 'agent', last: `you: ${a.text ?? ''}`, count: 1, found: true, pending: 1 });
    }
    return rows;
  }

  summary(): ThreadsSummary | null {
    return this.doc ? summarize(this.doc, location.origin + location.pathname + location.search) : null;
  }

  private who(m: { author: string; kind: string }): string {
    return m.kind === 'human' && (!this.doc?.owner || m.author === this.doc.owner) ? 'you' : m.author;
  }

  // ------------------------------------------------------------------ painting

  schedule() {
    if (this.raf) return;
    this.raf = requestAnimationFrame(() => { this.raf = 0; this.paintBadges(); this.positionCard(); });
  }

  private paint() {
    if (this.hl) {
      const open = this.doc?.threads.filter((t) => t.status === 'open' && t.id !== this.openId) ?? [];
      const ranges = open.map((t) => this.ranges.get(t.id)).filter((r): r is Range => !!r);
      if (ranges.length) CSS.highlights.set('rl-thread', new Highlight(...ranges)); else CSS.highlights.delete('rl-thread');
      const active = this.openId ? this.ranges.get(this.openId) : undefined;
      if (active) CSS.highlights.set('rl-thread-active', new Highlight(active)); else CSS.highlights.delete('rl-thread-active');
    }
    this.schedule();
  }

  /**
   * One badge per open thread: a comment pill with its number. It goes in the margin to the right
   * of the passage's paragraph, level with the passage's last line, so it never covers page text
   * (badges on the same line queue up side by side). Without room in the margin it sits just
   * above the end of the passage.
   */
  private paintBadges() {
    const seen = new Set<string>();
    const placed: Array<{ l: number; r: number; t: number }> = [];
    for (const t of this.doc?.threads ?? []) {
      if (t.status !== 'open' && t.id !== this.openId) continue;
      const r = this.ranges.get(t.id);
      const rects = r ? rangeRects(r) : [];
      if (!rects.length) continue;
      const last = rects[rects.length - 1];
      seen.add(t.id);
      let b = this.badges.get(t.id);
      if (!b) {
        const id = t.id;
        b = h('div', { class: 'tbadge', role: 'button', tabindex: '0' }, icon('comment', 12), h('span', { class: 'tnum' }));
        b.addEventListener('mousedown', (e) => { e.preventDefault(); e.stopPropagation(); });
        b.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); this.open(id); });
        b.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); this.open(id); } });
        this.badges.set(t.id, b);
        this.layer.append(b);
      }
      const w = waitingOn(t);
      const cls = `tbadge${t.status !== 'open' ? ' resolved' : w === 'human' ? ' yours' : ''}${t.id === this.openId ? ' on' : ''}`;
      if (b.className !== cls) b.className = cls;
      const n = threadNumber(t.id);
      const num = b.querySelector('.tnum')!;
      if (num.textContent !== n) num.textContent = n;
      const label = `Thread ${n}${t.status !== 'open' ? ' (resolved)' : w === 'human' ? ': waiting on you' : ': waiting on the agent'}`;
      if (b.title !== label) { b.title = label; b.setAttribute('aria-label', label); }
      // Measure, then place: the paragraph's right edge, or above the passage's end.
      const bw = b.offsetWidth || 40, bh = b.offsetHeight || 20;
      const end = r!.endContainer.nodeType === 1 ? r!.endContainer as Element : r!.endContainer.parentElement;
      const block = end?.closest('p, li, blockquote, h1, h2, h3, h4, h5, h6, pre, td, th, dd, dt, figcaption, summary') ?? end;
      const right = Math.max(block?.getBoundingClientRect().right ?? last.right, last.right);
      let left = right + 10, top = last.top + last.height / 2 - bh / 2;
      const edge = Math.min(innerWidth, this.host.rightEdge()) - 8;
      if (left + bw > edge) { left = Math.max(8, Math.min(last.right - bw / 2, edge - bw)); top = last.top - bh - 3; }
      for (const p of placed) if (Math.abs(p.t - top) < bh && left < p.r + 4 && p.l < left + bw) left = p.r + 4;
      placed.push({ l: left, r: left + bw, t: top });
      b.style.left = `${left}px`;
      b.style.top = `${top}px`;
    }
    for (const [id, b] of this.badges) if (!seen.has(id)) { b.remove(); this.badges.delete(id); }
  }

  // ------------------------------------------------------------------ the thread card

  /** Open a thread's card, scrolling its passage into view. */
  open(id: string) {
    const t = this.thread(id);
    if (!t) return;
    this.openId = id;
    const r = this.ranges.get(id);
    const el = r ? (r.startContainer.nodeType === 1 ? r.startContainer as Element : r.startContainer.parentElement) : null;
    const rect = r ? rangeRects(r)[0] : null;
    if (el && rect && (rect.top < 60 || rect.bottom > innerHeight - 60)) el.scrollIntoView({ block: 'center', behavior: 'smooth' });
    this.renderCard(id, false);
    this.paint();
  }

  close() {
    this.card?.remove();
    this.card = null;
    this.openId = null;
    this.paint();
    this.host.busyChanged();
  }

  private renderCard(id: string, keepDraft: boolean) {
    const t = this.thread(id);
    if (!t) { this.close(); return; }
    const sig = JSON.stringify([t, this.doc?.writable, this.ranges.has(id), this.host.pending().filter((a) => a.id === id)]);
    if (keepDraft && this.card && sig === this.cardSig) return; // nothing new: don't disturb typing
    this.cardSig = sig;
    const old = this.card?.querySelector('textarea');
    const draft = keepDraft && old ? old.value : '';
    const hadFocus = keepDraft && old && this.host.root.activeElement === old;
    this.card?.remove();
    const doc = this.doc!;
    const pend = this.host.pending().filter((a) => a.doc === doc.doc && a.id === id);
    const w = waitingOn(t);
    const status = h('div', { class: 'tstatus', role: 'status' });
    const ta = h('textarea', { placeholder: t.status === 'open' ? 'Reply…' : 'Note (optional)…', value: draft, rows: 3 });
    ta.setAttribute('aria-label', 'Reply');
    const act = (label: string, cls: string, op: Op, title = '') => {
      const b = h('button', { class: `btn ${cls}`, text: label, title, 'data-op': op });
      b.addEventListener('click', () => void this.act(op, id, ta, status));
      return b;
    };
    const resolveBtn = act('Resolve', 'ghost', 'resolve', 'Close the thread; the conversation is kept');
    const syncResolve = () => { resolveBtn.textContent = ta.value.trim() ? 'Reply and resolve' : 'Resolve'; };
    ta.addEventListener('input', syncResolve);
    ta.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); void this.act(t.status === 'open' ? 'reply' : 'reopen', id, ta, status); }
    });
    const msgs = h('div', { class: 'tmsgs' }, ...t.messages.map((m) => h('div', { class: `tmsg ${m.kind}` },
      h('div', { class: 'tmeta' }, h('b', { text: this.who(m) }), m.kind === 'agent' ? h('span', { class: 'pill', text: 'agent' }) : null, h('time', { text: when(m.at), title: m.at })),
      m.text ? h('div', { class: 'ttext', text: m.text }) : null,
      m.action ? h('div', { class: 'taction', text: m.action === 'resolve' ? 'Resolved the thread' : 'Reopened the thread' }) : null,
    )),
    ...pend.map((a) => h('div', { class: 'tmsg human pending' },
      h('div', { class: 'tmeta' }, h('b', { text: 'you' }), h('span', { class: 'pill', text: a.exportedAt ? 'sent to the agent' : 'not recorded yet' })),
      a.text ? h('div', { class: 'ttext', text: a.text }) : null,
      a.op !== 'reply' ? h('div', { class: 'taction', text: a.op === 'resolve' ? 'Resolve' : 'Reopen' }) : null,
    )));
    const flags = [
      !this.ranges.has(id) && t.quote ? 'Not found on this page: the passage may have been edited.' : '',
      !doc.writable ? 'The site keeps these threads read-only here: what you write goes out with your next Copy or Send.' : '',
    ].filter(Boolean);
    this.card = h('div', { class: 'popover threadp rl', role: 'dialog', 'aria-label': `Thread ${threadNumber(id)}` },
      h('div', { class: 'ptitle' },
        h('span', { class: 'ptitle-text', text: `Thread ${threadNumber(id)}` }),
        h('span', { class: 'muted', text: t.status !== 'open' ? 'resolved' : w === 'human' ? 'waiting on you' : 'waiting on the agent' }),
        h('button', { class: 'tclose', title: 'Close (Esc)', 'aria-label': 'Close', onclick: () => this.close() }, icon('close', 14)),
      ),
      t.quote ? h('div', { class: 'quote', text: t.quote }) : h('div', { class: 'quote', text: 'About the page as a whole' }),
      msgs,
      ...flags.map((f) => h('div', { class: 'tflag', text: f })),
      ta,
      h('div', { class: 'row' },
        h('span', { class: 'tags' }),
        t.status === 'open' ? resolveBtn : null,
        t.status === 'open' ? act('Reply', 'primary save', 'reply', 'Ctrl+Enter') : act('Reopen', 'primary save', 'reopen', 'Ctrl+Enter'),
      ),
      status,
    );
    this.host.root.append(this.card);
    syncResolve();
    msgs.scrollTop = msgs.scrollHeight;
    this.positionCard();
    if (!keepDraft || hadFocus) ta.focus({ preventScroll: true });
  }

  private positionCard() {
    if (!this.card || !this.openId) return;
    const r = this.ranges.get(this.openId);
    const rects = r ? rangeRects(r) : [];
    const vw = innerWidth, vh = innerHeight;
    const w = this.card.offsetWidth || 340, ht = this.card.offsetHeight || 260;
    let left = vw - w - 24, top = 24;
    if (rects.length) {
      const last = rects[rects.length - 1], first = rects[0];
      left = Math.min(Math.max(8, first.left), vw - w - 8);
      const below = last.bottom + 10, above = first.top - ht - 10;
      top = below + ht <= vh - 8 ? below : above >= 8 ? above : Math.max(8, Math.min(vh - ht - 8, below));
    }
    this.card.style.left = `${left}px`;
    this.card.style.top = `${top}px`;
  }

  // ------------------------------------------------------------------ writing

  private async act(op: Op, id: string, ta: HTMLTextAreaElement, status: HTMLElement) {
    if (this.busy) return;
    const text = ta.value.trim();
    if (op === 'reply' && !text) { status.textContent = 'Write a reply first.'; ta.focus(); return; }
    const err = await this.write(op, { id, text: text || undefined });
    if (err) { status.textContent = err; return; }
    ta.value = '';
    this.host.busyChanged();
    if (this.openId === id) this.renderCard(id, false);
  }

  /** Start a thread on a passage (§4.3 add). Resolves to an error message, or null. */
  async add(quote: TextQuote, text: string, tags?: string[]): Promise<string | null> {
    return this.write('add', { quote: quote.exact, prefix: quote.prefix, suffix: quote.suffix, text, tags });
  }

  private async write(op: Op, body: { id?: string; text?: string; quote?: string; prefix?: string; suffix?: string; tags?: string[] }): Promise<string | null> {
    if (!this.doc || !this.endpoint) return 'This page has no review threads.';
    if (!this.doc.writable) {
      this.host.addPending({ op, doc: this.doc.doc, ...body, at: new Date().toISOString() });
      this.host.toast('Kept with your review: it goes to the agent with your next Copy or Send');
      this.host.changed();
      return null;
    }
    // add, resolve and reopen change the source, so the site may rebuild and reload the page.
    const reloads = op !== 'reply';
    if (reloads) this.host.beforeReload(body.id);
    this.busy = true;
    try {
      const res = await fetch(this.endpoint, {
        method: 'POST', cache: 'no-store', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ op, ...body }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        if (reloads) this.host.noReload();
        return (json as { error?: string }).error || `The site refused it (${res.status}).`;
      }
      const t = parseThreadResponse(json);
      if (t) {
        const i = this.doc.threads.findIndex((x) => x.id === t.id);
        if (i === -1) this.doc.threads.push(t); else this.doc.threads[i] = t;
        if (reloads) this.host.beforeReload(t.id); // (a new thread has its id now)
      }
      if (reloads && !(json as { rebuild?: boolean }).rebuild) this.host.noReload();
      this.etag = '';
      this.relocate();
      this.host.changed();
      if (op === 'add' && t) {
        this.host.toast(`Thread ${threadNumber(t.id)} started`);
        this.open(t.id); // at once, not only after the site's reload (if it reloads, it opens again)
      }
      return null;
    } catch (e) {
      if (reloads) this.host.noReload();
      return `Could not reach the site: ${e instanceof Error ? e.message : String(e)}`;
    } finally {
      this.busy = false;
    }
  }

  destroy() {
    clearInterval(this.poll);
    cancelAnimationFrame(this.raf);
    document.removeEventListener('visibilitychange', this.onVisible);
    document.removeEventListener('review-threads:query', this.onQuery);
    if (this.hl) { CSS.highlights.delete('rl-thread'); CSS.highlights.delete('rl-thread-active'); }
    this.card?.remove();
    this.layer.remove();
    if (this.announced) document.dispatchEvent(new CustomEvent('review-threads:release', { detail: 'redline' }));
  }
}
