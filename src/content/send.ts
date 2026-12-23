// Send to agent (design §14): pick where the review goes (an agent running in tmux,
// a session of a configured messaging tool, or a new agent for this site's project), add instructions for this
// send, and hand it to the local Redline bridge through the service worker.

import { SEND_SNIPPETS, rememberInstruction } from '../core/send';
import { h, isMac, isSubmitKey, withKey } from './dom';
import { sendToBackground, type BridgeResult, type BridgeTarget, type BridgeTargets } from './messages';

export type SendScope = 'all' | 'new' | 'none';

export interface SendRequest { target: BridgeTarget; instructions: string; scope: SendScope; submit: boolean }

export interface SendHost {
  root: ShadowRoot;
  origin(): string;
  pageUrl(): string;
  counts(): { all: number; fresh: number };
  /** Send it; resolve to an error message, or null when it went out. */
  send(req: SendRequest): Promise<string | null>;
  /** Open the help page at the bridge setup section. */
  openSetup(): void;
  onClose(): void;
}

interface Memory { targets?: Record<string, string>; recent?: string[]; submit?: boolean; scope?: SendScope }
const KEY = 'redline:agent';

async function loadMemory(): Promise<Memory> {
  try { return ((await chrome.storage.local.get(KEY))[KEY] as Memory | undefined) ?? {}; } catch { return {}; }
}
async function saveMemory(m: Memory) {
  try { await chrome.storage.local.set({ [KEY]: m }); } catch { /* ignore */ }
}

export class SendPanel {
  private el: HTMLElement | null = null;
  private targets: BridgeTarget[] = [];
  private mem: Memory = {};
  private busy = false;

  constructor(private host: SendHost) {}

  get isOpen() { return !!this.el; }

  /** Typed instructions we'd lose by closing. */
  isDirty(): boolean { return !!this.el?.querySelector<HTMLTextAreaElement>('textarea')?.value.trim(); }

  /** Ctrl+Enter while the focus is outside the panel. */
  submit() { this.el?.querySelector<HTMLButtonElement>('.save')?.click(); }

  close() {
    if (!this.el) return;
    this.el.remove();
    this.el = null;
    this.host.onClose();
  }

  async open() {
    if (this.el) { this.close(); return; }
    this.mem = await loadMemory();
    const { all, fresh } = this.host.counts();

    const select = h('select', { class: 'target', 'aria-label': 'Where to send' });
    const detail = h('div', { class: 'tdetail muted' });
    const refresh = h('button', { class: 'btn ghost icon-btn', text: '↻', title: 'Refresh the list (agents started since)', onclick: () => void this.load(select, detail, status) });
    const scopeDefault: SendScope = !all ? 'none' : this.mem.scope === 'new' && fresh ? 'new' : 'all';
    const scope = h('div', { class: 'modes', role: 'radiogroup', 'aria-label': 'What to send' });
    const scopeBtn = (key: SendScope, label: string, title: string, disabled = false) => {
      const b = h('button', { class: 'mode' + (key === scopeDefault ? ' on' : ''), role: 'radio', text: label, title, 'data-scope': key, disabled });
      b.addEventListener('click', () => scope.querySelectorAll('.mode').forEach((x) => x.classList.toggle('on', x === b)));
      return b;
    };
    scope.append(
      scopeBtn('all', `Review (${all})`, 'All items, and the thread drafts', !all),
      scopeBtn('new', `New only (${fresh})`, 'Items added or edited since the last copy / send', !fresh),
      scopeBtn('none', 'Instructions only', 'Send only what you type below'),
    );
    const ta = h('textarea', { class: 'instructions', rows: '3', placeholder: 'Instructions for this send (optional): what to do with the review, or a new request' }) as HTMLTextAreaElement;
    const chips = h('div', { class: 'snippets' });
    const phrases = [...(this.mem.recent ?? []), ...SEND_SNIPPETS.filter((s) => !(this.mem.recent ?? []).includes(s))].slice(0, 6);
    const syncChips = () => { chips.style.display = ta.value.trim() ? 'none' : ''; };
    chips.append(...phrases.map((s) => {
      const b = h('button', { class: 'chip', text: s.length > 48 ? s.slice(0, 46) + '…' : s, title: s });
      b.addEventListener('mousedown', (e) => e.preventDefault());
      b.addEventListener('click', () => { ta.value = s; ta.focus({ preventScroll: true }); syncChips(); });
      return b;
    }));
    ta.addEventListener('input', syncChips);
    const submit = h('input', { type: 'checkbox', class: 'submit' }) as HTMLInputElement;
    submit.checked = this.mem.submit !== false;
    const submitRow = h('label', { class: 'check', title: 'Off: the text is pasted into the agent, and you press Enter yourself' }, submit, h('span', { text: 'Press Enter after pasting' }));
    const status = h('div', { class: 'status', role: 'status' });
    const sendBtn = h('button', { class: 'btn primary save', title: `${isMac ? '⌘' : 'Ctrl'}+Enter`, onclick: () => void this.send(select, scope, ta, submit, status, sendBtn) }, ...withKey('Send'));

    this.el = h('div', { class: 'popover sendp rl', role: 'dialog', 'aria-label': 'Send to your agent' },
      h('div', { class: 'ptitle' }, h('span', { class: 'ptitle-text', text: 'Send to your agent' }), h('span', { class: 'muted', text: 'via the Redline bridge' })),
      h('div', { class: 'field' }, h('label', { text: 'To' }), h('div', { class: 'trow' }, select, refresh), detail, submitRow),
      h('div', { class: 'field' }, h('label', { text: 'What' }), scope),
      h('div', { class: 'field' }, h('label', { text: 'Instructions' }), ta, chips),
      status,
      h('div', { class: 'row' }, h('span', { class: 'tags' }),
        h('button', { class: 'btn ghost', text: 'Cancel', title: 'Esc', onclick: () => this.close() }),
        sendBtn),
    );
    this.el.addEventListener('keydown', (e) => {
      if (isSubmitKey(e)) { e.preventDefault(); e.stopPropagation(); sendBtn.click(); }
    });
    select.addEventListener('change', () => this.describe(select, detail, submitRow));
    this.host.root.append(this.el);
    this.el.style.left = `${Math.max(8, innerWidth - this.el.offsetWidth - 16)}px`;
    this.el.style.top = `${Math.max(8, innerHeight - this.el.offsetHeight - 72)}px`;
    ta.focus({ preventScroll: true });
    await this.load(select, detail, status, submitRow);
  }

