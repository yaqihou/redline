// Editor popover, positioned next to its target. Supports:
// - modes: a segmented switch (e.g. "Insert text" | "Comment here", relation verbs)
// - tags: ❓ Question, ‼ Must / Nice
// - snippets: one-click comment phrases
// - enterSaves: Enter saves (Shift+Enter = newline), for note-only popovers

import type { Tags } from '../core/types';
import { h, isMac, isSubmitKey, withKey } from './dom';

export interface Field {
  key: string;
  label: string;
  value?: string;
  placeholder?: string;
  required?: boolean;
  selectAll?: boolean;
  rows?: number;
}

export interface Mode {
  key: string;
  label: string;
  title?: string;
  fields: Field[];
  saveLabel?: string;
}

export interface SaveContext { mode?: string; tags: Tags }

export interface PopoverSpec {
  title: string;
  subtitle?: string;
  quote?: string;
  fields?: Field[];
  modes?: Mode[];
  mode?: string;
  tags?: Tags;               // present → show tag chips (initial values)
  snippets?: string[];       // shown under the "comment" field
  enterSaves?: boolean;
  saveLabel?: string;
  anchor: DOMRect | null;
  /** Another rect to keep visible if possible (a relation's source). */
  avoid?: () => DOMRect | null;
  onSave(values: Record<string, string>, ctx: SaveContext): void;
  onCancel(): void;
  onDelete?(): void;
}

export const SNIPPETS = {
  general: ['Typo', 'Unclear: please rephrase', 'Tone: too formal', 'Too much spacing', 'Not enough spacing', 'Misaligned', 'Make consistent with the rest', 'Remove this'],
  delete: ['Delete similar ones too', 'Redundant', 'Off-topic'],
  point: ['New paragraph here', 'Join with the next paragraph', 'Add an example here', 'Add a link here'],
};

export class Popover {
  private el: HTMLElement | null = null;
  private spec: PopoverSpec | null = null;
  private inputs = new Map<string, HTMLTextAreaElement>();
  private initial = new Map<string, string>();
  private mode?: string;
  private tags: Tags = {};
  private fieldsBox: HTMLElement | null = null;

  /** `onClose`: called whenever the popover closes (saved, cancelled or replaced). */
  constructor(private root: ShadowRoot, private onClose: () => void = () => {}) {}

  get isOpen() { return !!this.el; }
  get currentMode() { return this.mode; }

  /** True when the user typed something we'd lose by closing. */
  isDirty(): boolean {
    for (const [k, ta] of this.inputs) if (ta.value !== (this.initial.get(k) ?? '')) return true;
    return false;
  }

  private fieldsFor(): Field[] {
    const s = this.spec!;
    if (s.modes) return (s.modes.find((m) => m.key === this.mode) ?? s.modes[0]).fields;
    return s.fields ?? [];
  }

  open(spec: PopoverSpec) {
    this.close(false);
    this.spec = spec;
    this.mode = spec.modes ? (spec.mode ?? spec.modes[0].key) : undefined;
    this.tags = { ...(spec.tags ?? {}) };
    this.fieldsBox = h('div', { class: 'fields' });
    const titleEl = h('span', { class: 'ptitle-text', text: spec.title });
    this.el = h('div', { class: 'popover rl', role: 'dialog' },
      h('div', { class: 'ptitle' }, titleEl, spec.subtitle ? h('span', { class: 'muted', text: spec.subtitle }) : null),
      spec.modes ? this.modeSwitch(spec.modes, titleEl) : null,
      spec.quote !== undefined ? h('div', { class: 'quote', text: spec.quote || 'this spot' }) : null,
      this.fieldsBox,
      h('div', { class: 'row' },
        spec.tags ? this.tagRow() : h('span', { class: 'tags' }),
        spec.onDelete ? h('button', { class: 'btn ghost danger', text: 'Delete', title: 'Delete this item', onclick: () => { const d = spec.onDelete!; this.close(false); d(); } }) : null,
        h('button', { class: 'btn ghost', text: 'Cancel', title: 'Esc', onclick: () => this.cancel() }),
        h('button', { class: 'btn primary save', title: spec.enterSaves ? 'Enter' : `${isMac ? '⌘' : 'Ctrl'}+Enter`, onclick: () => this.save() }, ...withKey(this.saveLabel(), spec.enterSaves)),
      ),
    );
    // Anywhere in the card, not only in the text box (a chip or a tab may have the focus).
    this.el.addEventListener('keydown', (e) => { if (isSubmitKey(e)) { e.preventDefault(); e.stopPropagation(); this.save(); } });
    this.root.append(this.el);
    this.renderFields();
    this.el.classList.toggle('wide', (spec.modes?.length ?? 0) > 3);
    this.position(spec.anchor);
  }

