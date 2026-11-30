// Copyright (c) 2026 Javea Guiri. All rights reserved.
// Licensed under the GNU Affero General Public License v3.0 (AGPL-3.0).
// See LICENSE file in the project root for full license terms.
// src/proc/edit-policy.mjs
//
// The edit policy (docs/arch-home-brain.md §4.8): what the web may change directly, one
// PGC_EditPolicy row per PGD_ table — the columns open to direct edits, add_rows, delete_rows, the
// defaults a row added directly is given (docs/arch-web-app.md §6.4.1), and a column's stamp — a
// timestamp column set to the save's time whenever a direct save sets it (§6.4.2). A table without
// a row, or a column not named, is read-only. Columns the system maintains are never opened by any
// row. Workflows never meet the policy: PROC checks it on the direct path.

import { stableStringify }              from './fingerprint.mjs';
import { checkInValues, childTablesOf } from '../shared/schema-utils.mjs';

/**
 * The columns no policy row may open: the primary key, the timestamps, and vector columns,
 * which SERV computes.
 * Pure — exported for test.
 *
 * @param {object[]} schemaColumns  PGC_Schema.columns
 * @returns {Set<string>}
 */
export function systemMaintained(schemaColumns) {
  return new Set([
    'id', 'created_at', 'updated_at',
    ...schemaColumns.filter(c => c.type?.startsWith('vector')).map(c => c.name),
  ]);
}

const isRecord = v => v !== null && typeof v === 'object' && !Array.isArray(v);

/** A column's policy entry opens it: `true`, or `{ stamp }` (§6.4.2). */
const opens = entry => entry === true || (isRecord(entry) && typeof entry.stamp === 'string');

const TIMESTAMP_TYPE = /^timestamp(tz)?\b|^timestamp with(out)? time zone\b/;

/**
 * Each stamped column's stamp, by the column it follows: `{ quantity: { stamp: 'quantity_as_of' } }`
 * → quantity → quantity_as_of.
 * Pure — exported for test.
 *
 * @param {object|null} policy  The table's PGC_EditPolicy row
 * @returns {Map<string, string>}
 */
export function stampsOf(policy) {
  return new Map(Object.entries(isRecord(policy?.columns) ? policy.columns : {})
    .filter(([, entry]) => isRecord(entry) && typeof entry.stamp === 'string')
    .map(([col, entry]) => [col, entry.stamp]));
}

/**
 * A row's changes, or a new row, given the save's time in each stamp a column it sets names.
 * Pure — exported for test.
 *
 * @param {object}      row
 * @param {object|null} policy
 * @param {string}      at      The save's time, ISO 8601
 * @returns {object}
 */
export function withStamps(row, policy, at) {
  const stamps = stampsOf(policy);
  const filled = { ...row };
  for (const col of Object.keys(row)) if (stamps.has(col)) filled[stamps.get(col)] = at;
  return filled;
}

/**
 * One table's writes as saved: each update's changes and each new row given their stamps, each new
 * row its defaults (withDefaults) — after the policy check, so neither needs opening. A write list
 * that is not a list is passed on, for SERV to refuse.
 * Pure — exported for test.
 *
 * @param {object}      writes  { update?, insert?, delete? }
 * @param {object|null} policy
 * @param {string}      at
 * @returns {object}
 */
export function filledWrites(writes, policy, at) {
  const filled = { ...writes };
  if (Array.isArray(writes?.update)) {
    filled.update = writes.update.map(u => (isRecord(u) && isRecord(u.changes) ? { ...u, changes: withStamps(u.changes, policy, at) } : u));
  }
  if (Array.isArray(writes?.insert)) {
    filled.insert = writes.insert.map(r => (isRecord(r) ? withStamps(withDefaults(r, policy), policy, at) : r));
  }
  return filled;
}

const INTEGER_TYPE = /^(smallint|integer|int[248]?|bigint|serial|bigserial)\b/;
const NUMBER_TYPE  = /^(numeric|decimal|real|double precision|float[48]?)\b/;
const TEXT_TYPE    = /^(text|varchar|character varying|char|character)\b/;
const DAY          = /^\d{4}-\d{2}-\d{2}$/;

/**
 * What is wrong with a column's default, or null: a literal of the column's type — text a string,
 * a number a number (whole for an integer), a `date` YYYY-MM-DD, a boolean true or false — one of
 * a `col IN (…)` check's values where there is one, and for a foreign key an existing row's id.
 * Pure — exported for test.
 *
 * @param {object}   column       A PGC_Schema column
 * @param {*}        value
 * @param {string[]} [allowed]    The column's check values (checkInValues)
 * @param {{ table: string }} [references]  The column's foreign key target
 * @param {Map<string, Set<string>>} [existingIds]  Ids of the referenced tables' rows, as text
 * @returns {string|null}
 */
