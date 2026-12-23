// A stand-in site that follows docs/review-threads.md, for the e2e tests and for trying Redline's
// threads by hand: /threads.html (writable) and /threads-ro.html (read-only) render a post with
// milestones for each open thread, the endpoint at /__threads answers GET / POST (§4), and the
// page reloads itself when a write changes the "source" (like a live-reload dev server).
// State lives in memory; reset() starts over.

const POST = [
  ['h1', 'Notes from the threads fixture'],
  ['p', 'This page stands in for a draft post on a local dev server. Its threads live with the site, not in the browser.'],
  ['p', 'Reviewers and agents talk beside the text: a question goes into a thread on the passage it is about.'],
  ['p', 'An agent answers in the thread, changes the text if needed, and resolves it once it is done.'],
  ['p', 'Nothing here is published; the production build would drop every marker and badge.'],
];

let state;
export function reset() {
  state = {
    rev: 1,
    threads: [
      { id: 't1', quote: 'a question goes into a thread', prefix: 'beside the text: ', suffix: ' on the passage', status: 'open', created: '2026-12-17T21:44:00Z',
        messages: [{ author: 'writer', kind: 'agent', at: '2026-12-17T21:44:00Z', text: 'Is this sentence clear enough?' }] },
      { id: 't2', quote: 'resolves it once it is done', status: 'resolved', created: '2026-12-17T21:45:00Z',
        resolved: { author: 'writer', kind: 'agent', at: '2026-12-17T21:50:00Z' },
        messages: [{ author: 'writer', kind: 'agent', at: '2026-12-17T21:45:00Z', text: 'Old question' },
          { author: 'writer', kind: 'agent', at: '2026-12-17T21:50:00Z', text: '', action: 'resolve' }] },
    ],
    log: [],
  };
}
reset();

const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
const now = () => new Date().toISOString();
const waiting = (t) => (t.status !== 'open' ? undefined : t.messages[t.messages.length - 1]?.kind === 'human' ? 'agent' : 'human');
const view = (t) => ({ ...t, anchored: t.status !== 'open' || !!POST.find(([, text]) => text.includes(t.quote ?? '\u0000')), waiting: waiting(t) });

function page(readOnly) {
  const body = POST.map(([tag, text]) => {
    let html = esc(text);
    for (const t of state.threads) {
      if (t.status !== 'open' || !t.quote || !text.includes(t.quote)) continue;
      // Milestones around the passage, and the site's own badge after it (data-review-ui).
      html = html.replace(esc(t.quote), `<span data-review-thread-start="${t.id}"></span>${esc(t.quote)}<span data-review-thread-end="${t.id}"></span><button class="site-badge" data-review-ui>${t.id.slice(1)}</button>`);
    }
    return `<${tag}>${html}</${tag}>`;
  }).join('\n  ');
  return `<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8"><title>Threads fixture</title>
<link rel="review-threads" href="/__threads?doc=fixture-post${readOnly ? '&amp;ro=1' : ''}">
<style>body{font:18px/1.6 Georgia,serif;max-width:680px;margin:40px auto;padding:0 20px}.site-badge{font:11px sans-serif;margin-left:2px}body[data-site-ui=hidden] .site-badge{display:none}</style></head>
<body>
  ${body}
  <img src="/__threads/slow.gif" alt="" width="1" height="1">
  <script>
    // The site's own thread UI stand-in: steps aside while Redline shows the threads (§6.2).
    document.addEventListener('review-threads:host', () => { document.body.dataset.siteUi = 'hidden'; });
    document.addEventListener('review-threads:release', () => { document.body.dataset.siteUi = 'shown'; });
    document.body.dataset.siteUi = 'shown';
    document.dispatchEvent(new Event('review-threads:query'));
    // (For the e2e: was the site's UI still up when the page had loaded, after a resume?)
    addEventListener('load', () => { window.__siteUiShownAfterLoad = document.body.dataset.siteUi === 'shown'; });
    // Live reload: the page reloads when a write changed the source.
    let rev = ${state.rev};
    setInterval(async () => {
      const r = await fetch('/__threads/rev').then((x) => x.json()).catch(() => null);
      // ...but not while the reviewer has unsent text (data-review-busy, §6.2): once it is gone.
      if (r && r.rev !== rev && !document.documentElement.hasAttribute('data-review-busy')) location.reload();
    }, 250);
  </script>
</body>
</html>`;
}

