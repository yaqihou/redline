// Page-level styles attached through document.adoptedStyleSheets, so the page's
// DOM tree is never touched (no <style> elements). Used for ::highlight() rules
// and small per-tool tweaks.

const sheets = new Map<string, CSSStyleSheet>();

export function setPageStyle(name: string, css: string | null) {
  const old = sheets.get(name);
  if (old) {
    document.adoptedStyleSheets = document.adoptedStyleSheets.filter((s) => s !== old);
    sheets.delete(name);
  }
  if (!css) return;
  try {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(css);
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
    sheets.set(name, sheet);
  } catch (e) {
    console.warn('[redline] could not attach page style', name, e);
  }
}

export function clearPageStyles() {
  for (const name of [...sheets.keys()]) setPageStyle(name, null);
}

export const CROSSHAIR_CSS = '*, *::before, *::after { cursor: crosshair !important; }';
