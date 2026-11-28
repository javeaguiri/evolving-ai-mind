// Copyright (c) 2026 Javea Guiri. All rights reserved.
// Licensed under the GNU Affero General Public License v3.0 (AGPL-3.0).
// See LICENSE file in the project root for full license terms.
// src/proc/table-display.mjs
//
// A table's display (docs/arch-web-app.md §6.3): PGC_Schema.display.columns — per column a
// `label`, `hidden`, and a format. `describeColumn` is the one description of a column every view
// reads, for both the schema and the rows reads; `planTableDisplays` is what
// dev_scripts/upsert-table-display.mjs writes from the household's file. Display changes no value
// and opens nothing: what the web may edit is the edit policy. Pure, no I/O.

import { stableStringify }                         from './fingerprint.mjs';
import { isLabel }                                 from './workflow-display.mjs';
import { labelOf }                                 from './workflows.mjs';
import { newRowGaps, gapsProblem }                 from './edit-policy.mjs';

export const COLUMN_DISPLAY_KEYS = ['label', 'hidden', 'format', 'currency', 'currency_column', 'decimals'];
export const FORMATS             = ['currency', 'percent', 'number', 'date'];

const NUMERIC_TYPE = /^(numeric|decimal|smallint|integer|int[248]?|bigint|real|double precision|float[48]?)\b/;
const DAY_TYPE     = /^(date|timestamp|timestamptz)\b/;
const TEXT_TYPE    = /^(text|varchar|character varying|char|character)\b/;
const CODE         = /^[A-Z]{3}$/;

const isRecord = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const typeOf   = column => String(column?.type ?? '').toLowerCase();

/**
 * A column as every view reads it (openapi ColumnDisplay): its name, type and label — the
 * registry's in the household's language, else the humanised name marked labelFallback — and the
 * display keys its table's PGC_Schema.display sets for it, present only when set.
 *
 * @param {{ name: string, type: string }} column  A PGC_Schema column
 * @param {object|null} display  The table's PGC_Schema.display
 * @param {string} [locale]
 * @returns {object}
 */
export function describeColumn(column, display, locale = process.env.HOUSEHOLD_LOCALE) {
  const own = isRecord(display?.columns?.[column.name]) ? display.columns[column.name] : {};
  const keys = Object.fromEntries(COLUMN_DISPLAY_KEYS.filter(k => k !== 'label' && own[k] !== undefined).map(k => [k, own[k]]));
  return { name: column.name, type: column.type, ...labelOf(own, column.name, locale), ...keys };
}

/**
 * What is wrong with one column's display, every problem: no key but COLUMN_DISPLAY_KEYS; a label
 * as labels are stored; `hidden` true or false; a format the column's type takes, `currency` with
 * exactly one of a fixed code or a text `currency_column` of the same table, and `decimals` a whole
 * number from 0 to 6 — required by `number`, refused by `date`.
 * Pure — exported for test.
 *
 * @param {object}   own      The column's entry in display.columns
 * @param {object}   column   Its PGC_Schema column
 * @param {object[]} columns  The table's PGC_Schema.columns
 * @returns {string[]}
 */