export function defaultProblem(column, value, allowed, references, existingIds) {
  const type = String(column.type ?? '').toLowerCase();
  if (value === null || typeof value === 'object') return 'must be a literal — text, a number, or true or false';
  if (references) {
    if (!Number.isInteger(value)) return `is a foreign key to ${references.table} — its default is a row's id`;
    return existingIds?.get(references.table)?.has(String(value)) ? null : `names no row of ${references.table} (id ${value})`;
  }
  let problem = null;
  if (INTEGER_TYPE.test(type))      problem = Number.isInteger(value) ? null : 'must be a whole number';
  else if (NUMBER_TYPE.test(type))  problem = typeof value === 'number' && Number.isFinite(value) ? null : 'must be a number';
  else if (type === 'date')         problem = typeof value === 'string' && DAY.test(value) && !Number.isNaN(Date.parse(value)) ? null : 'must be a day, YYYY-MM-DD';
  else if (type === 'boolean')      problem = typeof value === 'boolean' ? null : 'must be true or false';
  else if (TEXT_TYPE.test(type))    problem = typeof value === 'string' ? null : 'must be text';
  else                              problem = `is a ${type} column, which takes no default here`;
  if (problem) return problem;
  return allowed && !allowed.includes(value) ? `must be one of ${allowed.join(', ')}` : null;
}

/**
 * Each table's columns a server fills on a child row — the parent's id — from the entities.
 * Pure — exported for test.
 *
 * @param {object[]} entities  PGC_EntitySchema rows
 * @param {object[]} schemas   PGC_Schema rows { table_name, columns, foreign_keys }
 * @returns {Map<string, Set<string>>}
 */
export function parentKeysByTable(entities, schemas) {
  const keys = new Map();
  for (const entity of entities) {
    for (const child of childTablesOf(entity, schemas)) {
      if (!keys.has(child.tableName)) keys.set(child.tableName, new Set());
      keys.get(child.tableName).add(child.parentKey);
    }
  }
  return keys;
}

/**
 * The required columns a new row could not be given (docs/arch-web-app.md §6.4.1): on a table
 * whose policy allows add_rows, each column that is required and has no database default must be
 * open and shown, or carry a default. A parent key, set by the server, is never a gap. One rule
 * for both scripts: upsert-table-display.mjs (hiding) and upsert-edit-policy.mjs (the policy).
 * Pure — exported for test.
 *
 * @param {object[]}    schemaColumns  PGC_Schema.columns
 * @param {object|null} policy         { columns, add_rows, defaults }
 * @param {object|null} display        PGC_Schema.display
 * @param {Set<string>} [parentKeys]
 * @returns {string[]}  The columns, by name
 */
export function newRowGaps(schemaColumns, policy, display, parentKeys = new Set()) {
  if (policy?.add_rows !== true) return [];
  const open     = editableColumns(policy, schemaColumns);
  const system   = systemMaintained(schemaColumns);
  const defaults = isRecord(policy.defaults) ? policy.defaults : {};
  const shown    = name => display?.columns?.[name]?.hidden !== true;
  return schemaColumns
    .filter(c => c.nullable === false && !c.primaryKey && c.default === undefined && !system.has(c.name) && !parentKeys.has(c.name))
    .filter(c => !(c.name in defaults) && !(open.has(c.name) && shown(c.name)))
    .map(c => c.name);
}

/** The refusal newRowGaps' answer is, for both scripts. */
export function gapsProblem(table, gaps) {
  return `${table} — a new row could not be completed: ${gaps.map(g => `"${g}"`).join(', ')} required, with no database default — open and show it, or give it a default`;
}

/**
 * The tables the entries' foreign key defaults point at, each with the ids named — what the
 * script reads so planEditPolicies can check them.
 * Pure — exported for test.
 *
 * @returns {Map<string, Set<string>>}
 */
export function foreignKeyDefaults(entries, schemas) {
  const fks  = new Map(schemas.map(s => [s.table_name, new Map((s.foreign_keys ?? []).map(f => [f.column, f.references?.table]))]));
  const want = new Map();
  for (const entry of entries) {
    for (const [col, value] of Object.entries(isRecord(entry?.defaults) ? entry.defaults : {})) {
      const target = fks.get(entry.table_name)?.get(col);
      if (!target || !Number.isInteger(value)) continue;
      if (!want.has(target)) want.set(target, new Set());
      want.get(target).add(String(value));
    }
  }
  return want;
}

