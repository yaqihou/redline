// Redline service worker.
// - Toolbar click / Alt+Shift+R (`_execute_action`) → inject the content script,
//   which toggles review mode. activeTab grants access to that tab only.
// - Downloads on behalf of the content script (chrome.downloads isn't available there).
// - Per-tab badge showing the item count while review mode is on.
// - Viewport presets: move the tab into a popup window of the requested size
//   (popups can be narrower than normal windows), and back again. Moving a tab
//   keeps its document alive, so the review session survives.
// - Send to agent: requests to the local Redline bridge (design §14). Settings
//   (port, token) are saved by the help page, which also asks for the optional
//   permission to reach http://127.0.0.1.

import type { BgMessage, BridgeResult } from './content/messages';

// ---- Coming back after a thread write reloaded the page (docs/review-threads.md §4.3) ----------
// The content script asks for this just before a write that may make the site rebuild and reload
// the page. When the tab has loaded again, Redline is re-injected with the same review (and the
// thread open), if the extension may run there (the optional 127.0.0.1 permission); otherwise the
// next click on the icon resumes it.
interface ResumeEntry { origin: string; session: string; thread?: string; note?: string; at: number }
const resumeKey = (tabId: number) => `resume:${tabId}`;
const RESUME_MS = 90_000;

async function takeResume(tabId: number): Promise<ResumeEntry | null> {
  const key = resumeKey(tabId);
  const r = (await chrome.storage.session.get(key))[key] as ResumeEntry | undefined;
  if (!r) return null;
  if (Date.now() - r.at > RESUME_MS) { await chrome.storage.session.remove(key); return null; }
  return r;
}

async function inject(tabId: number, resume: ResumeEntry | null, early = false) {
  if (resume) {
    const [{ result: origin } = { result: '' }] = await chrome.scripting.executeScript({ target: { tabId }, injectImmediately: early, func: () => location.origin });
    await chrome.storage.session.remove(resumeKey(tabId));
    if (origin === resume.origin) {
      await chrome.scripting.executeScript({
        target: { tabId },
        injectImmediately: early,
        func: (session: string, thread: string, note: string) => { (window as unknown as { __redlineResume?: unknown }).__redlineResume = { session, thread: thread || undefined, note: note || undefined }; },
        args: [resume.session, resume.thread ?? '', resume.note ?? ''],
      });
    }
  }
  await chrome.scripting.executeScript({ target: { tabId }, injectImmediately: early, files: ['content.js'] });
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Resume as early as the reloaded document exists, not when it has finished loading (images and
 * all): Redline is back without a visible gap, and it answers the site's review-threads:query
 * before the site's own thread UI shows up. Until the new document is there, the old one (which
 * still has Redline) answers: wait for it to go. Anything that fails is left to the 'complete' path.
 */
async function resumeEarly(tabId: number) {
  for (let i = 0; i < 60; i++) {
    const r = await takeResume(tabId).catch(() => null);
    if (!r) return; // nothing to resume, or the 'complete' path took it
    let doc: string | undefined;
    try {
      [{ result: doc } = { result: undefined }] = await chrome.scripting.executeScript({
        target: { tabId }, injectImmediately: true,
        func: () => ((window as unknown as { __redline?: unknown }).__redline ? 'old' : location.origin),
      });
    } catch { return; }
    if (doc === 'old' || doc === 'null' || !doc) { await sleep(50); continue; }
    if (doc !== r.origin) return;
    try { await inject(tabId, r, true); } catch { await chrome.storage.session.set({ [resumeKey(tabId)]: r }).catch(() => {}); }
    return;
  }
}

/** Early resumes in progress, per tab: the 'complete' path waits for them, then takes what is left. */
const early = new Map<number, Promise<void>>();

chrome.tabs.onUpdated.addListener((tabId, info) => {
  if (info.status === 'loading') {
    if (early.has(tabId)) return;
    const p = resumeEarly(tabId).catch(() => {}).finally(() => early.delete(tabId));
    early.set(tabId, p);
    return;
  }
  if (info.status !== 'complete') return;
  void (early.get(tabId) ?? Promise.resolve()).then(() => takeResume(tabId)).then(async (r) => {
    if (!r) return;
    try {
      await inject(tabId, r);
    } catch {
      // No permission to run here without a click: the icon resumes it.
      chrome.action.setBadgeBackgroundColor({ tabId, color: '#0e7490' }).catch(() => {});
      chrome.action.setBadgeText({ tabId, text: '↻' }).catch(() => {});
      chrome.action.setTitle({ tabId, title: 'Redline: click to continue your review' }).catch(() => {});
      await chrome.storage.session.set({ [resumeKey(tabId)]: { ...r, at: Date.now() } });
    }
  });
});

