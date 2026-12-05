// Copyright (c) 2026 Javea Guiri. All rights reserved.
// Licensed under the GNU Affero General Public License v3.0 (AGPL-3.0).
// See LICENSE file in the project root for full license terms.
// src/shared/schema-utils.mjs
//
// Helpers for reasoning about a table's shape from its PGC_Schema `columns` array.
// Pure — no I/O. Callers fetch the schema row; these functions only interpret it.

// Columns the system owns. Never a meaningful label or match key.
const SYSTEM_COLUMNS = new Set(['id', 'created_at', 'updated_at']);

// Types that cannot read as a human-facing value: rendering one dumps a blob into
// a Slack message, and matching a user-typed string against one never resolves.
const UNREADABLE_TYPES = new Set(['jsonb', 'json', 'vector', 'bytea']);

/**
 * Pick the column that best stands in for a row as its human-readable value.
 *
 * Schema-driven, not data-driven: choosing from whichever key happened to come
 * first in row[0] means the same table can label itself differently depending on
 * which rows came back.
 *
 * `preferred` is a strict priority order, not a set — the first name in the list
 * that the table actually has wins, regardless of its position in the schema.
 * Failing that, the first column that can genuinely read as a value: not a system
 * column, not an embedding, not a structured/vector blob.
 *
 * Returns null when a table offers nothing readable. Callers must decide what that
 * means for them — there is no universally safe fallback column name, and inventing
 * one ('name', say) just moves the failure downstream into a query against a column
 * that may not exist.
 *
 * @param {Array<{name: string, type: string}>} columns    PGC_Schema.columns
 * @param {object}   [options]
 * @param {string[]} [options.preferred]  Priority-ordered column names to prefer
 * @returns {string|null}
 */
export function pickLabelColumn(columns = [], { preferred = ['name', 'title'] } = {}) {
  const byName = new Set(columns.map(c => c.name));
  for (const candidate of preferred) {
    if (byName.has(candidate)) return candidate;
  }

  return columns.find(isReadableColumn)?.name ?? null;
}

/**
 * Can this column read as a value a person recognises — not a system column, not an embedding,
 * not a structured or binary blob? The rule pickLabelColumn falls back on, and the web app's list
 * view picks its detail columns by.
 *
 * @param {{name: string, type: string}} column
 * @returns {boolean}
 */
export function isReadableColumn(column) {
  return !SYSTEM_COLUMNS.has(column.name)
    && !/embedding/i.test(column.name)
    && !UNREADABLE_TYPES.has(String(column.type ?? '').toLowerCase());
}

/**
 * An entity's child tables: those of its joins whose registered foreign key references the root
 * table, each with the column that holds the parent's id. A join without one is not a child
 * collection. `tables` are PGC_Schema rows (SERV passes them with their PGC_TableMap flags, kept
 * as `gate`). Shared by SERV's saveEntity and PROC's record routes.
 *
 * @param {{ root_table: string, joins?: { table: string }[] }} entity  a PGC_EntitySchema row
 * @param {object[]} tables  PGC_Schema rows { table_name, columns, foreign_keys }
 * @returns {{ tableName: string, parentKey: string, columns: object[], gate: object }[]}
 */
export function childTablesOf(entity, tables) {
  const joined = new Set((entity.joins ?? []).map(j => j.table));
  return tables.filter(t => joined.has(t.table_name)).flatMap(t => {
    const fk = (t.foreign_keys ?? []).find(f => f.references?.table === entity.root_table);
    return fk ? [{ tableName: t.table_name, parentKey: fk.column, columns: t.columns, gate: t }] : [];
  });
}

const JOIN_ON = /^\s*(\w+)\.(\w+)\s*=\s*(\w+)\.(\w+)\s*$/;

/**
 * Why an entity's joins and aggregations cannot be read, against the registry, and what each join
 * is (docs/arch-minds-eye.md §4.2, propose_entity_fix and check_entity). SERV splices `on` into
 * its SELECT (entity.mjs buildSelectSQL), so a join that names a column the table does not hold
 * fails every read of the entity. A join is read as one equality between its alias and the root
 * `r`, and must agree with a registered foreign key: a **child** — the join table's key references
 * the root (`alias.<fk> = r.id`) — or a **parent** — the root's key references the join table
 * (`alias.id = r.<fk>`). Every column named exists; every aggregation names a join's alias, its
 * table's columns and an `outputKey`; aliases are unique. Pure.
 *
 * @param {{ entity_name?: string, root_table: string, joins?: object[], aggregations?: object[] }} entity
 * @param {object[]} tables  PGC_Schema rows { table_name, columns, foreign_keys }
 * @returns {{ problems: string[], joins: { alias: string, table: string, relation: 'child'|'parent'|null }[] }}
 */