const json = (res, status, data, extra = {}) => {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', ...extra }).end(JSON.stringify(data));
};

/** Handle a fixture request; returns false when it isn't one. */
export async function handle(req, res, url) {
  if (url.pathname === '/threads.html' || url.pathname === '/threads-ro.html') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }).end(page(url.pathname.includes('-ro')));
    return true;
  }
  // An image that takes a while, like a real post's: the page is parsed long before it has loaded.
  if (url.pathname === '/__threads/slow.gif') {
    await new Promise((r) => setTimeout(r, 1200));
    res.writeHead(200, { 'content-type': 'image/gif', 'cache-control': 'no-store' }).end(Buffer.from('R0lGODlhAQABAAAAACw=', 'base64'));
    return true;
  }
  if (url.pathname === '/__threads/rev') { json(res, 200, { rev: state.rev }); return true; }
  if (url.pathname === '/__threads/log') { json(res, 200, state); return true; }
  if (url.pathname === '/__threads/bump') { state.rev++; json(res, 200, { rev: state.rev }); return true; } // an agent's edit
  if (url.pathname === '/__threads/reset') { reset(); json(res, 200, { ok: true }); return true; }
  if (url.pathname !== '/__threads') return false;
  const readOnly = url.searchParams.get('ro') === '1';
  if (req.method === 'GET') {
    const doc = { format: 'review-threads/1', doc: 'fixture-post', title: 'Notes from the threads fixture', writable: !readOnly, owner: 'Sam',
      agent: { list: `curl -s http://${req.headers.host}/__threads` }, threads: state.threads.map(view) };
    const etag = `"${state.rev}-${state.threads.reduce((n, t) => n + t.messages.length, 0)}"`;
    if (req.headers['if-none-match'] === etag) { res.writeHead(304, { etag }).end(); return true; }
    json(res, 200, doc, { etag });
    return true;
  }
  if (req.method !== 'POST' || readOnly) { json(res, 405, { error: 'read-only' }); return true; }
  // §4.4: same origin, JSON only.
  if (req.headers.origin !== `http://${req.headers.host}` || !String(req.headers['content-type']).startsWith('application/json')) {
    state.log.push({ refused: req.headers.origin ?? null });
    json(res, 403, { error: 'same-origin JSON only' });
    return true;
  }
  let raw = '';
  for await (const chunk of req) raw += chunk;
  let b;
  try { b = JSON.parse(raw); } catch { json(res, 400, { error: 'not JSON' }); return true; }
  state.log.push({ origin: req.headers.origin, ...b });
  const me = { author: 'Sam', kind: 'human', at: now() };
  if (b.op === 'add') {
    if (!b.quote || !b.text) { json(res, 400, { error: 'a comment needs a passage and a message' }); return true; }
    if (!POST.some(([, text]) => text.includes(b.quote))) { json(res, 422, { error: "can't find that passage in the source; select within one paragraph" }); return true; }
    const id = `t${state.threads.reduce((m, t) => Math.max(m, Number(t.id.slice(1))), 0) + 1}`;
    const t = { id, quote: b.quote, prefix: b.prefix, suffix: b.suffix, status: 'open', created: now(), messages: [{ ...me, text: b.text }], ...(b.tags ? { tags: b.tags } : {}) };
    state.threads.push(t);
    state.rev++;
    json(res, 200, { ok: true, thread: view(t), rebuild: true });
    return true;
  }
  const t = state.threads.find((x) => x.id === b.id);
  if (!t) { json(res, 404, { error: 'no such thread' }); return true; }
  if (b.op === 'reply') {
    if (t.status !== 'open') { json(res, 409, { error: 'reopen the thread to reply' }); return true; }
    t.messages.push({ ...me, text: b.text ?? '' });
    json(res, 200, { ok: true, thread: view(t), rebuild: false });
    return true;
  }
  if (b.op === 'resolve' || b.op === 'reopen') {
    if ((b.op === 'resolve') !== (t.status === 'open')) { json(res, 409, { error: `already ${t.status}` }); return true; }
    t.messages.push({ ...me, text: b.text ?? '', action: b.op });
    t.status = b.op === 'resolve' ? 'resolved' : 'open';
    if (b.op === 'resolve') t.resolved = { author: me.author, kind: me.kind, at: me.at }; else delete t.resolved;
    state.rev++;
    json(res, 200, { ok: true, thread: view(t), rebuild: true });
    return true;
  }
  json(res, 400, { error: 'unknown op' });
  return true;
}
