// Copyright (c) 2026 Javea Guiri. All rights reserved.
// Licensed under the GNU Affero General Public License v3.0 (AGPL-3.0).
// See LICENSE file in the project root for full license terms.
// src/serv/query-utils.mjs
// Pure interpretation of the SERV read wire format. No I/O, no pg client.
//
// Shared by table.mjs (getRows) and entity.mjs (listEntities) — the two places a
// caller-supplied orderBy becomes an ORDER BY clause. Kept in one place so the two
// cannot drift: before this module existed they disagreed, and entity.mjs accepted
// only the object form while table.mjs also accepted a string. `resolveReadLimit` and
// `resolveReadOffset` are getRows's alone: which bound a read applies, who chose it, and where it starts.

/**
 * Normalise orderBy to an array of { column, direction }, whatever form it arrives in.
 *
 * A sort is a LIST of terms — a single term is the one-element case, not a different
 * kind of thing. Returning an array always means neither caller carries a branch for
 * "one key" versus "several".
 *
 * Accepted forms, all standard:
 *   "created_at"                          → [{ created_at, asc }]
 *   "priority DESC"                       → [{ priority, desc }]
 *   "priority DESC, id ASC"               → [{ priority, desc }, { id, asc }]
 *   "date DESC NULLS LAST"                → [{ date, desc, nulls: last }]
 *   { column, direction }                 → [{ column, direction }]
 *   { column, direction, nulls: 'last' }  → [{ column, direction, nulls: last }]
 *   [{ column, direction }, "id ASC"]     → both terms, mixed forms
 *
 * `nulls` (SQL's NULLS FIRST / NULLS LAST) is present only when the term names it; absent,
 * PostgreSQL's default applies: last ascending, first descending.
 *
 * The comma-separated string is why this function exists. It used to split on
 * whitespace alone, so "priority DESC, id ASC" yielded direction "desc," — which
 * failed the === 'desc' test and fell back to ASCENDING while silently dropping the
 * second key. It did not error: it returned the lowest-priority rows in no order.
 *
 * @param {string|object|Array|null} orderBy
 * @returns {Array<{column: string, direction: 'asc'|'desc'}>} empty when nothing to sort by
 */
export function normalizeOrderBy(orderBy) {
  if (!orderBy) return [];

  const terms = Array.isArray(orderBy)
    ? orderBy
    : typeof orderBy === 'object'
      ? [orderBy]
      : String(orderBy).split(',');

  return terms.flatMap(normalizeTerm);
}

/**
 * One sort term → [{ column, direction, nulls? }], or [] if it carries no column.
 * A term is itself either an object or a "col [ASC|DESC] [NULLS FIRST|LAST]" string.
 */
function normalizeTerm(term) {
  if (!term) return [];

  if (typeof term === 'object') {
    if (!term.column) return [];
    return [withNulls({ column: term.column, direction: toDirection(term.direction) }, term.nulls)];
  }

  const parts = String(term).trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return [];
  const rest  = /^(asc|desc)$/i.test(parts[1] ?? '') ? parts.slice(2) : parts.slice(1);
  const nulls = /^nulls$/i.test(rest[0] ?? '') ? rest[1] : undefined;
  return [withNulls({ column: parts[0], direction: toDirection(parts[1]) }, nulls)];
}

/** The term with `nulls` when it names first or last, any case; otherwise as it is. */
function withNulls(term, raw) {
  const nulls = String(raw ?? '').trim().toLowerCase();
  return nulls === 'first' || nulls === 'last' ? { ...term, nulls } : term;
}

/** Anything that is not an explicit descending marker sorts ascending. */
function toDirection(raw) {
  return String(raw ?? '').trim().toLowerCase() === 'desc' ? 'desc' : 'asc';
}

/**
 * Render normalised sort terms as an ORDER BY clause.
 *
 * Column names are interpolated, so every caller must validate them against the
 * table's registered columns first — the same gate filters go through. `prefix`
 * qualifies each column with a table alias (entity.mjs joins, so it needs "r.").
 *
 * @param {Array<{column: string, direction: string}>} terms  from normalizeOrderBy
 * @param {string} prefix  optional alias prefix, e.g. 'r.'
 * @returns {string} 'ORDER BY ...' or '' when there is nothing to sort by
 */
export function buildOrderClause(terms, prefix = '') {
  if (!terms?.length) return '';
  const rendered = terms.map(t => `${prefix}"${t.column}" ${t.direction === 'desc' ? 'DESC' : 'ASC'}${t.nulls ? ` NULLS ${t.nulls.toUpperCase()}` : ''}`);
  return `ORDER BY ${rendered.join(', ')}`;
}

// SERV's read bounds. A read that states no limit gets DEFAULT_READ_LIMIT rows; no read,
// however large its stated limit, gets more than MAX_READ_LIMIT. The two are equal: a read
// with no LIMIT means every matching row, as it does in SQL. A default of 100 was a
// convention no caller wrote against, and every table that grew past it failed a workflow
// that had worked (runs 807, 827, 857, 892).
export const DEFAULT_READ_LIMIT = 1000;
export const MAX_READ_LIMIT     = 1000;

function parseLimit(raw) {
  const n = parseInt(raw, 10);
  return Number.isFinite(n) && n >= 1 ? n : null;
}

/**
 * The bound a getRows read applies, and who chose it.
 *
 * A read that fills its bound is only a silent cut if the caller never chose that bound,
 * so the attribution matters as much as the number. A similarity search's own
 * `vectorSearch.limit` is a stated bound exactly as `limit` is: "the five nearest" is a
 * complete answer at five. Treating it as inherited failed every top-k search that found k
 * rows (run 815). Where both are stated the tighter one is the bound that applies.
 *
 *   'caller'  — the caller stated the bound that applied
 *   'default' — the caller stated none, and DEFAULT_READ_LIMIT applied
 *   'ceiling' — the caller asked for more than MAX_READ_LIMIT, and the ceiling applied
 *
 * @param {{ limit?: *, vectorSearch?: { limit?: * }|null }} body  the getRows request body
 * @returns {{ limit: number, chosenBy: 'caller'|'default'|'ceiling' }}
 */
export function resolveReadLimit({ limit, vectorSearch } = {}) {
  const stated = [limit, vectorSearch?.limit].map(parseLimit).filter(n => n !== null);
  if (stated.length === 0) return { limit: DEFAULT_READ_LIMIT, chosenBy: 'default' };

  const tightest = Math.min(...stated);
  if (tightest > MAX_READ_LIMIT) return { limit: MAX_READ_LIMIT, chosenBy: 'ceiling' };
  return { limit: tightest, chosenBy: 'caller' };
}

/**
 * The rows a getRows read skips before its page: 0 when none is stated, null when what was
 * stated is not a whole number of rows.
 *
 * @param {*} offset  the getRows request body's `offset`
 * @returns {number|null}
 */
export function resolveReadOffset(offset) {
  if (offset === undefined || offset === null) return 0;
  const n = Number(offset);
  return Number.isInteger(n) && n >= 0 ? n : null;
}
