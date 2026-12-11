// One-slot buffer per origin (design §8, Persistence, "off" mode):
// the most recent session that had items. Each activation starts fresh and may
// offer to restore this slot. The slot is replaced as soon as the new session
// gets its first item, or removed when the user clicks Clear.

import type { Session } from '../core/types';

const key = (origin: string) => `redline:slot:${origin}`;

export async function loadSlot(origin: string): Promise<Session | null> {
  try {
    const k = key(origin);
    const got = await chrome.storage.local.get(k);
    return (got[k] as Session | undefined) ?? null;
  } catch {
    return null;
  }
}

export async function saveSlot(session: Session): Promise<void> {
  try {
    await chrome.storage.local.set({ [key(session.origin)]: session });
  } catch (e) {
    console.warn('[redline] could not save session', e);
  }
}

export async function clearSlot(origin: string): Promise<void> {
  try {
    await chrome.storage.local.remove(key(origin));
  } catch { /* ignore */ }
}

/** Reviewer preferences (all origins). */
export interface Prefs { legacyText?: boolean }
const PREFS = 'redline:prefs';

export async function loadPrefs(): Promise<Prefs> {
  try { return ((await chrome.storage.local.get(PREFS))[PREFS] as Prefs | undefined) ?? {}; } catch { return {}; }
}

export async function savePrefs(p: Prefs): Promise<void> {
  try { await chrome.storage.local.set({ [PREFS]: p }); } catch { /* ignore */ }
}