export function entityJoinProblems(entity, tables) {
  const byName = new Map((tables ?? []).map(t => [t.table_name, t]));
  const columnsOf = name => new Set((byName.get(name)?.columns ?? []).map(c => c.name));
  const keysOf = name => byName.get(name)?.foreign_keys ?? [];
  const problems = [];
  const joins = [];
  const root = entity?.root_table;
  if (!byName.has(root)) return { problems: [`root table ${root} is not registered`], joins };
  if (entity.joins !== undefined && !Array.isArray(entity.joins)) problems.push('joins is an array');
  if (entity.aggregations !== undefined && !Array.isArray(entity.aggregations)) problems.push('aggregations is an array');
  if (problems.length) return { problems, joins };

  const aliasTable = new Map();
  (entity.joins ?? []).forEach((join, i) => {
    const alias = join?.alias || join?.table;
    const at = what => problems.push(`join ${alias ?? i}: ${what}`);
    if (!join?.table || !byName.has(join.table)) { at(`table ${join?.table} is not registered`); return; }
    if (alias === 'r') { at('the alias r is the root\'s'); return; }
    if (aliasTable.has(alias)) { at('alias used twice'); return; }
    aliasTable.set(alias, join.table);
    if (join.type !== undefined && !['LEFT', 'INNER'].includes(String(join.type).toUpperCase())) at(`type is LEFT or INNER, not ${join.type}`);

    const m = JOIN_ON.exec(String(join.on ?? ''));
    const sides = m ? [[m[1], m[2]], [m[3], m[4]]] : null;
    const own = sides?.find(([a]) => a === alias);
    const rootSide = sides?.find(([a]) => a === 'r');
    if (!own || !rootSide || own === rootSide) {
      at(`on is one equality between ${alias}.<column> and r.<column>, not "${join.on}"`);
      joins.push({ alias, table: join.table, relation: null });
      return;
    }
    const [, joinCol] = own;
    const [, rootCol] = rootSide;
    const missing = [
      ...(columnsOf(join.table).has(joinCol) ? [] : [`${join.table} has no column ${joinCol}`]),
      ...(columnsOf(root).has(rootCol) ? [] : [`${root} has no column ${rootCol}`]),
    ];
    if (missing.length) { missing.forEach(at); joins.push({ alias, table: join.table, relation: null }); return; }

    const child = keysOf(join.table).some(fk => fk.column === joinCol && fk.references?.table === root && (fk.references.column ?? 'id') === rootCol);
    const parent = keysOf(root).some(fk => fk.column === rootCol && fk.references?.table === join.table && (fk.references.column ?? 'id') === joinCol);
    const relation = child ? 'child' : parent ? 'parent' : null;
    if (!relation) {
      const fromJoin = keysOf(join.table).filter(fk => fk.references?.table === root).map(fk => `${alias}.${fk.column} = r.${fk.references.column ?? 'id'} (child)`);
      const fromRoot = keysOf(root).filter(fk => fk.references?.table === join.table).map(fk => `${alias}.${fk.references.column ?? 'id'} = r.${fk.column} (parent)`);
      const known = [...fromJoin, ...fromRoot];
      at(`no registered foreign key joins ${join.table} to ${root} on ${joinCol} = ${rootCol}` +
        (known.length ? ` — the registry's: ${known.join('; ')}` : ' — the registry holds none between them'));
    }
    joins.push({ alias, table: join.table, relation });
  });

  const outputKeys = new Set();
  (entity.aggregations ?? []).forEach((agg, i) => {
    const at = what => problems.push(`aggregation ${agg?.outputKey ?? agg?.alias ?? i}: ${what}`);
    const table = aliasTable.get(agg?.alias);
    if (!table) { at(`alias ${agg?.alias} names no join`); return; }
    if (typeof agg.outputKey !== 'string' || agg.outputKey === '') at('outputKey is required');
    else if (outputKeys.has(agg.outputKey)) at('outputKey used twice');
    else outputKeys.add(agg.outputKey);
    if (agg.columns !== undefined && !Array.isArray(agg.columns)) { at('columns is an array'); return; }
    const columns = columnsOf(table);
    if (!columns.has('id')) at(`${table} has no id column, which an aggregation counts its rows by`);
    const absent = (agg.columns ?? []).filter(c => !columns.has(c));
    if (absent.length) at(`${table} has no column${absent.length > 1 ? 's' : ''} ${absent.join(', ')}`);
  });
  return { problems, joins };
}

/**
 * The values a `col IN ('a', 'b')` check constraint allows, by column. Other checks say nothing
 * here. Shared by step-executor (a reference table's allowed values) and PROC's edit policy (a
 * default must be one of them).
 *
 * @param {object[]} constraints  PGC_Schema.constraints
 * @returns {Record<string, string[]>}
 */
export function checkInValues(constraints = []) {
  const result = {};
  for (const c of constraints ?? []) {
    if (c.type !== 'check' || !c.expression) continue;
    const m = c.expression.match(/^(\w+)\s+IN\s+\((.+)\)$/i);
    if (!m) continue;
    const vals = m[2].match(/'([^']+)'/g)?.map(v => v.slice(1, -1)) ?? [];
    if (vals.length > 0) result[m[1]] = vals;
  }
  return result;
}

/**
 * A table's name as a person reads it, until the registry holds table labels: `PGD_RecipeSteps`
 * is "Recipe steps". Shared by PROC (a domain's sources) and the web app (a document's headings).
 *
 * @param {string} name
 * @returns {string}
 */
export function tableLabel(name) {
  const words = String(name).replace(/^PG[CD]_/, '').replace(/([a-z0-9])([A-Z])/g, '$1 $2').split(/[\s_]+/).filter(Boolean);
  const text  = words.join(' ').toLowerCase();
  return text.charAt(0).toUpperCase() + text.slice(1);
}
