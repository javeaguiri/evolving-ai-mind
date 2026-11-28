// Copyright (c) 2026 Javea Guiri. All rights reserved.
// Licensed under the GNU Affero General Public License v3.0 (AGPL-3.0).
// See LICENSE file in the project root for full license terms.
//
// dev_scripts/upsert-table-display.mjs
//
// Writes PGC_Schema.display — how a table's columns are shown on the web: per column a label,
// hidden, and a format (docs/arch-web-app.md §6.3) — from the household's file, until Novia's
// domain tooling and the page editor write it. There is no system seed: a display names a
// household's tables.
//
//   node dev_scripts/upsert-table-display.mjs household/display.json
//   add --check to check the file against the live registry and write nothing
//
// Each entry is { table_name, columns: { "<column>": { label?, hidden?, format?, currency?,
// currency_column?, decimals? } } } — that table's whole display. Every entry is checked first
// against the live registry and edit policy — a hidden column must leave every new row the policy
// allows completable — and nothing is written if any fails. A display that matches the live one by
// value prints "no changes — already current" (src/proc/table-display.mjs planTableDisplays). A
// table the file does not name keeps its display; a column a live display names that its table no
// longer has is reported.

import { readFileSync }          from 'fs';
import { resolve }               from 'path';
import { getRows, updateRows }   from '../src/shared/serv-client.mjs';
import { planTableDisplays }     from '../src/proc/table-display.mjs';
import { parentKeysByTable }     from '../src/proc/edit-policy.mjs';

if (!process.env.SERV_API_URL) {
  console.error('ERROR: SERV_API_URL env var not set');
  process.exit(1);
}

const checkOnly = process.argv.includes('--check');
const fileArg   = process.argv.slice(2).find(a => a !== '--check');
if (!fileArg) {
  console.error('Usage: node dev_scripts/upsert-table-display.mjs <household/display.json> [--check]');
  process.exit(1);
}
const entries = JSON.parse(readFileSync(resolve(process.cwd(), fileArg), 'utf8'));

const read = async (table, columns, filters = []) => {
  const resp = await getRows(table, filters, undefined, 1000, undefined, columns);
  if (resp.truncated) throw new Error(`${table} read was cut short — refusing to compare against part of it`);
  return resp.rows ?? [];
};
const schemas  = await read('PGC_Schema', ['table_name', 'columns', 'foreign_keys', 'display'], [{ column: 'target', op: 'eq', value: 'pgd' }]);
const policies = await read('PGC_EditPolicy', ['table_name', 'columns', 'defaults', 'add_rows', 'delete_rows']);
const entities = await read('PGC_EntitySchema', ['entity_name', 'root_table', 'joins']);

const { problems, writes, current, stale } = planTableDisplays(entries, schemas, policies, parentKeysByTable(entities, schemas));
for (const name of stale) console.warn(`NOTE: ${name} — named in a live display, no longer a column of its table; the views ignore it`);
if (problems.length) {
  console.error(`REFUSED — nothing written. ${problems.length} problem(s):`);
  for (const m of problems) console.error(`  ${m}`);
  process.exit(1);
}
for (const table of current) console.log(`${table}: no changes — already current`);
if (checkOnly) {
  console.log(`OK — ${entries.length} table(s) pass; ${writes.length} would be written. Nothing written (--check).`);
  process.exit(0);
}
for (const { table_name, display } of writes) {
  await updateRows('PGC_Schema', [{ column: 'table_name', op: 'eq', value: table_name }], { display });
  console.log(`${table_name}: wrote display for ${Object.keys(display.columns).length} column(s)`);
}
