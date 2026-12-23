// Tiny element factory for our shadow-DOM UI.

export const isMac = /Mac/.test(navigator.platform);

/** A button's label with the keys that press it, shown on the button itself. */
export function withKey(label: string, enterAlone = false): Node[] {
  return [document.createTextNode(label), h('kbd', { class: 'key', text: enterAlone ? '↵' : isMac ? '⌘↵' : 'Ctrl ↵' })];
}

/** Ctrl+Enter (⌘+Enter): the main button of whatever card is open. */
export const isSubmitKey = (e: KeyboardEvent) => e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !e.isComposing;

type Child = Node | string | null | undefined | false;
type Props = Record<string, unknown>;

export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Props = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') el.className = String(v);
    else if (k === 'text') el.textContent = String(v);
    else if (k === 'style') el.setAttribute('style', String(v));
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v as EventListener);
    else if (k === 'value' || k === 'title' || k === 'placeholder' || k === 'href' || k === 'target') (el as unknown as Record<string, unknown>)[k] = v;
    else el.setAttribute(k, String(v));
  }
  for (const c of children) if (c !== null && c !== undefined && c !== false) el.append(c);
  return el;
}
