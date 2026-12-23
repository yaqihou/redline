#!/usr/bin/env node
// Regenerate the screenshots used by the help page and the README (public/help/*.png):
// loads dist/ in Chrome for Testing, reviews the fixture blog, and captures a few views.
//
// Usage: npm run build && npm run screenshots   (CHROME=/path/to/chrome to override)

import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import { serve } from './serve-fixtures.mjs';

const here = fileURLToPath(new URL('.', import.meta.url));
const DIST = resolve(here, '../dist');
const OUT = resolve(here, '../public/help');
const PORT = Number(process.env.SHOTS_PORT) || 4519;
const BASE = `http://localhost:${PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function findChrome() {
  if (process.env.CHROME) return process.env.CHROME;
  const dir = join(homedir(), '.cache/puppeteer/chrome');
  for (const v of existsSync(dir) ? readdirSync(dir).sort().reverse() : []) {
    const p = join(dir, v, 'chrome-linux64/chrome');
    if (existsSync(p)) return p;
  }
  throw new Error('No Chrome for Testing found; set CHROME=/path/to/chrome.');
}

if (!existsSync(join(DIST, 'manifest.json'))) throw new Error('dist/ missing: run npm run build first');
mkdirSync(OUT, { recursive: true });
const server = await serve(PORT);
const profile = mkdtempSync(join(tmpdir(), 'redline-shots-'));
const browser = await puppeteer.launch({
  executablePath: findChrome(), userDataDir: profile, headless: !process.env.HEADFUL, pipe: true,
  enableExtensions: [DIST], defaultViewport: null,
  args: ['--no-first-run', '--no-default-browser-check', '--window-size=1200,860', '--hide-scrollbars'],
});

try {
  const page = await browser.newPage();
  let ext = null;
  for (let i = 0; i < 50 && !ext; i++) {
    ext = [...(await browser.extensions()).values()].find((e) => e.name === 'Redline') ?? null;
    if (!ext) await sleep(100);
  }
  if (!ext) throw new Error('extension not loaded');
  // The first-run help tab opens on install: close it and work in our own tab.
  for (let i = 0; i < 20; i++) {
    const help = (await browser.pages()).find((p) => p.url().includes('help.html'));
    if (help) { await help.close(); break; }
    await sleep(100);
  }
  await page.bringToFront();

  const coords = (needle) => page.evaluate((needle) => {
    const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n = w.nextNode(); n; n = w.nextNode()) {
      const i = n.data.indexOf(needle);
      if (i < 0) continue;
      const r = document.createRange(); r.setStart(n, i); r.setEnd(n, i + needle.length);
      const rs = [...r.getClientRects()]; const a = rs[0], b = rs[rs.length - 1];
      return { x1: a.left + 1, y1: a.top + a.height / 2, x2: b.right - 1, y2: b.top + b.height / 2 };
    }
    throw new Error(`not found: ${needle}`);
  }, needle);
  const select = async (needle) => {
    const c = await coords(needle);
    await page.mouse.move(c.x1, c.y1); await page.mouse.down(); await page.mouse.move(c.x2, c.y2, { steps: 6 }); await page.mouse.up();
    await sleep(250);
  };
  const clickAfter = async (needle) => { const c = await coords(needle); await page.mouse.click(c.x2 + 0.6, c.y2); await sleep(200); };
  const type = async (t) => { await page.keyboard.type(t, { delay: 8 }); await sleep(350); };
  const ctrl = async (code) => { await page.keyboard.down('Control'); await page.keyboard.press(code); await page.keyboard.up('Control'); await sleep(300); };
  const shot = async (name) => { await sleep(400); await page.screenshot({ path: join(OUT, `${name}.png`) }); console.log(`public/help/${name}.png`); };

  // Review threads, on the stand-in site (scripts/threads-fixture.mjs).
  await page.goto(`${BASE}/threads.html`, { waitUntil: 'load' });
  await ext.triggerAction(page);
  await sleep(1200);
  await page.keyboard.press('Escape'); await sleep(100);
  // The badge sits in the margin, 10px right of the paragraph, level with the passage's end.
  const t1 = await page.evaluate(() => { const e = document.querySelector('[data-review-thread-end="t1"]'); const r = document.createRange(); r.selectNode(e); return { x: e.closest('p').getBoundingClientRect().right + 25, y: r.getBoundingClientRect().top + 12 }; });
  await page.mouse.click(t1.x, t1.y); await sleep(400);
  await type('Clear enough, but say who asks first.');
  await page.mouse.move(5, 5);
  await shot('threads');
  await ext.triggerAction(page); await sleep(300); // leave review mode (nothing to keep)
  await page.goto(`${BASE}/blog.html`, { waitUntil: 'load' });
  await page.evaluate(() => { document.querySelector('#clock')?.remove(); });
  await page.evaluate(() => window.scrollTo(0, 230));
  await ext.triggerAction(page);
  await sleep(600);
  if (!(await page.evaluate(() => !!document.querySelector('redline-review')))) throw new Error('review mode did not start');
  // A few edits, made the way a reviewer would.
  await select('absolutely a game changer'); await type('a big help');
  await select('As everyone knows, '); await page.keyboard.press('Backspace'); await sleep(300);
  await clickAfter('static sites are fast'); await type(' (when you ship less JavaScript)');
  await select('the bundle had grown'); await ctrl('KeyB');
  await clickAfter('cools down.'); await page.keyboard.press('Enter'); await type('Deploys got faster too.');
  await select('plain HTML'); await page.keyboard.down('Control'); await page.keyboard.down('Alt'); await page.keyboard.press('KeyM');
  await page.keyboard.up('Alt'); await page.keyboard.up('Control'); await sleep(250);
  await type('Link to the islands docs here?');
  await page.keyboard.down('Control'); await page.keyboard.press('Enter'); await page.keyboard.up('Control'); await sleep(300);
  // An element comment.
  await page.keyboard.press('Escape'); await sleep(100);
  await page.keyboard.press('e'); await sleep(150);
  const sub = await page.evaluate(() => { const b = document.querySelector('button'); b.scrollIntoView({ block: 'nearest' }); const r = b.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
  await page.evaluate(() => window.scrollTo(0, 230));
  await sleep(150);
  void sub;
  await page.keyboard.press('w'); await sleep(150);
  await page.keyboard.press('Escape'); await sleep(150);
  await page.mouse.move(5, 5);
  if (process.env.DUMP) {
    await browser.defaultBrowserContext().overridePermissions(BASE, ['clipboard-read', 'clipboard-write', 'clipboard-sanitized-write']);
    await page.keyboard.down('Shift'); await page.keyboard.press('KeyC'); await page.keyboard.up('Shift'); await sleep(400);
    console.log(await page.evaluate(() => navigator.clipboard.readText()));
  }
  await shot('edit-markup');
  await page.keyboard.press('m'); await sleep(300);
  await shot('clean');
  await page.keyboard.press('m'); await sleep(300);
  await page.keyboard.press('w'); await sleep(200);
  await page.keyboard.press('Escape'); await sleep(100);
  await page.keyboard.press('l'); await sleep(400);
  await shot('list');
  // The help page itself (with the fresh images).
  mkdirSync(join(DIST, 'help'), { recursive: true });
  for (const f of readdirSync(OUT)) copyFileSync(join(OUT, f), join(DIST, 'help', f));
  const help = await browser.newPage();
  await help.goto(`chrome-extension://${ext.id}/help.html`);
  await help.setViewport({ width: 1000, height: 760 });
  await sleep(300);
  await help.screenshot({ path: join(resolve(here, '../docs'), 'help-page.png') });
  console.log('docs/help-page.png');
} finally {
  await browser.close();
  server.close();
  rmSync(profile, { recursive: true, force: true });
}
