// Redline service worker.
// - Toolbar click / Alt+Shift+R (`_execute_action`) → inject the content script,
//   which toggles review mode. activeTab grants access to that tab only.
// - Downloads on behalf of the content script (chrome.downloads isn't available there).
// - Per-tab badge showing the item count while review mode is on.
// - Viewport presets: move the tab into a popup window of the requested size
//   (popups can be narrower than normal windows), and back again. Moving a tab
//   keeps its document alive, so the review session survives.

import type { BgMessage } from './content/messages';

chrome.action.onClicked.addListener(async (tab) => {
  if (tab.id === undefined) return;
  try {
    await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['content.js'] });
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
