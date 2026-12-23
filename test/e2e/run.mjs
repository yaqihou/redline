#!/usr/bin/env node
// End-to-end walkthrough of the v0.1 core loop in Chrome for Testing:
// load dist/ unpacked → trigger the toolbar action → text tool (replace, delete,
// comment, insert) → element tool → list → copy + download (MD/JSON) → HMR-style
// re-render → exit / restore → reload / restore → second page.
//
// Usage: npm run build && npm run e2e   (CHROME=/path/to/chrome to override; HEADFUL=1 to watch)
//
// The suite is in independent parts, each with its own browser, profile and ports; all.mjs runs
// them side by side. One alone: E2E_PART=threads node test/e2e/run.mjs   (tools, elements, edit, threads, copilot)

import { execFileSync, spawn } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import { serve } from '../../scripts/serve-fixtures.mjs';

const here = fileURLToPath(new URL('.', import.meta.url));
const DIST = resolve(here, '../../dist');
const PARTS = ['tools', 'elements', 'edit', 'threads', 'copilot'];
const PART = process.env.E2E_PART || 'tools';
if (!PARTS.includes(PART)) throw new Error(`E2E_PART must be one of ${PARTS.join(', ')}`);
const OUT = resolve(here, 'out', PART);
const PORT = (Number(process.env.E2E_PORT) || 4399) + 10 * PARTS.indexOf(PART);
const BASE = `http://localhost:${PORT}`;

function findChrome() {
  if (process.env.CHROME) return process.env.CHROME;
  const dir = join(homedir(), '.cache/puppeteer/chrome');
  const vers = existsSync(dir) ? readdirSync(dir).sort().reverse() : [];
  for (const v of vers) {
    const p = join(dir, v, 'chrome-linux64/chrome');
    if (existsSync(p)) return p;
  }
  throw new Error('No Chrome for Testing found; set CHROME=/path/to/chrome (branded Chrome ignores --load-extension).');
}

