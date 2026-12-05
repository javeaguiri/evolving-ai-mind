// Copyright (c) 2026 Javea Guiri. All rights reserved.
// Licensed under the GNU Affero General Public License v3.0 (AGPL-3.0).
// See LICENSE file in the project root for full license terms.
//
// dev_scripts/pull-page.mjs
//
// Writes the household's pages from PGC_Page to household/pages.json (docs/arch-web-app.md §2.3,
// decision AH). The database is where pages live — the page editor writes them on the web — and
// the file is their committed record: the latest version of every page, each with the `version`
// it was pulled at, so dev_scripts/upsert-page.mjs can refuse to write an older file over a newer
// page. Compared by value, so a rerun with nothing changed prints "no changes — already current".
//
// Usage (from project root):
//   node dev_scripts/pull-page.mjs            write household/pages.json
//   node dev_scripts/pull-page.mjs --check    say what would change, write nothing

import { readFileSync, writeFileSync, existsSync } from 'fs';
import { getRows }                    from '../src/shared/serv-client.mjs';
import { latestRows, sameValue }      from '../src/proc/pages.mjs';

if (!process.env.SERV_API_URL) {
  console.error('ERROR: SERV_API_URL env var not set');
  process.exit(1);
}

const checkOnly = process.argv.includes('--check');
const path      = new URL('../household/pages.json', import.meta.url);

const read = await getRows('PGC_Page', [], undefined, undefined, undefined, ['page_key', 'version', 'title', 'position', 'panels']);
if (read.truncated) {
  console.error('ERROR: the PGC_Page read was cut short — nothing written');
  process.exit(1);
}
const pages = latestRows(read.rows ?? []).map(r => ({ page_key: r.page_key, version: r.version, title: r.title, position: r.position, panels: r.panels }));

const held    = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : [];
const heldBy  = new Map(held.map(p => [p.page_key, p]));
const changes = [
  ...pages.filter(p => !sameValue(heldBy.get(p.page_key), p)).map(p => `${p.page_key}: ${heldBy.has(p.page_key) ? `v${heldBy.get(p.page_key).version ?? '?'} → v${p.version}` : `added at v${p.version}`}`),
  ...held.filter(h => !pages.some(p => p.page_key === h.page_key)).map(h => `${h.page_key}: removed — no longer in the database`),
];

if (!changes.length && held.length === pages.length) {
  console.log('no changes — already current');
  process.exit(0);
}
for (const c of changes) console.log(c);
if (checkOnly) {
  console.log(`${changes.length} page(s) differ. Nothing written (--check).`);
  process.exit(0);
}

// One line per panel, so a change to the file reads as the panels that changed.
const text = `[\n${pages.map(p => [
  '  {',
  `    "page_key": ${JSON.stringify(p.page_key)},`,
  `    "version": ${p.version},`,
  `    "title": ${JSON.stringify(p.title)},`,
  `    "position": ${p.position},`,
  `    "panels": [${p.panels.length ? `\n${p.panels.map(panel => `      ${JSON.stringify(panel)}`).join(',\n')}\n    ` : ''}]`,
  '  }',
].join('\n')).join(',\n')}\n]\n`;
writeFileSync(path, text);
console.log(`wrote household/pages.json — ${pages.length} page(s)`);