chrome.action.onClicked.addListener(async (tab) => {
  if (tab.id === undefined) return;
  try {
    const resume = await takeResume(tab.id).catch(() => null);
    if (resume) chrome.action.setTitle({ tabId: tab.id, title: 'Redline: toggle review mode (Alt+Shift+R)' }).catch(() => {});
    await inject(tab.id, resume);
  } catch (err) {
    // chrome://, the Web Store, the PDF viewer, or file:// without "Allow access to file URLs".
    console.warn('[redline] cannot inject into this page:', err);
    await chrome.action.setBadgeBackgroundColor({ tabId: tab.id, color: '#777' });
    await chrome.action.setBadgeText({ tabId: tab.id, text: 'n/a' });
    await chrome.action.setTitle({ tabId: tab.id, title: 'Redline is not available on this page' });
    setTimeout(() => {
      chrome.action.setBadgeText({ tabId: tab.id!, text: '' }).catch(() => {});
      chrome.action.setTitle({ tabId: tab.id!, title: 'Redline: toggle review mode (Alt+Shift+R)' }).catch(() => {});
    }, 2500);
  }
});

function utf8DataUrl(content: string, mime: string): string {
  // Service workers have no URL.createObjectURL; a base64 data: URL keeps UTF-8 intact.
  const bytes = new TextEncoder().encode(content);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return `data:${mime};charset=utf-8;base64,${btoa(bin)}`;
}

interface Home { windowId: number; index: number; popupId: number }
const homeKey = (tabId: number) => `home:${tabId}`;

async function setViewport(tab: chrome.tabs.Tab, width: number, height: number, frame: [number, number]) {
  const tabId = tab.id!;
  const key = homeKey(tabId);
  const home = (await chrome.storage.session.get(key))[key] as Home | undefined;
  const w = Math.round(width + frame[0]);
  const h = Math.round(height + frame[1]);
  if (home) {
    await chrome.windows.update(home.popupId, { width: w, height: h, focused: true });
    return { ok: true, popup: true };
  }
  const popup = await chrome.windows.create({ tabId, type: 'popup', width: w, height: h, focused: true });
  await chrome.storage.session.set({ [key]: { windowId: tab.windowId, index: tab.index, popupId: popup?.id ?? -1 } satisfies Home });
  return { ok: true, popup: true };
}

async function restoreViewport(tab: chrome.tabs.Tab) {
  const tabId = tab.id!;
  const key = homeKey(tabId);
  const home = (await chrome.storage.session.get(key))[key] as Home | undefined;
  if (!home) return { ok: true, popup: false };
  await chrome.storage.session.remove(key);
  try {
    await chrome.tabs.move(tabId, { windowId: home.windowId, index: home.index });
  } catch {
    // The original window is gone: make a normal window for the tab.
    await chrome.windows.create({ tabId, type: 'normal', focused: true });
  }
  await chrome.tabs.update(tabId, { active: true });
  await chrome.windows.update(home.windowId, { focused: true }).catch(() => {});
  return { ok: true, popup: false };
}

const BRIDGE_KEY = 'redline:bridge';
const BRIDGE_ORIGIN = 'http://127.0.0.1/*';
const DEFAULT_BRIDGE_PORT = 7339;

