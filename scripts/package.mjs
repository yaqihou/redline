#!/usr/bin/env node
// Zip dist/ into release/redline-<version>.zip for a GitHub release or the Chrome Web Store.
// Usage: npm run package   (builds first)
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve(new URL('..', import.meta.url).pathname);
const { version } = JSON.parse(readFileSync(resolve(root, 'dist/manifest.json'), 'utf8'));
const pkg = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8'));
if (pkg.version !== version) throw new Error(`version mismatch: package.json ${pkg.version}, manifest ${version}`);
mkdirSync(resolve(root, 'release'), { recursive: true });
const out = resolve(root, `release/redline-${version}.zip`);
if (existsSync(out)) rmSync(out);
execFileSync('zip', ['-r', '-q', '-X', out, '.'], { cwd: resolve(root, 'dist'), stdio: 'inherit' });
console.log(out);
