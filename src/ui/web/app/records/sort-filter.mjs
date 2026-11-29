// Copyright (c) 2026 Javea Guiri. All rights reserved.
// Licensed under the GNU Affero General Public License v3.0 (AGPL-3.0).
// See LICENSE file in the project root for full license terms.
// src/ui/web/app/records/sort-filter.mjs
//
// A grid sorted and filtered by the viewer (docs/arch-web-app.md §6.2.1), pure: what each column
// offers by its type, a filter as typed read into the value kept, the rows read's `order_by` and
// `filter` — the panel's own filter always beneath the viewer's, the order ending on NULLS LAST —
// and the choice remembered per panel on this device. The server sorts and filters; nothing here
// sorts or filters rows.

import { numberRule, readNumber } from '../../../../shared/number-rule.mjs';

const typeOf  = column => String(column.type ?? '').toLowerCase();
const NUMBER  = /^(numeric|decimal|integer|int[248]?|smallint|bigint|serial|bigserial|real|double precision|float[48]?)\b/;
const TEXT    = /^(text|varchar|character varying|char|character)\b/;
const DAY     = /^\d{4}-\d{2}-\d{2}$/;
const CURRENCY_SIGN = /\p{Sc}/gu;

/** No sort, no filter: the panel's own order and filter. */
export const NO_CHOICE = Object.freeze({ sort: null, filters: Object.freeze({}) });

export const hasFilters = choice => Object.keys(choice?.filters ?? {}).length > 0;
const isEmpty = choice => !choice?.sort && !hasFilters(choice);

/**
 * What a column offers, by its registry type (§6.2.1): `fk` — a foreign key, filtered by the rows
 * it may name, never sorted; `values` — a `col IN (…)` check; `boolean`, `date`, `timestamp`,
 * `number`, `text`; null — neither sorted nor filtered (jsonb, arrays).
 *
 * @param {{ type: string, references?: object, values?: string[] }} column
 */
export function columnKind(column) {
  const type = typeOf(column);
  if (column.references) return 'fk';
  if (Array.isArray(column.values) && column.values.length) return 'values';
  if (type === 'boolean') return 'boolean';
  if (type === 'date') return 'date';
  if (type.startsWith('timestamp')) return 'timestamp';
  if (NUMBER.test(type)) return 'number';
  if (TEXT.test(type)) return 'text';
  return null;
}

/** The two sorts a kind offers, ascending then descending, as catalog keys; none for fk and boolean. */
const SORTS = {
  date: ['oldest', 'newest'], timestamp: ['oldest', 'newest'], number: ['smallest', 'largest'], text: ['az', 'za'], values: ['az', 'za'],
};
export const sortsFor = kind => SORTS[kind] ?? null;

/** The drafts a filter's inputs hold, from the value kept — what the menu opens with. */
export function filterDraft(kind, value) {
  switch (kind) {
    case 'date': case 'timestamp': return { from: value?.from ?? '', to: value?.to ?? '' };
    case 'number':  return { min: value?.min ?? '', max: value?.max ?? '' };
    case 'text':    return { text: value?.text ?? '' };
    case 'values': case 'fk': return { any: value?.any ?? [] };
    case 'boolean': return { is: value?.is === undefined ? '' : String(value.is) };
    default:        return {};
  }
}

/** A bound typed as an amount is: decimal comma read, a currency sign dropped (§6.1). */
function readBound(text) {
  const raw = String(text ?? '').replace(CURRENCY_SIGN, '').trim();
  if (raw === '') return { value: null };
  return readNumber(raw, numberRule({ decimal: true }));
}

/**
 * A filter's drafts read into the value kept: `{ value }` — null when nothing is set, so the
 * column is not filtered — or `{ problem }`, by the draft that is wrong.
 */
export function readFilter(kind, draft) {
  switch (kind) {
    case 'date': case 'timestamp': {
      const from = String(draft.from ?? '').trim(), to = String(draft.to ?? '').trim();
      if ((from && !DAY.test(from)) || (to && !DAY.test(to))) return { problem: 'date' };
      if (from && to && from > to) return { problem: 'order' };
      return { value: from || to ? { from: from || null, to: to || null } : null };
    }
    case 'number': {
      const min = readBound(draft.min), max = readBound(draft.max);
      if (min.problem || max.problem) return { problem: 'number' };
      if (min.value !== null && max.value !== null && min.value > max.value) return { problem: 'order' };
      return { value: min.value !== null || max.value !== null ? { min: min.value, max: max.value } : null };
    }
    case 'text': {
      const text = String(draft.text ?? '').trim();
      return { value: text ? { text } : null };
    }
    case 'values': case 'fk':
      return { value: draft.any?.length ? { any: [...draft.any] } : null };
    case 'boolean':
      return { value: draft.is === 'true' || draft.is === 'false' ? { is: draft.is === 'true' } : null };
    default:
      return { value: null };
  }
}

/** `%`, `_` and `\` in typed text match themselves, not as LIKE's wildcards. */
export const escapeLike = text => text.replace(/[\\%_]/g, '\\$&');

/** How far a timezone is from UTC at an instant, in milliseconds. */
function zoneOffset(at, timeZone) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(new Date(at)).map(p => [p.type, p.value]));
  return Date.UTC(+parts.year, parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second) - Math.floor(at / 1000) * 1000;
}

/**
 * The instant a calendar day starts in a timezone, as ISO text. Pure — exported for test.
 *
 * @param {string} day  YYYY-MM-DD
 * @param {number} [addDays]  The day this many days later
 */
export function dayStart(day, timeZone, addDays = 0) {
  const [y, m, d] = day.split('-').map(Number);
  const local = Date.UTC(y, m - 1, d + addDays);
  let at = local;
  for (let i = 0; i < 2; i++) at = local - zoneOffset(at, timeZone);
  return new Date(at).toISOString();
}

