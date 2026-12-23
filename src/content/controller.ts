// Review-mode controller: shadow host, toolbar, tools (element / text / relate),
// items, persistence (one-slot buffer), export, shortcuts and viewport presets.
// Never mutates the page DOM apart from attaching our single shadow host to <html>.

import { humanTarget, quoted } from '../core/describe';
import { exportFilename, itemTitle, orderItems, toJSON, toMarkdown, toPlainText } from '../core/export';
import type { LiveGap } from '../core/gap';
import type { FormatKey, Intent, Item, Relation, Session, Tags, Target } from '../core/types';
import { isNew, isPoint, RELATION_LABEL } from '../core/types';
import {
  anchorTarget, currentEnv, currentPage, elementTarget, groupTarget, invalidateTextIndex, liveGapTarget, liveName, rangeFor,
  rangeOffsets, setOwnership, textIndex, textTarget, type Anchor,
} from './anchors';
import { h, isSubmitKey } from './dom';
import { Drawer } from './drawer';
import { gapAt, gapLabel, gapLine } from './gaps';
import { icon, type IconName } from './icons';
import { extensionAlive, sendToBackground, type BridgeJob, type BridgeResult, type DownloadResult, type ViewportResult } from './messages';
import { SendPanel, type SendRequest } from './send';
import { Suggester } from './suggest';
import { composePrompt } from '../core/send';
import { clearPageStyles, CROSSHAIR_CSS, setPageStyle } from './page-styles';
import { Popover, SNIPPETS, type Field, type Mode } from './popover';
import { Preview, type PreviewMode } from './preview';
import { anchorRect, box, Renderer, type Draft } from './renderer';
import { Editor, type InsSel, type SegChange } from './editor';
import { clearSlot, hasContent, loadPrefs, loadPrev, loadSlot, savePrefs, saveSlot, type Prefs } from './store';
import { UI_CSS } from './styles';
import { ThreadsView, type FlushResult } from './threads';
import { isDraft, type PendingThreadAction, type ThreadsSummary } from '../core/threads';

type Tool = 'edit' | 'element' | 'text' | 'relate' | null;
type ExportFormat = 'md' | 'txt' | 'json';
const FORMAT_LABEL: Record<ExportFormat, string> = { md: 'Markdown', txt: 'plain text', json: 'JSON' };
const MIME: Record<ExportFormat, string> = { md: 'text/markdown', txt: 'text/plain', json: 'application/json' };

const ORIGIN = location.origin === 'null' ? 'file://' : location.origin;

const HINTS: Record<Exclude<Tool, null>, string> = {
  edit: 'Click in the text and type. Select to replace, Backspace to delete, Enter for a new paragraph: every change is tracked. Ctrl+K edits a link, Ctrl+Alt+M comments. Esc stops editing.',
  text: 'Select text to comment, delete or replace it. Click in the text to comment at that spot.',
  element: 'Click an element to comment. Hover its edge to insert something next to it. Shift+click to group.',
  relate: 'Pick something (click an element or select text), then click where it relates to.',
};

const VIEWPORTS: Array<{ key: string; label: string; w: number; h: number }> = [
  { key: 'mobile', label: 'Mobile', w: 375, h: 812 },
  { key: 'tablet', label: 'Tablet', w: 768, h: 1024 },
  { key: 'desktop', label: 'Desktop', w: 1280, h: 800 },
];

function newSession(): Session {
  const now = new Date().toISOString();
  return { id: 's' + Date.now().toString(36), origin: ORIGIN, createdAt: now, updatedAt: now, items: [] };
}

function caretRangeAt(x: number, y: number): Range | null {
  const d = document as Document & { caretPositionFromPoint?(x: number, y: number): { offsetNode: Node; offset: number } | null };
  if (d.caretPositionFromPoint) {
    const p = d.caretPositionFromPoint(x, y);
    if (!p) return null;
    const r = document.createRange();
    r.setStart(p.offsetNode, p.offset);
    r.collapse(true);
    return r;
  }
  return document.caretRangeFromPoint?.(x, y) ?? null;
}

/**
 * The caret position under (x, y), but only when the pointer is really on a line of
 * text (where the cursor is an I-beam): caretPositionFromPoint snaps to the nearest
 * text from anywhere, including margins and the space between paragraphs.
 */
function textAt(x: number, y: number): Range | null {
  const caret = caretRangeAt(x, y);
  const n = caret?.startContainer;
  if (!caret || !n || n.nodeType !== 3 || !document.body.contains(n) || !n.textContent?.trim()) return null;
  const r = document.createRange();
  r.selectNodeContents(n);
  const pad = 2;
  for (const b of Array.from(r.getClientRects())) {
    if (x >= b.left - pad && x <= b.right + pad && y >= b.top - pad && y <= b.bottom + pad) return caret;
  }
  return null;
}

/** Is the user typing somewhere (page field or our textareas)? Then single-letter shortcuts are off. */
function isTyping(e: KeyboardEvent): boolean {
  const t = e.composedPath()[0];
  if (!(t instanceof Element)) return false;
  return t.matches('input, textarea, select, [contenteditable=""], [contenteditable="true"]') || (t as HTMLElement).isContentEditable;
}