  private async load(select: HTMLSelectElement, detail: HTMLElement, status: HTMLElement, submitRow?: HTMLElement) {
    status.replaceChildren(h('span', { class: 'muted', text: 'Asking the bridge…' }));
    const res = await sendToBackground<BridgeResult<BridgeTargets>>({ type: 'bridge', op: 'targets', url: this.host.pageUrl() })
      .catch((e) => ({ ok: false, error: String(e) }) as BridgeResult<BridgeTargets>);
    if (!this.el) return;
    if (!res.ok) { this.showError(status, res.error, res.setup); return; }
    status.replaceChildren();
    this.targets = res.data.targets;
    const remembered = this.mem.targets?.[this.host.origin()];
    const pick = [remembered, res.data.suggested].find((id) => id && this.targets.some((t) => t.id === id && !t.disabled))
      ?? this.targets.find((t) => !t.disabled)?.id ?? '';
    const groups = new Map<string, HTMLOptGroupElement>();
    select.replaceChildren();
    for (const t of this.targets) {
      let g = groups.get(t.group);
      if (!g) { g = h('optgroup', { label: t.group }) as HTMLOptGroupElement; groups.set(t.group, g); select.append(g); }
      const o = h('option', { value: t.id, text: t.label + (t.in_project ? '  ★' : ''), disabled: !!t.disabled, title: t.disabled ?? t.detail ?? '' }) as HTMLOptionElement;
      g.append(o);
    }
    if (!this.targets.length) select.append(h('option', { value: '', text: 'No agents found: start one in tmux, or set up a project', disabled: true }));
    select.value = pick;
    this.describe(select, detail, submitRow ?? this.el.querySelector('.check') as HTMLElement);
  }

  private describe(select: HTMLSelectElement, detail: HTMLElement, submitRow: HTMLElement) {
    const t = this.targets.find((x) => x.id === select.value);
    // Cut long paths at the start (CSS direction: rtl); the LRM marks keep "~/" in place.
    detail.textContent = t ? '\u200e' + (t.detail ?? '') + (t.in_project ? ' · this site\'s project' : '') + '\u200e' : '';
    submitRow.style.display = t?.kind === 'pane' ? '' : 'none';
  }

  private showError(status: HTMLElement, error: string, setup?: boolean) {
    status.replaceChildren(h('span', { class: 'err', text: error }));
    if (setup) status.append(h('button', { class: 'linkish', text: 'Set up the bridge…', onclick: () => this.host.openSetup() }));
  }

  private async send(select: HTMLSelectElement, scope: HTMLElement, ta: HTMLTextAreaElement, submit: HTMLInputElement, status: HTMLElement, btn: HTMLButtonElement) {
    if (this.busy) return;
    const target = this.targets.find((t) => t.id === select.value && !t.disabled);
    if (!target) { this.showError(status, 'Choose where to send it.'); return; }
    const sc = ((scope.querySelector('.mode.on') as HTMLElement | null)?.dataset.scope ?? 'all') as SendScope;
    const instructions = ta.value.trim();
    if (sc === 'none' && !instructions) { this.showError(status, 'Type the instructions to send.'); ta.focus(); return; }
    this.busy = true;
    btn.disabled = true;
    status.replaceChildren(h('span', { class: 'muted', text: 'Sending…' }));
    const err = await this.host.send({ target, instructions, scope: sc, submit: submit.checked });
    this.busy = false;
    btn.disabled = false;
    if (err) { this.showError(status, err); return; }
    this.mem = {
      ...this.mem,
      targets: { ...this.mem.targets, [this.host.origin()]: target.id },
      recent: rememberInstruction(this.mem.recent ?? [], instructions),
      submit: submit.checked,
      scope: sc === 'none' ? this.mem.scope : sc,
    };
    void saveMemory(this.mem);
    this.close();
  }
}