/**
 * One column's filter as the rows read's conditions (SERV FilterItem), every one to hold.
 *
 * @param {string} name   The column
 * @param {string} kind   columnKind's
 * @param {object} value  readFilter's
 * @param {string} timeZone  The user's: a timestamp's day is a day there
 */
export function conditionsOf(name, kind, value, timeZone) {
  const c = (op, v) => ({ column: name, op, value: v });
  switch (kind) {
    case 'date':
      return [...(value.from ? [c('gte', value.from)] : []), ...(value.to ? [c('lte', value.to)] : [])];
    case 'timestamp':
      return [...(value.from ? [c('gte', dayStart(value.from, timeZone))] : []), ...(value.to ? [c('lt', dayStart(value.to, timeZone, 1))] : [])];
    case 'number':
      return [...(value.min !== null ? [c('gte', value.min)] : []), ...(value.max !== null ? [c('lte', value.max)] : [])];
    case 'text':    return [c('ilike', `%${escapeLike(value.text)}%`)];
    case 'values':  return [c('in', value.any)];
    case 'fk':      return [c('in', value.any.map(Number))];
    case 'boolean': return [c('eq', value.is)];
    default:        return [];
  }
}

/**
 * The choice as the rows read asks it: the viewer's sort, else the panel's own `order_by`; the
 * panel's own filter, then each column's. `id` is added by PROC to end the order.
 *
 * @param {object} config   A records panel's config
 * @param {{ sort: {column: string, dir: 'asc'|'desc'}|null, filters: Record<string, object> }} choice  choiceFor's
 * @param {object[]} columns  The source's columns as described — each filter's kind
 * @param {string} timeZone
 * @returns {{ order_by?: string, filter?: object[] }}
 */
export function viewerQuery(config, choice, columns, timeZone) {
  const byName = new Map(columns.map(c => [c.name, c]));
  const own    = Array.isArray(config.filter) ? config.filter : [];
  const added  = Object.entries(choice.filters).flatMap(([name, value]) => conditionsOf(name, columnKind(byName.get(name)), value, timeZone));
  const filter = [...own, ...added];
  const order  = choice.sort ? `${choice.sort.column} ${choice.sort.dir === 'desc' ? 'DESC' : 'ASC'} NULLS LAST` : config.order_by;
  return { ...(order ? { order_by: order } : {}), ...(filter.length ? { filter } : {}) };
}

/**
 * A remembered choice kept only where it still fits the source: a sort on a column that sorts, a
 * filter on one that filters, its value of that kind's shape. Anything else is dropped, so a
 * column removed or retyped since never reaches the server.
 *
 * @param {object} choice
 * @param {object[]} columns  The source's columns as described
 */
export function choiceFor(choice, columns) {
  if (!choice || typeof choice !== 'object') return NO_CHOICE;
  const byName = new Map(columns.map(c => [c.name, c]));
  const s      = choice.sort;
  const sort   = s && ['asc', 'desc'].includes(s.dir) && byName.has(s.column) && sortsFor(columnKind(byName.get(s.column))) ? { column: s.column, dir: s.dir } : null;
  const filters = {};
  for (const [name, value] of Object.entries(choice.filters ?? {})) {
    const kind = byName.has(name) ? columnKind(byName.get(name)) : null;
    if (!kind || !value || typeof value !== 'object') continue;
    const read = readFilter(kind, filterDraft(kind, value));
    if (read.value) filters[name] = read.value;
  }
  return sort || Object.keys(filters).length ? { sort, filters } : NO_CHOICE;
}

/**
 * Whether the rows can be asked for yet: a panel that names its columns, or holds a remembered
 * choice, waits for the source's schema — a column's description may name a currency column, and
 * a remembered choice is checked against the columns — unless the schema could not be read; any
 * other reads every column at once.
 *
 * @param {object} config
 * @param {'loading'|'ready'|'failed'} schemaStatus
 * @param {object} [choice]  The remembered choice
 */
export const rowsReady = (config, schemaStatus, choice = NO_CHOICE) =>
  (!Array.isArray(config.columns) && isEmpty(choice)) || schemaStatus !== 'loading';

/** Where a panel's sort and filters are kept, in this browser (§6.2.1). */
export const choiceKey = (pageKey, panelId) => `evomind.grid.${pageKey}.${panelId}`;

/** The remembered choice, or none — storage may be refused or hold anything. */
export function readChoice(storage, key) {
  try {
    const raw = storage?.getItem(key);
    const parsed = raw ? JSON.parse(raw) : null;
    return parsed && typeof parsed === 'object' ? { sort: parsed.sort ?? null, filters: parsed.filters ?? {} } : NO_CHOICE;
  } catch { return NO_CHOICE; }
}

export function writeChoice(storage, key, choice) {
  try {
    if (isEmpty(choice)) storage?.removeItem(key); else storage?.setItem(key, JSON.stringify(choice));
  } catch { /* the choice lasts this visit only */ }
}

/** The choice with a column's sort set — the same sort chosen again clears it. */
export function withSort(choice, column, dir) {
  const same = choice.sort?.column === column && choice.sort.dir === dir;
  return { ...choice, sort: same || !dir ? null : { column, dir } };
}

/** The choice with a column's filter set, or removed when value is null. */
export function withFilter(choice, column, value) {
  const filters = { ...choice.filters };
  if (value) filters[column] = value; else delete filters[column];
  return { ...choice, filters };
}

/** The choice with a column's sort and filter both cleared — the menu's Clear. */
export function clearColumn(choice, column) {
  return withFilter(choice.sort?.column === column ? { ...choice, sort: null } : choice, column, null);
}