/** What text at `node` looks like now (bold / italic / underlined), from computed styles. */
function currentFormat(node: Node): Record<FormatKey, boolean> {
  const el = node.nodeType === 1 ? (node as Element) : node.parentElement;
  if (!el) return { bold: false, italic: false, underline: false };
  const cs = getComputedStyle(el);
  let underline = false;
  for (let x: Element | null = el; x && x !== document.body; x = x.parentElement) {
    if (getComputedStyle(x).textDecorationLine.includes('underline')) { underline = true; break; }
  }
  return { bold: parseInt(cs.fontWeight, 10) >= 600, italic: cs.fontStyle !== 'normal', underline };
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

function pagePathOf(url: string) { try { const u = new URL(url); return u.pathname + u.search; } catch { return url; } }

/** Tags as the thread format has them (docs/review-threads.md §2.3). */
function tagList(tags: Tags): string[] | undefined {
  const t = [tags.question && 'question', tags.priority].filter((x): x is string => !!x);
  return t.length ? t : undefined;
}

/** "3 items, 1 thread draft" */
function contents(s: Session): string {
  const n = s.items.length, d = (s.threadActions ?? []).filter(isDraft).length;
  return [n || !d ? `${n} item${n === 1 ? '' : 's'}` : '', d ? `${d} thread draft${d === 1 ? '' : 's'}` : ''].filter(Boolean).join(', ');
}

/** What a hand-off did with the thread drafts, for its toast. */
function threadsNote(r: FlushResult): string {
  return (r.written ? ` · ${r.written} thread change${r.written === 1 ? '' : 's'} saved` : '')
    + (r.failed.length ? ` · ${r.failed.length} the site didn't take, included as text` : '');
}

interface RelateSource { target: Target; anchor: Anchor }

/** Set by the service worker when it re-injects Redline after the site reloaded the page under a thread write. */
export interface Resume { session: string; thread?: string; note?: string }

export class Controller {
  on = false;
  /** Injected into a page that is still loading, to resume once it is parsed (index.ts). */
  starting = false;
  private tool: Tool = 'edit';
  private editor!: Editor;
  private prefs: Prefs = {};
  private history: Array<{ items: Item[]; pos: Editor['position'] }> = [];
  private future: Array<{ items: Item[]; pos: Editor['position'] }> = [];
  private lastEdit = { kind: '', at: 0 };
  private session: Session = newSession();
  private anchors = new Map<string, Anchor>();
  private refs = new Map<string, Anchor>();

  private host!: HTMLElement;
  private root!: ShadowRoot;
  private layer!: HTMLElement;
  private hoverBox!: HTMLElement;
  private hoverLabel!: HTMLElement;
  private hoverGapEl!: HTMLElement;
  private toolbar!: HTMLElement;
  private toasts!: HTMLElement;
  private status!: HTMLElement;
  private renderer!: Renderer;
  private popover!: Popover;
  private sendPanel!: SendPanel;
  private suggester!: Suggester;
  private drawer!: Drawer;
  /** Review threads of the page (docs/review-threads.md), when it offers them. */
  private threads: ThreadsView | null = null;
  /** The comment popover on a page with threads: a review note or a thread (last used). */
  private commentAs: 'item' | 'thread' = 'thread';
  private actionbar: HTMLElement | null = null;
  private menu: HTMLElement | null = null;
  private cheat: HTMLElement | null = null;
  private groupbar: HTMLElement | null = null;
  private restoreToast: HTMLElement | null = null;

  /** `ins`: the selection is inside the proposed text of an edit item (Edit tool). */
  private pending: { start: number; end: number; range: Range; ins?: InsSel } | null = null;
  private editingAnchor: (() => DOMRect | null) | null = null;
  private down: { x: number; y: number; blocked: boolean } | null = null;
  private hoverEl: Element | null = null;
  private hoverGap: LiveGap | null = null;
  private group: Element[] = [];
  private relateSrc: RelateSource | null = null;
  /** Tool to go back to after a relation started from another tool (select text + A, hover + A). */
  private relateReturn: Tool = null;
  private observer: MutationObserver | null = null;
  private preview = new Preview();
  private toolBeforePreview: Tool = null;
  private reanchorTimer = 0;
  private saveTimer = 0;
  private statusTimer = 0;
  private toolbarMoved = false;
  private hinted = new Set<string>();
  /** Mode the click-in-text popover opens in: the last one used (comment first). */
  private pointMode: 'insert' | 'comment' = 'comment';
  private viewportWanted: { w: number; h: number; tries: number } | null = null;
  private viewportTimer = 0;

  // ---------------------------------------------------------------- lifecycle

  toggle() { this.on ? this.deactivate() : this.activate(); }

  private aliveTimer = 0;

  activate(resume?: Resume) {
    if (this.on) return;
    this.on = true;
    document.querySelectorAll('redline-notice').forEach((n) => n.remove()); // left by an earlier, orphaned copy
    // The extension may be reloaded or updated under this page: notice it and step aside.
    this.aliveTimer = window.setInterval(() => { if (!extensionAlive()) this.extensionGone(); }, 1500);
    // Fresh session on every activation (design §8); the previous one stays in the slot.
    this.session = newSession();
    this.anchors = new Map();
    this.refs = new Map();
    this.buildUi();
    setOwnership((el) => el === this.host || this.preview.owns(el));
    this.renderer = new Renderer(this.layer, (id) => this.editItem(id), (id) => this.jumpTo(id));
    this.listen(true);
    this.observer = new MutationObserver((recs) => this.onMutation(recs));
    this.observer.observe(document.body, { childList: true, subtree: true, characterData: true });
    this.setTool(this.tool === 'text' && !this.prefs.legacyText ? 'edit' : this.tool ?? 'edit');
    void loadPrefs().then((p) => { this.prefs = p; this.applyPrefs(); });
    this.threads = new ThreadsView({
      root: this.root,
      changed: () => this.refresh(),
      pending: () => this.session.threadActions ?? [],
      addPending: (a) => this.addThreadAction(a),
      setPending: (a, change) => { Object.assign(a, change); this.flushSave(); },
      removePending: (a) => { this.session.threadActions = (this.session.threadActions ?? []).filter((x) => x !== a); this.flushSave(); },
      editDraft: (a) => this.editDraft(a),
      drawerOpen: () => this.drawer.isOpen,
      rightEdge: () => this.drawer.left,
      busyChanged: () => this.updateBusy(),
    });
    const threadsReady = this.threads.start();
    this.refresh();
    if (resume) void this.resume(resume, threadsReady);
    else void this.offerRestore();
  }

  /**
   * docs/review-threads.md §6.2: while the person has unsent text in a thread card or the comment
   * popover on a page with threads, `data-review-busy` on <html> asks the site's live reload to wait.
   * So does a hand-off (handOff): writing the drafts, then copying or sending, must not be cut short.
   */
  private holds = 0;
  private updateBusy() {
    const busy = this.on && (this.holds > 0 || !!this.threads?.active && (this.threads.isDirty() || (this.popover.isOpen && this.popover.isDirty())));
    const html = document.documentElement;
    if (busy && !html.hasAttribute('data-review-busy')) html.setAttribute('data-review-busy', '');
    else if (!busy && html.hasAttribute('data-review-busy')) html.removeAttribute('data-review-busy');
  }

  /** Back after the site reloaded the page for a thread write: the same review, the same thread open. */
  private async resume(r: Resume, threadsReady: Promise<void>) {
    const slot = await loadSlot(ORIGIN);
    if (this.on && slot && slot.id === r.session) this.restore(slot, true);
    else void this.offerRestore();
    await threadsReady;
    if (!this.on) return;
    if (r.thread) this.threads?.open(r.thread);
    if (r.note) this.toast(r.note);
  }

  deactivate() {
    if (!this.on) return;
    clearInterval(this.aliveTimer);
    this.preview.remove();
    this.on = false;
    this.flushSave();
    this.listen(false);
    this.observer?.disconnect();
    this.observer = null;
    clearTimeout(this.reanchorTimer);
    this.reanchorTimer = 0;
    this.renderer.destroy();
    this.threads?.destroy();
    this.threads = null;
    this.updateBusy();
    clearPageStyles();
    this.popover.close(false);
    this.suggester.destroy();
    this.hideActionbar();
    this.host.remove();
    void sendToBackground({ type: 'state', on: false, count: 0 }).catch(() => {});
  }

  /**
   * The extension was reloaded or updated while this page stayed open. This copy can no longer
   * save or talk to the extension, and the new one runs separately: restore the page, remove our
   * UI and listeners, and say how to continue (the review was saved as it was made).
   */
  private extensionGone() {
    clearInterval(this.aliveTimer);
    try { this.deactivate(); } catch { /* best effort: the page must not keep our listeners */ }
    if (window.__redline === this) window.__redline = undefined;
    const host = document.createElement('redline-notice');
    host.setAttribute('style', 'all: initial; position: fixed; right: 16px; bottom: 16px; z-index: 2147483647;');
    const root = host.attachShadow({ mode: 'closed' });
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(UI_CSS);
    root.adoptedStyleSheets = [sheet];
    const close = () => host.remove();
    root.append(h('div', { class: 'popover notice rl', role: 'status', style: 'position: static; width: 300px;' },
      h('div', { class: 'ptitle', text: 'Redline was updated' }),
      h('div', { class: 'muted', text: 'Review mode closed on this page. Click the Redline icon (Alt+Shift+R) to continue; it offers to restore your review.' }),
      h('div', { class: 'row' }, h('span', { class: 'tags' }), h('button', { class: 'btn primary', text: 'OK', onclick: close })),
    ));
    document.documentElement.append(host);
    setTimeout(close, 20000);
  }

  // ---------------------------------------------------------------- UI shell

  private buildUi() {
    this.host = document.createElement('redline-review');
    this.host.setAttribute('style', 'all: initial; position: fixed; top: 0; left: 0; width: 0; height: 0; z-index: 2147483647;');
    this.root = this.host.attachShadow({ mode: 'closed' });
    // Constructed stylesheet rather than <style>: not subject to the page's CSP style-src.
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(UI_CSS);
    this.root.adoptedStyleSheets = [sheet];
    this.layer = h('div', { class: 'layer rl' });
    this.hoverBox = h('div', { class: 'hover-box' });
    this.hoverLabel = h('div', { class: 'hover-label' });
    this.hoverGapEl = h('div', { class: 'gap-line hover', style: 'display:none' });
    this.toasts = h('div', { class: 'toasts rl' });
    this.status = h('div', { class: 'status rl', style: 'display:none' });
    this.toolbar = this.buildToolbar();
    // Saving from the toolbar must not take the caret out of an open thread's reply box.
    this.toolbar.querySelector('.save-threads')?.addEventListener('mousedown', (e) => e.preventDefault());
    this.root.append(h('div', { class: 'frame' }), this.layer, this.hoverBox, this.hoverGapEl, this.hoverLabel, this.toolbar, this.status, this.toasts);
    this.popover = new Popover(this.root, () => this.updateBusy());
    this.root.addEventListener('input', () => this.updateBusy());
    this.sendPanel = new SendPanel({
      root: this.root,
      origin: () => this.session.origin,
      pageUrl: () => currentPage().url,
      counts: () => {
        const drafts = this.drafts().length;
        // Threads waiting on the agent are part of a review too: the prompt points at them.
        const waiting = this.threads?.summary()?.waitingAgent ?? 0;
        return { all: this.session.items.length + drafts + waiting, fresh: this.session.items.filter(isNew).length + drafts };
      },
      send: (req) => this.sendToAgent(req),
      openSetup: () => void sendToBackground({ type: 'help', section: 'agent' }).catch(() => {}),
      onClose: () => { if (this.editor?.active) this.editor.render(); },
    });
    this.suggester = new Suggester({
      root: this.root,
      setEnabled: (on) => { this.prefs = { ...this.prefs, copilot: on || undefined }; void savePrefs(this.prefs); },
      openSetup: () => void sendToBackground({ type: 'help', section: 'agent' }).catch(() => {}),
      toast: (m, a, ms) => this.toast(m, a, ms),
    });
    this.drawer = new Drawer(this.root, {
      onJump: (id) => this.jumpTo(id),
      onEdit: (id) => this.editItem(id),
      onDelete: (id) => this.deleteItem(id),
      onGeneralNote: (t) => { this.session.generalNote = t; this.touch(false); },
      onExport: (f, d, onlyNew) => void this.exportAs(f, d, onlyNew),
      onClear: () => this.clearAll(),
      onClose: () => this.toggleDrawer(false),
      onDraft: (key) => { const a = this.drafts().find((x) => x.key === key); if (a) this.editDraft(a); },
      onSaveThreads: () => void this.saveThreads(),
      onThread: (id) => { this.popover.cancel(); this.threads?.open(id); },
    });
    this.editor = new Editor({
      root: this.root,
      items: () => this.session.items,
      anchors: () => this.anchors,
      pageUrl: () => currentPage().url,
      insertionPoint: (id, k) => this.preview.insertionPoint(id, k),
      insertionOffset: (id, node, offset) => this.preview.insertionOffset(id, node, offset),
      insertionRanges: (id, k1, k2) => this.preview.insertionRanges(id, k1, k2),
      hasJoin: (seg) => !!this.joinItemAt(seg.s),
      link: (start, end) => this.linkFromEditor(start, end),
      format: (key, start, end, itemId) => this.formatFromEditor(key, start, end, itemId),
      shadowRoots: () => this.preview.shadowRoots,
      apply: (changes, kind, joins) => this.applyEdit(changes, kind, joins),
      suggest: (context, show) => this.suggester.request(context, show),
      cancelSuggest: () => this.suggester.cancel(),
      acceptedSuggestion: (id) => this.suggester.accepted(id),
      undo: () => this.undoEdit(),
      redo: () => this.redoEdit(),
      comment: (start, end, ins) => this.commentFromEditor(start, end, ins),
      selectionChanged: (range, ins) => this.editorSelection(range, ins),
    });
    // Keep typing inside our UI away from page-level key handlers (bubble phase).
    for (const t of ['keydown', 'keyup', 'keypress'] as const) this.host.addEventListener(t, (e) => e.stopPropagation());
    document.documentElement.append(this.host);
  }

  /** Toolbar button: line icon + optional label (labels hide on narrow viewports). */
  private tb(ic: IconName, label: string, title: string, onclick: (e: MouseEvent) => void, cls = '') {
    return h('button', { class: `tb ${cls}`, title, 'aria-label': title, onclick }, icon(ic), label ? h('span', { class: 'lbl', text: label }) : null);
  }

  private buildToolbar(): HTMLElement {
    const grip = h('span', { class: 'grip', title: 'Redline · drag to move' }, h('span', { class: 'dot' }));
    grip.addEventListener('pointerdown', (e) => this.dragToolbar(e));
    return h('div', { class: 'toolbar rl', role: 'toolbar', 'aria-label': 'Redline' },
      grip,
      h('div', { class: 'tools' },
        this.tb('caret', 'Edit', 'Edit (W): click in the text and type, select and replace, delete; every change is tracked', () => this.setTool(this.tool === 'edit' ? null : 'edit'), 'tool-edit'),
        this.tb('text', 'Text', 'Text (T, legacy): select text, then choose comment, delete, replace or insert', () => this.setTool(this.tool === 'text' ? null : 'text'), 'tool-text legacy'),
        this.tb('element', 'Element', 'Element (E): comment on an element, insert next to it, Shift+click to group', () => this.setTool(this.tool === 'element' ? null : 'element'), 'tool-element'),
        this.tb('relate', 'Relate', 'Relate (A): move, swap, match style, link or make consistent', () => this.setTool(this.tool === 'relate' ? null : 'relate'), 'tool-relate'),
      ),
      this.tb('note', '', 'Page note (P): about this page as a whole', () => this.addPageNote(), 'page-note'),
      this.tb('eye', 'Preview', 'Preview edits in the page (M): markup, then clean, then off', () => this.cyclePreview(), 'preview'),
      h('span', { class: 'sep' }),
      h('button', { class: 'tb list', title: 'Review list (L)', 'aria-label': 'Review list', onclick: () => this.toggleDrawer() }, icon('list'), h('span', { class: 'count', text: '0' })),
      this.tb('save', 'Save', 'Save the thread drafts to the site (S)', () => void this.saveThreads(), 'save-threads'),
      h('div', { class: 'split', role: 'group', 'aria-label': 'Copy' },
        this.tb('copy', 'Copy', 'Copy review as Markdown (Shift+C)', () => void this.exportAs(this.copyFormat, 'copy'), 'copy'),
        h('button', { class: 'tb copy-more', title: 'Copy as… (Markdown, plain text, JSON), new only, download', 'aria-label': 'Copy options', 'aria-haspopup': 'menu', onclick: (e: MouseEvent) => this.openCopyMenu(e.currentTarget as HTMLElement) }, icon('chevron', 14)),
      ),
      this.tb('send', 'Send', 'Send to your coding agent, with instructions (Shift+S)', () => this.openSend(), 'send'),
      this.tb('more', '', 'More: export, viewport size, shortcuts', (e) => this.openMoreMenu(e.currentTarget as HTMLElement), 'more'),
      this.tb('close', '', 'Exit review mode (Esc Esc)', () => this.deactivate(), 'exit'),
    );
  }

  private openMenu(btn: HTMLElement, entries: Array<[string, () => void, string?] | string | null>) {
    if (this.menu) { this.closeMenu(); return; }
    const r = btn.getBoundingClientRect();
    this.menu = h('div', { class: 'menu rl', role: 'menu' }, ...entries.map((e) =>
      e === null ? h('div', { class: 'msep' })
        : typeof e === 'string' ? h('div', { class: 'mhead', text: e })
          : h('button', { role: 'menuitem', 'data-act': e[2] ?? '', onclick: () => { this.closeMenu(); e[1](); } }, e[0])));
    this.root.append(this.menu);
    const mh = this.menu.offsetHeight, mw = this.menu.offsetWidth;
    this.menu.style.left = `${Math.max(8, Math.min(r.right - mw, innerWidth - mw - 8))}px`;
    this.menu.style.top = `${r.top - mh - 6 > 8 ? r.top - mh - 6 : r.bottom + 6}px`;
  }

  private get copyFormat(): ExportFormat { return this.prefs.copyFormat ?? 'md'; }

  /** The Copy button's own menu (it opens upwards, the toolbar sits at the bottom): the format, new only, downloads. */
  private openCopyMenu(btn: HTMLElement) {
    const fresh = this.session.items.filter(isNew).length;
    const cur = this.copyFormat;
    const pick = (f: ExportFormat) => () => {
      if (f !== cur) { this.prefs = { ...this.prefs, copyFormat: f }; void savePrefs(this.prefs); this.syncCopyButton(); }
      void this.exportAs(f, 'copy');
    };
    const mark = (f: ExportFormat) => (f === cur ? '✓ ' : '\u2003') + FORMAT_LABEL[f];
    this.openMenu(btn.closest('.split') as HTMLElement ?? btn, [
      'Copy as',
      [mark('md'), pick('md'), 'copy-md'],
      [mark('txt'), pick('txt'), 'copy-txt'],
      [mark('json'), pick('json'), 'copy-json'],
      null,
      [`Copy new / changed only (${fresh})`, () => void this.exportAs(cur, 'copy', true), 'copy-new'],
      null,
      'Download',
      ['Markdown (.md)', () => void this.exportAs('md', 'download'), 'dl-md'],
      ['Plain text (.txt)', () => void this.exportAs('txt', 'download'), 'dl-txt'],
      ['JSON (.json)', () => void this.exportAs('json', 'download'), 'dl-json'],
    ]);
    if (this.menu) btn.classList.add('open');
  }

  /** The Copy button says what it copies. */
  private syncCopyButton() {
    const b = this.toolbar.querySelector<HTMLElement>('.tb.copy');
    if (!b) return;
    const t = `Copy review as ${FORMAT_LABEL[this.copyFormat]} (Shift+C)`;
    b.title = t;
    b.setAttribute('aria-label', t);
    const lbl = b.querySelector('.lbl');
    if (lbl) lbl.textContent = this.copyFormat === 'md' ? 'Copy' : `Copy ${this.copyFormat === 'txt' ? 'text' : 'JSON'}`;
  }

  /** One menu for everything secondary: sending, restoring, viewport size, shortcuts. */
  private openMoreMenu(btn: HTMLElement) {
    this.openMenu(btn, [
      'Review',
      ['Send to agent…', () => this.openSend(), 'send-agent'],
      ['Restore a previous review…', () => void this.restorePrevious(), 'restore-prev'],
      null,
      ...this.viewportEntries(),
      null,
      [this.prefs.legacyText ? 'Hide the legacy Text tool' : 'Show the legacy Text tool', () => this.setLegacyText(!this.prefs.legacyText), 'legacy-text'],
      [this.prefs.copilot ? 'Turn off Copilot suggestions' : 'Copilot suggestions while typing…', () => { if (this.prefs.copilot) this.suggester.turnOff(); else this.suggester.openPanel(); }, 'copilot'],
      ['Keyboard shortcuts', () => this.toggleCheat(), 'help'],
      ['Help & guide', () => void sendToBackground({ type: 'help' }).catch(() => {}), 'help-page'],
    ]);
  }

  private viewportEntries(): Array<[string, () => void, string] | string> {
    return [
      'Viewport',
      ...VIEWPORTS.map((v) => [`${v.label} ${v.w}`, () => void this.setViewport(v.w, v.h), `vp-${v.key}`] as [string, () => void, string]),
      ['Back to the normal window', () => void this.restoreViewport(), 'vp-restore'],
    ];
  }

  private openViewportMenu(btn: HTMLElement) {
    this.openMenu(btn, this.viewportEntries());
  }

  private closeMenu() {
    this.menu?.remove();
    this.menu = null;
    this.toolbar.querySelector('.copy-more.open')?.classList.remove('open');
  }

  private dragToolbar(e: PointerEvent) {
    e.preventDefault();
    const r = this.toolbar.getBoundingClientRect();
    const dx = e.clientX - r.left, dy = e.clientY - r.top;
    const move = (ev: PointerEvent) => {
      this.toolbarMoved = true;
      this.toolbar.style.right = 'auto';
      this.toolbar.style.bottom = 'auto';
      this.toolbar.style.left = `${Math.max(0, Math.min(innerWidth - r.width, ev.clientX - dx))}px`;
      this.toolbar.style.top = `${Math.max(0, Math.min(innerHeight - r.height, ev.clientY - dy))}px`;
    };
    const up = () => { window.removeEventListener('pointermove', move, true); window.removeEventListener('pointerup', up, true); };
    window.addEventListener('pointermove', move, true);
    window.addEventListener('pointerup', up, true);
  }

  private toggleDrawer(open = !this.drawer.isOpen) {
    if (open) this.drawer.open(); else this.drawer.close();
    if (!this.toolbarMoved) this.toolbar.style.right = open ? '380px' : '20px';
    this.status.style.right = open ? '380px' : '20px';
    this.toolbar.querySelector('.list')?.classList.toggle('on', open);
    this.threads?.schedule(); // thread badges in the right margin move out from under the list
  }

  toast(msg: string, actions: Array<[string, () => void]> = [], ms = 3500): HTMLElement {
    const t = h('div', { class: 'toast', role: 'status' }, h('span', { text: msg }));
    for (const [label, fn] of actions) t.append(h('button', { text: label, onclick: () => { t.remove(); fn(); } }));
    t.append(h('button', { class: 'x', text: '✕', title: 'Dismiss', onclick: () => t.remove() }));
    this.toasts.append(t);
    if (ms > 0) setTimeout(() => t.remove(), ms);
    return t;
  }

  /** Short-lived hint above the toolbar. */
  private hint(text: string, ms = 6000) {
    this.status.textContent = text;
    this.status.style.display = 'block';
    clearTimeout(this.statusTimer);
    if (ms > 0) this.statusTimer = window.setTimeout(() => { this.status.style.display = 'none'; }, ms);
  }
  private clearHint() { clearTimeout(this.statusTimer); this.status.style.display = 'none'; }

  private toggleCheat() {
    if (this.cheat) { this.cheat.remove(); this.cheat = null; return; }
    const row = (k: string, v: string) => h('tr', {}, h('td', {}, ...k.split(' ').flatMap((x, i) => [i ? ' ' : '', h('kbd', { text: x })])), h('td', { text: v }));
    const sec = (t: string) => h('tr', { class: 'sec' }, h('td', { colspan: '2', text: t }));
    this.cheat = h('div', { class: 'cheat rl', role: 'dialog', 'aria-label': 'Keyboard shortcuts' },
      h('h3', { text: 'Redline shortcuts' }),
      h('table', {},
        sec('Tools'),
        row('W', 'Edit: type in the page, every change tracked'), row('Ctrl+Alt+M', 'Comment on the selection / at the caret (Edit)'), row('Enter / Shift+Enter', 'New paragraph / line break (Edit)'), row('Backspace at a paragraph start', 'Join it with the previous one (Edit)'), row('Ctrl+K', 'Change, add or remove a link (Edit)'), row('Ctrl+B / I / U', 'Bold / italic / underline, or undo it (Edit)'), row('Ctrl+Z / Ctrl+Shift+Z', 'Undo / redo edits'), row('Tab', 'Take the grey Copilot suggestion (⋯ turns them on)'), row('T', 'Text tool (legacy, if shown)'), row('E', 'Element tool'), row('A', 'Relate tool (or relate the hovered element / selected text)'),
        sec('With text selected (legacy Text tool)'),
        row('C', 'Comment'), row('D', 'Delete (Enter to confirm, optional note)'), row('R', 'Replace'), row('I', 'Insert after the selection'), row('A', 'Relate the selection to…'),
        sec('Element tool'),
        row('Shift+click', 'Add / remove an element in a group'), row('Enter', 'Comment on the group'), row('Edge hover', 'Insert between elements'),
        sec('Review'),
        row('P', 'Page note (about this page as a whole)'), row('L', 'Item list'), row('Shift+C', 'Copy Markdown'), row('Shift+N', 'Copy new / changed only'), row('Shift+S', 'Send to your agent (with instructions)'), row('S', 'Save thread drafts to the site (Copy and Send do it too)'), row('V', 'Viewport presets'), row('?', 'This help'),
        row('Ctrl+Enter', 'Save a comment, start a thread, reply, send'), row('Esc', 'Close / cancel → tool off → exit'), row('M', 'Preview edits in the page: markup → clean → off'), row('O', 'Open / collapse all long proposed texts'), row('Right-click', 'Cancel, like Esc (while picking or a popover is open)'), row('Alt+Shift+R', 'Toggle review mode'),
      ),
      h('button', { class: 'guide', text: 'Open the full guide ↗', onclick: (e: MouseEvent) => { e.stopPropagation(); void sendToBackground({ type: 'help' }).catch(() => {}); } }),
    );
    this.cheat.addEventListener('click', () => this.toggleCheat());
    this.root.append(this.cheat);
  }

  // ---------------------------------------------------------------- tools

  private setTool(tool: Tool) {
    if (tool && this.preview.mode === 'clean') this.setPreview('markup', false);
    if (tool === 'edit' && !this.preview.on) this.setPreview('markup', false);
    if (tool !== 'edit') this.editor?.clear();
    this.tool = tool;
    if (this.renderer) { this.renderer.quietEdits = tool === 'edit'; this.renderer.schedule(); }
    this.hideHover();
    this.hideActionbar();
    this.relateReturn = null; // an explicit tool switch wins over "return to the previous tool"
    this.cancelRelate(false);
    this.clearGroup();
    for (const t of ['edit', 'element', 'text', 'relate']) this.toolbar.querySelector(`.tool-${t}`)?.classList.toggle('on', tool === t);
    setPageStyle('tool', tool === 'element' ? CROSSHAIR_CSS : null);
    if (tool && !this.hinted.has(tool)) { this.hinted.add(tool); this.hint(HINTS[tool]); }
    else if (!tool) this.clearHint();
  }

  private listen(on: boolean) {
    const m = on ? window.addEventListener.bind(window) : window.removeEventListener.bind(window);
    m('mousemove', this.onMouseMove, true);
    m('mousedown', this.onMouseDown, true);
    m('pointerdown', this.onBlockable, true);
    m('pointerup', this.onBlockable, true);
    m('mouseup', this.onMouseUp, true);
    m('click', this.onClick, true);
    m('dblclick', this.onBlockable, true);
    m('contextmenu', this.onContextMenu, true);
    m('keydown', this.onKeyDown, true);
    m('scroll', this.onScroll, { capture: true, passive: true } as AddEventListenerOptions);
    m('resize', this.onResize, { passive: true } as AddEventListenerOptions);
  }

  private fromUi(e: Event): boolean {
    return e.composedPath().includes(this.host);
  }

  /** Clicks are ours (not the page's) in the element tool and while picking a relate destination. */
  private capturing(): boolean {
    return this.tool === 'element' || (this.tool === 'relate' && !!this.relateSrc);
  }

  private onScroll = () => {
    this.renderer.schedule();
    this.threads?.schedule();
    if (this.popover.isOpen && this.editingAnchor) this.popover.position(this.editingAnchor());
    if (this.actionbar && this.pending) this.positionActionbar(this.pending.range);
    this.positionGroupbar();
    this.hideHover();
    if (this.editor.active) this.editor.render();
  };

  private onResize = () => {
    this.onScroll();
    // Viewport presets: correct once the window has its size (frames differ between window types).
    if (!this.viewportWanted) return;
    clearTimeout(this.viewportTimer);
    this.viewportTimer = window.setTimeout(() => void this.correctViewport(), 350);
  };

  private onBlockable = (e: Event) => {
    if (this.capturing() && !this.fromUi(e)) { e.preventDefault(); e.stopImmediatePropagation(); }
  };

  private onMouseMove = (e: MouseEvent) => {
    if (this.fromUi(e) || this.popover.isOpen || !this.tool || this.tool === 'text' || this.tool === 'edit') { this.hideHover(); return; }
    if (this.tool === 'relate' && this.relateSrc) {
      // A text source can be moved to a spot in the text: preview that exact spot.
      const spot = this.relateSrc.target.kind === 'text' ? textAt(e.clientX, e.clientY) : null;
      if (spot && !this.inSource(spot)) {
        this.hideHover();
        this.renderer.setDraft({ src: this.relateSrc.anchor, dst: { range: spot }, tone: 'relate' });
        return;
      }
      this.renderer.setDraft({ src: this.relateSrc.anchor, to: [e.clientX, e.clientY], tone: 'relate' });
    } else if (this.tool === 'relate' && e.buttons) {
      this.hideHover(); // dragging a text selection as the source
      return;
    }
    const t = e.composedPath()[0];
    if (!(t instanceof Element) || t === document.documentElement || t === document.body || this.preview.owns(t)) { this.hideHover(); return; }
    this.hoverEl = t;
    const gapsOn = this.tool === 'element' || (this.tool === 'relate' && !!this.relateSrc);
    const gap = gapsOn && !e.shiftKey ? gapAt(t, e.clientX, e.clientY) : null;
    this.hoverGap = gap;
    if (gap) {
      const line = gapLine(gap);
      this.hoverBox.style.display = 'none';
      if (line) this.hoverGapEl.setAttribute('style', `display:block;${box(line)}`);
      this.showLabel(gapLabel(gap), line ?? t.getBoundingClientRect());
      return;
    }
    this.hoverGapEl.style.display = 'none';
    const r = t.getBoundingClientRect();
    this.hoverBox.setAttribute('style', `display:block;${box(r)}`);
    this.showLabel(liveName(t, 32) + (this.group.length ? ' · Shift+click to group' : ''), r);
  };

  private showLabel(text: string, r: DOMRect) {
    this.hoverLabel.textContent = text;
    const ly = r.top > 24 ? r.top - 22 : Math.min(r.bottom + 4, innerHeight - 22);
    this.hoverLabel.setAttribute('style', `display:block;left:${Math.max(0, r.left)}px;top:${ly}px`);
  }

  private hideHover() {
    this.hoverBox.style.display = 'none';
    this.hoverLabel.style.display = 'none';
    this.hoverGapEl.style.display = 'none';
    this.hoverGap = null;
  }

  private onMouseDown = (e: MouseEvent) => {
    if (this.fromUi(e)) return;
    // A right-click that cancels is handled once, on contextmenu: don't also dismiss things here.
    if (e.button === 2 && this.rightClickCancels()) { e.preventDefault(); e.stopImmediatePropagation(); return; }
    if (this.menu) this.closeMenu();
    if (this.cheat) this.toggleCheat();
    if (this.popover.isOpen) {
      if (this.popover.isDirty()) {
        e.preventDefault(); e.stopImmediatePropagation(); this.popover.pulse();
        this.down = { x: e.clientX, y: e.clientY, blocked: true };
        return;
      }
      this.popover.cancel();
    }
    if (this.actionbar) this.hideActionbar();
    this.down = { x: e.clientX, y: e.clientY, blocked: false };
    if (this.capturing()) { e.preventDefault(); e.stopImmediatePropagation(); return; }
    if ((this.tool === 'text' || this.tool === 'relate' || this.tool === 'edit') && e.button === 0 && !e.shiftKey) this.maybeManualSelect(e);
  };

  /**
   * Dragging on a link (or any draggable) starts a native drag instead of a text
   * selection, so link text couldn't be selected. Take over: track the pointer
   * and extend the selection ourselves from caret positions.
   */
  private maybeManualSelect(e: MouseEvent) {
    const t = e.composedPath()[0];
    if (!(t instanceof Element) || !t.closest('a[href], [draggable="true"], img, button, label, summary')) return;
    const start = caretRangeAt(e.clientX, e.clientY);
    if (!start) return;
    e.preventDefault(); // no link drag, no focus change
    const sel = window.getSelection();
    sel?.removeAllRanges();
    const anchorNode = start.startContainer, anchorOffset = start.startOffset;
    const move = (ev: MouseEvent) => {
      const c = caretRangeAt(ev.clientX, ev.clientY);
      if (c && sel) sel.setBaseAndExtent(anchorNode, anchorOffset, c.startContainer, c.startOffset);
    };
    const up = () => { window.removeEventListener('mousemove', move, true); window.removeEventListener('mouseup', up, true); };
    window.addEventListener('mousemove', move, true);
    window.addEventListener('mouseup', up, true);
  }

  private moved(e: MouseEvent): boolean {
    return !this.down || Math.hypot(e.clientX - this.down.x, e.clientY - this.down.y) > 4;
  }

  /** Text the preview put in the page: a click edits its item, in any tool. */
  private previewItemAt(e: Event): string | null {
    const t = e.composedPath()[0];
    return t instanceof Element && this.preview.owns(t) ? t.closest('redline-ins')?.getAttribute('data-redline') ?? null : null;
  }

  private onMouseUp = (e: MouseEvent) => {
    if (this.fromUi(e)) return;
    if (this.previewItemAt(e) && !this.moved(e)) return;
    if (this.capturing()) { e.preventDefault(); e.stopImmediatePropagation(); return; }
    if (e.button !== 0) return;
    const down = this.down;
    const x = e.clientX, y = e.clientY;
    if (this.tool === 'text') setTimeout(() => this.afterTextMouseUp(x, y, down), 0);
    if (this.tool === 'edit') { const shift = e.shiftKey, clicks = e.detail; setTimeout(() => this.afterEditMouseUp(x, y, down, shift, clicks), 0); }
    if (this.tool === 'relate') setTimeout(() => this.afterRelateSourceMouseUp(), 0);
  };

  private onClick = (e: MouseEvent) => {
    if (this.fromUi(e)) return;
    const previewed = this.previewItemAt(e);
    // (In the element tool pointerdown is cancelled, so there is no mousedown to measure a drag from.)
    if (previewed && (this.capturing() || !this.moved(e))) {
      e.preventDefault(); e.stopImmediatePropagation();
      if (this.tool === 'edit') this.editor.placeAt(e.clientX, e.clientY); // inserted text is editable text here
      else if (!this.relateSrc) this.editItem(previewed); // not a relate destination: it isn't page content
      return;
    }
    const t = e.composedPath()[0];
    if (this.tool === 'element') {
      e.preventDefault(); e.stopImmediatePropagation();
      if (this.down?.blocked || !(t instanceof Element) || t === document.documentElement) return;
      if (e.shiftKey) { this.toggleInGroup(t); return; }
      if (this.hoverGap) { this.pickGap(this.hoverGap); return; }
      if (this.group.length) { if (!this.group.includes(t)) this.group.push(t); this.commentOnGroup(); return; }
      this.pickElement(t);
      return;
    }
    if (this.tool === 'relate') {
      e.preventDefault();
      if (this.relateSrc) {
        e.stopImmediatePropagation();
        if (!this.down?.blocked && t instanceof Element && t !== document.documentElement && t !== document.body) this.pickRelateDestination(t, e.clientX, e.clientY);
        return;
      }
      // Source: a plain click picks the element (a drag selects text, handled on mouseup).
      if (!this.moved(e) && t instanceof Element && t !== document.documentElement && t !== document.body) {
        e.stopImmediatePropagation();
        this.startRelate({ target: elementTarget(t), anchor: { el: t } });
      }
      return;
    }
    // Text / Edit tool: don't follow links / submit buttons while reviewing.
    if (this.tool === 'text' || this.tool === 'edit') e.preventDefault();
  };

  // ---------------------------------------------------------------- keyboard

  private onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopImmediatePropagation();
      return this.escape(e);
    }
    // Ctrl+Enter presses an open card's main button wherever the focus is (inside the card, its own handler does).
    if (isSubmitKey(e) && !this.fromUi(e)) {
      const card = this.popover.isOpen ? () => this.popover.save() : this.sendPanel.isOpen ? () => this.sendPanel.submit() : this.threads?.isDirty() ? () => this.threads?.submit() : null;
      if (card) { e.preventDefault(); e.stopImmediatePropagation(); card(); return; }
    }
    if (e.ctrlKey || e.metaKey || e.altKey || isTyping(e) || this.popover.isOpen || this.sendPanel.isOpen) return;
    // Our shadow root is closed, so composedPath() stops at the host: ask the root what has focus.
    if (this.fromUi(e) && this.root.activeElement?.matches('textarea, input')) return;
    const k = e.key;
    const handled = this.shortcut(k);
    if (handled) { e.preventDefault(); e.stopImmediatePropagation(); }
  };

  private escape(e: KeyboardEvent) {
    if (this.cheat) return this.toggleCheat();
    if (this.menu) return this.closeMenu();
    if (this.suggester.dismiss() || this.editor.dropGhost()) return; // Esc: first the grey text
    if (this.suggester.panelOpen) return this.suggester.closePanel();
    if (this.popover.isOpen) return this.popover.cancel();
    if (this.sendPanel.isOpen) return this.sendPanel.close();
    if (this.threads?.isOpen) return this.threads.close();
    if (this.actionbar) { this.hideActionbar(); window.getSelection()?.removeAllRanges(); if (this.editor.active) this.editor.clear(); return; }
    if (this.editor.active) return this.editor.clear();
    if (this.relateSrc) return this.cancelRelate(true);
    if (this.group.length) return this.clearGroup();
    if (this.drawer.isOpen && this.fromUi(e)) return this.toggleDrawer(false);
    if (this.tool) return this.setTool(null);
    if (this.preview.on) return this.setPreview(null);
    this.deactivate();
  }

  /**
   * Right-click works like Esc while something is in progress: a menu, popover,
   * selection bar, relate pick, group, or the Element/Relate tool. Otherwise
   * (nothing open, or just the Text tool) the page keeps its own context menu.
   */
  private rightClickCancels(): boolean {
    return !!(this.cheat || this.menu || this.popover.isOpen || this.actionbar || this.relateSrc || this.group.length)
      || this.tool === 'element' || this.tool === 'relate';
  }

  private onContextMenu = (e: MouseEvent) => {
    if (this.fromUi(e) || !this.rightClickCancels()) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (this.cheat) return this.toggleCheat();
    if (this.menu) return this.closeMenu();
    // A stray right-click shouldn't throw away typed text: nudge instead (Esc still discards).
    if (this.popover.isOpen) return this.popover.isDirty() ? this.popover.pulse() : this.popover.cancel();
    if (this.actionbar) { this.hideActionbar(); window.getSelection()?.removeAllRanges(); return; }
    if (this.relateSrc) return this.cancelRelate(true);
    if (this.group.length) return this.clearGroup();
    if (this.tool) return this.setTool(null);
  };

  /** Single-key shortcuts (only when not typing). Returns true when handled. */
  private shortcut(k: string): boolean {
    if (this.actionbar && this.pending) {
      const map: Record<string, () => void> = {
        c: () => this.textAction('comment'), d: () => this.textAction('delete'), Backspace: () => this.textAction('delete'),
        Delete: () => this.textAction('delete'), r: () => this.textAction('replace'), i: () => this.textAction('insert'),
        a: () => this.textAction('relate'),
      };
      const fn = map[k];
      if (fn) { fn(); return true; }
    }
    switch (k) {
      case 'w': this.setTool('edit'); return true;
      case 't': if (!this.prefs.legacyText) return false; this.setTool('text'); return true;
      case 'e': this.setTool('element'); return true;
      case 'a':
        if (this.tool === 'element' && this.hoverEl && !this.relateSrc) {
          const el = this.hoverEl;
          this.setTool('relate');
          this.relateReturn = 'element';
          this.startRelate({ target: elementTarget(el), anchor: { el } });
        } else this.setTool('relate');
        return true;
      case 'l': this.toggleDrawer(); return true;
      case 'p': this.addPageNote(); return true;
      case 'C': void this.exportAs(this.copyFormat, 'copy'); return true;
      case 'N': void this.exportAs(this.copyFormat, 'copy', true); return true;
      case 'S': this.openSend(); return true;
      case 's': if (!this.savable().length) return false; void this.saveThreads(); return true;
      case 'm': this.cyclePreview(); return true;
      case 'o': this.renderer.setNotesOpen(this.renderer.openNotes === 0); return true;
      case 'v': this.openViewportMenu(this.toolbar.querySelector('.more') as HTMLElement); return true;
      case '?': this.toggleCheat(); return true;
      case 'Enter': if (this.group.length) { this.commentOnGroup(); return true; } return false;
    }
    return false;
  }

  // ---------------------------------------------------------------- element tool

  private pickElement(el: Element) {
    this.hideHover();
    const target = elementTarget(el);
    const anchor: Anchor = { el };
    const rectFn = () => (el.isConnected ? el.getBoundingClientRect() : null);
    this.editingAnchor = rectFn;
    this.showDraft({ src: anchor, tone: 'comment' });
    this.popover.open({
      title: 'Comment on element',
      quote: humanTarget(target, 70),
      fields: [{ key: 'comment', label: 'Comment', placeholder: 'What should change here?', required: true }],
      snippets: SNIPPETS.general,
      tags: {},
      anchor: rectFn(),
      onSave: (v, ctx) => { this.clearDraft(); this.addItem('comment', target, anchor, { comment: v.comment.trim(), tags: ctx.tags }); },
      onCancel: () => this.clearDraft(),
    });
  }

  private pickGap(gap: LiveGap) {
    this.hideHover();
    const target = liveGapTarget(gap);
    const anchor: Anchor = { gap };
    const rectFn = () => gapLine(gap);
    this.editingAnchor = rectFn;
    this.showDraft({ src: anchor, tone: 'insert' });
    this.popover.open({
      title: 'Insert here',
      quote: humanTarget(target),
      fields: [{ key: 'comment', label: 'What should go here?', placeholder: 'e.g. A 4th card about image optimisation', required: true }],
      tags: {},
      anchor: rectFn(),
      onSave: (v, ctx) => { this.clearDraft(); this.addItem('insert', target, anchor, { comment: v.comment.trim(), tags: ctx.tags }); },
      onCancel: () => this.clearDraft(),
    });
  }

  /** Mark what the open popover is about; it follows the page while scrolling. */
  private showDraft(d: Draft) { this.renderer.setDraft(d); }
  private clearDraft(resetAnchor = true) {
    this.renderer?.setDraft(null);
    if (resetAnchor) this.editingAnchor = null;
  }

  // ---- page notes

  private addPageNote() {
    this.hideActionbar();
    this.hideHover();
    this.popover.open({
      title: 'Page note',
      quote: `About this page as a whole${document.title ? `: ${quoted(document.title, 50)}` : ''}`,
      fields: [{ key: 'comment', label: 'Note', placeholder: 'e.g. The whole page feels cramped on mobile', required: true }],
      snippets: SNIPPETS.general,
      tags: {},
      anchor: null,
      onSave: (v, ctx) => this.addItem('comment', { kind: 'page' }, { start: -1 }, { comment: v.comment.trim(), tags: ctx.tags }),
      onCancel: () => {},
    });
  }

  // ---- groups

  private toggleInGroup(el: Element) {
    const i = this.group.indexOf(el);
    if (i >= 0) this.group.splice(i, 1); else this.group.push(el);
    this.renderGroup();
  }

  private renderGroup() {
    this.groupbar?.remove();
    this.groupbar = null;
    for (const p of this.root.querySelectorAll('.group-pin')) p.remove();
    if (!this.group.length) return;
    for (const el of this.group) {
      this.root.append(h('div', { class: 'pin-box group-pending group-pin', style: box(el.getBoundingClientRect()) }));
    }
    const n = this.group.length;
    this.groupbar = h('div', { class: 'groupbar rl' },
      h('span', { text: `${n} element${n === 1 ? '' : 's'} grouped` }),
      h('button', { text: 'Comment', title: 'Comment on the group (Enter)', onclick: () => this.commentOnGroup() }),
      h('button', { title: 'Clear group (Esc)', 'aria-label': 'Clear group', onclick: () => this.clearGroup() }, icon('close', 14)),
    );
    this.root.append(this.groupbar);
    this.positionGroupbar();
  }

  private positionGroupbar() {
    if (!this.group.length) return;
    for (const [i, p] of [...this.root.querySelectorAll<HTMLElement>('.group-pin')].entries()) {
      const el = this.group[i];
      if (el) p.setAttribute('style', box(el.getBoundingClientRect()));
    }
    if (!this.groupbar) return;
    const last = this.group[this.group.length - 1].getBoundingClientRect();
    const w = this.groupbar.offsetWidth;
    this.groupbar.style.left = `${Math.max(8, Math.min(last.left, innerWidth - w - 8))}px`;
    this.groupbar.style.top = `${last.bottom + 8 < innerHeight - 40 ? last.bottom + 8 : Math.max(8, last.top - 44)}px`;
  }

  private clearGroup() {
    this.group = [];
    this.renderGroup();
  }

  private commentOnGroup() {
    const els = [...this.group];
    if (!els.length) return;
    if (els.length === 1) { this.clearGroup(); this.pickElement(els[0]); return; }
    const target = groupTarget(els);
    const anchor: Anchor = { el: els[0], els };
    this.groupbar?.remove();
    this.groupbar = null;
    this.editingAnchor = () => anchorRect(anchor);
    this.popover.open({
      title: `Comment on ${els.length} elements`,
      quote: target.elements.map((e) => humanTarget({ ...e, kind: 'element' }, 50)).join('\n'),
      fields: [{ key: 'comment', label: 'Comment', placeholder: 'e.g. These should share one border radius', required: true }],
      snippets: SNIPPETS.general,
      tags: {},
      anchor: anchorRect(anchor),
      onSave: (v, ctx) => { this.clearGroup(); this.addItem('comment', target, anchor, { comment: v.comment.trim(), tags: ctx.tags }); },
      onCancel: () => this.renderGroup(),
    });
  }

  // ---------------------------------------------------------------- edit tool

  private afterEditMouseUp(x: number, y: number, down: { x: number; y: number; blocked: boolean } | null, shift: boolean, clicks = 1) {
    if (!this.on || this.tool !== 'edit' || this.popover.isOpen) return;
    const sel = window.getSelection();
    if (sel && sel.rangeCount && !sel.isCollapsed && document.body.contains(sel.getRangeAt(0).commonAncestorContainer)) {
      invalidateTextIndex();
      if (!this.editor.takeSelection(sel)) sel.removeAllRanges();
      return;
    }
    if (!down || down.blocked || Math.hypot(x - down.x, y - down.y) > 4) return;
    // The 2nd / 3rd click of a double / triple click: the word / line selection was already taken.
    if (clicks > 1) return;
    invalidateTextIndex();
    if (shift && this.editor.active) { this.editor.extendTo(x, y); return; }
    // Only on a line of text: margins and empty space put the caret away.
    if (!textAt(x, y) || !this.editor.placeAt(x, y)) this.editor.clear();
  }

  /** The editor changed some segments: store their ops as review items, keep undo history. */
  private applyEdit(changes: SegChange[], kind: 'type' | 'delete' | 'other', joins: Array<{ seg: { s: number }; on: boolean }> = []) {
    const now = Date.now();
    const merge = kind !== 'other' && this.lastEdit.kind === kind && now - this.lastEdit.at < 1200;
    if (!merge) this.history.push({ items: structuredClone(this.session.items), pos: this.editor.position });
    if (this.history.length > 200) this.history.shift();
    this.future = [];
    this.lastEdit = { kind, at: now };
    const stamp = new Date().toISOString();
    for (const ch of changes) {
      const kept = new Set<string>();
      for (const op of ch.after) {
        const S = ch.seg.s + op.s, E = ch.seg.s + op.e;
        const intent: Intent = op.s === op.e ? 'insert' : op.t ? 'replace' : 'delete';
        const target = textTarget(S, E);
        const it = op.id ? this.findItem(op.id) : undefined;
        if (it) {
          kept.add(it.id);
          it.intent = intent;
          it.target = target;
          if (intent === 'delete') delete it.newText; else it.newText = op.t;
          if (it.commentOn && !op.t.includes(it.commentOn)) delete it.commentOn; // those words were retyped: the comment is about the edit now
          it.updatedAt = stamp;
        } else {
          const n = this.session.items.reduce((m, i) => Math.max(m, i.n), 0) + 1;
          const item: Item = { id: `r${n}`, n, page: currentPage(), target, intent, env: currentEnv(), createdAt: stamp, status: 'open' };
          if (intent !== 'delete') item.newText = op.t;
          this.session.items.push(item);
        }
      }
      for (const old of ch.before) {
        if (!old.id || kept.has(old.id)) continue;
        const it = this.findItem(old.id);
        if (!it) continue;
        if (it.comment) { it.intent = 'comment'; delete it.newText; delete it.commentOn; it.updatedAt = stamp; } // undone edit, but keep what was said about it
        else { this.session.items = this.session.items.filter((i) => i.id !== old.id); this.anchors.delete(old.id); }
      }
    }
    for (const j of joins) {
      const old = this.joinItemAt(j.seg.s);
      if (j.on && !old) {
        const n = this.session.items.reduce((m, i) => Math.max(m, i.n), 0) + 1;
        this.session.items.push({ id: `r${n}`, n, page: currentPage(), target: textTarget(j.seg.s, j.seg.s), intent: 'delete', paragraph: 'join', env: currentEnv(), createdAt: stamp, status: 'open' });
      } else if (!j.on && old) {
        this.session.items = this.session.items.filter((i) => i.id !== old.id);
        this.anchors.delete(old.id);
      }
    }
    this.restoreToast?.remove();
    this.restoreToast = null;
    this.hideActionbar();
    this.touch(false);
    this.rebuild();
  }

  /** The "join with the previous paragraph" item at a segment start, if any. */
  private joinItemAt(start: number): Item | undefined {
    const url = currentPage().url;
    return this.session.items.find((i) => {
      if (i.paragraph !== 'join' || i.page.url !== url) return false;
      const r = this.anchors.get(i.id)?.range;
      return !!r && rangeOffsets(r, false).start === start;
    });
  }

  private snapshot() {
    this.history.push({ items: structuredClone(this.session.items), pos: this.editor.position });
    if (this.history.length > 200) this.history.shift();
    this.future = [];
    this.lastEdit = { kind: '', at: 0 };
  }

  /**
   * Ctrl+B / I / U in the editor: toggle against what the text looks like now. On page text
   * this is a format item ("make bold"); on the reviewer's own inserted text it is part of that item.
   */
  private formatFromEditor(key: FormatKey, start: number, end: number, itemId?: string) {
    const name = { bold: 'bold', italic: 'italic', underline: 'underlined' }[key];
    const stamp = new Date().toISOString();
    if (itemId) {
      const it = this.findItem(itemId);
      const r = this.anchors.get(itemId)?.range;
      if (!it || !r) return;
      const base = currentFormat(r.endContainer)[key];
      const next = !(it.format?.[key] ?? base);
      this.snapshot();
      const f = { ...it.format };
      if (next === base) delete f[key]; else f[key] = next;
      if (Object.keys(f).length) it.format = f; else delete it.format;
      it.updatedAt = stamp;
      this.touch(false);
      this.rebuild();
      return;
    }
    invalidateTextIndex();
    const text = textIndex().text;
    while (start < end && text[start] === ' ') start++;
    while (end > start && text[end - 1] === ' ') end--;
    if (end <= start) { this.toast(`Select the text to make ${name}`); return; }
    const range = rangeFor(start, end);
    if (!range) return;
    const base = currentFormat(range.startContainer)[key];
    this.snapshot();
    const existing = this.session.items.find((i) => i.format && i.intent === 'comment' && i.target.kind === 'text' && i.target.position?.start === start && i.target.position?.end === end && i.page.url === currentPage().url);
    if (existing) {
      const f = { ...existing.format };
      if (f[key] !== undefined) delete f[key]; else f[key] = !base;
      if (Object.keys(f).length) existing.format = f;
      else if (existing.comment) delete existing.format;
      else { this.session.items = this.session.items.filter((i) => i.id !== existing.id); this.anchors.delete(existing.id); }
      existing.updatedAt = stamp;
    } else {
      const n = this.session.items.reduce((m, i) => Math.max(m, i.n), 0) + 1;
      this.session.items.push({ id: `r${n}`, n, page: currentPage(), target: textTarget(start, end), intent: 'comment', format: { [key]: !base }, env: currentEnv(), createdAt: stamp, status: 'open' });
    }
    this.touch(false);
    this.rebuild();
  }

  /** Ctrl+K in the editor: change / remove the link at the caret or selection, or link the selected text. */
  private linkFromEditor(start: number, end: number) {
    invalidateTextIndex();
    const r = rangeFor(start, Math.max(start, end));
    const at = (n?: Node | null) => (n ? (n.nodeType === 1 ? (n as Element) : n.parentElement)?.closest('a[href]') : null);
    const a = at(r?.startContainer) ?? at(r?.endContainer);
    let off: { start: number; end: number };
    let from = '';
    if (a) {
      const ar = document.createRange();
      ar.selectNodeContents(a);
      off = rangeOffsets(ar, true);
      from = a.getAttribute('href') ?? '';
    } else if (end > start) {
      off = { start, end };
      const text = textIndex().text;
      while (off.start < off.end && text[off.start] === ' ') off.start++;
      while (off.end > off.start && text[off.end - 1] === ' ') off.end--;
    } else {
      this.toast('Select the text to link, or put the caret in a link (Ctrl+K)');
      return;
    }
    const existing = this.session.items.find((i) => i.link && i.target.kind === 'text' && i.target.position?.start === off.start && i.target.position?.end === off.end);
    if (existing) { this.editItem(existing.id); return; }
    const target = textTarget(off.start, off.end);
    const range = rangeFor(off.start, off.end);
    if (!range) return;
    const anchor: Anchor = { range, start: off.start };
    this.editingAnchor = () => anchorRect(anchor);
    this.renderer.setPending(range);
    const done = () => { this.renderer.setPending(null); this.editingAnchor = null; };
    this.popover.open({
      title: from ? 'Edit link' : 'Add link',
      quote: quoted(target.quote.exact, 100),
      fields: [
        { key: 'url', label: 'Link address', value: from, placeholder: from ? 'Empty removes the link' : 'https://…', selectAll: true, rows: 1 },
        { key: 'comment', label: 'Note (optional)' },
      ],
      anchor: anchorRect(anchor),
      tags: {} as Tags,
      enterSaves: true,
      onSave: (v, ctx) => {
        done();
        const to = v.url.trim();
        if (to === from) return;
        this.addItem('comment', target, anchor, { comment: v.comment.trim() || undefined, tags: ctx.tags, link: { from, to } });
      },
      onCancel: done,
    });
  }

  private undoEdit() { this.stepHistory(this.history, this.future); }
  private redoEdit() { this.stepHistory(this.future, this.history); }

  private stepHistory(from: Array<{ items: Item[]; pos: Editor['position'] }>, to: Array<{ items: Item[]; pos: Editor['position'] }>) {
    const snap = from.pop();
    if (!snap) { this.toast(from === this.history ? 'Nothing to undo' : 'Nothing to redo'); return; }
    to.push({ items: structuredClone(this.session.items), pos: this.editor.position });
    this.lastEdit = { kind: '', at: 0 };
    this.session.items = snap.items;
    this.anchors.clear();
    this.refs.clear();
    this.touch(false);
    this.rebuild();
    this.editor.restore(snap.pos);
  }

  private commentFromEditor(start: number, end: number, ins?: InsSel) {
    if (ins) { this.editItem(ins.id, ins.sub); return; }
    if (start === end) { this.openPoint(start, 'comment'); return; }
    const range = rangeFor(start, end);
    if (!range) return;
    this.pending = { start, end, range };
    this.textAction('comment');
  }

  /** A selection made in the editor: offer Comment / Relate next to it. */
  private editorSelection(range: Range | null, ins?: InsSel) {
    if (!range || this.tool !== 'edit') { if (this.actionbar) this.hideActionbar(); return; }
    if (ins) { // inside the reviewer's own proposed text: comment on that edit (no page offsets to relate)
      this.pending = { start: 0, end: 0, range, ins };
      this.showActionbar(range, true);
      return;
    }
    invalidateTextIndex();
    const off = rangeOffsets(range, false);
    if (off.end <= off.start) { this.hideActionbar(); return; }
    this.pending = { ...off, range };
    this.showActionbar(range, true);
  }

  private applyPrefs() {
    const on = !!this.prefs.copilot;
    if (on && !this.suggester.enabled) { this.suggester.enabled = true; this.suggester.warm(); }
    this.suggester.enabled = on;
    this.toolbar.querySelector('.tool-text')?.classList.toggle('shown', !!this.prefs.legacyText);
    this.syncCopyButton();
    if (!this.prefs.legacyText && this.tool === 'text') this.setTool('edit');
  }

  private setLegacyText(on: boolean) {
    this.prefs = { ...this.prefs, legacyText: on };
    void savePrefs(this.prefs);
    this.applyPrefs();
    this.toast(on ? 'Legacy Text tool shown (T)' : 'Legacy Text tool hidden');
  }

  // ---------------------------------------------------------------- text tool

  private afterTextMouseUp(x: number, y: number, down: { x: number; y: number; blocked: boolean } | null) {
    if (!this.on || this.tool !== 'text' || this.popover.isOpen) return;
    const sel = window.getSelection();
    if (sel && sel.rangeCount && !sel.isCollapsed) {
      const range = sel.getRangeAt(0);
      if (!document.body.contains(range.commonAncestorContainer)) return;
      invalidateTextIndex();
      const off = rangeOffsets(range, false);
      if (!textIndex().text.slice(off.start, off.end).trim()) return;
      this.pending = { ...off, range: range.cloneRange() };
      this.renderer.setPending(this.pending.range);
      this.showActionbar(this.pending.range);
      return;
    }
    // A plain click (no drag) on text → a point: comment here or insert text.
    if (!down || down.blocked || Math.hypot(x - down.x, y - down.y) > 4) return;
    // Only on a line of text: margins and empty space do nothing (images, boxes → Element tool).
    const caret = textAt(x, y);
    if (!caret) {
      if (!this.hinted.has('text-empty')) { this.hinted.add('text-empty'); this.hint('Click on text to comment at that spot. For images and boxes, use Element (E).', 4000); }
      return;
    }
    invalidateTextIndex();
    const { start } = rangeOffsets(caret, false);
    this.openPoint(start, this.pointMode);
  }

  private showActionbar(range: Range, compact = false) {
    this.actionbar?.remove(); // (not hideActionbar(): that would drop the pending selection)
    const btn = (label: string, key: string, title: string, fn: () => void) => {
      const [ic, text] = label.split(':') as [IconName, string];
      const b = h('button', { title: `${title} (${key})` }, icon(ic, 15), h('span', { text }));
      b.addEventListener('mousedown', (e) => e.preventDefault()); // keep the page selection
      b.addEventListener('click', (e) => { e.preventDefault(); fn(); });
      return b;
    };
    this.actionbar = compact ? h('div', { class: 'actionbar rl' },
      btn('comment:Comment', 'Ctrl+Alt+M', this.pending?.ins ? 'Comment on these words of your edit' : 'Comment on this text', () => this.textAction('comment')),
      this.pending?.ins ? null : btn('relate:Relate', 'A', 'Move, link or match this text with something else', () => this.textAction('relate')),
    ) : h('div', { class: 'actionbar rl' },
      btn('comment:Comment', 'C', 'Comment on this text', () => this.textAction('comment')),
      btn('delete:Delete', 'D', 'Suggest deleting this text', () => this.textAction('delete')),
      btn('replace:Replace', 'R', 'Suggest replacement text', () => this.textAction('replace')),
      btn('insert:Insert', 'I', 'Insert text after the selection', () => this.textAction('insert')),
      btn('relate:Relate', 'A', 'Move, link or match this text with something else', () => this.textAction('relate')),
    );
    this.root.append(this.actionbar);
    this.positionActionbar(range);
  }

  private positionActionbar(range: Range) {
    if (!this.actionbar) return;
    const r = anchorRect({ range });
    if (!r) return;
    const w = this.actionbar.offsetWidth, ht = this.actionbar.offsetHeight;
    const left = Math.max(8, Math.min(r.left + r.width / 2 - w / 2, innerWidth - w - 8));
    const top = r.top - ht - 8 > 8 ? r.top - ht - 8 : r.bottom + 8;
    this.actionbar.style.left = `${left}px`;
    this.actionbar.style.top = `${top}px`;
  }

  private hideActionbar() {
    this.actionbar?.remove();
    this.actionbar = null;
    if (!this.popover?.isOpen) { this.pending = null; this.renderer?.setPending(null); }
  }

  private textAction(action: Intent) {
    const p = this.pending;
    if (!p) return;
    this.actionbar?.remove();
    this.actionbar = null;
    window.getSelection()?.removeAllRanges();
    if (p.ins) {
      if (action === 'comment') this.editItem(p.ins.id, p.ins.sub);
      return;
    }
    if (action === 'insert') {
      this.pending = null;
      this.renderer.setPending(null);
      this.openPoint(p.end, 'insert'); // explicit Insert from the action bar
      return;
    }
    // Comments, replacements and relations drop surrounding spaces; deletions keep them ("As everyone knows, ").
    let { start, end } = p;
    if (action !== 'delete') {
      const text = textIndex().text;
      while (start < end && text[start] === ' ') start++;
      while (end > start && text[end - 1] === ' ') end--;
    }
    const target = textTarget(start, end);
    const range = rangeFor(start, end) ?? p.range;
    const anchor: Anchor = { range, start };
    if (action === 'relate') {
      this.pending = null;
      this.renderer.setPending(null);
      this.setTool('relate');
      this.relateReturn = 'text';
      this.startRelate({ target, anchor });
      return;
    }
    this.renderer.setPending(range);
    const done = () => { this.pending = null; this.renderer.setPending(null); this.editingAnchor = null; };
    this.editingAnchor = () => anchorRect({ range });
    const spec = {
      quote: quoted(target.quote.exact, 140),
      anchor: anchorRect({ range }),
      tags: {} as Tags,
      onCancel: done,
    };
    if (action === 'delete') {
      this.popover.open({
        ...spec,
        title: 'Delete text',
        fields: [{ key: 'comment', label: 'Note (optional)', placeholder: 'e.g. delete similar ones too', rows: 2 }],
        snippets: SNIPPETS.delete,
        enterSaves: true,
        saveLabel: 'Delete',
        onSave: (v, ctx) => { done(); this.addItem('delete', target, anchor, { comment: v.comment.trim() || undefined, tags: ctx.tags }); },
      });
    } else if (action === 'replace') {
      this.popover.open({
        ...spec,
        title: 'Replace text',
        fields: [{ key: 'newText', label: 'Replace with', value: target.quote.exact, selectAll: true }, { key: 'comment', label: 'Note (optional)' }],
        onSave: (v, ctx) => { done(); this.addItem('replace', target, anchor, { newText: v.newText, comment: v.comment.trim() || undefined, tags: ctx.tags }); },
      });
    } else if (this.threads?.active && this.threads.doc && target.quote.exact.length >= 3) {
      // A page with review threads (docs/review-threads.md §6.2): a thread, or a note in this review.
      const field: Field = { key: 'comment', label: 'Comment', placeholder: 'Question or request about this text…', required: true };
      this.popover.open({
        ...spec,
        title: this.commentAs === 'thread' ? 'Start a thread' : 'Comment on text',
        modes: [
          { key: 'thread', label: 'Thread', title: 'Start a thread', saveLabel: 'Start thread', fields: [{ ...field, placeholder: 'A question or comment the agent answers in the thread…' }] },
          { key: 'item', label: 'Review note', title: 'Comment on text', fields: [field] },
        ],
        mode: this.commentAs,
        snippets: SNIPPETS.general,
        onSave: (v, ctx) => {
          done();
          this.commentAs = ctx.mode === 'item' ? 'item' : 'thread';
          if (ctx.mode === 'item') { this.addItem('comment', target, anchor, { comment: v.comment.trim(), tags: ctx.tags }); return; }
          this.threads?.add(target.quote, v.comment.trim(), tagList(ctx.tags));
        },
      });
    } else {
      this.popover.open({
        ...spec,
        title: 'Comment on text',
        fields: [{ key: 'comment', label: 'Comment', placeholder: 'Question or request about this text…', required: true }],
        snippets: SNIPPETS.general,
        onSave: (v, ctx) => { done(); this.addItem('comment', target, anchor, { comment: v.comment.trim(), tags: ctx.tags }); },
      });
    }
  }

  /** Change, delete or turn a drafted new thread into a review note. */
  private editDraft(a: PendingThreadAction) {
    const range = this.threads?.draftRange(a.key ?? '') ?? null;
    this.threads?.close();
    if (range) {
      const r = anchorRect({ range });
      if (r && (r.top < 60 || r.bottom > innerHeight - 60)) range.startContainer.parentElement?.scrollIntoView({ block: 'center' });
      this.renderer.setPending(range);
    }
    const done = () => { this.renderer.setPending(null); this.editingAnchor = null; };
    this.editingAnchor = range ? () => anchorRect({ range }) : null;
    const field: Field = { key: 'comment', label: 'Comment', value: a.text, required: true };
    const remove = () => { this.session.threadActions = (this.session.threadActions ?? []).filter((x) => x !== a); };
    this.popover.open({
      title: 'Thread draft',
      subtitle: 'not on the site yet',
      quote: quoted(a.quote ?? '', 140),
      anchor: range ? anchorRect({ range }) : null,
      tags: { question: a.tags?.includes('question') || undefined, priority: a.tags?.includes('must') ? 'must' : a.tags?.includes('nice') ? 'nice' : undefined },
      modes: [
        { key: 'thread', label: 'Thread', title: 'Thread draft', saveLabel: 'Keep draft', fields: [field] },
        { key: 'item', label: 'Review note', title: 'Make it a review note', saveLabel: 'Save note', fields: [field] },
      ],
      onCancel: done,
      onDelete: () => { done(); remove(); this.touch(); },
      onSave: (v, ctx) => {
        done();
        const text = v.comment.trim();
        if (ctx.mode === 'item') {
          if (!this.noteFromDraft(a, text, ctx.tags)) this.toast('That passage is not on the page any more, so it stays a thread draft');
          return;
        }
        Object.assign(a, { text, tags: tagList(ctx.tags), error: undefined });
        this.touch();
      },
    });
  }

  /** Keep a drafted new thread in this review instead: an ordinary comment on its passage. */
  private noteFromDraft(a: PendingThreadAction, text: string, tags: Tags): boolean {
    invalidateTextIndex();
    this.threads?.relocate();
    const range = this.threads?.draftRange(a.key ?? '');
    if (!range) return false;
    const { start, end } = rangeOffsets(range, true);
    this.session.threadActions = (this.session.threadActions ?? []).filter((x) => x !== a);
    this.addItem('comment', textTarget(start, end), { range, start }, { comment: text, tags });
    return true;
  }

  /** Thread actions not handed over yet; `savable`: those the site can take. */
  private drafts() { return (this.session.threadActions ?? []).filter(isDraft); }
  private savable() { return this.drafts().filter((a) => a.endpoint); }

  /**
   * Hand the review over: write the thread drafts to the site first, so that what the agent gets
   * points at threads it can read, then copy, download or send. The site's live reload waits until
   * all of it is done; the page may then reload, so say the result (`note`) again after that.
   */
  private async handOff(then?: (saved: FlushResult) => Promise<string | void>) {
    this.draftToast?.remove();
    this.holds++;
    this.updateBusy();
    let rebuild = false, note: string | void = undefined;
    const back = () => sendToBackground({ type: 'resume', session: this.session.id, thread: this.threads?.openThread ?? undefined, note: note || undefined }).catch(() => {});
    try {
      if (this.savable().length) await back(); // (a site that doesn't wait reloads after the first write)
      const saved = (await this.threads?.flush()) ?? { written: 0, failed: [], rebuild: false, others: [] };
      rebuild = saved.rebuild;
      note = await then?.(saved);
      if (rebuild) await back();
      else if (saved.written || saved.failed.length) await sendToBackground({ type: 'resume', cancel: true }).catch(() => {});
    } finally {
      this.flushSave();
      this.holds--;
      this.updateBusy();
    }
  }

  private saving = false;

  /** Save: write the thread drafts to the site, without copying or sending anything. */
  private async saveThreads() {
    if (this.saving || !this.savable().length) return;
    this.saving = true;
    try {
      await this.handOff(async ({ written, failed }) => {
        const msg = [written && `Saved ${written} thread change${written === 1 ? '' : 's'} to the site`,
          failed.length && `${failed.length} kept as draft${failed.length === 1 ? '' : 's'}: ${failed[0].error}`].filter(Boolean).join('. ');
        const refused = failed.filter((a) => a.op === 'add');
        this.toast(msg, refused.length ? [[refused.length === 1 ? 'Keep as a review note' : 'Keep them as review notes', () => {
          for (const a of refused) this.noteFromDraft(a, a.text ?? '', { question: a.tags?.includes('question') || undefined, priority: a.tags?.includes('must') ? 'must' : a.tags?.includes('nice') ? 'nice' : undefined });
        }]] : [], failed.length ? 15000 : 3500);
        return msg;
      });
    } finally { this.saving = false; }
  }

  private addThreadAction(a: PendingThreadAction) {
    (this.session.threadActions ??= []).push(a);
    this.restoreToast?.remove();
    this.restoreToast = null;
    this.touch(false);
    this.draftToast?.remove(); // one at a time, and gone once the drafts are handed over
    this.draftToast = a.endpoint
      ? this.toast('Draft kept in this review. Save, Copy or Send writes it to the site.', [['Save now', () => void this.saveThreads()]], 5000)
      : this.toast('Kept with your review: it goes to the agent with your next Copy or Send');
  }

  private draftToast: HTMLElement | null = null;

  /** A point in the text: insert text there, or comment on the spot (new paragraph here, …). */
  private openPoint(at: number, mode: 'insert' | 'comment') {
    const target = textTarget(at, at);
    const range = rangeFor(at, at);
    if (!range) return;
    const anchor: Anchor = { range, start: at };
    const rect = anchorRect({ range });
    this.showDraft({ src: { range }, tone: mode === 'insert' ? 'insert' : 'comment' });
    this.editingAnchor = () => anchorRect({ range });
    const done = () => this.clearDraft();
    const modes: Mode[] = [
      { key: 'comment', label: 'Comment here', title: 'Comment at this spot', fields: [
        { key: 'comment', label: 'Comment', placeholder: 'e.g. New paragraph here', required: true },
      ] },
      { key: 'insert', label: 'Insert text', title: 'Insert text', saveLabel: 'Insert', fields: [
        { key: 'newText', label: 'Text to insert', placeholder: 'Type the text to insert (include spaces as needed)', required: true },
        { key: 'comment', label: 'Note (optional)' },
      ] },
    ];
    this.popover.open({
      title: mode === 'insert' ? 'Insert text' : 'Comment at this spot',
      quote: humanTarget(target),
      modes,
      mode,
      snippets: SNIPPETS.point,
      tags: {},
      anchor: rect,
      onSave: (v, ctx) => {
        done();
        this.pointMode = ctx.mode === 'insert' ? 'insert' : 'comment';
        if (ctx.mode === 'comment') this.addItem('comment', target, anchor, { comment: v.comment.trim(), tags: ctx.tags });
        else this.addItem('insert', target, anchor, { newText: v.newText, comment: v.comment?.trim() || undefined, tags: ctx.tags });
      },
      onCancel: done,
    });
  }

  // ---------------------------------------------------------------- relate tool

  private afterRelateSourceMouseUp() {
    if (!this.on || this.tool !== 'relate' || this.relateSrc || this.popover.isOpen) return;
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount || sel.isCollapsed) return;
    const range = sel.getRangeAt(0);
    if (!document.body.contains(range.commonAncestorContainer)) return;
    invalidateTextIndex();
    const off = rangeOffsets(range, true);
    if (off.end <= off.start) return;
    sel.removeAllRanges();
    const r = rangeFor(off.start, off.end) ?? range;
    this.startRelate({ target: textTarget(off.start, off.end), anchor: { range: r, start: off.start } });
  }

  private startRelate(src: RelateSource) {
    this.relateSrc = src;
    this.hideHover();
    this.showDraft({ src: src.anchor, tone: 'relate' });
    setPageStyle('tool', CROSSHAIR_CSS);
    this.hint(`Now click where ${humanTarget(src.target, 30)} relates to: an element, an element's edge${src.target.kind === 'text' ? ', or a spot in the text' : ''}. Esc or right-click cancels.`, 0);
  }

  private cancelRelate(showHint: boolean) {
    if (!this.relateSrc) return;
    this.relateSrc = null;
    this.clearDraft();
    if (this.relateReturn) { const back = this.relateReturn; this.relateReturn = null; this.setTool(back); return; }
    setPageStyle('tool', this.tool === 'element' ? CROSSHAIR_CSS : null);
    if (showHint) this.hint('Relate cancelled. Pick a new source, or Esc to leave the tool.', 3000);
    else this.clearHint();
  }

  private pickRelateDestination(t: Element, x: number, y: number) {
    const src = this.relateSrc!;
    let dest: { target: Target; anchor: Anchor } | null = null;
    if (this.hoverGap) {
      const gap = this.hoverGap;
      dest = { target: liveGapTarget(gap), anchor: { gap } };
    } else if (src.target.kind === 'text') {
      const caret = textAt(x, y);
      if (caret && !this.inSource(caret)) {
        invalidateTextIndex();
        const { start } = rangeOffsets(caret, false);
        const range = rangeFor(start, start);
        if (range) dest = { target: textTarget(start, start), anchor: { range, start } };
      }
    }
    if (!dest) {
      if (src.anchor.el === t) { this.hint('That is the source itself: pick another destination.', 2500); return; }
      dest = { target: elementTarget(t), anchor: { el: t } };
    }
    this.hideHover();
    this.clearHint();
    this.showDraft({ src: src.anchor, dst: dest.anchor, tone: 'relate' });
    this.openRelatePopover(src, dest);
  }

  /** Is this caret inside the relation's own (text) source? */
  private inSource(caret: Range): boolean {
    const r = this.relateSrc?.anchor.range;
    if (!r || r.collapsed) return false;
    try { return r.comparePoint(caret.startContainer, caret.startOffset) === 0 && !(r.startContainer === caret.startContainer && r.startOffset === caret.startOffset) && !(r.endContainer === caret.startContainer && r.endOffset === caret.startOffset); } catch { return false; }
  }

  private relationsFor(src: Target, dst: Target): Relation[] {
    if (dst.kind === 'gap') return ['move'];
    if (dst.kind === 'text') return isPoint(dst) ? ['move', 'link'] : ['link', 'same-as'];
    // Destination is an element.
    return src.kind === 'element' ? ['swap', 'match-style', 'same-as', 'link', 'move'] : ['link', 'match-style', 'same-as', 'move'];
  }

  private relateModes(rels: Relation[], comment = ''): Mode[] {
    const placeholder: Record<Relation, string> = {
      move: 'Optional: anything to adjust when moving',
      swap: 'Optional note',
      'match-style': 'Optional: which aspects (font, colour, spacing…)',
      link: 'Optional: link text or URL details',
      'same-as': 'What should be consistent? (spacing, size, wording…)',
    };
    return rels.map((r) => ({
      key: r, label: RELATION_LABEL[r], saveLabel: 'Save',
      fields: [{ key: 'comment', label: r === 'same-as' ? 'Comment' : 'Note', value: comment, placeholder: placeholder[r], required: r === 'same-as' } satisfies Field],
    }));
  }

  private openRelatePopover(src: RelateSource, dest: { target: Target; anchor: Anchor }) {
    const rels = this.relationsFor(src.target, dest.target);
    this.editingAnchor = () => anchorRect(dest.anchor);
    const finish = () => {
      this.relateSrc = null; this.clearDraft();
      const back = this.relateReturn;
      this.relateReturn = null;
      if (back) this.setTool(back); else setPageStyle('tool', null);
    };
    this.popover.open({
      title: 'Relate',
      quote: `${cap(humanTarget(src.target, 50))}\n→ ${humanTarget(dest.target, 50)}`,
      modes: this.relateModes(rels),
      tags: {},
      anchor: anchorRect(dest.anchor),
      avoid: () => anchorRect(src.anchor),
      onSave: (v, ctx) => {
        finish();
        this.addItem('relate', src.target, src.anchor, {
          relation: ctx.mode as Relation, ref: dest.target, refAnchor: dest.anchor, comment: v.comment?.trim() || undefined, tags: ctx.tags,
        });
      },
      onCancel: () => { finish(); },
    });
  }

  // ---------------------------------------------------------------- items

  private addItem(intent: Intent, target: Target, anchor: Anchor, extra: {
    comment?: string; newText?: string; relation?: Relation; ref?: Target; refAnchor?: Anchor; tags?: Tags; link?: { from: string; to: string };
  }) {
    const n = this.session.items.reduce((m, i) => Math.max(m, i.n), 0) + 1;
    const now = new Date().toISOString();
    const item: Item = {
      id: `r${n}`,
      n,
      page: currentPage(),
      target,
      intent,
      env: currentEnv(),
      createdAt: now,
      status: 'open',
    };
    if (extra.comment) item.comment = extra.comment;
    if (extra.newText !== undefined) item.newText = extra.newText;
    if (extra.relation) { item.relation = extra.relation; item.ref = extra.ref; }
    if (extra.link) item.link = extra.link;
    if (extra.tags && (extra.tags.question || extra.tags.priority)) item.tags = extra.tags;
    this.session.items.push(item);
    this.anchors.set(item.id, anchor);
    if (extra.refAnchor) this.refs.set(item.id, extra.refAnchor);
    // The buffer is replaced as soon as this session has an item: the restore offer is moot.
    this.restoreToast?.remove();
    this.restoreToast = null;
    this.touch();
  }

  private findItem(id: string) { return this.session.items.find((i) => i.id === id); }

  /** Edit an item in the popover. `commentOn`: comment on these words of its proposed text (Edit tool selection). */
  private editItem(id: string, commentOn?: string) {
    const it = this.findItem(id);
    if (!it) return;
    const proposed = (it.intent === 'insert' || it.intent === 'replace') && it.target.kind === 'text' ? it.newText ?? '' : '';
    // The words the comment is about: the new selection, else what it was about before; the whole text means the whole edit.
    let on = proposed ? commentOn ?? it.commentOn : undefined;
    if (on && (on === proposed.trim() || !proposed.includes(on))) on = undefined;
    this.hideActionbar();
    const a = this.anchors.get(id);
    const rectFn = () => anchorRect(a) ?? this.drawer.rowRect(id);
    this.editingAnchor = rectFn;
    const t = it.target;
    const c = it.comment ?? '';
    let quote: string;
    if (it.intent === 'relate') quote = `${cap(humanTarget(t, 50))}\n→ ${it.ref ? humanTarget(it.ref, 50) : '?'}`;
    else if (t.kind === 'group') quote = t.elements.map((e) => humanTarget({ ...e, kind: 'element' }, 50)).join('\n');
    else if (t.kind === 'page') quote = `About this page as a whole: ${pagePathOf(it.page.url)}`;
    else if (on) quote = `In your ${it.intent === 'insert' ? 'inserted' : 'new'} text: ${quoted(on, 140)}`;
    else if (t.kind === 'text' && !isPoint(t)) quote = quoted(t.quote.exact, 140);
    else quote = humanTarget(t, 70);

    let fields: Field[] | undefined;
    let modes: Mode[] | undefined;
    if (it.link) fields = [{ key: 'url', label: 'Link address', value: it.link.to, placeholder: it.link.from ? 'Empty removes the link' : 'https://…', rows: 1 }, { key: 'comment', label: 'Note (optional)', value: c }];
    else if (it.intent === 'relate') modes = this.relateModes(it.ref ? this.relationsFor(t, it.ref) : [it.relation ?? 'move'], c);
    else if (proposed && commentOn !== undefined) { // asked to comment on the edit (Edit tool): the comment comes first
      fields = [{ key: 'comment', label: on ? 'Comment on these words' : 'Comment', value: c }, { key: 'newText', label: it.intent === 'insert' ? 'Text to insert' : 'Replace with', value: it.newText ?? '', required: it.intent === 'insert' }];
    }
    else if (it.intent === 'replace') fields = [{ key: 'newText', label: 'Replace with', value: it.newText ?? '' }, { key: 'comment', label: 'Note (optional)', value: c }];
    else if (it.intent === 'insert' && t.kind === 'text') fields = [{ key: 'newText', label: 'Text to insert', value: it.newText ?? '', required: true }, { key: 'comment', label: 'Note (optional)', value: c }];
    else if (it.intent === 'insert') fields = [{ key: 'comment', label: 'What should be inserted here?', value: c, required: true }];
    else if (it.intent === 'delete') fields = [{ key: 'comment', label: 'Note (optional)', value: c, rows: 2 }];
    else fields = [{ key: 'comment', label: it.format ? 'Note (optional)' : 'Comment', value: c, required: !it.format }];

    if (a && t.kind !== 'page') this.showDraft({ src: a, tone: it.intent === 'relate' ? 'relate' : 'comment' });
    this.popover.open({
      title: `Edit #${it.n}`,
      subtitle: itemTitle(it).replace(/^\S+\s/, '').replace(/ · .*$/, ''),
      quote,
      fields,
      modes,
      mode: it.relation,
      tags: it.tags ?? {},
      snippets: it.intent === 'delete' ? SNIPPETS.delete : it.intent === 'comment' ? (isPoint(t) ? SNIPPETS.point : SNIPPETS.general) : undefined,
      enterSaves: it.intent === 'delete',
      anchor: rectFn(),
      onSave: (v, ctx) => {
        this.clearDraft();
        if ('newText' in v) it.newText = v.newText;
        if (it.link && 'url' in v) it.link = { ...it.link, to: v.url.trim() };
        const cc = v.comment?.trim();
        if (cc) it.comment = cc; else delete it.comment;
        if (cc && on && (it.newText ?? '').includes(on)) it.commentOn = on; else delete it.commentOn;
        if (it.intent === 'relate' && ctx.mode) it.relation = ctx.mode as Relation;
        if (ctx.tags.question || ctx.tags.priority) it.tags = ctx.tags; else delete it.tags;
        it.updatedAt = new Date().toISOString();
        this.touch();
      },
      onCancel: () => this.clearDraft(),
      onDelete: () => { this.clearDraft(); this.deleteItem(id); },
    });
  }

  private deleteItem(id: string) {
    const it = this.findItem(id);
    if (!it) return;
    this.session.items = this.session.items.filter((i) => i.id !== id);
    this.anchors.delete(id);
    this.refs.delete(id);
    this.touch();
    this.toast(`Deleted #${it.n}`, [['Undo', () => {
      this.session.items.push(it);
      this.reanchor(it);
      this.touch();
    }]], 6000);
  }

  private clearAll() {
    this.session.items = [];
    this.session.threadActions = undefined;
    this.session.generalNote = '';
    this.session.exportedAt = undefined;
    this.anchors.clear();
    this.refs.clear();
    clearTimeout(this.saveTimer);
    this.savedId = '';
    void clearSlot(ORIGIN);
    this.refresh();
    this.toast('Review cleared');
  }

  private jumpTo(id: string) {
    const a = this.anchors.get(id);
    if (!a) return;
    const target = a.el ?? a.gap?.next ?? a.gap?.prev ?? a.gap?.parent
      ?? (a.range?.startContainer.nodeType === 3 ? a.range.startContainer.parentElement : (a.range?.startContainer as Element | undefined));
    target?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    setTimeout(() => this.renderer.flash(id), 250);
  }

  // ---------------------------------------------------------------- anchoring

  private reanchor(it: Item) {
    if (it.page.url !== currentPage().url) { this.anchors.delete(it.id); this.refs.delete(it.id); return; }
    const a = anchorTarget(it.target);
    if (a) this.anchors.set(it.id, a); else this.anchors.delete(it.id);
    if (it.ref) {
      const r = anchorTarget(it.ref);
      if (r) this.refs.set(it.id, r); else this.refs.delete(it.id);
    }
  }

  private disturbed = false;

  private onMutation(records: MutationRecord[] = []) {
    invalidateTextIndex();
    if (this.preview.disturbedBy(records)) this.disturbed = true;
    // Throttle, not debounce: a page that mutates continuously (clocks, tickers)
    // must not starve re-anchoring.
    if (this.reanchorTimer) return;
    this.reanchorTimer = window.setTimeout(() => {
      this.reanchorTimer = 0;
      if (!this.on) return;
      // Markup that the page left alone stays in place (rebuilding it would break a text
      // selection being made); clean view always rebuilds, since it hides page text.
      if (this.preview.mode === 'markup' && !this.disturbed) {
        for (const it of this.session.items) this.reanchor(it);
        this.refresh();
      } else this.rebuild();
    }, 250);
  }

  /**
   * Re-anchor every item against the page as it really is: a preview is taken out
   * first (it splits text nodes and may hide text) and put back afterwards.
   */
  private rebuild(mode: PreviewMode | null = this.preview.mode) {
    this.disturbed = false;
    if (this.preview.on) this.preview.remove();
    invalidateTextIndex();
    for (const it of this.session.items) this.reanchor(it);
    if (mode) this.applyPreview(mode);
    this.observer?.takeRecords();
    this.refresh();
  }

  private applyPreview(mode: PreviewMode) {
    const here = currentPage().url;
    this.preview.apply(mode, this.session.items.filter((i) => i.page.url === here), this.anchors);
    invalidateTextIndex();
    this.observer?.takeRecords(); // our own changes are not page changes
  }

  /** Show the review's text edits in the page: markup (struck / underlined) or clean (as if applied). */
  private setPreview(mode: PreviewMode | null, restoreTool = true) {
    const was = this.preview.mode;
    if (mode === was) return;
    if (!mode && this.tool === 'edit') { this.setTool(null); this.hint('Edit works on the live markup, so it is off now. W turns it back on.', 4000); }
    // Markup works with every tool; clean view hides text, so it is read-only.
    if (mode === 'clean') { this.toolBeforePreview = this.tool; if (this.tool) this.setTool(null); }
    this.renderer.previewMode = mode;
    this.rebuild(mode);
    const btn = this.toolbar.querySelector('.preview');
    btn?.classList.toggle('on', !!mode);
    const lbl = btn?.querySelector('.lbl');
    if (lbl) lbl.textContent = mode === 'markup' ? 'Markup' : mode === 'clean' ? 'Clean' : 'Preview';
    // (Edit needs the live markup: leaving the preview altogether doesn't bring Edit back.)
    if (was === 'clean' && restoreTool && this.toolBeforePreview && !(mode === null && this.toolBeforePreview === 'edit')) this.setTool(this.toolBeforePreview);
    if (was === 'clean') this.toolBeforePreview = null;
    if (mode === 'markup') this.hint('Markup: edits are shown in the page as you make them, and every tool still works. M again: clean view.', 5000);
    else if (mode === 'clean') this.hint('Clean view: the page as if the edits were made (read-only). M: back to the normal view. Picking a tool returns to markup.', 5000);
    else this.clearHint();
  }

  private cyclePreview() {
    const m = this.preview.mode;
    this.setPreview(m === null ? 'markup' : m === 'markup' ? 'clean' : null);
  }

  private orphaned(): Set<string> {
    const here = currentPage().url;
    return new Set(this.session.items.filter((i) => i.page.url === here && !this.anchors.has(i.id)).map((i) => i.id));
  }

  /** Current-page items in document order, then everything else by number. */
  private documentOrder(): string[] {
    invalidateTextIndex();
    textIndex();
    const keyed: Array<[string, number]> = [];
    for (const it of this.session.items) {
      const a = this.anchors.get(it.id);
      if (!a) continue;
      // Re-anchoring refreshes `start`; text ranges are measured live.
      const start = a.range ? rangeOffsets(a.range, false).start : a.start;
      if (start !== undefined) keyed.push([it.id, start]);
    }
    keyed.sort((x, y) => x[1] - y[1]);
    return keyed.map((k) => k[0]);
  }

  // ---------------------------------------------------------------- restore / persistence

  private async offerRestore() {
    const slot = await loadSlot(ORIGIN);
    if (!this.on || !hasContent(slot) || hasContent(this.session)) return;
    const status = slot.exportedAt ? 'exported ✓' : 'not exported';
    this.restoreToast = this.toast(`Restore previous review (${contents(slot)} · ${status})?`, [['Restore', () => this.restore(slot)]], 20000);
  }

  /**
   * The review saved before this one (the slot, or the one it replaced), on demand: the start-up
   * offer is a toast that's easy to miss. The review open now is saved first, so it stays one step back.
   */
  private async restorePrevious() {
    this.flushSave();
    const slot = await loadSlot(ORIGIN);
    const pick = slot && slot.id !== this.session.id && hasContent(slot) ? slot : await loadPrev(ORIGIN);
    if (!pick || pick.id === this.session.id || !hasContent(pick)) { this.toast('No earlier review saved for this site'); return; }
    const kept = hasContent(this.session) ? contents(this.session) : '';
    this.restoreToast?.remove();
    this.restore(pick);
    this.touch(false);
    if (kept) this.toast(`The review you had open (${kept}) is kept: ⋯ → Restore a previous review swaps back.`, [], 6000);
  }

  private restore(slot: Session, quiet = false) {
    this.restoreToast = null;
    this.history = [];
    this.future = [];
    invalidateTextIndex();
    this.session = slot;
    this.anchors.clear();
    this.refs.clear();
    // Rebuild, not just refresh: the markup preview must show the restored edits in the page at once.
    this.rebuild();
    const missing = this.orphaned().size;
    const other = slot.items.filter((i) => i.page.url !== currentPage().url).length;
    const notes = [missing && `${missing} not found on this page`, other && `${other} on other pages`].filter(Boolean).join(', ');
    if (quiet) return;
    this.toast(`Restored ${contents(slot)}${notes ? ` (${notes})` : ''}`);
    if (missing || other) this.toggleDrawer(true);
  }

  /** Session changed: re-render, and persist (debounced). */
  private touch(render = true) {
    this.session.updatedAt = new Date().toISOString();
    if (render && this.preview.on) this.rebuild();
    else if (render) this.refresh();
    clearTimeout(this.saveTimer);
    this.saveTimer = window.setTimeout(() => this.flushSave(), 200);
  }

  private savedId = '';

  private flushSave() {
    clearTimeout(this.saveTimer);
    this.saveTimer = 0;
    // Orphaned by an extension reload: saving can't work any more, so stop now rather than let
    // the reviewer keep editing a review that is no longer saved.
    if (!extensionAlive()) { if (this.on) this.extensionGone(); return; }
    // Only a session with items replaces the slot (design §8).
    // (Once saved it stays saved, also when its last draft has gone to the site: the slot must not bring it back.)
    if (this.session.items.length || this.session.threadActions?.length || this.savedId === this.session.id) { this.savedId = this.session.id; void saveSlot(this.session); }
  }

  private refresh() {
    const items = orderItems(this.session.items, this.documentOrder());
    this.renderer.update(this.session.items, this.anchors, this.refs);
    const th = this.threads;
    if (th?.active) th.relocate();
    const threads = th?.active && (th.doc || th.error) ? { doc: th.doc?.doc ?? '', rows: th.rows(), error: th.error || undefined, savable: this.savable().length } : null;
    this.drawer.render({ session: this.session, items, currentUrl: currentPage().url, orphaned: this.orphaned(), threads });
    const count = this.toolbar.querySelector('.count');
    if (count) count.textContent = String(this.session.items.length);
    const save = this.toolbar.querySelector('.save-threads'), drafts = this.savable().length;
    save?.classList.toggle('shown', drafts > 0);
    save?.querySelector('.lbl')?.replaceChildren(`Save ${drafts}`);
    if (this.editor?.active) this.editor.render();
    void sendToBackground({ type: 'state', on: true, count: this.session.items.length }).catch(() => {});
  }

  // ---------------------------------------------------------------- export

  private async exportAs(format: ExportFormat, dest: 'copy' | 'download', onlyNew = false) {
    await this.handOff((saved) => this.writeExport(format, dest, onlyNew, saved));
  }

  private async writeExport(format: ExportFormat, dest: 'copy' | 'download', onlyNew: boolean, saved: FlushResult): Promise<string | undefined> {
    const nowDate = new Date();
    const only = onlyNew ? new Set(this.session.items.filter(isNew).map((i) => i.id)) : undefined;
    const newActions = (this.session.threadActions ?? []).filter((a) => !a.exportedAt).length;
    if (only && !only.size && !newActions && !saved.written) { this.toast('Nothing new since the last export'); return; }
    const opts = { now: nowDate.toISOString(), order: this.documentOrder(), orphaned: this.orphaned(), only, threads: this.threadSummaries(saved.others) };
    const text = format === 'md' ? toMarkdown(this.session, opts) : format === 'txt' ? toPlainText(this.session, opts) : toJSON(this.session, opts);
    const n = only ? only.size : this.session.items.length;
    const what = `${format === 'txt' ? 'plain text' : FORMAT_LABEL[format]} · ${n}${only ? ' new' : ''} item${n === 1 ? '' : 's'}${threadsNote(saved)}`;
    let ok = false;
    let note = '';
    if (dest === 'copy') {
      ok = await this.copy(text);
      this.toast(note = ok ? `Copied ${what}` : 'Copy failed: the page blocked clipboard access. Try Download instead.');
    } else {
      const filename = exportFilename(this.session.origin, format, nowDate, only ? '-new' : '');
      const res = await sendToBackground<DownloadResult>({ type: 'download', filename, content: text, mime: MIME[format] }).catch((e) => ({ ok: false, error: String(e) }) as DownloadResult);
      ok = res.ok;
      this.toast(note = ok ? `Downloaded ${filename}${threadsNote(saved)}` : `Download failed: ${res.error ?? 'unknown error'}`);
    }
    if (ok) {
      // Export never clears the session; it only records when it happened (design §5.7).
      this.session.exportedAt = opts.now;
      for (const it of this.session.items) if (!only || only.has(it.id)) it.exportedAt = opts.now;
      for (const a of this.session.threadActions ?? []) a.exportedAt ??= opts.now;
      this.touch();
    }
    return note;
  }

  private threadSummaries(others: ThreadsSummary[] = []) {
    const s = this.threads?.summary();
    return s || others.length ? [...(s ? [s] : []), ...others] : undefined;
  }

  // ---------------------------------------------------------------- send to agent (design §14)

  private openSend() {
    this.closeMenu();
    if (this.popover.isOpen) this.popover.cancel();
    this.hideActionbar();
    void this.sendPanel.open();
  }

  private async sendToAgent(req: SendRequest): Promise<string | null> {
    // Instructions alone leave the review, its thread drafts included, where it is.
    if (req.scope === 'none') return this.deliver(req, { written: 0, failed: [], rebuild: false, others: [] });
    let err: string | null = null;
    await this.handOff(async (saved) => {
      err = await this.deliver(req, saved);
      return err ? `Not sent: ${err}` : `Sent${threadsNote(saved)}`;
    });
    return err;
  }

  private async deliver(req: SendRequest, saved: FlushResult): Promise<string | null> {
    const page = currentPage();
    const only = req.scope === 'new' ? new Set(this.session.items.filter(isNew).map((i) => i.id)) : undefined;
    const actions = (this.session.threadActions ?? []).filter((a) => !only || !a.exportedAt).length;
    const withReview = req.scope !== 'none' && ((only ? only.size : this.session.items.length) > 0 || actions > 0 || saved.written > 0 || (!only && (this.threads?.summary()?.waitingAgent ?? 0) > 0));
    const opts = { now: new Date().toISOString(), order: this.documentOrder(), orphaned: this.orphaned(), only, threads: this.threadSummaries(saved.others) };
    const prompt = composePrompt({ instructions: req.instructions, review: withReview ? toMarkdown(this.session, opts) : '', url: page.url, title: page.title });
    if (!prompt) return 'Nothing to send.';
    const res = await sendToBackground<BridgeResult<BridgeJob>>({
      type: 'bridge', op: 'send',
      body: { target: req.target.id, prompt, url: page.url, title: page.title, review: withReview ? JSON.parse(toJSON(this.session, opts)) : undefined, submit: req.submit },
    }).catch((e) => ({ ok: false, error: String(e) }) as BridgeResult<BridgeJob>);
    if (!res.ok) return res.error;
    if (withReview) {
      // Like Copy: the items are now "sent", so "new only" starts from here next time.
      this.session.exportedAt = opts.now;
      for (const it of this.session.items) if (!only || only.has(it.id)) it.exportedAt = opts.now;
      for (const a of this.session.threadActions ?? []) a.exportedAt ??= opts.now;
      this.touch();
    }
    this.toast(`Sent to ${res.data.where ?? req.target.label}${threadsNote(saved)}`, [], 5000);
    return null;
  }

  private async copy(text: string): Promise<boolean> {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch { /* fall back: needs no focus / secure context */ }
    const ta = h('textarea', { style: 'position:fixed;left:-9999px;top:0;opacity:0' });
    ta.value = text;
    this.root.append(ta);
    ta.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch { ok = false; }
    ta.remove();
    return ok;
  }

  // ---------------------------------------------------------------- viewport presets

  private frame(): [number, number] {
    return [Math.max(0, outerWidth - innerWidth), Math.max(0, outerHeight - innerHeight)];
  }

  private async setViewport(w: number, hgt: number) {
    const frame = this.frame();
    const h2 = Math.min(hgt, Math.max(400, screen.availHeight - frame[1] - 40));
    this.viewportWanted = { w, h: h2, tries: 0 };
    const res = await sendToBackground<ViewportResult>({ type: 'viewport', width: w, height: h2, frame }).catch((e) => ({ ok: false, error: String(e) }));
    if (!res.ok) { this.viewportWanted = null; this.toast(`Could not resize: ${res.error}`); return; }
    this.toast(`Viewport ${w}×${h2} (this tab now lives in its own window; “Back to the normal window” returns it)`, [], 5000);
  }

  private async correctViewport() {
    const want = this.viewportWanted;
    if (!want) return;
    if (Math.abs(innerWidth - want.w) <= 1 || want.tries >= 2) { this.viewportWanted = null; return; }
    want.tries++;
    await sendToBackground<ViewportResult>({ type: 'viewport', width: want.w, height: want.h, frame: this.frame() }).catch(() => {});
  }

  private async restoreViewport() {
    this.viewportWanted = null;
    const res = await sendToBackground<ViewportResult>({ type: 'viewport-restore' }).catch((e) => ({ ok: false, error: String(e) }));
    if (!res.ok) this.toast(`Could not restore the window: ${res.error}`);
  }
}
