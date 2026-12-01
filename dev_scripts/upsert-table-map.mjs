// Copyright (c) 2026 Javea Guiri. All rights reserved.
// Licensed under the GNU Affero General Public License v3.0 (AGPL-3.0).
// See LICENSE file in the project root for full license terms.
//
// dev_scripts/upsert-table-map.mjs
//
// Brings the PGC system tables' PGC_TableMap gates — allow_insert, allow_update, allow_delete —
// to what seed_PGC_TableMap.json says, via SERV. The gates decide what SERV lets any caller do
// to a table (docs/arch-data.md §4.3), so a change to one is made in the seed and pushed here,
// never written to the database by hand.
//
// Update only: a PGC table's row is created by bootstrap or createTable; one not in the database
// is skipped and named. PGD rows are domain data and are never touched. Compared by value, so a
// rerun prints "no changes — already current".
//
// Usage (from project root):
//   node dev_scripts/upsert-table-map.mjs
//   node dev_scripts/upsert-table-map.mjs PGC_Page
//   node dev_scripts/upsert-table-map.mjs --check      (report only, write nothing)

import { readFileSync }          from 'fs';
import { getRows, updateRows }   from '../src/shared/serv-client.mjs';

if (!process.env.SERV_API_URL) {
  console.error('ERROR: SERV_API_URL env var not set');
  process.exit(1);
}

const GATES     = ['allow_insert', 'allow_update', 'allow_delete'];
const checkOnly = process.argv.includes('--check');
const tableArg  = process.argv.slice(2).find(a => !a.startsWith('--')) ?? null;
const seed = JSON.parse(readFileSync(new URL('../src/serv/templates/pgc/seeds/seed_PGC_TableMap.json', import.meta.url), 'utf8'))
  .filter(r => r.target === 'pgc' && (!tableArg || r.table_name === tableArg));
if (tableArg && !seed.length) {
  console.error(`ERROR: no PGC row for ${tableArg} in seed_PGC_TableMap.json`);
  process.exit(1);
}

const live = await getRows('PGC_TableMap', [{ column: 'target', op: 'eq', value: 'pgc' }], undefined, 1000, undefined, ['table_name', ...GATES]);
if (live.truncated) {
  console.error('ERROR: the PGC_TableMap read was cut short — nothing written');
  process.exit(1);
}
const liveByName = new Map(live.rows.map(r => [r.table_name, r]));

let changed = 0;
for (const row of seed) {
  const current = liveByName.get(row.table_name);
  if (!current) { console.log(`${row.table_name}: not in the database — skipped (created by bootstrap or createTable)`); continue; }
  const updates = Object.fromEntries(GATES.filter(g => current[g] !== row[g]).map(g => [g, row[g]]));
  if (!Object.keys(updates).length) { if (tableArg) console.log(`${row.table_name}: no changes — already current`); continue; }
  changed++;
  const what = Object.entries(updates).map(([g, v]) => `${g} ${current[g]} → ${v}`).join(', ');
  if (checkOnly) { console.log(`${row.table_name}: would set ${what}`); continue; }
  await updateRows('PGC_TableMap', [{ column: 'table_name', op: 'eq', value: row.table_name }], updates);
  console.log(`${row.table_name}: set ${what}`);
}
if (!changed) console.log('no changes — already current');
else if (checkOnly) console.log(`${changed} row(s) differ. Nothing written (--check).`);
