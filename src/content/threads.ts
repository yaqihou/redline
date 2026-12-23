// Review threads on the page (docs/review-threads.md §6.2): find the page's thread endpoint,
// highlight each open thread's passage with a numbered comment badge, and open a thread card to read,
// reply, resolve or reopen. What the person does is a draft, kept with the review, until they save,
// copy or send; then it is written to the site's own endpoint (same origin, loopback). What the
// site can't take goes out with the export as text (§6.3).

import { findQuote } from '../core/text-quote';
import {
  alreadyRecorded, endpointFor, isDraft, parseThreadResponse, parseThreadsDoc, sortThreads, summarize, threadNumber, waitingOn,
  type PendingThreadAction, type Thread, type ThreadsDoc, type ThreadsSummary,
} from '../core/threads';
import type { TextQuote } from '../core/types';
import { offsetsToRange } from '../core/text-index';
import { textIndex } from './anchors';
import { h, isSubmitKey, withKey } from './dom';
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
  setPending(a: PendingThreadAction, change: Partial<PendingThreadAction>): void;
  removePending(a: PendingThreadAction): void;
  /** Open a drafted new thread to change or delete it. */
  editDraft(a: PendingThreadAction): void;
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
  /** Actions on it that the site hasn't recorded. */
  pending: number;
  /** ...of which drafts, not handed over yet. */
  drafts: number;
  /** A drafted new thread's key (it has no id yet). */
  key?: string;
  error?: string;
}

