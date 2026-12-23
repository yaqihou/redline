// One-slot buffer per origin (design §8, Persistence, "off" mode):
// the most recent session that had items. Each activation starts fresh and may
// offer to restore this slot. The slot is replaced as soon as the new session
// gets its first item, or removed when the user clicks Clear. The review it
// replaces is kept one step back (`prev`), so a review started before restoring
// never costs the earlier one (⋯ → Restore a previous review).

import type { Session } from '../core/types';

/** Something worth restoring: items, or thread drafts not handed over yet. */
export const hasContent = (s: Session | null | undefined): s is Session => !!s && (!!s.items?.length || !!s.threadActions?.some((a) => !a.exportedAt));

const key = (origin: string) => `redline:slot:${origin}`;
const prevKey = (origin: string) => `redline:prev:${origin}`;

export async function loadSlot(origin: string): Promise<Session | null> {
  try {
    const k = key(origin);
    const got = await chrome.storage.local.get(k);
    return (got[k] as Session | undefined) ?? null;
  } catch {
    return null;
  }
}

export async function loadPrev(origin: string): Promise<Session | null> {
  try {
    const k = prevKey(origin);
    return ((await chrome.storage.local.get(k))[k] as Session | undefined) ?? null;
  } catch {
    return null;
  }
}

export async function saveSlot(session: Session): Promise<void> {
  try {
    const k = key(session.origin);
    const old = (await chrome.storage.local.get(k))[k] as Session | undefined;
    const put: Record<string, Session> = { [k]: session };
    if (old && old.id !== session.id && hasContent(old)) put[prevKey(session.origin)] = old;
    await chrome.storage.local.set(put);
  } catch (e) {
    console.warn('[redline] could not save session', e);
  }
}

export async function clearSlot(origin: string): Promise<void> {
  try {
    await chrome.storage.local.remove([key(origin), prevKey(origin)]);
  } catch { /* ignore */ }
}

/** Reviewer preferences (all origins). */
export interface Prefs {
  legacyText?: boolean;
  /** Copilot suggestions while typing: sends text to GitHub, so off unless the person turned it on. */
  copilot?: boolean;
  /** What the toolbar's Copy button copies (the last format picked from its menu). */
  copyFormat?: 'md' | 'txt' | 'json';
}
const PREFS = 'redline:prefs';

export async function loadPrefs(): Promise<Prefs> {
  try { return ((await chrome.storage.local.get(PREFS))[PREFS] as Prefs | undefined) ?? {}; } catch { return {}; }
}

export async function savePrefs(p: Prefs): Promise<void> {
  try { await chrome.storage.local.set({ [PREFS]: p }); } catch { /* ignore */ }
}