/**
 * A row added directly, given its table's defaults for every column it does not send.
 * Pure — exported for test.
 *
 * @param {object}      row
 * @param {object|null} policy  The table's PGC_EditPolicy row
 * @returns {object}
 */
export function withDefaults(row, policy) {
  const filled = { ...row };
  for (const [col, value] of Object.entries(isRecord(policy?.defaults) ? policy.defaults : {})) {
    if (!(col in filled)) filled[col] = value;
  }
  return filled;
}

/**
 * What writing these policy rows would do. Every entry is checked first: a registered PGD_ table
 * with versions (updated_at), each named column one of its own and not one the system
 * maintains, opened with `true`; each default a column of its own, neither the system's nor a
 * parent key, its value one the column takes (defaultProblem); and a new row it allows can be
 * completed (newRowGaps, against the table's live display). A row is compared by value, so a
 * rerun with nothing changed writes nothing. Live rows the entries do not name are left as they are.
 * Pure — exported for test.
 *
 * @param {object[]} entries   [{ table_name, columns, defaults?, add_rows?, delete_rows? }] — absent flags are false
 * @param {object[]} liveRows  PGC_EditPolicy rows
 * @param {object[]} schemas   PGC_Schema rows { table_name, columns, foreign_keys?, constraints?, display? }
 * @param {{ parentKeys?: Map<string, Set<string>>, existingIds?: Map<string, Set<string>> }} [context]
 *        parentKeysByTable's answer, and the ids foreignKeyDefaults asked for
 * @returns {{ problems: string[], inserts: object[], updates: object[], current: string[] }}
 */
export function planEditPolicies(entries, liveRows, schemas, { parentKeys = new Map(), existingIds = new Map() } = {}) {
  const live    = new Map(liveRows.map(r => [r.table_name, r]));
  const rows    = new Map(schemas.map(s => [s.table_name, s]));
  const seen    = new Set();
  const plan    = { problems: [], inserts: [], updates: [], current: [] };

  for (const entry of entries) {
    const table = entry?.table_name;
    if (typeof table !== 'string' || !table) { plan.problems.push('an entry names no table_name'); continue; }
    const fail = msg => plan.problems.push(`${table} — ${msg}`);
    if (seen.has(table)) { fail('named twice'); continue; }
    seen.add(table);
    if (!/^PGD_/.test(table)) { fail('only a PGD_ table has an edit policy'); continue; }
    const columns = rows.get(table)?.columns;
    if (!columns) { fail('not registered in PGC_Schema'); continue; }
    const names = new Set(columns.map(c => c.name));
    if (!names.has('updated_at')) { fail('has no updated_at column — a table without versions accepts no direct edits'); continue; }
    if (!isRecord(entry.columns)) { fail('columns must be an object of { "<column>": true | { "stamp": "<column>" } }'); continue; }
    for (const key of ['add_rows', 'delete_rows']) {
      if (entry[key] !== undefined && typeof entry[key] !== 'boolean') fail(`${key} must be true or false`);
    }
    const system  = systemMaintained(columns);
    const parents = parentKeys.get(table) ?? new Set();
    for (const [col, open] of Object.entries(entry.columns)) {
      if (!names.has(col))   fail(`column "${col}" not found in its schema`);
      else if (system.has(col)) fail(`column "${col}" is maintained by the system and is never editable directly`);
      else if (!opens(open)) fail(`column "${col}" must be opened with true, or { "stamp": "<column>" }`);
      else if (isRecord(open)) {
        const stamp  = open.stamp;
        const target = columns.find(c => c.name === stamp);
        const where  = `column "${col}"'s stamp "${stamp}"`;
        if (Object.keys(open).some(k => k !== 'stamp')) fail(`column "${col}" — a stamp entry holds only "stamp"`);
        else if (!target)                fail(`${where} — no such column`);
        else if (stamp === col)          fail(`${where} — a column cannot stamp itself`);
        else if (system.has(stamp))      fail(`${where} — the system maintains it`);
        else if (parents.has(stamp))     fail(`${where} — a child row's parent key is set by the server`);
        else if (opens(entry.columns[stamp])) fail(`${where} — a stamp is set by the server, so it is not opened too`);
        else if (!TIMESTAMP_TYPE.test(String(target.type ?? '').toLowerCase())) fail(`${where} — must be a timestamptz column, not ${target.type}`);
      }
    }
    if (entry.defaults !== undefined && entry.defaults !== null && !isRecord(entry.defaults)) {
      fail('defaults must be an object of { "<column>": <value> }');
    } else {
      const allowed = checkInValues(rows.get(table).constraints);
      const fkBy    = new Map((rows.get(table).foreign_keys ?? []).map(f => [f.column, f.references]));
      for (const [col, value] of Object.entries(entry.defaults ?? {})) {
        const column = columns.find(c => c.name === col);
        if (!column)              fail(`default for "${col}" — no such column`);
        else if (system.has(col)) fail(`default for "${col}" — the system maintains it`);
        else if (parents.has(col)) fail(`default for "${col}" — a child row's parent key is set by the server`);
        else {
          const problem = defaultProblem(column, value, allowed[col], fkBy.get(col), existingIds);
          if (problem) fail(`default for "${col}" ${problem}`);
        }
      }
    }
    if (plan.problems.some(p => p.startsWith(`${table} — `))) continue;

    const defaults = isRecord(entry.defaults) && Object.keys(entry.defaults).length ? entry.defaults : null;
    const row = { table_name: table, columns: entry.columns, defaults, add_rows: entry.add_rows ?? false, delete_rows: entry.delete_rows ?? false };
    const gaps = newRowGaps(columns, row, rows.get(table).display ?? null, parents);
    if (gaps.length) { plan.problems.push(gapsProblem(table, gaps)); continue; }
    const now = live.get(table);
    const same = now && stableStringify({ columns: now.columns, defaults: now.defaults ?? null, add_rows: now.add_rows, delete_rows: now.delete_rows })
                     === stableStringify({ columns: row.columns, defaults: row.defaults, add_rows: row.add_rows, delete_rows: row.delete_rows });
    if (same)     plan.current.push(table);
    else if (now) plan.updates.push(row);
    else          plan.inserts.push(row);
  }
  return plan;
}