  private saveLabel(): string {
    const s = this.spec!;
    return s.modes?.find((m) => m.key === this.mode)?.saveLabel ?? s.saveLabel ?? 'Save';
  }

  private modeSwitch(modes: Mode[], titleEl: HTMLElement): HTMLElement {
    const bar = h('div', { class: 'modes', role: 'tablist' });
    for (const m of modes) {
      const b = h('button', { class: 'mode' + (m.key === this.mode ? ' on' : ''), role: 'tab', text: m.label, 'data-mode': m.key });
      b.addEventListener('click', () => {
        if (this.mode === m.key) return;
        // Carry over text the user typed into a field with the same key.
        const keep = new Map([...this.inputs].map(([k, ta]) => [k, ta.value]));
        this.mode = m.key;
        bar.querySelectorAll('.mode').forEach((x) => x.classList.toggle('on', (x as HTMLElement).dataset.mode === m.key));
        if (m.title) titleEl.textContent = m.title;
        this.renderFields(keep);
        this.el?.querySelector('.save')?.replaceChildren(...withKey(this.saveLabel(), this.spec?.enterSaves));
      });
      bar.append(b);
    }
    return bar;
  }

  private renderFields(keep?: Map<string, string>) {
    const spec = this.spec!;
    this.inputs.clear();
    this.initial.clear();
    const fields = this.fieldsFor();
    const nodes = fields.map((f) => {
      const ta = h('textarea', { placeholder: f.placeholder ?? '', value: keep?.get(f.key) ?? f.value ?? '', 'data-key': f.key });
      if (f.rows) ta.rows = f.rows;
      ta.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && spec.enterSaves && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.isComposing) { e.preventDefault(); this.save(); }
      });
      this.inputs.set(f.key, ta);
      this.initial.set(f.key, f.value ?? '');
      const snips = f.key === 'comment' && spec.snippets?.length ? this.snippetRow(spec.snippets, ta) : null;
      // One field: its placeholder says enough. Several: label them.
      if (fields.length === 1 && !ta.placeholder) ta.placeholder = f.label;
      return h('div', { class: 'field' }, fields.length > 1 ? h('label', { text: f.label }) : null, ta, snips);
    });
    this.fieldsBox!.replaceChildren(...nodes);
    const first = this.inputs.get(fields[0]?.key);
    if (first) {
      first.focus({ preventScroll: true });
      if (fields[0].selectAll) first.select();
      else first.setSelectionRange(first.value.length, first.value.length);
    }
  }

  /** Quick phrases, offered only while the field is empty (they get out of the way once you type). */
  private snippetRow(snippets: string[], ta: HTMLTextAreaElement): HTMLElement {
    const row = h('div', { class: 'snippets' });
    const sync = () => { row.style.display = ta.value.trim() ? 'none' : ''; };
    ta.addEventListener('input', sync);
    queueMicrotask(sync);
    row.append(...snippets.slice(0, 4).map((s) => {
      const b = h('button', { class: 'chip', text: s, title: 'Add to comment' });
      b.addEventListener('mousedown', (e) => e.preventDefault()); // keep textarea focus
      b.addEventListener('click', () => {
        const v = ta.value.trimEnd();
        ta.value = v ? `${v}${/[.!?:]$/.test(v) ? '' : '.'} ${s}` : s;
        ta.focus({ preventScroll: true });
        ta.setSelectionRange(ta.value.length, ta.value.length);
        sync();
      });
      return b;
    }));
    return row;
  }

  private tagRow(): HTMLElement {
    const chip = (label: string, title: string, on: () => boolean, toggle: () => void) => {
      const b = h('button', { class: 'chip tag' + (on() ? ' on' : ''), text: label, title });
      b.addEventListener('mousedown', (e) => e.preventDefault());
      b.addEventListener('click', () => { toggle(); row.querySelectorAll<HTMLElement>('.tag').forEach((x) => x.dispatchEvent(new Event('sync'))); });
      b.addEventListener('sync', () => b.classList.toggle('on', on()));
      return b;
    };
    const row = h('span', { class: 'tags' },
      chip('?', 'Question: expects an answer, not a code change', () => !!this.tags.question, () => { this.tags.question = !this.tags.question; }),
      chip('Must', 'Must fix', () => this.tags.priority === 'must', () => { this.tags.priority = this.tags.priority === 'must' ? undefined : 'must'; }),
      chip('Nice', 'Nice to have (optional)', () => this.tags.priority === 'nice', () => { this.tags.priority = this.tags.priority === 'nice' ? undefined : 'nice'; }),
    );
    return row;
  }

  setMode(key: string) {
    (this.el?.querySelector(`.mode[data-mode="${key}"]`) as HTMLElement | null)?.click();
  }

  position(anchor: DOMRect | null) {
    if (!this.el) return;
    const vw = window.innerWidth, vh = window.innerHeight;
    const w = this.el.offsetWidth || 320, ht = this.el.offsetHeight || 180;
    let left: number, top: number;
    if (!anchor) { left = (vw - w) / 2; top = (vh - ht) / 3; }
    else {
      left = Math.min(Math.max(8, anchor.left), vw - w - 8);
      const below = anchor.bottom + 8, above = anchor.top - ht - 8;
      const fits = (t: number) => t >= 8 && t + ht <= vh - 8;
      const avoid = this.spec?.avoid?.();
      const clear = (t: number) => !avoid || avoid.bottom < t || avoid.top > t + ht || avoid.right < left || avoid.left > left + w;
      // Prefer below, then above; keep clear of the avoided rect when either side allows it.
      const order = [below, above].filter(fits);
      top = order.find(clear) ?? order[0] ?? Math.min(vh - ht - 8, Math.max(8, below));
      if (avoid && !clear(top)) {
        // Neither side is clear: slide sideways, next to the anchor.
        const right = anchor.right + 12, leftSide = anchor.left - w - 12;
        if (right + w <= vw - 8) left = right; else if (leftSide >= 8) left = leftSide;
        top = Math.min(Math.max(8, anchor.top), vh - ht - 8);
      }
    }
    this.el.style.left = `${left}px`;
    this.el.style.top = `${top}px`;
  }

  contains(n: EventTarget | null): boolean {
    return !!this.el && n instanceof Node && this.el.contains(n);
  }

  pulse() {
    this.el?.animate([{ transform: 'translateX(0)' }, { transform: 'translateX(-6px)' }, { transform: 'translateX(6px)' }, { transform: 'translateX(0)' }], { duration: 220 });
    const first = this.inputs.values().next().value as HTMLTextAreaElement | undefined;
    first?.focus({ preventScroll: true });
  }

  save() {
    if (!this.spec) return;
    const values: Record<string, string> = {};
    for (const f of this.fieldsFor()) {
      const v = this.inputs.get(f.key)!.value;
      if (f.required && !v.trim()) { this.inputs.get(f.key)!.focus(); this.pulse(); return; }
      values[f.key] = v;
    }
    const s = this.spec;
    const ctx: SaveContext = { mode: this.mode, tags: { ...this.tags } };
    if (!ctx.tags.question) delete ctx.tags.question;
    if (!ctx.tags.priority) delete ctx.tags.priority;
    this.close(false);
    s.onSave(values, ctx);
  }

  cancel() { this.close(true); }

  close(notify = true) {
    const s = this.spec;
    this.el?.remove();
    this.el = null;
    this.spec = null;
    this.inputs.clear();
    if (notify && s) s.onCancel();
    this.onClose();
  }
}