const results = [];
function check(name, cond, detail = '') {
  results.push({ name, ok: !!cond, detail });
  console.log(`${cond ? '✅' : '❌'} ${name}${detail ? ' — ' + detail : ''}`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

rmSync(OUT, { recursive: true, force: true });
mkdirSync(join(OUT, 'downloads'), { recursive: true });
if (!existsSync(join(DIST, 'manifest.json'))) throw new Error('dist/ missing: run npm run build first');

// Load a copy of dist/ whose manifest already grants the optional bridge permission
// (http://127.0.0.1): Chrome would ask for it in a dialog the test can't click.
const EXT = join(OUT, 'ext');
cpSync(DIST, EXT, { recursive: true });
{
  const m = JSON.parse(readFileSync(join(EXT, 'manifest.json'), 'utf8'));
  m.host_permissions = [...(m.host_permissions ?? []), ...(m.optional_host_permissions ?? [])];
  writeFileSync(join(EXT, 'manifest.json'), JSON.stringify(m, null, 2));
}

const server = await serve(PORT);
// A throwaway profile whose download directory is test/e2e/out/downloads, so
// chrome.downloads behaves as in a real profile (the CDP download override would
// ignore the filenames the extension asks for).
const profile = join(OUT, 'profile');
mkdirSync(join(profile, 'Default'), { recursive: true });
writeFileSync(join(profile, 'Default', 'Preferences'), JSON.stringify({
  download: { default_directory: join(OUT, 'downloads'), prompt_for_download: false, directory_upgrade: true },
  savefile: { default_directory: join(OUT, 'downloads') },
}));
const browser = await puppeteer.launch({
  executablePath: findChrome(),
  userDataDir: profile,
  headless: !process.env.HEADFUL,
  pipe: true,
  enableExtensions: [EXT],
  // A real window size (not emulated metrics), so viewport presets can actually resize it.
  defaultViewport: null,
  args: ['--no-first-run', '--no-default-browser-check', '--window-size=1280,1000'],
});

const errors = [];
try {
  const page = await browser.newPage();
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error' && !/favicon|status of 404|\/__threads/.test(m.text() + (m.location()?.url ?? ''))) errors.push(m.text()); });
  const ctx = browser.defaultBrowserContext();
  await ctx.overridePermissions(BASE, ['clipboard-read', 'clipboard-write', 'clipboard-sanitized-write']);
  const cdp = await page.createCDPSession();

  // The unpacked extension registers asynchronously at startup: poll briefly.
  let ext = null;
  for (let i = 0; i < 50 && !ext; i++) {
    ext = [...(await browser.extensions()).values()].find((e) => e.name === 'Redline') ?? null;
    if (!ext) await sleep(100);
  }
  // The first-run help tab opens on install: check it, close it, and work in our own tab.
  {
    let help = null;
    for (let i = 0; i < 30 && !help; i++) { help = (await browser.pages()).find((p) => p.url().includes('help.html')) ?? null; if (!help) await sleep(100); }
    check('first install opens the help page', !!help);
    if (help) {
      await sleep(300);
      check('help page shows the installed version', ((await help.evaluate(() => document.getElementById('v')?.textContent)) ?? '').startsWith('v0.'));
      await help.close();
    }
    await page.bringToFront();
  }
  check('extension loads from dist/', !!ext, ext ? `id ${ext.id}, v${ext.version}` : 'not found');
  const sw = await browser.waitForTarget((t) => t.type() === 'service_worker' && t.url().includes(ext?.id ?? '-'), { timeout: 5000 }).catch(() => null);
  check('service worker is running', !!sw);
  if (sw) await (await sw.worker()).evaluate(() => chrome.storage.local.set({ 'redline:prefs': { legacyText: true } }));

  // ---- helpers ---------------------------------------------------------
  // Most of this suite exercises the legacy Text tool (shown via the preference); the Edit tool has its own section.
  let legacyFirst = true;
  const activate = async () => {
    await ext.triggerAction(page);
    await sleep(400);
    if (!legacyFirst) return;
    await page.keyboard.press('t');
    await sleep(50);
    for (let i = 0; i < 2 && (await ui('.preview.on')); i++) { await page.keyboard.press('m'); await sleep(150); }
    await page.keyboard.press('t'); // (turning the preview off from clean restores the tool; make sure)
    await sleep(50);
  };
  async function shadowRootId() {
    const { root } = await cdp.send('DOM.getDocument', { depth: -1, pierce: true });
    const find = (n) => {
      if (n.nodeName?.toLowerCase() === 'redline-review') return n;
      for (const c of n.children ?? []) { const r = find(c); if (r) return r; }
      return null;
    };
    const host = find(root);
    return host?.shadowRoots?.[0]?.nodeId ?? null;
  }
  async function ui(selector) {
    const sr = await shadowRootId();
    if (!sr) return null;
    const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: sr, selector });
    if (!nodeId) return null;
    const { outerHTML } = await cdp.send('DOM.getOuterHTML', { nodeId });
    let box = null;
    try {
      const { model } = await cdp.send('DOM.getBoxModel', { nodeId });
      const q = model.border;
      box = { x: (q[0] + q[2] + q[4] + q[6]) / 4, y: (q[1] + q[3] + q[5] + q[7]) / 4, w: model.width, h: model.height };
    } catch { /* not rendered */ }
    return { nodeId, html: outerHTML, text: outerHTML.replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&nbsp;/g, ' '), box };
  }
  async function uiAll(selector) {
    const sr = await shadowRootId();
    if (!sr) return [];
    const { nodeIds } = await cdp.send('DOM.querySelectorAll', { nodeId: sr, selector });
    const out = [];
    for (const id of nodeIds) out.push((await cdp.send('DOM.getOuterHTML', { nodeId: id })).outerHTML.replace(/<[^>]+>/g, ''));
    return out;
  }
  async function uiValue(selector) {
    const el = await ui(selector);
    if (!el) return null;
    const { object } = await cdp.send('DOM.resolveNode', { nodeId: el.nodeId });
    const { result } = await cdp.send('Runtime.callFunctionOn', { objectId: object.objectId, functionDeclaration: 'function() { return this.value; }', returnByValue: true });
    return result.value;
  }
  async function clickUi(selector) {
    const el = await ui(selector);
    if (!el?.box) throw new Error(`UI element not clickable: ${selector}`);
    await page.mouse.click(el.box.x, el.box.y);
    await sleep(150);
  }
  /** Viewport coordinates of `needle` (nth occurrence) in the page text, scrolled into view. */
  async function textCoords(needle, nth = 0) {
    return page.evaluate((needle, nth) => {
      const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      let seen = 0;
      for (let n = w.nextNode(); n; n = w.nextNode()) {
        let i = n.data.indexOf(needle);
        while (i !== -1) {
          if (seen++ === nth) {
            n.parentElement.scrollIntoView({ block: 'center' });
            const r = document.createRange();
            r.setStart(n, i); r.setEnd(n, i + needle.length);
            const rects = [...r.getClientRects()];
            const a = rects[0], b = rects[rects.length - 1];
            return { x1: a.left + 1, y1: a.top + a.height / 2, x2: b.right - 1, y2: b.top + b.height / 2 };
          }
          i = n.data.indexOf(needle, i + 1);
        }
      }
      return null;
    }, needle, nth);
  }
  async function selectText(needle, nth = 0) {
    const c = await textCoords(needle, nth);
    if (!c) throw new Error(`text not found: ${needle}`);
    await sleep(100);
    await page.mouse.move(c.x1, c.y1);
    await page.mouse.down();
    await page.mouse.move(c.x2, c.y2, { steps: 8 });
    await page.mouse.up();
    await sleep(200);
  }
  const saveShortcut = async () => { await page.keyboard.down('Control'); await page.keyboard.press('Enter'); await page.keyboard.up('Control'); await sleep(250); };
  const bodyHtml = () => page.evaluate(() => document.body.outerHTML.replace(/<span id="clock">[\d.]+<\/span>/, ''));
  const highlights = () => page.evaluate(() => {
    const out = {};
    for (const [k, v] of CSS.highlights) out[k] = [...v].map((r) => r.toString().replace(/\s+/g, ' '));
    return out;
  });
  const shot = (name) => page.screenshot({ path: join(OUT, `${name}.png`) });

  const count = async () => (await ui('.toolbar .count'))?.text;
  const elBox = (sel) => page.evaluate((sel) => {
    const el = document.querySelector(sel);
    el.scrollIntoView({ block: 'center' });
    const r = el.getBoundingClientRect();
    return { l: r.left, t: r.top, r: r.right, b: r.bottom, cx: r.left + r.width / 2, cy: r.top + r.height / 2 };
  }, sel);

  if (PART === 'tools') {
  // ---- 1. activate -----------------------------------------------------
  await page.goto(`${BASE}/blog.html`, { waitUntil: 'load' });
  const before = await bodyHtml();
  await activate();
  check('toolbar action injects review mode', !!(await ui('.toolbar')));
  check('host attached to <html>, not <body>', await page.evaluate(() => document.querySelector('redline-review')?.parentElement === document.documentElement));
  check('Text tool is active by default', (await ui('.tool-text'))?.html.includes('tb tool-text on') || (await ui('.tool-text.on')) !== null);
  await shot('01-activated');

  // ---- 2. text tool: replace ---------------------------------------------
  await selectText('absolutely a game changer');
  check('selection shows the action bar', !!(await ui('.actionbar')));
  check('pending selection highlighted', (await highlights())['rl-pending']?.[0] === 'absolutely a game changer');
  await clickUi('.actionbar button:nth-child(3)');
  check('Replace opens a popover prefilled with the selection', (await uiValue('.popover textarea')) === 'absolutely a game changer');
  await page.keyboard.type('a big help');
  await saveShortcut();
  check('replace item created', (await ui('.toolbar .count'))?.text === '1');

  // ---- 3. delete ---------------------------------------------------------
  await selectText('As everyone knows, ');
  await clickUi('.actionbar button:nth-child(2)');
  check('Delete opens an optional-note popover', !!(await ui('.popover')) && (await ui('.popover .ptitle'))?.text.includes('Delete'));
  await page.keyboard.press('Enter'); // empty note: Enter confirms
  await sleep(200);
  check('delete item created with Enter', (await ui('.toolbar .count'))?.text === '2');

  // ---- 4. comment on text -------------------------------------------------
  await selectText('islands architecture');
  await clickUi('.actionbar button:nth-child(1)');
  await page.keyboard.type('Link to my own post about islands instead?');
  await saveShortcut();
  check('text comment created', (await ui('.toolbar .count'))?.text === '3');

  // ---- 5. insert (plain click) -------------------------------------------
  {
    const c = await textCoords('slow process');
    await page.mouse.click(c.x1 + 1, c.y1); // left edge of "slow" → caret before it
    await sleep(250);
    const pop = await ui('.popover');
    check('plain click opens the point popover (Comment here | Insert text)', !!pop && pop.text.includes('Comment here') && pop.text.includes('Insert text'), pop?.text.slice(0, 80));
    await clickUi('.popover .mode[data-mode=insert]');
    await page.keyboard.type('painfully ');
    await saveShortcut();
    check('insert item created', (await ui('.toolbar .count'))?.text === '4');
  }

  // ---- 6. element tool ----------------------------------------------------
  await clickUi('.tool-element');
  const navUrl = page.url();
  {
    const c = await textCoords('About');
    await page.mouse.move((c.x1 + c.x2) / 2, c.y1); // centre: edges show insertion lines
    await sleep(150);
    const label = await ui('.hover-label');
    check('hover label names the element in plain words', label?.text === 'link “About”', label?.text);
    await page.mouse.click((c.x1 + c.x2) / 2, c.y1);
    await sleep(250);
    check('clicking a link in Element mode does not navigate', page.url() === navUrl);
    check('click pins the element and opens the comment popover', !!(await ui('.popover')));
    await page.keyboard.press('Escape');
    await sleep(150);
    check('Esc cancels the popover', !(await ui('.popover')));
  }
  {
    const c = await textCoords('Why I moved to Astro');
    await page.mouse.move(c.x1 + 20, c.y1);
    await page.mouse.click(c.x1 + 20, c.y1);
    await sleep(250);
    const pop = await ui('.popover');
    check('popover names the element in plain words (no selector)', pop?.text.includes('heading “Why I moved to Astro”') && !pop?.text.includes('h1.hero-title'), pop?.text.slice(0, 120));
    await page.keyboard.type('Fade-in is too slow; make it ~300ms and drop the bounce.');
    await saveShortcut();
  }
  {
    const c = await textCoords('Hot reload that just works.');
    await page.mouse.move(c.x1 + 10, c.y1 - 30);
    await page.mouse.click(c.x1 + 10, c.y1 - 30); // card heading area → card or h3
    await sleep(250);
    await page.keyboard.type('Add a fourth card about images.');
    await saveShortcut();
  }
  check('element items created', (await ui('.toolbar .count'))?.text === '6');
  const badges = await uiAll('.badge');
  check('numbered badges rendered', badges.length === 6, badges.join(','));
  const hl = await highlights();
  check('CSS highlights: replace', hl['rl-replace']?.includes('absolutely a game changer'), JSON.stringify(hl['rl-replace']));
  check('CSS highlights: delete', hl['rl-delete']?.includes('As everyone knows, '), JSON.stringify(hl['rl-delete']));
  check('CSS highlights: comment', hl['rl-comment']?.includes('islands architecture'), JSON.stringify(hl['rl-comment']));
  check('replace bubble rendered', (await uiAll('.bubble')).some((t) => t.includes('→ a big help')));
  check('insert caret + bubble rendered', !!(await ui('.caret')) && (await uiAll('.bubble')).some((t) => t.includes('+ painfully')));
  check('page DOM (body) is untouched by review mode', (await bodyHtml()) === before);
  await page.evaluate(() => window.scrollTo(0, 0));
  await sleep(200);
  await shot('02-items');

  // ---- 7. drawer -------------------------------------------------------------
  await page.keyboard.press('Escape'); // leave element tool
  await clickUi('.toolbar .list');
  await sleep(300);
  const rows = await uiAll('.drawer .item');
  check('drawer lists all items', rows.length === 6, `${rows.length} rows`);
  const rowOrder = rows.map((r) => r.match(/^\d+/)?.[0]).join(',');
  check('drawer is in document order', rowOrder === '5,2,1,3,6,4', rowOrder);
  await shot('03-drawer');
  // edit #1 via the drawer
  await clickUi('.drawer .item[data-id="r1"] .acts button[title="Edit"]');
  const ta = await ui('.popover textarea');
  check('edit opens popover with the current text', ta && (await uiValue('.popover textarea')) === 'a big help');
  await page.keyboard.down('Control'); await page.keyboard.press('a'); await page.keyboard.up('Control');
  await page.keyboard.type('a huge help');
  await saveShortcut();
  check('edit updates the bubble', (await uiAll('.bubble')).some((t) => t.includes('→ a huge help')));
  // delete #4 then undo
  await clickUi('.drawer .item[data-id="r4"] .acts button[title="Delete"]');
  check('delete from drawer', (await ui('.toolbar .count'))?.text === '5');
  await clickUi('.toast button');
  check('undo delete', (await ui('.toolbar .count'))?.text === '6');
  // jump
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await clickUi('.drawer .item[data-id="r1"] .acts button[title="Jump to"]');
  await sleep(900);
  const visible = await page.evaluate(() => {
    const p = [...document.querySelectorAll('p')].find((x) => x.textContent.includes('game changer for my'));
    const r = p.getBoundingClientRect();
    return r.top >= 0 && r.bottom <= innerHeight;
  });
  check('jump-to scrolls the item into view', visible);
  // general remarks
  await clickUi('.drawer .general');
  await page.keyboard.type('Tone is a bit too formal overall.');
  await sleep(300);

  // ---- 8. export ---------------------------------------------------------------
  await clickUi('.dfoot [data-act=copy-md]');
  await sleep(300);
  const md = await page.evaluate(() => navigator.clipboard.readText()).catch((e) => `ERR ${e}`);
  check('Copy MD puts Markdown on the clipboard', md.startsWith('# Redline review — localhost:'), md.slice(0, 60));
  check('MD has the replace item', md.includes('- **Old:** "absolutely a game changer"') && md.includes('- **New:** "a huge help"'));
  check('MD has the delete with context', md.includes('⟦As everyone knows, ⟧static sites'));
  check('MD has the insert point', md.includes('- **Insert:** "painfully "') && md.includes('⟦‸⟧slow process'));
  check('MD has the element comment with selector', md.includes('`h1.hero-title`') && md.includes('Fade-in is too slow'));
  check('MD has general remarks + headings', md.includes('**General remarks:** Tone is a bit too formal overall.') && md.includes('**Under heading:** ## Build speed'));
  const order = [...md.matchAll(/^### (\d+)\./gm)].map((m) => m[1]).join(',');
  check('MD items are in document order', order === '5,2,1,3,6,4', order);
  check('export sets the Exported badge', !!(await ui('.exported')));
  check('export does not clear the session', (await ui('.toolbar .count'))?.text === '6');

  await clickUi('.dfoot [data-act=copy-json]');
  await sleep(300);
  const json = await page.evaluate(() => navigator.clipboard.readText()).catch(() => '');
  let parsed = null;
  try { parsed = JSON.parse(json); } catch { /* */ }
  check('Copy JSON is valid JSON with 6 items', parsed?.version === 2 && parsed.items?.length === 6);

  await clickUi('.dfoot [data-act=dl-md]');
  await clickUi('.dfoot [data-act=dl-json]');
  await sleep(1500);
  const files = readdirSync(join(OUT, 'downloads'));
  const mdFile = files.find((f) => /^redline-localhost-\d+-\d{8}-\d{6}\.md$/.test(f));
  const jsonFile = files.find((f) => f.endsWith('.json'));
  check('Download .md saved', !!mdFile, files.join(', '));
  check('Download .json saved', !!jsonFile);
  if (mdFile) check('downloaded MD is UTF-8 intact', readFileSync(join(OUT, 'downloads', mdFile), 'utf8').includes('⟦As everyone knows, ⟧'));
  writeOut('export.md', md);
  writeOut('export.json', json);

  // ---- 9. re-render (HMR) re-anchors ------------------------------------------
  await clickUi('.drawer .dhead button'); // collapse drawer
  await page.evaluate(() => document.getElementById('rerender').click());
  await sleep(800);
  const hl2 = await highlights();
  check('after re-render, highlights re-anchor', hl2['rl-replace']?.includes('absolutely a game changer') && hl2['rl-delete']?.includes('As everyone knows, '), JSON.stringify(hl2));
  check('after re-render, badges still 6', (await uiAll('.badge')).length === 6);

  // ---- 10. exit + fresh session + restore ---------------------------------------
  await page.keyboard.press('Escape'); // tool off
  await page.keyboard.press('Escape'); // exit
  await sleep(200);
  check('Esc Esc exits review mode', !(await page.evaluate(() => !!document.querySelector('redline-review'))));
  check('highlights cleared on exit', Object.keys(await highlights()).length === 0);
  await activate();
  check('re-activation starts a fresh session', (await ui('.toolbar .count'))?.text === '0');
  const t = await ui('.toast');
  check('restore toast offered', t?.text.includes('Restore previous review (6 items · exported ✓)'), t?.text);
  await clickUi('.toast button');
  await sleep(300);
  check('restore brings back the 6 items', (await ui('.toolbar .count'))?.text === '6');

  // ---- 11. reload → restore → re-anchor ---------------------------------------------
  await page.reload({ waitUntil: 'load' });
  await activate();
  await clickUi('.toast button');
  await sleep(400);
  const hl3 = await highlights();
  check('after reload, restore re-anchors text items', hl3['rl-replace']?.[0] === 'absolutely a game changer' && hl3['rl-comment']?.includes('islands architecture'));
  check('after reload, 6 badges', (await uiAll('.badge')).length === 6);
  await shot('04-restored-after-reload');

  // ---- 12. second page ----------------------------------------------------------------
  await page.goto(`${BASE}/second.html`, { waitUntil: 'load' });
  await activate();
  await clickUi('.toast button');
  await sleep(400);
  check('restore on another page opens the list', !!(await ui('.drawer.open')));
  const heads = await uiAll('.pagehead');
  check('items grouped under their page', heads.some((x) => x.includes('/blog.html')), heads.join(' | '));
  await selectText('really quite short');
  await clickUi('.actionbar button:nth-child(2)');
  await page.keyboard.press('Enter');
  await sleep(200);
  check('add an item on page two', (await ui('.toolbar .count'))?.text === '7');
  await clickUi('.toolbar .tb[title^="Copy review as Markdown"]');
  await sleep(300);
  const md2 = await page.evaluate(() => navigator.clipboard.readText()).catch(() => '');
  check('multi-page export groups by page', md2.includes('(2 pages, 7 items)') && md2.includes('## Page: /second.html'), md2.split('\n')[0]);
  await shot('05-second-page');
  writeOut('export-two-pages.md', md2);

  // ---- 13. strict CSP page -------------------------------------------------------------
  await page.goto(`${BASE}/csp.html`, { waitUntil: 'load' });
  await activate();
  const tb = await ui('.toolbar');
  check('UI renders under a strict CSP (styled toolbar)', tb?.box && tb.box.h > 20 && tb.box.h < 80, JSON.stringify(tb?.box));
  await clickUi('.toast button.x').catch(() => {});
  await selectText('forbids inline styles');
  await clickUi('.actionbar button:nth-child(2)');
  await page.keyboard.press('Enter');
  await sleep(200);
  const hl4 = await highlights();
  check('highlights work under a strict CSP', hl4['rl-delete']?.[0] === 'forbids inline styles', JSON.stringify(hl4));
  await shot('06-csp');

  } // tools

  if (PART === 'elements') {
  // ---- 14. v0.2a tools on a fresh session ------------------------------------------------
  await page.goto(`${BASE}/blog.html`, { waitUntil: 'load' });
  await activate();
  await clickUi('.toast button.x').catch(() => {});
  check('fresh session for v0.2a block', (await count()) === '0');

  // point comment (default mode remembered: Comment)
  {
    const c = await textCoords('For years this blog');
    await page.mouse.click(c.x1 + 1, c.y1);
    await sleep(250);
    check('click in text opens the point popover in Comment mode', (await ui('.popover .mode.on'))?.text.includes('Comment here'));
    await page.keyboard.type('New paragraph here');
    await saveShortcut();
    check('point comment created', (await count()) === '1');
  }
  // Clicks only open the point popover on text: not in margins, between paragraphs or on images/spinners.
  {
    const p = await elBox('article.post > p:nth-of-type(2)');
    const b = await elBox('.spinner');
    for (const [x, y, where] of [[p.l - 60, p.cy, 'left margin'], [p.r + 80, p.cy, 'right margin'], [p.cx, p.t - 6, 'between paragraphs'], [b.cx, b.cy, 'spinner']]) {
      await page.mouse.click(x, y);
      await sleep(200);
      const pop = await ui('.popover');
      check(`click on empty space (${where}) opens nothing`, !pop);
      if (pop) await page.keyboard.press('Escape');
    }
  }
  // Right-click cancels like Esc while something is in progress; otherwise the page keeps its context menu.
  {
    await page.evaluate(() => { window.__ctx = 0; document.addEventListener('contextmenu', (e) => { window.__ctx++; e.preventDefault(); }); });
    const ctx = () => page.evaluate(() => window.__ctx);
    const c = await textCoords('For years this blog');
    await page.mouse.click(c.x1 + 20, c.y1, { button: 'right' });
    await sleep(150);
    check('right-click with nothing open is left to the page', (await ctx()) === 1 && !(await ui('.popover')));
    await selectText('the bundle had grown');
    await page.mouse.click(c.x1 + 20, c.y1, { button: 'right' });
    await sleep(150);
    check('right-click dismisses the selection bar', !(await ui('.actionbar')) && (await ctx()) === 1);
    await page.mouse.click(c.x1 + 1, c.y1);
    await sleep(250);
    await page.mouse.click(c.x1 + 20, c.y1, { button: 'right' });
    await sleep(150);
    check('right-click cancels an empty popover', !(await ui('.popover')) && (await ctx()) === 1);
    await page.mouse.click(c.x1 + 1, c.y1);
    await sleep(250);
    await page.keyboard.type('keep me');
    await page.mouse.click(c.x1 + 20, c.y1, { button: 'right' });
    await sleep(150);
    check('right-click keeps a popover with typed text', (await uiValue('.popover textarea')) === 'keep me');
    await page.keyboard.press('Escape');
    await page.keyboard.press('e');
    await sleep(100);
    await page.mouse.click(c.x1 + 20, c.y1, { button: 'right' });
    await sleep(150);
    check('right-click leaves the Element tool', !(await ui('.tool-element.on')) && (await ctx()) === 1 && (await count()) === '1');
    await page.keyboard.press('t');
    await sleep(100);
  }
  // keyboard: D on a selection, with a note + Enter
  await selectText('the bundle had grown');
  await page.keyboard.press('d');
  await sleep(200);
  await page.keyboard.type('Delete similar phrases too');
  await page.keyboard.press('Enter');
  await sleep(200);
  check('D shortcut + note + Enter creates a delete with a comment', (await count()) === '2');
  // keyboard: C with tags
  await selectText('Content collections');
  await page.keyboard.press('c');
  await sleep(200);
  await page.keyboard.type('Is this still true in v5?');
  await clickUi('.popover .tag:nth-child(1)'); // ❓ Question
  await clickUi('.popover .tag:nth-child(2)'); // ‼ Must
  await saveShortcut();
  check('C shortcut + tags', (await count()) === '3');
  // snippets
  await selectText('very');
  await page.keyboard.press('c');
  await sleep(200);
  await clickUi('.popover .snippets .chip:nth-child(1)'); // "Typo"
  check('snippet fills the comment', (await uiValue('.popover textarea')) === 'Typo');
  await saveShortcut();
  // element tool via E; gap insert near the DX card's right edge (cards flow horizontally)
  await page.keyboard.press('e');
  {
    const b = await elBox('[data-testid="card-dx"]');
    await page.mouse.move(b.r - 3, b.cy);
    await sleep(150);
    const label = await ui('.hover-label');
    check('edge hover shows an insertion line', !!label && label.text.startsWith('Insert after box “DX'), label?.text);
    await page.mouse.click(b.r - 3, b.cy);
    await sleep(250);
    await page.keyboard.type('A 4th card about image optimisation');
    await saveShortcut();
    check('gap insert created', (await count()) === '5');
    check('gap line rendered', !!(await ui('.gap-line.insert')));
  }
  // group: Shift+click two cards, Enter
  {
    const a = await elBox('.Card_root__3xYz1:nth-child(1) h3');
    await page.keyboard.down('Shift');
    await page.mouse.click(a.cx, a.cy);
    const b = await elBox('.Card_root__3xYz1:nth-child(2) h3');
    await page.mouse.click(b.cx, b.cy);
    await page.keyboard.up('Shift');
    await sleep(150);
    check('group bar shows 2 elements', (await ui('.groupbar'))?.text.includes('2 elements'));
    await page.keyboard.press('Enter');
    await sleep(200);
    await page.keyboard.type('Card titles should be bolder');
    await saveShortcut();
    check('group comment created', (await count()) === '6');
  }
  // relate: hover Subscribe + A → click the other button → Match style
  {
    const a = await elBox('[data-testid="subscribe"]');
    await page.mouse.move(a.cx, a.cy);
    await sleep(100);
    await page.keyboard.press('a');
    await sleep(150);
    // The source outline stays on the element while scrolling.
    const before = (await ui('.pin-box.draft'))?.box;
    const y0 = await page.evaluate(() => scrollY);
    await page.mouse.wheel({ deltaY: -120 });
    await sleep(300);
    const scrolled = y0 - (await page.evaluate(() => scrollY));
    const after = (await ui('.pin-box.draft'))?.box;
    const moved = before && after ? after.y - before.y : null;
    check('relate source outline follows the element when scrolling', scrolled > 50 && moved !== null && Math.abs(moved - scrolled) <= 3, `page scrolled ${scrolled}, outline moved ${moved}`);
    const b = await elBox('#rerender');
    await page.mouse.move(b.cx, b.cy, { steps: 4 });
    check('preview arrow while choosing the destination', (await uiAll('.arrows path.rubber')).length === 1);
    await page.mouse.click(b.cx, b.cy);
    await sleep(250);
    check('source and destination are both outlined', (await uiAll('.pin-box.draft')).length === 2);
    const q = (await ui('.popover .quote'))?.text ?? '';
    check('relate popover describes both ends in plain words', q.includes('Button “Subscribe”') && q.includes('→ button “Re-render article') && !/[#\[\]>]/.test(q), q);
    const modes = await uiAll('.popover .mode');
    check('relate popover offers element verbs', modes.join('|') === 'Swap|Match style|Make consistent|Link|Move', modes.join('|'));
    await clickUi('.popover .mode[data-mode="match-style"]');
    await saveShortcut();
    check('relate (match style) created', (await count()) === '7');
  }
  // relate text → point (Move)
  await page.keyboard.press('t');
  await selectText('I can now edit, save and see the result before my coffee cools down.');
  await page.keyboard.press('a');
  await sleep(150);
  {
    const c = await textCoords('The other game changer');
    await page.mouse.move(c.x1 + 1, c.y1, { steps: 4 });
    await page.mouse.click(c.x1 + 1, c.y1);
    await sleep(250);
    const modes = await uiAll('.popover .mode');
    check('text → point relate offers Move | Link', modes.join('|') === 'Move|Link', modes.join('|'));
    await saveShortcut();
    check('relate (move) created', (await count()) === '8');
    await sleep(300);
    const arrows = await uiAll('.arrows path.arrow');
    check('relation arrows drawn', arrows.length === 2, String(arrows.length));
  }
  // page note
  await page.keyboard.press('p');
  await sleep(150);
  await page.keyboard.type('The whole page feels cramped on mobile');
  await saveShortcut();
  check('page note created', (await count()) === '9');
  // cheat sheet
  await page.keyboard.press('?');
  check('? opens the shortcut sheet', !!(await ui('.cheat')));
  await page.keyboard.press('Escape');
  check('Esc closes it', !(await ui('.cheat')));
  // export (Shift+C) and check the new kinds
  await page.keyboard.down('Shift'); await page.keyboard.press('KeyC'); await page.keyboard.up('Shift');
  await sleep(300);
  const md3 = await page.evaluate(() => navigator.clipboard.readText()).catch(() => '');
  writeOut('export-v02a.md', md3);
  check('MD: point comment', md3.includes('💬 Comment at point') && md3.includes('- **Comment:** New paragraph here'));
  check('MD: delete with comment', /⌫ Delete text\n- \*\*Text:\*\* "the bundle had grown"\n- \*\*Comment:\*\* Delete similar phrases too/.test(md3));
  check('MD: tags + question/must summary', md3.includes('· ❓ Question · ‼ Must') && md3.includes('**Questions for you:**') && md3.includes('**Must fix:**'));
  check('MD: gap insert', md3.includes('⁺ Insert here') && md3.includes('- **After:** `div[data-testid="card-dx"]`') && md3.includes('- **Before:** (end of the container)'));
  check('MD: group', md3.includes('💬 Comment on 2 elements'));
  check('MD: match style with styles', md3.includes('⤳ Match style') && md3.includes('- **From styles:**') && md3.includes('- **To styles:**'));
  check('MD: move', md3.includes('⤳ Move') && md3.includes('- **To:** point …'));
  check('MD: page note first on its page', md3.indexOf('🗒') === -1 && /## Page: \/blog\.html[^\n]*\n\n### \d+\. 💬 Page note/.test(md3));
  check('MD: element styles captured', /\*\*Styles:\*\* display: /.test(md3) || md3.includes('From styles'));
  // copy new only
  await selectText('Subscribe to hear');
  await page.keyboard.press('c');
  await sleep(150);
  await page.keyboard.type('CTA copy is weak');
  await saveShortcut();
  await page.keyboard.down('Shift'); await page.keyboard.press('KeyN'); await page.keyboard.up('Shift');
  await sleep(300);
  const mdNew = await page.evaluate(() => navigator.clipboard.readText()).catch(() => '');
  writeOut('export-new-only.md', mdNew);
  check('Shift+N copies only new items', mdNew.includes('1 new or changed item of 10') && mdNew.includes('CTA copy is weak') && !mdNew.includes('New paragraph here'), mdNew.split('\n')[0]);
  await shot('07-v02a');
  // viewport presets (moves the tab into a popup window)
  {
    const before = await page.evaluate(() => innerWidth);
    await page.keyboard.press('v');
    await sleep(100);
    await clickUi('.menu [data-act=vp-mobile]');
    await sleep(2000);
    const w = await page.evaluate(() => innerWidth);
    check('Mobile preset resizes the viewport to 375', Math.abs(w - 375) <= 2, `innerWidth ${before} → ${w}`);
    check('review survives the window move', (await count()) === '10');
    await page.keyboard.press('v');
    await sleep(100);
    await clickUi('.menu [data-act=vp-restore]');
    await sleep(1500);
    const w2 = await page.evaluate(() => innerWidth);
    if (process.env.DEBUG_VP) {
      const w = await sw.worker();
      console.log('WINDOWS', JSON.stringify(await w.evaluate(async () => (await chrome.windows.getAll({ populate: true })).map((x) => ({ id: x.id, type: x.type, w: x.width, state: x.state, tabs: x.tabs.map((t) => t.url) })))));
      console.log('SESSION', JSON.stringify(await w.evaluate(() => chrome.storage.session.get(null))));
    }
    check('Back to the normal window', w2 > 375, `innerWidth ${w2}`);
  }

  // Long proposed text: a small chip by default; opens into a movable, resizable card linked to its origin.
  {
    await page.evaluate(() => window.scrollTo(0, 0));
    await sleep(150);
    await selectText('Hot reload that just works.');
    await page.keyboard.press('r');
    await sleep(150);
    const long = 'Hot reload that works on every save, including content files, styles and islands; '.repeat(4).trim();
    await page.keyboard.type(long);
    await saveShortcut();
    const chip = await ui('.bubble.chip');
    await shot('08-note-chip');
    check('long replacement collapses into a chip', !!chip && chip.box.w <= 222 && !(await ui('.note-card')), chip && `${chip.box.w}x${chip.box.h}`);
    await page.mouse.click(chip.box.x, chip.box.y);
    await sleep(150);
    const card = await ui('.note-card');
    check('chip opens a card with the full text', !!card && card.text.includes(long) && !(await ui('.bubble.chip')));
    check('card scrolls instead of covering the page', card && card.box.h <= 222, card && `${card.box.h}`);
    const head = await ui('.note-card .nhead');
    await page.mouse.move(head.box.x - 60, head.box.y);
    await page.mouse.down();
    await page.mouse.move(head.box.x + 140, head.box.y + 160, { steps: 8 });
    await page.mouse.up();
    await sleep(150);
    const moved = await ui('.note-card');
    const vw = await page.evaluate(() => innerWidth);
    check('card can be dragged away (and stays inside the viewport)', (Math.abs(moved.box.x - card.box.x - 200) < 3 || moved.box.x + moved.box.w / 2 <= vw - 3) && moved.box.x !== card.box.x && Math.abs(moved.box.y - card.box.y - 160) < 3, `${card.box.x},${card.box.y} → ${moved.box.x},${moved.box.y}`);
    await shot('08-note-card');
    check('a leader line links the moved card to its origin', !!(await ui('.arrows .leader')));
    const y0 = await page.evaluate(() => scrollY);
    await page.evaluate(() => window.scrollBy(0, scrollY > 150 ? -100 : 100));
    await sleep(300);
    const dy = (await page.evaluate(() => scrollY)) - y0; // signed
    const scrolled = await ui('.note-card');
    check('moved card still scrolls with its origin', dy !== 0 && Math.abs(moved.box.y - scrolled.box.y - dy) < 3, `scroll ${dy}, card ${moved.box.y} → ${scrolled.box.y}`);
    await clickUi('.note-card .nhead button[title="Collapse"]');
    await sleep(150);
    check('collapse turns the card back into a chip', !(await ui('.note-card')) && !!(await ui('.bubble.chip')));
    await page.keyboard.press('o');
    await sleep(150);
    check('O opens all long texts', !!(await ui('.note-card')));
    await page.keyboard.press('o');
    await sleep(150);
    check('O again collapses them', !(await ui('.note-card')));
    check('short proposed text still shows in full', (await uiAll('.bubble')).some((t) => t === '+ A 4th card about image optimisation'));
  }
  // Preview: edits applied in the page. Markup stays on while reviewing; clean is read-only.
  {
    const html0 = await bodyHtml();
    const text0 = await page.evaluate(() => document.body.textContent.replace(/[\d.]+s\b/g, ''));
    const pHeight = () => page.evaluate(() => [...document.querySelectorAll('p')].find((p) => p.textContent.includes('Hot reload that just works'))?.getBoundingClientRect().height);
    const nIns = () => page.evaluate(() => document.querySelectorAll('redline-ins').length);
    const h0 = await pHeight();
    await page.keyboard.press('m');
    await sleep(300);
    const ins = await nIns();
    check('M: markup preview inserts the proposed text into the page', ins >= 2, `${ins} inserted`);
    const h1 = await pHeight();
    check('inserted text reflows the page (paragraph grows)', h1 > h0 + 20, `${h0} → ${h1}`);
    check("page's own text is untouched in markup", (await page.evaluate(() => document.body.textContent.replace(/[\d.]+s\b/g, ''))) === text0);
    check('notes are hidden while the text is in the page', !(await ui('.bubble.chip')) && !(await ui('.note-card')));
    check('deleted text struck out in markup', (await highlights())['rl-delete']?.some((t) => t.includes('the bundle had grown')));
    check('markup keeps the Text tool on', !!(await ui('.tool-text.on')) && !!(await ui('.preview.on')));
    await shot('09-preview-markup');
    // Review while previewing: a new replacement shows up in the page right away.
    const n0 = Number(await count());
    await selectText('under a second');
    await page.keyboard.press('r');
    await sleep(150);
    await page.keyboard.type('instantly');
    await saveShortcut();
    await sleep(300);
    check('a replacement made in markup is added', Number(await count()) === n0 + 1);
    check('...and appears in the page at once', (await nIns()) === ins + 1);
    check('...with the old text struck out', (await highlights())['rl-replace']?.some((t) => t.includes('under a second')));
    // Element tool also works in markup; our inserted text is not pickable as page content.
    await page.keyboard.press('e');
    await sleep(100);
    check('Element tool works in markup (preview stays on)', !!(await ui('.tool-element.on')) && !!(await ui('.preview.on')));
    {
      const r = await page.evaluate(() => { const b = [...document.querySelectorAll('redline-ins')].find((e) => getComputedStyle(e).display === 'inline').getClientRects()[0]; return { x: b.left + 10, y: b.top + b.height / 2 }; });
      await page.mouse.move(r.x, r.y);
      await sleep(100);
      check('inserted text is not hovered as an element', !((await ui('.hover-label'))?.html ?? '').includes('display:block'));
      await page.mouse.click(r.x, r.y);
      await sleep(200);
      check('clicking inserted text opens its item for editing', ((await ui('.popover'))?.text ?? '').includes('Replace'));
      await page.keyboard.press('Escape');
      await sleep(100);
    }
    await page.keyboard.press('t');
    await sleep(100);
    // Clean: read-only, tools off.
    await page.keyboard.press('m');
    await sleep(700); // let the page's clock tick: preview survives page mutations
    const t2 = await page.evaluate(() => document.body.textContent);
    check('clean preview hides deleted and replaced text', !t2.includes('the bundle had grown') && !t2.includes('Hot reload that just works') && !t2.includes('under a second'));
    check('clean preview survives page updates', (await nIns()) === ins + 1);
    check('no strike-through in clean view', !(await highlights())['rl-delete']);
    check('clean view is read-only (tool off)', !(await ui('.tool-text.on')));
    await shot('09-preview-clean');
    await page.keyboard.press('t');
    await sleep(200);
    check('picking a tool in clean view returns to markup', !!(await ui('.tool-text.on')) && ((await ui('.preview'))?.text ?? '').includes('Markup'));
    await page.keyboard.press('m'); // clean
    await sleep(100);
    await page.keyboard.press('m'); // off
    await sleep(300);
    check('preview off: no inserted text left', (await nIns()) === 0);
    check('the tool comes back after clean view', !!(await ui('.tool-text.on')));
    check('highlights re-anchor after preview', (await highlights())['rl-delete']?.some((t) => t.includes('the bundle had grown')));
    // Exact restore (with the new item removed from the comparison: it only adds overlay, not page DOM).
    check('page restored exactly', (await bodyHtml()) === html0);
  }
  } // elements

  if (PART === 'edit') {
  await page.goto(`${BASE}/blog.html`, { waitUntil: 'load' });
  await activate();
  // ---- Edit tool: type in the page like a word processor ------------------
  {
    const n0 = Number(await count());
    const nIns = () => page.evaluate(() => document.querySelectorAll('redline-ins').length);
    const ctrl = async (key, shift = false) => { await page.keyboard.down('Control'); if (shift) await page.keyboard.down('Shift'); await page.keyboard.press(key); if (shift) await page.keyboard.up('Shift'); await page.keyboard.up('Control'); await sleep(300); };
    await page.keyboard.press('w');
    await sleep(300);
    check('W: Edit tool on, with the markup preview', !!(await ui('.tool-edit.on')) && ((await ui('.preview'))?.text ?? '').includes('Markup'));
    let c = await textCoords('MDX');
    await page.mouse.click(c.x2, c.y2);
    await sleep(200);
    check('a click in the text shows our caret', ((await ui('.edit-caret'))?.html ?? '').includes('display:block'));
    const i0 = await nIns();
    await page.keyboard.type(' files', { delay: 15 });
    await sleep(300);
    check('typing creates one insertion item', Number(await count()) === n0 + 1, `${n0} → ${await count()}`);
    check('...shown in the page as you type', (await nIns()) === i0 + 1);
    await page.keyboard.type(' too', { delay: 15 });
    await sleep(300);
    check('continued typing extends the same item', Number(await count()) === n0 + 1);
    await shot('10-edit-typing');
    // Backspace over original text
    c = await textCoords('out of the box.');
    await page.mouse.click(c.x2 + 0.5, c.y2);
    await sleep(150);
    for (let i = 0; i < 4; i++) await page.keyboard.press('Backspace');
    await sleep(300);
    check('Backspace strikes out original text', (await highlights())['rl-delete']?.includes('box.'), JSON.stringify((await highlights())['rl-delete']));
    check('...as one deletion item', Number(await count()) === n0 + 2);
    // Double-click a word and type over it
    c = await textCoords('Markdown');
    await page.mouse.click(c.x1 + 10, c.y1, { count: 2, clickCount: 2 });
    await sleep(250);
    check('double-click selects a word (our selection)', !!(await ui('.edit-sel')));
    await page.keyboard.type('Markup', { delay: 15 });
    await sleep(300);
    check('select + type replaces', (await highlights())['rl-replace']?.includes('Markdown') && Number(await count()) === n0 + 3, JSON.stringify((await highlights())['rl-replace']));
    await ctrl('KeyZ');
    check('Ctrl+Z undoes the replacement', Number(await count()) === n0 + 2 && !(await highlights())['rl-replace']?.includes('Markdown'));
    await ctrl('KeyZ', true);
    check('Ctrl+Shift+Z redoes it', Number(await count()) === n0 + 3 && (await highlights())['rl-replace']?.includes('Markdown'));
    // Click inside inserted text and keep typing there
    {
      const r = await page.evaluate(() => {
        const hs = [...document.querySelectorAll('redline-ins')].filter((e) => getComputedStyle(e).display === 'inline');
        const h = hs.find((e) => e.nextSibling?.textContent?.startsWith('work') || e.previousSibling?.textContent?.endsWith('MDX '));
        const b = h.getClientRects()[0];
        return { x: b.right - 2, y: b.top + b.height / 2, w: b.width };
      });
      await page.mouse.click(r.x, r.y);
      await sleep(200);
      check('clicking inserted text places the caret (no popover)', !(await ui('.popover')) && ((await ui('.edit-caret'))?.html ?? '').includes('display:block'));
      await page.keyboard.type('!', { delay: 15 });
      await sleep(300);
      const r2 = await page.evaluate(() => [...document.querySelectorAll('redline-ins')].filter((e) => getComputedStyle(e).display === 'inline').find((e) => e.nextSibling?.textContent?.startsWith('work') || e.previousSibling?.textContent?.endsWith('MDX ')).getClientRects()[0].width);
      check('typing inside inserted text grows that same item', Number(await count()) === n0 + 3 && r2 > r.w, `${r.w} → ${r2}`);
    }
    // Comment from the editor
    c = await textCoords('dev server');
    await page.mouse.click(c.x1, c.y1, { count: 2, clickCount: 2 });
    await sleep(250);
    check('a selection offers Comment / Relate', ((await ui('.actionbar'))?.text ?? '').includes('Comment') && !((await ui('.actionbar'))?.text ?? '').includes('Replace'));
    await page.keyboard.down('Control'); await page.keyboard.down('Alt'); await page.keyboard.press('KeyM'); await page.keyboard.up('Alt'); await page.keyboard.up('Control');
    await sleep(200);
    check('Ctrl+Alt+M opens a comment on the selection', ((await ui('.popover'))?.text ?? '').includes('Comment on text'));
    await page.keyboard.type('Which server?');
    await saveShortcut();
    check('...and saves it', Number(await count()) === n0 + 4);
    // Esc stops editing; single-key shortcuts work again
    await page.mouse.click((await textCoords('MDX')).x1, (await textCoords('MDX')).y1);
    await sleep(150);
    await page.keyboard.press('Escape');
    await sleep(100);
    check('Esc hides the caret', !((await ui('.edit-caret'))?.html ?? '').includes('display:block') && !!(await ui('.tool-edit.on')));
    await page.keyboard.press('e');
    await sleep(100);
    check('then E switches to Element (markup stays on)', !!(await ui('.tool-element.on')) && !!(await ui('.preview.on')));
    await page.keyboard.press('w');
    await sleep(100);
    // Export carries the edits as ordinary items
    await page.keyboard.down('Shift'); await page.keyboard.press('KeyC'); await page.keyboard.up('Shift');
    await sleep(300);
    const mdE = await page.evaluate(() => navigator.clipboard.readText()).catch(() => '');
    writeOut('export-edit.md', mdE);
    check('MD: typed insertion', /Insert[\s\S]{0,400}files too!/.test(mdE));
    check('MD: typed replacement', mdE.includes('"Markdown"') && mdE.includes('"Markup"'));
    check('MD: backspaced deletion', /Delete[\s\S]{0,200}"box\."/.test(mdE));
    // Legacy Text tool preference
    check('legacy Text tool is shown when the preference is on', ((await ui('.tool-text'))?.html ?? '').includes('shown'));
    await clickUi('.more');
    await sleep(100);
    await clickUi('.menu [data-act=legacy-text]');
    await sleep(200);
    check('...and hidden when turned off', !((await ui('.tool-text'))?.html ?? '').includes('shown'));
    // ---- Enter, joining paragraphs, links -------------------------------
    await page.keyboard.press('w');
    await sleep(100);
    {
      const n1 = Number(await count());
      c = await textCoords('4s instead');
      const rel = () => page.evaluate(() => {
        const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
        for (let n = w.nextNode(); n; n = w.nextNode()) { const i = n.data.indexOf('instead of 90s'); if (i >= 0) { const r = document.createRange(); r.setStart(n, i); r.setEnd(n, i + 7); return r.getClientRects()[0].top - n.parentElement.getBoundingClientRect().top; } }
      });
      const y0 = await rel();
      // caret after "4s": click right after the "s"
      const c4 = await page.evaluate(() => {
        const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
        for (let n = w.nextNode(); n; n = w.nextNode()) { const i = n.data.indexOf('4s instead'); if (i >= 0) { const r = document.createRange(); r.setStart(n, i + 1); r.setEnd(n, i + 2); const b = r.getClientRects()[0]; return { x: b.right - 1, y: b.top + b.height / 2 }; } }
      });
      await page.mouse.click(c4.x, c4.y);
      await sleep(150);
      await page.keyboard.press('Enter');
      await page.keyboard.type('Really fast.', { delay: 10 });
      await sleep(400);
      const y1 = await rel();
      check('Enter starts a new paragraph (the rest moves down)', y1 > y0 + 30, `${y0} → ${y1}`);
      check('...as one insertion item', Number(await count()) === n1 + 1);
    }
    {
      const n2 = Number(await count());
      c = await textCoords('The dev server');
      await page.mouse.click(c.x1 - 0.5, c.y1);
      await sleep(150);
      await page.keyboard.press('Backspace');
      await sleep(300);
      check('Backspace at a paragraph start joins it with the previous one', Number(await count()) === n2 + 1);
      await page.mouse.click(c.x1 - 0.5, c.y1);
      await sleep(150);
      await page.keyboard.press('Enter');
      await sleep(300);
      check('Enter at the start of a joined paragraph un-joins it', Number(await count()) === n2);
      await page.mouse.click(c.x1 - 0.5, c.y1);
      await sleep(150);
      await page.keyboard.press('Backspace');
      await sleep(300);
      check('(joined again)', Number(await count()) === n2 + 1);
    }
    {
      const n3 = Number(await count());
      c = await textCoords('islands architecture');
      await page.mouse.click(c.x1 + 30, c.y1);
      await sleep(150);
      check('a click on a link in Edit does not navigate', page.url().endsWith('/blog.html'));
      await page.keyboard.down('Control'); await page.keyboard.press('KeyK'); await page.keyboard.up('Control');
      await sleep(200);
      const pop = await ui('.popover');
      check('Ctrl+K in a link opens "Edit link" with its address', (pop?.text ?? '').includes('Edit link') && (await uiValue('.popover textarea')) === 'https://docs.astro.build/en/concepts/islands/');
      await page.keyboard.down('Control'); await page.keyboard.press('KeyA'); await page.keyboard.up('Control');
      await page.keyboard.type('https://docs.astro.build/en/concepts/islands/#overview');
      await page.keyboard.press('Enter');
      await sleep(300);
      check('...saves a link change', Number(await count()) === n3 + 1);
      await selectText('plain HTML');
      await page.keyboard.down('Control'); await page.keyboard.press('KeyK'); await page.keyboard.up('Control');
      await sleep(200);
      check('Ctrl+K on plain selected text offers "Add link"', ((await ui('.popover'))?.text ?? '').includes('Add link'));
      await page.keyboard.type('https://en.wikipedia.org/wiki/HTML');
      await page.keyboard.press('Enter');
      await sleep(300);
      check('...saves a new link', Number(await count()) === n3 + 2);
    }
    // ---- formatting ------------------------------------------------------
    {
      const n4 = Number(await count());
      const fmt = () => page.evaluate(() => [...document.querySelectorAll('redline-fmt')].map((w) => [w.textContent, getComputedStyle(w).fontWeight, getComputedStyle(w).fontStyle]));
      const html0 = await page.evaluate(() => document.querySelector('article').innerHTML.length);
      c = await textCoords('everything else');
      await page.mouse.click(c.x1 + 5, c.y1, { count: 2, clickCount: 2 });
      await sleep(250);
      const ctrlKey = async (code, { alt = false } = {}) => { await page.keyboard.down('Control'); if (alt) await page.keyboard.down('Alt'); await page.keyboard.press(code); if (alt) await page.keyboard.up('Alt'); await page.keyboard.up('Control'); await sleep(300); };
      await ctrlKey('KeyB');
      const f1 = await fmt();
      check('Ctrl+B makes the selected page text bold in the page', f1.some(([t, w]) => t === 'everything' && Number(w) >= 700), JSON.stringify(f1));
      check('...as one format item', Number(await count()) === n4 + 1);
      await page.mouse.click(c.x1 + 5, c.y1, { count: 2, clickCount: 2 });
      await sleep(250);
      await ctrlKey('KeyB');
      check('Ctrl+B again undoes it (item gone, text unwrapped)', Number(await count()) === n4 && !(await fmt()).some(([t]) => t === 'everything'));
      await page.mouse.click(c.x1 + 5, c.y1, { count: 2, clickCount: 2 });
      await sleep(250);
      await ctrlKey('KeyI');
      check('Ctrl+I italicises', (await fmt()).some(([t, , st]) => t === 'everything' && st === 'italic') && Number(await count()) === n4 + 1);
      // the reviewer's own inserted text: formatting goes onto that item
      const r = await page.evaluate(() => {
        const h = [...document.querySelectorAll('redline-ins')].find((e) => e.parentElement?.textContent.includes('Builds in') && getComputedStyle(e).display === 'inline');
        const b = [...h.getClientRects()].pop();
        return { x: b.right - 2, y: b.top + b.height / 2 };
      });
      await page.mouse.click(r.x, r.y);
      await sleep(200);
      await page.keyboard.down('Shift');
      for (let i = 0; i < 5; i++) await page.keyboard.press('ArrowLeft');
      await page.keyboard.up('Shift');
      await sleep(100);
      await ctrlKey('KeyB');
      check('Ctrl+B inside inserted text formats that item (no new item)', Number(await count()) === n4 + 1, `${n4} → ${await count()} ${JSON.stringify(await fmt())} ${(await ui('.edit-sel'))?.html}`);
      // comment on some words of the reviewer's own inserted text: it goes onto that item
      {
        const r2 = await page.evaluate(() => {
          const h = [...document.querySelectorAll('redline-ins')].find((e) => e.parentElement?.textContent.includes('Builds in') && getComputedStyle(e).display === 'inline');
          const b = [...h.getClientRects()].pop();
          return { x: b.right - 2, y: b.top + b.height / 2 };
        });
        await page.mouse.click(r2.x, r2.y);
        await sleep(200);
        await page.keyboard.down('Shift');
        for (let i = 0; i < 5; i++) await page.keyboard.press('ArrowLeft');
        await page.keyboard.up('Shift');
        await sleep(200);
        const bar = (await ui('.actionbar'))?.text ?? '';
        check('a selection inside inserted text offers Comment (not Relate)', bar.includes('Comment') && !bar.includes('Relate'), bar);
        await ctrlKey('KeyM', { alt: true });
        const pop = (await ui('.popover'))?.text ?? '';
        check('Ctrl+Alt+M there opens that edit, quoting the selected words', pop.includes('In your inserted text') && pop.includes('Comment on these words'), pop);
        await page.keyboard.type('Is it that fast?');
        await saveShortcut();
        check('...and saves the comment on the same item (no new item)', Number(await count()) === n4 + 1, `${n4} → ${await count()}`);
      }
      await page.keyboard.press('Escape');
      await page.keyboard.press('m'); await sleep(200); await page.keyboard.press('m'); await sleep(300); // clean → off
      check('formatting is undone exactly when the preview goes off', (await page.evaluate(() => document.querySelectorAll('redline-fmt').length)) === 0, `${await page.evaluate(() => document.querySelectorAll('redline-fmt').length)} ${(await ui('.preview'))?.text}`);
      await page.keyboard.press('w');
      await sleep(300);
    }
    await page.keyboard.down('Shift'); await page.keyboard.press('KeyC'); await page.keyboard.up('Shift');
    await sleep(300);
    const mdF = await page.evaluate(() => navigator.clipboard.readText()).catch(() => '');
    writeOut('export-edit2.md', mdF);
    check('MD: new paragraph shown as ¶ with a legend', /Insert:\*\* "¶Really fast\. ?"|Insert:\*\* "[^"]*¶[^"]*Really fast/.test(mdF) && mdF.includes('¶ = start a new paragraph'), (mdF.match(/.*Really fast.*/) ?? [''])[0]);
    check('MD: join paragraphs', mdF.includes('Join paragraphs') && mdF.includes('remove the paragraph break'));
    check('MD: link change with old and new address', mdF.includes('Change link') && mdF.includes('**New address:** https://docs.astro.build/en/concepts/islands/#overview'));
    check('MD: format page text', mdF.includes('Format: make italic') && mdF.includes('- **Make:** italic'));
    check('MD: format inserted text', mdF.includes('- **Format the new text:** bold'), (mdF.match(/.*Really fast.*/) ?? [''])[0]);
    check('MD: comment on words of the inserted text', /- \*\*Comment on "[^"]+" \(in the new text\):\*\* Is it that fast\?/.test(mdF), (mdF.match(/.*Is it that fast.*/) ?? [''])[0]);
    check('MD: add link', mdF.includes('Add link') && mdF.includes('**Make it a link to:** https://en.wikipedia.org/wiki/HTML'));
    await shot('11-edit-paragraphs-links');
  }
  // ---- Send to agent: through the bridge into a tmux pane ------------------
  const hasTools = ['tmux', 'python3'].every((t) => { try { execFileSync('which', [t]); return true; } catch { return false; } });
  if (!hasTools) console.log('(skipped Send to agent: needs tmux and python3)');
  else {
    const BPORT = PORT + 5;
    const bhome = join(OUT, 'bridge'), proj = join(OUT, 'proj'), got = join(OUT, 'pane.txt');
    mkdirSync(bhome, { recursive: true }); mkdirSync(proj, { recursive: true });
    writeFileSync(join(bhome, 'config.json'), JSON.stringify({
      tmux: ['tmux', '-L', 'redline-e2e'], agent_commands: ['cat'], paste_delay: 0.2,
      jobs_dir: join(bhome, 'jobs'), projects: [{ match: `${BASE}/*`, dir: proj }],
    }));
    const env = { ...process.env, REDLINE_BRIDGE_HOME: bhome };
    const bridgeScript = resolve(here, '../../bridge/redline-bridge.py');
    const token = execFileSync('python3', [bridgeScript, 'token'], { env }).toString().trim();
    execFileSync('tmux', ['-L', 'redline-e2e', 'new-session', '-d', '-s', 'agent', '-c', proj, `cat > ${got}`]);
    const bridgeProc = spawn('python3', [bridgeScript, 'serve', '--port', String(BPORT)], { env, stdio: 'ignore' });
    try {
      for (let i = 0; i < 50; i++) { try { if ((await fetch(`http://127.0.0.1:${BPORT}/health`)).ok) break; } catch { /* starting */ } await sleep(100); }
      const r403 = await fetch(`http://127.0.0.1:${BPORT}/targets`, { headers: { 'X-Redline-Token': token, Origin: 'https://evil.example' } });
      check('bridge refuses requests from web pages', r403.status === 403);
      const r401 = await fetch(`http://127.0.0.1:${BPORT}/targets`, { headers: { 'X-Redline-Token': 'wrong' } });
      check('bridge refuses a wrong token', r401.status === 401);

      // Not connected yet: the panel says so and points to the setup.
      await clickUi('.tb.send');
      await sleep(600);
      check('Send opens "Send to your agent"', ((await ui('.sendp'))?.text ?? '').includes('Send to your agent'));
      check('...not connected: it offers the setup', ((await ui('.sendp .status'))?.text ?? '').includes('Set up the bridge'), (await ui('.sendp .status'))?.text);
      await page.keyboard.press('Escape'); await sleep(150);
      check('Esc closes it', !(await ui('.sendp')));

      // Connect on the help page.
      const helpPage = await browser.newPage();
      await helpPage.goto(`chrome-extension://${ext.id}/help.html#agent`);
      await helpPage.type('#bridge-port', String(BPORT));
      await helpPage.type('#bridge-token', token);
      await helpPage.click('#bridge-form button[type=submit]');
      await helpPage.waitForFunction(() => /Connected|bridge|token/.test(document.getElementById('bridge-status')?.textContent ?? ''), { timeout: 5000 }).catch(() => {});
      await sleep(300);
      const st = await helpPage.$eval('#bridge-status', (e) => e.textContent);
      check('help page connects to the bridge', st.startsWith('Connected'), st);
      await helpPage.close();
      await page.bringToFront();

      // Send the review with instructions into the pane.
      await clickUi('.tb.send');
      await sleep(900);
      const opts = (await ui('.sendp select'))?.html ?? '';
      check('targets list the agent pane in this site\'s project (★, preselected)', opts.includes('★') && opts.includes('cat'), opts.slice(0, 300));
      check('...and the launchers for a new agent', opts.includes('New Claude Code in a tmux window'));
      await page.keyboard.type('Make a plan first.');
      await shot('12-send-to-agent');
      await page.keyboard.down('Control'); await page.keyboard.press('Enter'); await page.keyboard.up('Control');
      let text = '';
      for (let i = 0; i < 40 && !text.includes('#'); i++) { await sleep(150); text = existsSync(got) ? readFileSync(got, 'utf8') : ''; }
      check('Send pastes instructions + review into the pane', text.startsWith('Make a plan first.\n\nThe review follows.\n\n# Redline review'), text.slice(0, 120));
      for (let i = 0; i < 30 && (await ui('.sendp')); i++) await sleep(100);
      check('...and the panel closes with a toast', !(await ui('.sendp')) && ((await ui('.toasts'))?.text ?? '').includes('Sent to'), (await ui('.toasts'))?.text);
      writeOut('sent-to-pane.md', text);

      // Instructions only: remembered target, recent instruction offered. (Shift+S opens it too.)
      await page.keyboard.press('Escape'); await sleep(150);
      await page.keyboard.down('Shift'); await page.keyboard.press('KeyS'); await page.keyboard.up('Shift');
      await sleep(900);
      check('recent instructions are offered as chips', ((await ui('.sendp .snippets'))?.text ?? '').includes('Make a plan first.'));
      check('Shift+S opens it', !!(await ui('.sendp')));
      await clickUi('.sendp .mode[data-scope="none"]');
      await clickUi('.sendp textarea');
      await page.keyboard.type('The footer overlaps on mobile; fix it.');
      await page.keyboard.down('Control'); await page.keyboard.press('Enter'); await page.keyboard.up('Control');
      for (let i = 0; i < 40 && !text.includes('About this page'); i++) { await sleep(150); text = readFileSync(got, 'utf8'); }
      check('instructions alone are sent, naming the page', /The footer overlaps on mobile; fix it\.\n\n\(About this page: .*localhost/.test(text), text.slice(-160));
    } finally {
      bridgeProc.kill();
      try { execFileSync('tmux', ['-L', 'redline-e2e', 'kill-server']); } catch { /* gone */ }
    }
  }
  } // edit

  if (PART === 'threads') {
  // ---- Review threads (docs/review-threads.md) on a stand-in site ----------------------
  {
    const TPORT = PORT + 1;
    const tserver = await serve(TPORT, '127.0.0.1'); // 127.0.0.1: the e2e copy may run there without a click (resume)
    const TBASE = `http://127.0.0.1:${TPORT}`;
    await ctx.overridePermissions(TBASE, ['clipboard-read', 'clipboard-write', 'clipboard-sanitized-write']);
    const log = () => page.evaluate(() => fetch('/__threads/log').then((r) => r.json()));
    const hosts = () => page.evaluate(() => document.querySelectorAll('redline-review').length);
    const siteUi = () => page.evaluate(() => document.body.dataset.siteUi);
    try {
      if (await hosts()) { await ext.triggerAction(page); await sleep(400); }
      await page.goto(`${TBASE}/threads.html`, { waitUntil: 'load' });
      await sleep(300);
      check('threads: the stand-in site shows its own thread UI', (await siteUi()) === 'shown');
      await ext.triggerAction(page);
      await sleep(1200);
      check('threads: open threads are highlighted from the milestones', (await highlights())['rl-thread']?.[0] === 'a question goes into a thread', JSON.stringify((await highlights())['rl-thread']));
      check('threads: each gets a numbered comment badge', ((await ui('.threads-layer'))?.text ?? '').trim() === '1' && !!(await ui('.tbadge .ic-comment')), (await ui('.threads-layer'))?.text);
      check('threads: the site UI steps aside (review-threads:host)', (await siteUi()) === 'hidden');
      await page.keyboard.press('Escape'); await sleep(100); // Edit tool off: single-key shortcuts
      await page.keyboard.press('l'); await sleep(300);
      const sec = (await ui('.threads-sec'))?.text ?? '';
      check('threads: the list has a Threads section, resolved ones too', sec.includes('1 open') && sec.includes('Waiting on you') && sec.includes('Resolved'), sec.slice(0, 160));
      await page.keyboard.press('l'); await sleep(200);

      await clickUi('.tbadge');
      check('threads: the badge opens the thread', ((await ui('.threadp'))?.text ?? '').includes('Is this sentence clear enough?'));
      check('...its passage is the active highlight', (await highlights())['rl-thread-active']?.[0] === 'a question goes into a thread');
      await page.keyboard.type('Yes, clear enough.');
      check('threads: the Reply button shows its shortcut', /Ctrl ↵/.test((await ui('.threadp [data-op="reply"]'))?.text ?? ''));
      await saveShortcut(); await sleep(200);
      check('threads: Ctrl+Enter keeps the reply as a draft, and posts nothing', ((await ui('.threadp .tmsg.pending'))?.text ?? '').includes('draft') && !(await log()).log.some((x) => x.op === 'reply'), (await ui('.threadp .tmsg.pending'))?.text);
      check('...the badge shows it, and the toolbar offers Save', !!(await ui('.tbadge.draft')) && ((await ui('.save-threads.shown'))?.text ?? '').includes('Save 1'));
      await clickUi('.threadp .tacts button'); await sleep(200);
      check('...Edit puts it back in the box', (await uiValue('.threadp textarea')) === 'Yes, clear enough.' && !(await ui('.threadp .tmsg.pending')));
      await saveShortcut();
      await clickUi('.tb.save-threads'); await sleep(500);
      const card = (await ui('.threadp'))?.text ?? '';
      check('threads: Save posts it to the endpoint and shows the message', card.includes('Yes, clear enough.') && card.includes('waiting on the agent'), card.slice(0, 200));
      const l1 = (await log()).log.at(-1);
      check('...as same-origin JSON (the page origin, from the content script)', l1?.op === 'reply' && l1.origin === TBASE, JSON.stringify(l1));

      // Unsent text holds the site's live reload (data-review-busy, §6.2).
      await page.keyboard.type('half a thought');
      await sleep(100);
      check('threads: unsent text sets data-review-busy on <html>', await page.evaluate(() => document.documentElement.hasAttribute('data-review-busy')));
      await page.evaluate(() => { window.__notReloaded = true; return fetch('/__threads/bump'); });
      await sleep(800);
      check('...and the site holds its reload meanwhile', await page.evaluate(() => window.__notReloaded === true));
      for (let i = 0; i < 'half a thought'.length; i++) await page.keyboard.press('Backspace');
      await sleep(800);
      check('...cleared text removes it, and the held reload happens', (await page.evaluate(() => window.__notReloaded)) !== true && !(await page.evaluate(() => document.documentElement.hasAttribute('data-review-busy'))));
      await sleep(800);
      if (!(await ui('.threadp'))) {
        if (!(await hosts())) { await ext.triggerAction(page); await sleep(1200); }
        await clickUi('.tbadge');
      }
      await clickUi('.threadp [data-op="resolve"]'); await sleep(600);
      check('threads: Resolve is a draft too: no rebuild yet', await page.evaluate(() => !!document.querySelector('[data-review-thread-start]')) && ((await ui('.threadp'))?.text ?? '').includes('The resolve is a draft'));
      await clickUi('.tb.save-threads');
      await sleep(2500);
      check('threads: saving it rebuilt the page, and Redline came back by itself', (await hosts()) === 1 && (await page.evaluate(() => !document.querySelector('[data-review-thread-start]'))));
      check('...with the thread open, resolved', ((await ui('.threadp'))?.text ?? '').includes('resolved'), (await ui('.threadp'))?.text?.slice(0, 120));
      check('...and the site UI, started after Redline, asked and stepped aside (review-threads:query)', (await siteUi()) === 'hidden');
      await page.keyboard.press('Escape'); await sleep(150);

      // An edit made before the thread: it must come back, shown in the page, after the site's rebuild.
      if (!(await ui('.tool-edit.on'))) await clickUi('.tool-edit');
      {
        const c = await textCoords('Nothing here is published');
        await page.mouse.click(c.x2 + 0.5, c.y2); await sleep(150);
        await page.keyboard.type(' (still a draft)', { delay: 10 }); await sleep(400);
      }
      check('threads: (an edit made before starting a thread)', (await page.evaluate(() => document.querySelectorAll('redline-ins').length)) === 1);
      await page.keyboard.press('Escape'); await sleep(100);

      // A new thread from a selection.
      await selectText('An agent answers in the thread');
      await clickUi('.actionbar button');
      check('threads: a comment offers Thread / Review note', ((await ui('.popover'))?.text ?? '').includes('Start thread') && !!(await ui('.popover .mode[data-mode="item"]')));
      await page.keyboard.type('Who answers first?');
      // Ctrl+Enter also works when the focus has left the text box.
      { const q = await ui('.popover .quote'); await page.mouse.click(q.box.x, q.box.y); await sleep(100); }
      await saveShortcut(); await sleep(400);
      check('threads: a new thread is a draft on its passage, and the page did not reload', !!(await ui('.tbadge.draft')) && !(await ui('.popover')) && !(await log()).log.some((x) => x.op === 'add') && (await highlights())['rl-thread']?.includes('An agent answers in the thread'));
      await page.reload({ waitUntil: 'load' }); await sleep(300);
      if (!(await hosts())) { await ext.triggerAction(page); await sleep(1200); }
      check('threads: drafts survive a reload (offered with the review)', ((await ui('.toasts'))?.text ?? '').includes('1 thread draft'), (await ui('.toasts'))?.text);
      await clickUi('.toasts button'); await sleep(400);
      await clickUi('.tbadge.draft'); await sleep(200);
      check('threads: the draft opens to be changed', (await uiValue('.popover textarea')) === 'Who answers first?');
      await page.keyboard.press('End'); await page.keyboard.type(' Always?');
      await saveShortcut();
      await page.keyboard.press('Escape'); await sleep(100);
      await page.keyboard.press('s');
      await sleep(2500);
      const l2 = (await log()).log.filter((x) => x.op === 'add').at(-1);
      check('threads: Start thread posts the quote with its context', l2?.quote === 'An agent answers in the thread' && l2.text === 'Who answers first? Always?' && l2.prefix?.endsWith('it is about. ') && l2.suffix?.startsWith(', changes the text'), JSON.stringify(l2));
      check('...and Redline comes back after the rebuild with the new thread', (await hosts()) === 1 && ((await ui('.threads-layer'))?.text ?? '').trim() === '3' && !(await ui('.tbadge.draft')), (await ui('.threads-layer'))?.text);
      check('...and says what was saved, after the reload', ((await ui('.toasts'))?.text ?? '').includes('Saved 1 thread change'), (await ui('.toasts'))?.text);
      check('...highlighted from its new milestones', (await highlights())['rl-thread']?.[0] === 'An agent answers in the thread');
      check('...and the edit made before it is shown in the page again at once (no click needed)', (await page.evaluate(() => document.querySelectorAll('redline-ins').length)) === 1);
      check('...and took the threads over while the page was still loading (the site\'s UI was not up meanwhile)', (await page.evaluate(() => window.__siteUiShownAfterLoad)) !== true);
      await page.keyboard.press('Escape'); await sleep(150);

      // The site refuses a passage it can't anchor: say why, offer to keep it as a review note.
      if (!(await ui('.tool-edit.on'))) await clickUi('.tool-edit');
      {
        const a = await textCoords('once it is done'), b = await textCoords('Nothing here');
        await page.mouse.move(a.x1, a.y1); await page.mouse.down(); await page.mouse.move(b.x2, b.y2, { steps: 8 }); await page.mouse.up(); await sleep(250);
      }
      await clickUi('.actionbar button');
      await page.keyboard.type('Across two paragraphs');
      await saveShortcut(); await sleep(200);
      await clickUi('.tb.save-threads');
      await sleep(600);
      const toast = (await ui('.toasts'))?.text ?? '';
      check('threads: a refused thread shows the site\'s reason', toast.includes("can't find that passage"), toast);
      const before = Number((await ui('.count'))?.text);
      await clickUi('.toasts button');
      check('...and Keep as a review note makes it an item', Number((await ui('.count'))?.text) === before + 1);

      // Several drafts and Copy: all written first, one reload, and the copy points at them.
      if (await ui('.tool-edit.on')) await page.keyboard.press('Escape');
      for (const [passage, words] of [['a draft post', 'Which post?'], ['production build', 'Name the command?']]) {
        if (!(await ui('.tool-edit.on'))) await clickUi('.tool-edit');
        await selectText(passage); await clickUi('.actionbar button');
        await page.keyboard.type(words); await saveShortcut(); await sleep(200);
        await page.keyboard.press('Escape'); await sleep(100);
      }
      let loads = 0; const onLoad = () => { loads++; }; page.on('load', onLoad);
      await page.keyboard.press('C'); await sleep(3000);
      page.off('load', onLoad);
      { const all = (await log()).log.filter((x) => x.op === 'add').map((x) => x.text); check('threads: Copy writes all drafts first', ['Which post?', 'Name the command?'].every((w) => all.filter((t) => t === w).length === 1), all.join(' | ')); }
      check('...with one reload of the page', loads === 1, `${loads} reloads`);
      check('...and says so after it', ((await ui('.toasts'))?.text ?? '').includes('2 thread changes saved'), (await ui('.toasts'))?.text);
      const md = await page.evaluate(() => navigator.clipboard.readText()).catch(() => '');
      check('...the copy counts them', md.includes('3 open, 3 waiting on you') && !md.includes('## Thread replies'), md.slice(600, 1100));
      check('threads: the export points the agent at the open threads', md.includes('## Review threads') && md.includes('**fixture-post**') && md.includes('curl -s'), md.slice(0, 400));

      // Read-only: replies are kept with the review and go out with the next export (§6.3).
      await page.goto(`${TBASE}/threads-ro.html`, { waitUntil: 'load' });
      await sleep(300);
      await ext.triggerAction(page); await sleep(1200);
      await clickUi('.toasts button'); await sleep(300); // Restore previous review
      await clickUi('.tbadge');
      await page.keyboard.type('Pending reply');
      await clickUi('.threadp [data-op="reply"]'); await sleep(300);
      check('threads: read-only, a reply is kept as not recorded yet', ((await ui('.threadp'))?.text ?? '').includes('not recorded yet'));
      await page.keyboard.press('Escape'); await sleep(100);
      await page.keyboard.press('C'); await sleep(400);
      const md2 = await page.evaluate(() => navigator.clipboard.readText()).catch(() => '');
      check('...and goes out with the export, for the agent to apply', /## Thread replies[\s\S]*fixture-post#t3 — reply: "Pending reply"/.test(md2), md2.slice(-300));
      check('threads: nothing was posted to the read-only endpoint', !(await log()).log.some((x) => x.text === 'Pending reply'));

      await ext.triggerAction(page); await sleep(300);
      check('threads: leaving review mode gives the site its UI back (review-threads:release)', (await siteUi()) === 'shown');
      check('...and clears the thread highlights', !(await highlights())['rl-thread']);
    } finally {
      tserver.close();
      if (await hosts().catch(() => 0)) { await ext.triggerAction(page); await sleep(300); }
      await page.goto(`${BASE}/blog.html`, { waitUntil: 'load' });
    }
  }

  } // threads

  if (PART === 'copilot') {
  // ---- Copilot suggestions, with a stand-in for GitHub's language server (fake-copilot.py) ------
    legacyFirst = false;
    const BPORT = PORT + 5;
    const bhome = join(OUT, 'bridge'), state = join(OUT, 'copilot');
    mkdirSync(bhome, { recursive: true }); mkdirSync(state, { recursive: true });
    writeFileSync(join(bhome, 'config.json'), JSON.stringify({ jobs_dir: join(bhome, 'jobs'), copilot: { command: ['python3', resolve(here, '../fixtures/fake-copilot.py'), state] } }));
    const env = { ...process.env, REDLINE_BRIDGE_HOME: bhome };
    const bridgeScript = resolve(here, '../../bridge/redline-bridge.py');
    const token = execFileSync('python3', [bridgeScript, 'token'], { env }).toString().trim();
    const bridgeProc = spawn('python3', [bridgeScript, 'serve', '--port', String(BPORT)], { env, stdio: 'ignore' });
    const sent = () => (existsSync(join(state, 'log.jsonl')) ? readFileSync(join(state, 'log.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []);
    const asked = () => sent().filter((m) => m.method === 'textDocument/inlineCompletion').length;
    const ghost = async () => { const g = await ui('.edit-ghost'); return g && !/display:\s*none/.test(g.html) ? g : null; };
    const until = async (fn, ms = 5000) => { for (let t = 0; t < ms; t += 100) { const v = await fn(); if (v) return v; await sleep(100); } return null; };
    try {
      for (let i = 0; i < 50; i++) { try { if ((await fetch(`http://127.0.0.1:${BPORT}/health`)).ok) break; } catch { /* starting */ } await sleep(100); }
      const post = (path, body, headers = {}) => fetch(`http://127.0.0.1:${BPORT}${path}`, { method: 'POST', headers: { 'X-Redline-Token': token, ...headers }, body: JSON.stringify(body) });
      check('copilot: the bridge refuses completions for web pages', (await post('/complete', { before: 'x' }, { Origin: 'https://evil.example' })).status === 403);
      const worker = await sw.worker();
      await worker.evaluate((port, token) => chrome.storage.local.set({ 'redline:bridge': { port, token } }), BPORT, token);

      await page.goto(`${BASE}/blog.html`, { waitUntil: 'load' });
      await activate();
      const typeAfter = async (needle, words) => {
        const c = await textCoords(needle);
        await page.mouse.click(c.x2 + 0.5, c.y2); await sleep(150);
        await page.keyboard.type(words, { delay: 10 });
      };
      await typeAfter('a page of text.', ' Indeed'); await sleep(900);
      check('copilot: off by default, nothing is asked', sent().length === 0 && !(await ghost()));

      await clickUi('.tb.more'); await clickUi('.menu [data-act=copilot]');
      const panel = (await ui('.copilotp'))?.text ?? '';
      check('copilot: turning it on says first that text goes to GitHub', panel.includes('This sends text to GitHub') && sent().length === 0, panel);
      await clickUi('.copilotp .save');
      const code = await until(async () => ((await ui('.copilotp'))?.text ?? '').includes('ABCD-1234'));
      check('copilot: signed out, it shows the code and the GitHub address', code && ((await ui('.copilotp a'))?.html ?? '').includes('https://github.com/login/device'), (await ui('.copilotp'))?.text);
      await shot('copilot-panel');
      await until(async () => !(await ui('.copilotp')), 8000);
      check('...and turns on by itself once signed in', ((await ui('.toasts'))?.text ?? '').includes('Copilot suggestions are on (sam)'), (await ui('.toasts'))?.text);

      await typeAfter('cools down.', ' And')
      let g = await until(ghost);
      check('copilot: a pause while editing shows a suggestion in grey', (g?.text ?? '').startsWith(' as suggested'), g?.text);
      const doc = sent().filter((m) => /didOpen|didChange/.test(m.method)).at(-1);
      const text = doc?.params.textDocument.text ?? doc?.params.contentChanges[0].text ?? '';
      check('...asked with the edited paragraph and the page title', text.startsWith('# Why I moved to Astro') && text.endsWith('before my coffee cools down. And'), text.slice(0, 200));
      await shot('copilot-edit');
      await page.keyboard.type(' as'); await sleep(100);
      g = await ghost();
      check('...typing the same words keeps the rest', (g?.text ?? '').startsWith(' suggested'), g?.text);
      await page.keyboard.press('Tab'); await sleep(300);
      const ins = () => page.evaluate(() => [...document.querySelectorAll('redline-ins')].map((e) => e.getAttribute('data-redline')).length);
      check('...Tab takes it into the edit', !!(await ins()));
      await until(() => sent().some((m) => m.params?.command === 'github.copilot.didAcceptCompletionItem'));
      check('...and Copilot is told', sent().some((m) => m.params?.command === 'github.copilot.didAcceptCompletionItem'));
      await until(ghost);
      await page.keyboard.press('Escape'); await sleep(100);
      check('...Esc only takes the grey text away', !(await ghost()) && !!(await ui('.tool-edit.on')) && !/display:\s*none/.test((await ui('.edit-caret')).html));
      await page.keyboard.press('Escape'); await sleep(100);
      await page.keyboard.down('Shift'); await page.keyboard.press('KeyC'); await page.keyboard.up('Shift'); await sleep(400);
      const md = await page.evaluate(() => navigator.clipboard.readText()).catch(() => '');
      check('...the review has it as an ordinary insertion', md.includes('And as suggested'), md.match(/.*suggested.*/)?.[0]);

      { // In the middle of a sentence it has nothing to say: nothing is sent.
        const n0 = asked();
        if (!(await ui('.tool-edit.on'))) await clickUi('.tool-edit');
        await typeAfter('static sites are fast', ' and'); await sleep(900);
        check('copilot: not asked in the middle of a sentence', asked() === n0 && !(await ghost()));
        await page.keyboard.press('Escape'); await sleep(100);
      }

      // In a comment.
      if (!(await ui('.tool-edit.on'))) await clickUi('.tool-edit');
      await selectText('islands architecture'); await clickUi('.actionbar button');
      await page.keyboard.type('Link to', { delay: 10 });
      const note = await until(() => ui('.ghost-box .ghost'));
      check('copilot: comments get suggestions too', note?.text === ' as suggested', note?.text);
      const t2 = sent().filter((m) => /didChange/.test(m.method)).at(-1)?.params.contentChanges[0].text ?? '';
      check('...asked with the passage it is about', t2.includes('islands architecture') && t2.endsWith('Comment: Link to'), t2);
      await shot('copilot-comment');
      await page.keyboard.press('Tab'); await sleep(150);
      check('...Tab takes it', (await uiValue('.popover textarea')) === 'Link to as suggested');
      await until(() => ui('.ghost-box'));
      await saveShortcut();
      check('...what is grey is not saved', ((await ui('.badge.comment'))?.text ?? '') !== '' && !(await ui('.popover')));
      await page.keyboard.press('l'); await sleep(300);
      check('...the comment reads as accepted', ((await ui('.dlist'))?.text ?? '').includes('Link to as suggested') && !((await ui('.dlist'))?.text ?? '').includes('suggested as suggested'));
      await page.keyboard.press('l'); await sleep(200);

      await clickUi('.tb.more'); await clickUi('.menu [data-act=copilot]'); await sleep(200);
      const n = asked();
      await typeAfter('starts in under a second.', ' Or'); await sleep(900);
      check('copilot: turned off, nothing more is asked', asked() === n && !(await ghost()), `${n} → ${asked()}`);
    } finally {
      bridgeProc.kill();
    }
  } // copilot

  if (PART === 'edit') {
  // ---- A review started before restoring doesn't cost the earlier one ---------------------
  {
    const hosts = () => page.evaluate(() => document.querySelectorAll('redline-review').length);
    if (await hosts()) { await ext.triggerAction(page); await sleep(400); }
    await ext.triggerAction(page); await sleep(700);
    const before = Number((await ui('.count'))?.text);
    check('a fresh activation offers to restore', ((await ui('.toasts'))?.text ?? '').includes('Restore previous review') && before === 0, (await ui('.toasts'))?.text);
    await page.keyboard.press('p'); await sleep(200);
    await page.keyboard.type('A new review, started without restoring'); await saveShortcut(); await sleep(500);
    check('...a new review starts at 1 item (it replaces the saved slot)', Number((await ui('.count'))?.text) === 1, (await ui('.count'))?.text);
    await clickUi('.tb.more'); await clickUi('.menu [data-act="restore-prev"]'); await sleep(400);
    const n1 = Number((await ui('.count'))?.text);
    check('⋯ → Restore a previous review still brings the earlier one back', n1 > 1, `${n1} items`);
    check('...with its text edits shown in the page at once (markup preview)', (await page.evaluate(() => document.querySelectorAll('redline-ins').length)) > 0);
    await clickUi('.tb.more'); await clickUi('.menu [data-act="restore-prev"]'); await sleep(400);
    check('...and again swaps back to the new one', Number((await ui('.count'))?.text) === 1, (await ui('.count'))?.text);
  }

  // ---- Edit tool: Up / Down reach the lines of the reviewer's own new text ---------------
  {
    if (!(await ui('.tool-edit.on'))) await clickUi('.tool-edit');
    const c = await textCoords('out of the box');
    await page.mouse.click(c.x2 + 0.5, c.y2); await sleep(200);
    await page.keyboard.type(' Alpha', { delay: 10 });
    await page.keyboard.press('Enter');
    await page.keyboard.type('Beta', { delay: 10 });
    await page.keyboard.down('Shift'); await page.keyboard.press('Enter'); await page.keyboard.up('Shift');
    await page.keyboard.type('Gamma', { delay: 10 });
    await sleep(300);
    const caretTop = async () => Number(/top:\s*([\d.]+)px/.exec((await ui('.edit-caret'))?.html ?? '')?.[1] ?? NaN);
    const key = async (k) => { await page.keyboard.press(k); await sleep(120); return caretTop(); };
    const t3 = await caretTop();
    const t2 = await key('ArrowUp');
    const t1 = await key('ArrowUp');
    const d2 = await key('ArrowDown');
    const d3 = await key('ArrowDown');
    check('Edit: ArrowUp from a line break (Shift+Enter) goes to the line above, in the new text', t2 < t3 - 5, `${t3} → ${t2}`);
    check('...and again over a new paragraph (Enter) to the line it was typed on', t1 < t2 - 5, `${t2} → ${t1}`);
    check('...ArrowDown comes back down the same lines', Math.abs(d2 - t2) < 3 && Math.abs(d3 - t3) < 3, `${t1} → ${d2} → ${d3}`);
    await page.keyboard.type('!', { delay: 10 }); await sleep(250);
    await page.keyboard.press('Escape'); await sleep(100);
    await page.keyboard.down('Shift'); await page.keyboard.press('KeyC'); await page.keyboard.up('Shift'); await sleep(300);
    const md = await page.evaluate(() => navigator.clipboard.readText()).catch(() => '');
    check('...and typing there types on that line', md.includes('Alpha¶Beta↵Gamma!'), md.match(/"[^"]*Alpha[^"]*"/)?.[0]);

    // The Copy button is a split button: Copy, and ▴ for the format, new only and downloads.
    check('Copy is a split button (Copy + a menu part)', !!(await ui('.split .tb.copy')) && !!(await ui('.split .tb.copy-more')));
    await clickUi('.tb.copy-more');
    const menu = (await ui('.menu'))?.text ?? '';
    check('...its menu offers Markdown, plain text, JSON, new only and downloads', ['Markdown', 'plain text', 'JSON', 'new / changed only', 'Download'].every((w) => menu.includes(w)), menu);
    check('...and opens upwards, above the toolbar', ((await ui('.menu'))?.box?.y ?? 1e9) < ((await ui('.toolbar'))?.box?.y ?? 0));
    await clickUi('.menu [data-act=copy-txt]'); await sleep(300);
    const txt = await page.evaluate(() => navigator.clipboard.readText()).catch(() => '');
    check('Copy as plain text: no Markdown marks', txt.startsWith('Redline review — ') && !txt.includes('**') && !/^#/m.test(txt), txt.slice(0, 120));
    check('...and the Copy button now copies plain text', ((await ui('.tb.copy'))?.text ?? '').includes('Copy text'));
    await page.keyboard.down('Shift'); await page.keyboard.press('KeyC'); await page.keyboard.up('Shift'); await sleep(300);
    check('...Shift+C too', !(await page.evaluate(() => navigator.clipboard.readText()).catch(() => '')).includes('**'));
    await clickUi('.tb.copy-more'); await clickUi('.menu [data-act=copy-md]'); await sleep(300);
    check('...until Markdown is picked again', ((await ui('.tb.copy'))?.text ?? '').trim() === 'Copy' && (await page.evaluate(() => navigator.clipboard.readText()).catch(() => '')).includes('**'));
  }

  // ---- The extension is reloaded / updated under an open review --------------------
  {
    const hosts = () => page.evaluate(() => [document.querySelectorAll('redline-review').length, document.querySelectorAll('redline-notice').length]);
    if (!(await hosts())[0]) { await ext.triggerAction(page); await sleep(400); }
    check('(review mode on before the reload)', (await hosts())[0] === 1);
    const worker = await (await browser.waitForTarget((t) => t.type() === 'service_worker' && t.url().includes(ext.id))).worker();
    await worker.evaluate(() => chrome.runtime.reload()).catch(() => {});
    await sleep(2500);
    await page.keyboard.press('l'); // a shortcut the old copy would have handled (and failed on)
    await sleep(300);
    const [rv, nt] = await hosts();
    check('after an extension reload, the orphaned copy removes its UI', rv === 0, `redline-review: ${rv}`);
    check('...and says how to continue', nt === 1);
    check('...without page markup left behind', (await page.evaluate(() => document.querySelectorAll('redline-ins, redline-fmt').length)) === 0);
  }
  } // edit (2)
  check('no page errors', errors.length === 0, errors.join(' | '));
} catch (e) {
  check('e2e run completed without exceptions', false, e.stack);
} finally {
  await browser.close();
  server.close();
}

function writeOut(name, s) {
  writeFileSync(join(OUT, name), s);
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed. Screenshots + exports in ${OUT}`);
process.exit(failed.length ? 1 : 0);
