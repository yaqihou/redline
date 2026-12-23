// Copilot suggestions (design §16), off until the person turns them on: after a pause in typing, the
// words around the caret go to the local bridge, which asks GitHub's Copilot language server; the
// answer is shown in grey and Tab takes it. The Edit tool draws its own (editor.ts); this file asks,
// shows suggestions in the text boxes of our cards, and has the panel that turns the feature on.

import { noteContext, typedInto, type SuggestContext } from '../core/suggest';
import { h } from './dom';
import { sendToBackground, type BridgeResult, type CopilotLogin, type CopilotStatus, type Suggestion } from './messages';

const PAUSE_MS = 300;

export interface SuggestHost {
  root: ShadowRoot;
  /** Remember the choice (it holds for all sites). */
  setEnabled(on: boolean): void;
  openSetup(): void;
  toast(msg: string, actions?: Array<[string, () => void]>, ms?: number): void;
}

type Bridge = { op: 'copilot' } | { op: 'copilot-login' } | { op: 'complete'; body: SuggestContext } | { op: 'complete-accept'; body: { id: string } };
const ask = <T>(m: Bridge) => sendToBackground<BridgeResult<T>>({ type: 'bridge', ...m })
  .catch((e) => ({ ok: false, error: String(e) }) as BridgeResult<T>);

export class Suggester {
  enabled = false;
  private timer = 0;
  private seq = 0;
  /** After an error: quiet until the page is reviewed again, rather than one message per pause. */
  private failed = false;
  private ghost: { ta: HTMLTextAreaElement; el: HTMLElement; text: string; id: string } | null = null;
  private panel: HTMLElement | null = null;
  private pollTimer = 0;

  constructor(private host: SuggestHost) {
    host.root.addEventListener('input', this.onInput);
    host.root.addEventListener('keydown', this.onKey as EventListener, true);
    host.root.addEventListener('focusout', this.onBlur);
  }

  destroy() {
    this.cancel();
    this.dismiss();
    this.closePanel();
    this.host.root.removeEventListener('input', this.onInput);
    this.host.root.removeEventListener('keydown', this.onKey as EventListener, true);
    this.host.root.removeEventListener('focusout', this.onBlur);
  }

  /** Start the language server now, so that the first suggestion doesn't wait for it (it takes seconds). */
  warm() { if (this.enabled) void ask({ op: 'copilot' }); }

  /** Forget the request under way. */
  cancel() { clearTimeout(this.timer); this.seq++; }

  /** Ask once the person pauses. `show` gets a suggestion only if nothing was typed or moved since. */
  request(context: () => SuggestContext | null, show: (text: string, id: string) => void) {
    this.cancel();
    if (!this.enabled || this.failed) return;
    const seq = this.seq;
    this.timer = window.setTimeout(async () => {
      const body = context();
      if (!body) return;
      const res = await ask<Suggestion>({ op: 'complete', body });
      if (seq !== this.seq || !this.enabled) return;
      if (!res.ok) {
        this.failed = true;
        this.host.toast(`Copilot suggestions paused: ${res.error}`, [['Check', () => void this.openPanel()]], 8000);
        return;
      }
      if (res.data.text) show(res.data.text, res.data.id);
    }, PAUSE_MS);
  }

  /** Tell Copilot its suggestion was used (it asks its clients to). */
  accepted(id: string) { if (id) void ask({ op: 'complete-accept', body: { id } }); }

  // ------------------------------------------------------------------ text boxes in our cards

  private onInput = (e: Event) => {
    const ta = e.target;
    if (!(ta instanceof HTMLTextAreaElement) || ta.classList.contains('ime')) return;
    const old = this.ghost;
    const typed = old?.ta === ta && e instanceof InputEvent && e.inputType === 'insertText' ? typedInto(old.text, e.data ?? '') : null;
    this.dismiss();
    this.cancel();
    if ((e as InputEvent).isComposing || !this.atEnd(ta)) return;
    if (typed && old) { this.show(ta, typed, old.id); return; }
    this.request(() => this.noteContext(ta), (text, id) => { if (ta.isConnected && this.atEnd(ta)) this.show(ta, text, id); });
  };

