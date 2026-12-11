#!/usr/bin/env node
// Chrome refuses to inject scripts it considers non-UTF-8, which includes Unicode
// noncharacters (U+FDD0–U+FDEF and U+xFFFE / U+xFFFF). Bundlers may turn a
// "￿" escape in a regex into the literal character, so fail the build if
// any slipped into dist/.
import { readFileSync, readdirSync } from 'node:fs';

function isNonchar(cp) {
  return (cp >= 0xfdd0 && cp <= 0xfdef) || (cp & 0xfffe) === 0xfffe;
}

let failed = false;
for (const f of readdirSync('dist').filter((f) => f.endsWith('.js'))) {
  const src = readFileSync(`dist/${f}`, 'utf8');
  let line = 1;
  for (const ch of src) {
    if (ch === '\n') line++;
    const cp = ch.codePointAt(0);
    if (isNonchar(cp)) {
      failed = true;
      console.error(`dist/${f}:${line}: Unicode noncharacter U+${cp.toString(16).toUpperCase()}; Chrome will refuse to inject this file.`);
    }
  }
}
if (failed) process.exit(1);
console.log('dist/: encoding check passed');