export interface FlushResult {
  written: number;
  failed: PendingThreadAction[];
  /** A write changed this page's source: the site will reload it. */
  rebuild: boolean;
  /** Threads written to other pages of this site: the export points at them too. */
  others: ThreadsSummary[];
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
  /** Passages by thread id, and by key for drafted new threads. */
  private ranges = new Map<string, Range>();
  private layer: HTMLElement;
  private badges = new Map<string, HTMLElement>();
  private card: HTMLElement | null = null;
  private cardSig = '';
  private openId: string | null = null;
  private raf = 0;
  private poll = 0;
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
    for (const a of this.newDrafts()) {
      const m = findQuote(ix.text, { exact: (a.quote ?? '').replace(/\s+/g, ' ').trim(), prefix: a.prefix ?? '', suffix: a.suffix ?? '' });
      const r = m && offsetsToRange(ix, m.start, m.end);
      if (r) this.ranges.set(a.key!, r);
    }
    this.paint();
  }

  /** New threads of this page that are still drafts. */
  private newDrafts() {
    return this.host.pending().filter((a) => a.op === 'add' && a.key && isDraft(a) && a.doc === this.doc?.doc);
  }

  /** Where a drafted new thread's passage is on the page, if it is still there. */
  draftRange(key: string): Range | null { return this.ranges.get(key) ?? null; }

  private thread(id: string) { return this.doc?.threads.find((t) => t.id === id); }

  rows(): ThreadRow[] {
    if (!this.doc) return [];
    const pend = this.host.pending().filter((a) => a.doc === this.doc!.doc);
    const rows: ThreadRow[] = sortThreads(this.doc.threads).map((t) => {
      const last = t.messages[t.messages.length - 1];
      const mine = pend.filter((a) => a.id === t.id);
      const draft = mine.filter(isDraft).pop();
      return {
        id: t.id, n: threadNumber(t.id), quote: t.quote, status: t.status,
        waiting: mine.length && t.status === 'open' ? 'agent' : waitingOn(t), // answered, if only in a draft
        last: draft ? `you: ${draft.text || (draft.op === 'resolve' ? 'resolve' : 'reopen')}` : last ? `${this.who(last)}: ${last.text || (last.action === 'resolve' ? 'resolved' : last.action === 'reopen' ? 'reopened' : '')}` : undefined,
        count: t.messages.length, found: !t.quote || this.ranges.has(t.id), pending: mine.length, drafts: mine.filter(isDraft).length,
        error: mine.find((a) => a.error)?.error,
      };
    });
    // New threads the site hasn't recorded (no id yet).
    for (const a of pend.filter((x) => x.op === 'add')) {
      rows.push({ id: '', n: '+', quote: a.quote, status: 'open', waiting: 'agent', last: `you: ${a.text ?? ''}`, count: 1, found: !isDraft(a) || !a.key || this.ranges.has(a.key), pending: 1, drafts: isDraft(a) ? 1 : 0, key: isDraft(a) ? a.key : undefined, error: a.error });
    }
    return rows;
  }

  summary(): ThreadsSummary | null {
    return this.doc ? summarize(this.doc, this.pageUrl()) : null;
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
      const ranges = [...open.map((t) => t.id), ...this.newDrafts().map((a) => a.key!)].map((k) => this.ranges.get(k)).filter((r): r is Range => !!r);
      if (ranges.length) CSS.highlights.set('rl-thread', new Highlight(...ranges)); else CSS.highlights.delete('rl-thread');
      const active = this.openId ? this.ranges.get(this.openId) : undefined;
      if (active) CSS.highlights.set('rl-thread-active', new Highlight(active)); else CSS.highlights.delete('rl-thread-active');
    }
    this.schedule();
  }

  /**
   * One badge per open thread or drafted one: a comment pill with its number. It goes in the margin to the right
   * of the passage's paragraph, level with the passage's last line, so it never covers page text
   * (badges on the same line queue up side by side). Without room in the margin it sits just
   * above the end of the passage.
   */
  private paintBadges() {
    const seen = new Set<string>();
    const placed: Array<{ l: number; r: number; t: number }> = [];
    const pend = this.host.pending().filter((a) => a.doc === this.doc?.doc);
    const marks: Array<{ key: string; n: string; cls: string; label: string; open: () => void }> = [];
    for (const t of this.doc?.threads ?? []) {
      if (t.status !== 'open' && t.id !== this.openId) continue;
      const n = threadNumber(t.id), w = waitingOn(t);
      const drafted = pend.some((a) => a.id === t.id && isDraft(a));
      marks.push({
        key: t.id, n, open: () => this.open(t.id),
        cls: `${t.status !== 'open' ? ' resolved' : drafted ? ' draft' : w === 'human' ? ' yours' : ''}${t.id === this.openId ? ' on' : ''}`,
        label: `Thread ${n}${t.status !== 'open' ? ' (resolved)' : drafted ? ': your answer is a draft' : w === 'human' ? ': waiting on you' : ': waiting on the agent'}`,
      });
    }
    for (const a of this.newDrafts()) marks.push({ key: a.key!, n: '+', cls: ' draft', label: 'New thread: a draft', open: () => this.host.editDraft(a) });
    for (const m of marks) {
      const r = this.ranges.get(m.key);
      const rects = r ? rangeRects(r) : [];
      if (!rects.length) continue;
      const last = rects[rects.length - 1];
      seen.add(m.key);
      let b = this.badges.get(m.key);
      if (!b) {
        const open = m.open;
        b = h('div', { class: 'tbadge', role: 'button', tabindex: '0' }, icon('comment', 12), h('span', { class: 'tnum' }));
        b.addEventListener('mousedown', (e) => { e.preventDefault(); e.stopPropagation(); });
        b.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); open(); });
        b.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); open(); } });
        this.badges.set(m.key, b);
        this.layer.append(b);
      }
      const cls = `tbadge${m.cls}`;
      if (b.className !== cls) b.className = cls;
      const num = b.querySelector('.tnum')!;
      if (num.textContent !== m.n) num.textContent = m.n;
      if (b.title !== m.label) { b.title = m.label; b.setAttribute('aria-label', m.label); }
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
      const b = h('button', { class: `btn ${cls}`, title, 'data-op': op }, ...(cls.includes('save') ? withKey(label) : [label]));
      b.addEventListener('click', () => this.act(op, id, ta, status));
      return b;
    };
    const resolveBtn = act('Resolve', 'ghost', 'resolve', 'Close the thread; the conversation is kept');
    const syncResolve = () => { resolveBtn.textContent = ta.value.trim() ? 'Reply and resolve' : 'Resolve'; };
    ta.addEventListener('input', syncResolve);
    // A drafted resolve / reopen decides the thread's state: nothing to add until it is saved or deleted.
    const closing = pend.find((a) => isDraft(a) && (a.op === 'resolve' || a.op === 'reopen'));
    const msgs = h('div', { class: 'tmsgs' }, ...t.messages.map((m) => h('div', { class: `tmsg ${m.kind}` },
      h('div', { class: 'tmeta' }, h('b', { text: this.who(m) }), m.kind === 'agent' ? h('span', { class: 'pill', text: 'agent' }) : null, h('time', { text: when(m.at), title: m.at })),
      m.text ? h('div', { class: 'ttext', text: m.text }) : null,
      m.action ? h('div', { class: 'taction', text: m.action === 'resolve' ? 'Resolved the thread' : 'Reopened the thread' }) : null,
    )),
    ...pend.map((a) => h('div', { class: 'tmsg human pending' },
      h('div', { class: 'tmeta' }, h('b', { text: 'you' }), h('span', { class: 'pill', text: a.exportedAt ? 'sent to the agent' : a.endpoint ? 'draft' : 'not recorded yet' }),
        isDraft(a) ? h('span', { class: 'tacts' },
          a.text && !closing ? h('button', { text: 'Edit', title: 'Put it back in the box below', onclick: () => this.reopenDraft(a, id) }) : null,
          h('button', { text: 'Delete', title: 'Delete this draft', onclick: () => { this.host.removePending(a); this.renderCard(id, true); this.paint(); this.host.changed(); } })) : null),
      a.text ? h('div', { class: 'ttext', text: a.text }) : null,
      a.op !== 'reply' ? h('div', { class: 'taction', text: a.op === 'resolve' ? 'Resolve' : 'Reopen' }) : null,
      a.error ? h('div', { class: 'tflag', text: `Not saved: ${a.error}` }) : null,
    )));
    const flags = [
      !this.ranges.has(id) && t.quote ? 'Not found on this page: the passage may have been edited.' : '',
      closing ? `The ${closing.op} is a draft: Save, Copy or Send writes it to the site. Delete it to change your mind.` : '',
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
      closing ? null : ta,
      closing ? null : h('div', { class: 'row' },
        h('span', { class: 'tags' }),
        t.status === 'open' ? resolveBtn : null,
        t.status === 'open' ? act('Reply', 'primary save', 'reply', 'Ctrl+Enter') : act('Reopen', 'primary save', 'reopen', 'Ctrl+Enter'),
      ),
      status,
    );
    // Anywhere in the card, not only in the text box.
    this.card.addEventListener('keydown', (e) => { if (isSubmitKey(e)) { e.preventDefault(); e.stopPropagation(); this.submit(); } });
    this.host.root.append(this.card);
    syncResolve();
    msgs.scrollTop = msgs.scrollHeight;
    this.positionCard();
    if (!keepDraft || hadFocus) ta.focus({ preventScroll: true });
  }

  /** Take a drafted reply back into the text box. */
  private reopenDraft(a: PendingThreadAction, id: string) {
    const typed = this.card?.querySelector('textarea')?.value.trim();
    this.host.removePending(a);
    this.renderCard(id, false);
    const ta = this.card?.querySelector('textarea');
    if (ta) {
      ta.value = [a.text, typed].filter(Boolean).join('\n');
      ta.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
      ta.focus({ preventScroll: true });
    }
    this.paint();
    this.host.changed();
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

  // ------------------------------------------------------------------ drafts

  /** The card's main button (Ctrl+Enter with the focus elsewhere). */
  submit() { this.card?.querySelector<HTMLButtonElement>('.save')?.click(); }

  private act(op: Op, id: string, ta: HTMLTextAreaElement, status: HTMLElement) {
    const text = ta.value.trim();
    if (op === 'reply' && !text) { status.textContent = 'Write a reply first.'; ta.focus(); return; }
    ta.value = '';
    this.host.busyChanged();
    this.draft(op, { id, text: text || undefined });
    if (this.openId === id) this.renderCard(id, false);
  }

  /** Start a thread on a passage: a draft until the person saves, copies or sends. */
  add(quote: TextQuote, text: string, tags?: string[]) {
    this.draft('add', { quote: quote.exact, prefix: quote.prefix, suffix: quote.suffix, text, tags });
  }

  /**
   * Keep an action with the review. Nothing is written to the site yet: a write changes its
   * source, which rebuilds and reloads the page, so all drafts go together (flush).
   */
  private draft(op: Op, body: Pick<PendingThreadAction, 'id' | 'text' | 'quote' | 'prefix' | 'suffix' | 'tags'>) {
    if (!this.doc || !this.endpoint) return;
    this.host.addPending({
      op, key: Math.random().toString(36).slice(2, 10), doc: this.doc.doc, ...body, at: new Date().toISOString(),
      page: this.pageUrl(), endpoint: this.doc.writable ? this.endpoint.href : undefined,
    });
    this.relocate();
    this.host.changed();
  }

  private pageUrl() { return location.origin + location.pathname + location.search; }

  /**
   * Write the drafts to the site, oldest first, those made on this site's other pages too. What
   * the site refuses stays a draft with its reason. The caller holds the site's live reload
   * (data-review-busy) meanwhile, so the page reloads once, afterwards.
   */
  flush(): Promise<FlushResult> {
    // (Copy pressed while Save is still writing: one pass, or both would post the same drafts.)
    return this.flushing ??= this.writeDrafts().finally(() => { this.flushing = null; });
  }

  private flushing: Promise<FlushResult> | null = null;

  private async writeDrafts(): Promise<FlushResult> {
    const out: FlushResult = { written: 0, failed: [], rebuild: false, others: [] };
    const drafts = this.host.pending().filter((a) => isDraft(a) && a.endpoint);
    if (!drafts.length) return out;
    const docs = new Map<string, ThreadsDoc | null>();
    for (const a of drafts) {
      const url = endpointFor(location.href, a.endpoint);
      if (!url) { this.host.setPending(a, { error: 'not a threads address on this site' }); out.failed.push(a); continue; }
      const here = url.href === this.endpoint?.href;
      try {
        // Read first: an earlier attempt may have been written just before the page went away.
        if (!docs.has(url.href)) docs.set(url.href, await this.read(url));
        const doc = docs.get(url.href);
        if (doc && alreadyRecorded(doc.threads, a)) { this.host.removePending(a); out.written++; out.rebuild ||= a.op !== 'reply'; continue; }
        const { op, id, text, quote, prefix, suffix, tags } = a;
        const res = await fetch(url, {
          method: 'POST', cache: 'no-store', credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({ op, id, text, quote, prefix, suffix, tags }),
        });
        const json = await res.json().catch(() => ({})) as { error?: string; rebuild?: boolean };
        if (!res.ok) {
          this.host.setPending(a, { error: json.error || `the site refused it (${res.status})` });
          out.failed.push(a);
          continue;
        }
        this.host.removePending(a);
        out.written++;
        if (here && json.rebuild) out.rebuild = true;
        const t = parseThreadResponse(json);
        if (t && doc) {
          const i = doc.threads.findIndex((x) => x.id === t.id);
          if (i === -1) doc.threads.push(t); else doc.threads[i] = t;
        }
        if (here && doc) this.doc = doc;
        if (!here && doc) {
          out.others = out.others.filter((x) => x.doc !== doc.doc);
          out.others.push(summarize(doc, a.page ?? url.href));
        }
      } catch (e) {
        this.host.setPending(a, { error: `could not reach the site: ${e instanceof Error ? e.message : String(e)}` });
        out.failed.push(a);
      }
    }
    this.etag = '';
    this.relocate();
    if (this.card && this.openId) this.renderCard(this.openId, true);
    this.host.changed();
    return out;
  }

  private async read(url: URL): Promise<ThreadsDoc | null> {
    const res = await fetch(url, { cache: 'no-store', credentials: 'same-origin', headers: { Accept: 'application/json' } });
    const parsed = res.ok ? parseThreadsDoc(await res.json().catch(() => null)) : null;
    return parsed?.ok ? parsed.doc : null;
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
