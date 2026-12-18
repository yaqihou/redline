#!/usr/bin/env node
// Serve test/fixtures on http://localhost:4321 (no dependencies).
// Usage: npm run serve:fixtures [-- --port 4321]
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { handle as threads } from './threads-fixture.mjs';

const root = fileURLToPath(new URL('../test/fixtures/', import.meta.url));
const i = process.argv.indexOf('--port');
const port = Number(i > -1 ? process.argv[i + 1] : process.env.PORT ?? 4321);
const types = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.png': 'image/png', '.svg': 'image/svg+xml' };

export function serve(p = port, host = 'localhost') {
  const server = createServer(async (req, res) => {
    // Review threads stand-in (docs/review-threads.md): /threads.html and its endpoint.
    if (await threads(req, res, new URL(req.url, 'http://x'))) return;
    let path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (path === '/' || path === '') path = '/blog.html';
    const file = normalize(join(root, path));
    if (!file.startsWith(root)) { res.writeHead(403).end(); return; }
    try {
      const body = await readFile(file);
      res.writeHead(200, { 'content-type': types[extname(file)] ?? 'application/octet-stream' }).end(body);
    } catch {
      res.writeHead(404, { 'content-type': 'text/plain' }).end('not found');
    }
  });
  return new Promise((resolve) => server.listen(p, host, () => resolve(server)));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === normalize(process.argv[1])) {
  serve().then(() => console.log(`Redline fixtures: http://localhost:${port}/blog.html`));
}
