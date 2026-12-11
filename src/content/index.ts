// Content-script entry. Injected on demand by the service worker each time the
// toolbar action / Alt+Shift+R fires; the isolated world persists per document,
// so a second injection finds the existing controller and toggles it.

import { Controller } from './controller';

declare global {
  interface Window { __redline?: Controller }
}

if (window.__redline) {
  window.__redline.toggle();
} else {
  window.__redline = new Controller();
  window.__redline.activate();
}