  private atEnd(ta: HTMLTextAreaElement) {
    return this.host.root.activeElement === ta && ta.selectionStart === ta.value.length && ta.selectionEnd === ta.value.length;
  }

  private noteContext(ta: HTMLTextAreaElement): SuggestContext | null {
    const card = ta.closest('.popover');
    const label = ta.dataset.key === 'newText' ? 'Better wording' : ta.classList.contains('instructions') ? 'Instructions for the coding agent' : card?.classList.contains('threadp') ? 'Reply' : 'Comment';
    const said = [...card?.querySelectorAll('.tmsg .ttext') ?? []].pop()?.textContent ?? '';
    const quote = [card?.querySelector('.quote')?.textContent ?? '', said].filter(Boolean).join(' / ');
    return noteContext(document.title, quote, label, ta.value);
  }

  private onKey = (e: KeyboardEvent) => {
    const g = this.ghost;
    if (!g || e.target !== g.ta) return;
    if (e.key === 'Tab' && !e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey) {
      e.preventDefault();
      e.stopPropagation();
      this.dismiss();
      g.ta.setRangeText(g.text, g.ta.value.length, g.ta.value.length, 'end');
      this.accepted(g.id);
      g.ta.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    } else if (/^(Arrow|Home|End|Page|Backspace|Delete|Enter)/.test(e.key)) this.dismiss();
  };

  private onBlur = () => { this.dismiss(); };

  /** Grey text after what was typed: a copy of the text box on top of it, its typed part invisible. */
  private show(ta: HTMLTextAreaElement, text: string, id: string) {
    const cs = getComputedStyle(ta);
    const el = h('div', { class: 'ghost-box', 'aria-hidden': 'true' },
      h('span', { class: 'typed', text: ta.value }), h('span', { class: 'ghost', text }), h('kbd', { class: 'ghost-key', text: 'Tab' }));
    for (const p of ['font', 'letterSpacing', 'padding', 'borderWidth', 'textAlign'] as const) el.style[p] = cs[p];
    el.style.left = `${ta.offsetLeft}px`;
    el.style.top = `${ta.offsetTop}px`;
    el.style.width = `${ta.offsetWidth}px`;
    ta.after(el);
    const need = Math.min(el.offsetHeight, 260);
    if (need > ta.offsetHeight) ta.style.height = `${need}px`;
    el.style.height = `${ta.offsetHeight}px`;
    el.scrollTop = ta.scrollTop;
    this.ghost = { ta, el, text, id };
  }

  /** Take the grey text away (Esc). True when there was some. */
  dismiss(): boolean {
    const g = this.ghost;
    this.ghost = null;
    g?.el.remove();
    return !!g;
  }

  // ------------------------------------------------------------------ turning it on

  get panelOpen() { return !!this.panel; }

  closePanel() {
    clearTimeout(this.pollTimer);
    this.panel?.remove();
    this.panel = null;
  }

  turnOff() {
    this.enabled = false;
    this.cancel();
    this.dismiss();
    this.host.setEnabled(false);
    this.host.toast('Copilot suggestions are off. Nothing more is sent to GitHub.');
  }