/**
 * The columns the web may edit directly on a table: those its policy row opens — `true`, or a stamp —
 * less any the system maintains and the parent key a child row is given by the server. None
 * without a row, or on a table without versions.
 * Pure — exported for test.
 *
 * @param {object|null} policy        The table's PGC_EditPolicy row
 * @param {object[]}    schemaColumns PGC_Schema.columns
 * @param {string}      [parentKey]   A child table's column holding its parent's id
 * @returns {Set<string>}
 */
export function editableColumns(policy, schemaColumns, parentKey) {
  if (!policy || !schemaColumns.some(c => c.name === 'updated_at')) return new Set();
  const names  = new Set(schemaColumns.map(c => c.name));
  const system = systemMaintained(schemaColumns);
  return new Set(Object.entries(policy.columns ?? {})
    .filter(([col, open]) => opens(open) && names.has(col) && !system.has(col) && col !== parentKey)
    .map(([col]) => col));
}

/**
 * What one table's writes ask for that its edit policy does not allow — every refusal, so the
 * request is refused whole and the person is told each part. An empty list means allowed.
 * `{ name: '<table>.<column>', problem: 'column_not_editable' }`, or `{ name: '<table>', problem }`
 * with `table_not_editable` (no policy row, or no versions), `add_rows` or `delete_rows`.
 * Malformed parts are left to SERV, which refuses the request's shape.
 * Pure — exported for test.
 *
 * @param {string}      table
 * @param {object}      writes        { update?: [{ changes }], insert?: [row], delete?: [...] }
 * @param {object|null} policy        The table's PGC_EditPolicy row
 * @param {object[]}    schemaColumns PGC_Schema.columns
 * @param {string}      [parentKey]
 * @returns {{ name: string, problem: string }[]}
 */
export function policyRefusals(table, writes, policy, schemaColumns, parentKey) {
  const list    = key => (Array.isArray(writes?.[key]) ? writes[key] : []);
  const updates = list('update').map(r => (isRecord(r?.changes) ? r.changes : {}));
  const inserts = list('insert').map(r => (isRecord(r) ? r : {}));
  const deletes = list('delete');
  if (updates.length + inserts.length + deletes.length === 0) return [];
  if (!policy || !schemaColumns.some(c => c.name === 'updated_at')) return [{ name: table, problem: 'table_not_editable' }];

  const open    = editableColumns(policy, schemaColumns, parentKey);
  const refused = new Map();
  const refuse  = (name, problem) => refused.set(`${name}|${problem}`, { name, problem });
  if (inserts.length && policy.add_rows !== true)    refuse(table, 'add_rows');
  if (deletes.length && policy.delete_rows !== true) refuse(table, 'delete_rows');
  for (const row of [...updates, ...inserts]) {
    for (const col of Object.keys(row)) if (!open.has(col)) refuse(`${table}.${col}`, 'column_not_editable');
  }
  return [...refused.values()];
}