async function bridge<T>(path: string, init?: { method: 'POST'; body: unknown }): Promise<BridgeResult<T>> {
  const s = ((await chrome.storage.local.get(BRIDGE_KEY))[BRIDGE_KEY] ?? {}) as { port?: number; token?: string };
  if (!s.token) return { ok: false, setup: true, error: 'Not connected to the Redline bridge yet.' };
  if (!(await chrome.permissions.contains({ origins: [BRIDGE_ORIGIN] }))) {
    return { ok: false, setup: true, error: 'Redline needs your permission to reach the bridge on 127.0.0.1.' };
  }
  const port = s.port || DEFAULT_BRIDGE_PORT;
  let res: Response;
  try {
    res = await fetch(`http://127.0.0.1:${port}${path}`, {
      method: init?.method ?? 'GET',
      headers: { 'X-Redline-Token': s.token, ...(init ? { 'Content-Type': 'application/json' } : {}) },
      body: init ? JSON.stringify(init.body) : undefined,
    });
  } catch {
    return { ok: false, error: `No bridge answers on 127.0.0.1:${port}. Start it: python3 bridge/redline-bridge.py serve` };
  }
  const data = await res.json().catch(() => ({})) as { error?: string };
  if (res.status === 401) return { ok: false, setup: true, error: 'The bridge refused the token: paste it again (redline-bridge.py token).' };
  if (!res.ok) return { ok: false, error: data.error ?? `The bridge answered HTTP ${res.status}` };
  return { ok: true, data: data as T };
}

function callBridge(msg: Extract<BgMessage, { type: 'bridge' }>): Promise<BridgeResult<unknown>> {
  switch (msg.op) {
    case 'targets': return bridge(`/targets?url=${encodeURIComponent(msg.url)}`);
    case 'send': return bridge('/send', { method: 'POST', body: msg.body });
    case 'copilot': return bridge('/copilot').then(needsUpdate);
    case 'copilot-login': return bridge('/copilot/login', { method: 'POST', body: {} }).then(needsUpdate);
    case 'complete': return bridge('/complete', { method: 'POST', body: msg.body }).then(needsUpdate);
    case 'complete-accept': return bridge('/complete/accept', { method: 'POST', body: msg.body });
  }
}

/** A bridge from before 0.8.0 doesn't know the Copilot addresses. */
const needsUpdate = <T>(r: BridgeResult<T>): BridgeResult<T> =>
  (!r.ok && r.error === 'not found' ? { ok: false, error: 'The running bridge is an older version: update redline-bridge.py and restart it.' } : r);

const openHelp = (section?: string) => chrome.tabs.create({ url: chrome.runtime.getURL(`help.html${section ? '#' + section : ''}`) });

// First install: show how it works.
chrome.runtime.onInstalled.addListener((d) => {
  if (d.reason === 'install') void openHelp();
});

chrome.runtime.onMessage.addListener((msg: BgMessage, sender, sendResponse) => {
  const tabId = sender.tab?.id;
  switch (msg.type) {
    case 'help':
      void openHelp(msg.section).then(() => sendResponse({ ok: true }));
      return true;
    case 'download':
      chrome.downloads
        .download({ url: utf8DataUrl(msg.content, msg.mime), filename: msg.filename, saveAs: false, conflictAction: 'uniquify' })
        .then((id) => sendResponse({ ok: true, id }))
        .catch((e: unknown) => sendResponse({ ok: false, error: String(e) }));
      return true; // async response
    case 'viewport':
    case 'viewport-restore': {
      const tab = sender.tab;
      if (!tab?.id) { sendResponse({ ok: false, error: 'no tab' }); return false; }
      (msg.type === 'viewport' ? setViewport(tab, msg.width, msg.height, msg.frame) : restoreViewport(tab))
        .then(sendResponse)
        .catch((e: unknown) => sendResponse({ ok: false, error: String(e) }));
      return true;
    }
    case 'bridge':
      callBridge(msg)
        .then(sendResponse)
        .catch((e: unknown) => sendResponse({ ok: false, error: String(e) }));
      return true;
    case 'resume': {
      if (tabId === undefined) { sendResponse({ ok: false }); return false; }
      const done = () => sendResponse({ ok: true });
      if ('cancel' in msg) void chrome.storage.session.remove(resumeKey(tabId)).then(done, done);
      else {
        let origin = '';
        try { origin = new URL(sender.url ?? '').origin; } catch { /* none */ }
        const entry: ResumeEntry = { origin, session: msg.session, thread: msg.thread, note: msg.note, at: Date.now() };
        void chrome.storage.session.set({ [resumeKey(tabId)]: entry }).then(done, done);
      }
      return true;
    }
    case 'state':
      if (tabId !== undefined) {
        chrome.action.setBadgeBackgroundColor({ tabId, color: '#c81e2d' }).catch(() => {});
        chrome.action.setBadgeText({ tabId, text: msg.on ? String(msg.count || '•') : '' }).catch(() => {});
      }
      sendResponse({ ok: true });
      return false;
  }
  return false;
});
