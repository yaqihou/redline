// Content-script entry. Injected on demand by the service worker each time the
// toolbar action / Alt+Shift+R fires; the isolated world persists per document,
// so a second injection finds the existing controller and toggles it.

import { Controller, type Resume } from './controller';

declare global {
  interface Window { __redline?: Controller; __redlineResume?: Resume }
}

// Set by the service worker just before it re-injects us after a thread write reloaded the page.
const resume = window.__redlineResume;
window.__redlineResume = undefined;

if (window.__redline) {
  if (!resume || !window.__redline.on) window.__redline.toggle();
} else {
  window.__redline = new Controller();
  window.__redline.activate(resume);
}
