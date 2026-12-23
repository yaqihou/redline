#!/usr/bin/env node
// Run the parts of the e2e suite side by side (they share nothing: see run.mjs) and report together.
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const run = fileURLToPath(new URL('./run.mjs', import.meta.url));
const parts = ['tools', 'elements', 'edit', 'threads', 'copilot'];
const results = await Promise.all(parts.map((part) => new Promise((done) => {
  const p = spawn(process.execPath, [run], { env: { ...process.env, E2E_PART: part } });
  let out = '';
  p.stdout.on('data', (d) => { out += d; });
  p.stderr.on('data', (d) => { out += d; });
  p.on('close', (code) => done({ part, code, out }));
})));
for (const r of results) console.log(`\n===== ${r.part} =====\n${r.out.trim()}`);
const bad = results.filter((r) => r.code);
console.log(bad.length ? `\nFAILED: ${bad.map((r) => r.part).join(', ')}` : '\nAll parts passed.');
process.exit(bad.length ? 1 : 0);