  /** Say what is sent and to whom; only "Turn on" starts anything. */
  openPanel() {
    this.closePanel();
    const status = h('div', { class: 'cstatus', role: 'status' });
    const on = h('button', { class: 'btn primary save', text: 'Turn on', onclick: () => void this.connect(status, on) });
    this.panel = h('div', { class: 'popover copilotp rl', role: 'dialog', 'aria-label': 'Copilot suggestions' },
      h('div', { class: 'ptitle' }, h('span', { class: 'ptitle-text', text: 'Copilot suggestions' }), h('span', { class: 'muted', text: 'optional' })),
      h('p', { text: 'While you type, GitHub Copilot suggests how to go on, in grey. Tab takes it; keep typing or press Esc to ignore it.' }),
      h('p', { class: 'cwarn' }, h('b', { text: 'This sends text to GitHub. ' }),
        'When you pause: up to 4,000 characters before the caret and 1,000 after it, the page title, and for a comment or reply the passage and the last message. It goes through your Redline bridge, under your GitHub account. Leave it off for pages you may not share.'),
      status,
      h('div', { class: 'row' }, h('span', { class: 'tags' }), h('button', { class: 'btn ghost', text: 'Cancel', title: 'Esc', onclick: () => this.closePanel() }), on),
    );
    this.host.root.append(this.panel);
    this.panel.style.left = `${Math.max(8, innerWidth - this.panel.offsetWidth - 16)}px`;
    this.panel.style.top = `${Math.max(8, innerHeight - this.panel.offsetHeight - 72)}px`;
    on.focus({ preventScroll: true });
  }

  private async connect(status: HTMLElement, btn: HTMLButtonElement) {
    const say = (...c: Array<Node | string>) => { status.replaceChildren(...c); this.place(); };
    btn.disabled = true;
    say('Asking the bridge…');
    const res = await ask<CopilotStatus>({ op: 'copilot' });
    if (!status.isConnected) return;
    btn.disabled = false;
    if (!res.ok) {
      say(h('span', { class: 'err', text: res.error }), ...(res.setup ? [' ', h('button', { class: 'linkish', text: 'Set up the bridge…', onclick: () => this.host.openSetup() })] : []));
      return;
    }
    const s = res.data;
    if (s.state === 'ready') return this.ready(s.user);
    if (s.state !== 'signed-out') { say(h('span', { class: 'err', text: s.message ?? 'Copilot is not available.' })); return; }
    btn.disabled = true;
    const login = await ask<CopilotLogin>({ op: 'copilot-login' });
    if (!status.isConnected) return;
    if (!login.ok) { btn.disabled = false; say(h('span', { class: 'err', text: login.error })); return; }
    if (login.data.state === 'ready') return this.ready();
    const { user_code: code = '', url = '' } = login.data;
    if (!/^https:\/\//.test(url)) { btn.disabled = false; say(h('span', { class: 'err', text: 'The bridge gave no sign-in address.' })); return; }
    const copy = h('button', { class: 'linkish', text: 'Copy', onclick: () => void navigator.clipboard.writeText(code).then(() => { copy.textContent = 'Copied'; }, () => {}) });
    say('Sign in to GitHub with this code: ', h('b', { class: 'code', text: code }), ' ', copy, h('br'),
      h('a', { href: url, target: '_blank', rel: 'noreferrer', text: 'Open GitHub ↗' }), ' Waiting for you to finish there…');
    const poll = async () => {
      const r = await ask<CopilotStatus>({ op: 'copilot' });
      if (!status.isConnected) return;
      if (r.ok && r.data.state === 'ready') return this.ready(r.data.user);
      if (r.ok && r.data.state === 'no-access') { btn.disabled = false; say(h('span', { class: 'err', text: r.data.message ?? '' })); return; }
      this.pollTimer = window.setTimeout(poll, 2500);
    };
    this.pollTimer = window.setTimeout(poll, 2500);
  }

  private place() {
    if (this.panel) this.panel.style.top = `${Math.max(8, innerHeight - this.panel.offsetHeight - 72)}px`;
  }

  private ready(user?: string) {
    this.closePanel();
    this.enabled = true;
    this.failed = false;
    this.host.setEnabled(true);
    this.host.toast(`Copilot suggestions are on${user ? ` (${user})` : ''}: pause while typing, Tab takes one. ⋯ turns them off.`, [], 6000);
  }
}
