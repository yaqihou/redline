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
  // (Still waiting for the document to resume in: a second injection has nothing to add.)
  if (!window.__redline.starting && (!resume || !window.__redline.on)) window.__redline.toggle();
} else {
  const c = (window.__redline = new Controller());
  if (resume && document.readyState === 'loading') {
    // Resumed while the reloaded page is still loading (background.ts, resumeEarly): the site's own
    // thread UI may start before we can, and asks who shows the threads; we do, so it stays hidden.
    // Review mode itself starts as soon as the document is parsed.
    c.starting = true;
    const claim = () => document.dispatchEvent(new CustomEvent('review-threads:host', { detail: 'redline' }));
    document.addEventListener('review-threads:query', claim);
    document.addEventListener('DOMContentLoaded', () => {
      document.removeEventListener('review-threads:query', claim);
      c.starting = false;
      c.activate(resume);
    }, { once: true });
  } else c.activate(resume);
}