export function columnDisplayProblems(own, column, columns) {
  if (!isRecord(own)) return ['must be an object of display keys'];
  const problems = [];
  const unknown  = Object.keys(own).filter(k => !COLUMN_DISPLAY_KEYS.includes(k));
  if (unknown.length) problems.push(`accepts ${COLUMN_DISPLAY_KEYS.join(', ')} — not ${unknown.join(', ')}`);
  if (own.label !== undefined && !isLabel(own.label)) problems.push('label must be text, or a language map such as { "en": "…", "es": "…" }');
  if (own.hidden !== undefined && typeof own.hidden !== 'boolean') problems.push('hidden must be true or false');

  const { format, currency, currency_column: currencyColumn, decimals } = own;
  const type = typeOf(column);
  if (format !== undefined && !FORMATS.includes(format)) problems.push(`format must be one of ${FORMATS.join(', ')}`);
  else if (['currency', 'percent', 'number'].includes(format) && !NUMERIC_TYPE.test(type)) problems.push(`format ${format} needs a numeric column, not ${type}`);
  else if (format === 'date' && !DAY_TYPE.test(type)) problems.push(`format date needs a date or timestamp column, not ${type}`);

  if (format === 'currency') {
    if ((currency === undefined) === (currencyColumn === undefined)) problems.push('format currency takes exactly one of currency (a fixed code) or currency_column');
    if (currency !== undefined && !(typeof currency === 'string' && CODE.test(currency))) problems.push('currency must be a code of three capital letters, such as EUR');
    if (currencyColumn !== undefined) {
      const target = columns.find(c => c.name === currencyColumn);
      if (!target) problems.push(`currency_column "${currencyColumn}" not found in its schema`);
      else if (!TEXT_TYPE.test(typeOf(target))) problems.push(`currency_column "${currencyColumn}" must be a text column`);
    }
  } else if (currency !== undefined || currencyColumn !== undefined) {
    problems.push('currency and currency_column belong to format currency');
  }

  if (decimals !== undefined) {
    if (!(Number.isInteger(decimals) && decimals >= 0 && decimals <= 6)) problems.push('decimals must be a whole number from 0 to 6');
    else if (!['currency', 'percent', 'number'].includes(format)) problems.push('decimals belongs to format currency, percent or number');
  } else if (format === 'number') {
    problems.push('format number needs decimals');
  }
  return problems;
}

/**
 * What writing these displays would do (docs/arch-web-app.md §6.3.3). Every entry is checked
 * first: a registered PGD_ table, each column one of its own and not a vector column, its display
 * sound (columnDisplayProblems), and a new row its live edit policy allows still completable once
 * a column is hidden (newRowGaps). Each entry is its table's whole display, compared by value, so
 * a rerun with nothing changed writes nothing; a table the file does not name keeps its own.
 * `stale` names every column a live display holds that its table no longer has.
 * Pure — exported for test.
 *
 * @param {object[]} entries   [{ table_name, columns }]
 * @param {object[]} schemas   PGC_Schema rows { table_name, columns, display }
 * @param {object[]} policies  PGC_EditPolicy rows
 * @param {Map<string, Set<string>>} [parentKeys]  parentKeysByTable's answer
 * @returns {{ problems: string[], writes: { table_name: string, display: object }[], current: string[], stale: string[] }}
 */
export function planTableDisplays(entries, schemas, policies, parentKeys = new Map()) {
  const rows   = new Map(schemas.map(s => [s.table_name, s]));
  const policy = new Map(policies.map(p => [p.table_name, p]));
  const seen   = new Set();
  const plan   = { problems: [], writes: [], current: [], stale: [] };

  for (const entry of entries) {
    const table = entry?.table_name;
    if (typeof table !== 'string' || !table) { plan.problems.push('an entry names no table_name'); continue; }
    const fail = msg => plan.problems.push(`${table} — ${msg}`);
    if (seen.has(table)) { fail('named twice'); continue; }
    seen.add(table);
    if (!/^PGD_/.test(table)) { fail('only a PGD_ table has a display here'); continue; }
    const columns = rows.get(table)?.columns;
    if (!columns) { fail('not registered in PGC_Schema'); continue; }
    if (!isRecord(entry.columns)) { fail('columns must be an object of { "<column>": { … } }'); continue; }

    for (const [name, own] of Object.entries(entry.columns)) {
      const column = columns.find(c => c.name === name);
      if (!column)                               fail(`column "${name}" not found in its schema`);
      else if (typeOf(column).startsWith('vector')) fail(`column "${name}" is a vector column, which no view shows`);
      else for (const problem of columnDisplayProblems(own, column, columns)) fail(`column "${name}" — ${problem}`);
    }
    if (plan.problems.some(p => p.startsWith(`${table} — `))) continue;

    const display = { columns: entry.columns };
    const gaps = newRowGaps(columns, policy.get(table) ?? null, display, parentKeys.get(table));
    if (gaps.length) { plan.problems.push(gapsProblem(table, gaps)); continue; }
    if (stableStringify(display) === stableStringify(rows.get(table).display ?? null)) plan.current.push(table);
    else plan.writes.push({ table_name: table, display });
  }

  for (const s of schemas) {
    const names = new Set((s.columns ?? []).map(c => c.name));
    for (const name of Object.keys(isRecord(s.display?.columns) ? s.display.columns : {})) {
      if (!names.has(name)) plan.stale.push(`${s.table_name}.${name}`);
    }
  }
  return plan;
}
