// Copyright (c) 2026 Javea Guiri. All rights reserved.
// Licensed under the GNU Affero General Public License v3.0 (AGPL-3.0).
// See LICENSE file in the project root for full license terms.
// tests/unit/web-sort-filter.test.mjs
//
// Sprint 20 item 10 (docs/arch-web-app.md §6.2.1): a grid sorted and filtered by the viewer, on the
// server. What each column offers, a filter as typed read, the rows read's order_by and filter —
// the panel's own filter beneath — the remembered choice checked against the source's columns,
// and the column menu, chips and headings drawn. Columns are described by PROC's own
// describeColumn and sourceTable over PGD_Expenses as registered, shown through the household's
// Money panel config.

import { describe, it, before } from 'node:test';
import assert                   from 'node:assert/strict';
import { readFileSync }         from 'node:fs';
import * as esbuild             from 'esbuild';

import { describeColumn }       from '../../src/proc/table-display.mjs';
import { sourceTable }          from '../../src/proc/sources.mjs';
import { rowsRequest, mergeColumns } from '../../src/ui/web/app/records/query.mjs';
import { withSchema, editorFor } from '../../src/ui/web/app/records/edits.mjs';
import { NO_CHOICE, columnKind, sortsFor, filterDraft, readFilter, escapeLike, dayStart, conditionsOf, viewerQuery,
         choiceFor, rowsReady, choiceKey, readChoice, writeChoice, withSort, withFilter, clearColumn } from '../../src/ui/web/app/records/sort-filter.mjs';

const APP_DIR  = new URL('../../src/ui/web/app/', import.meta.url).pathname;
const readJson = path => JSON.parse(readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8'));

// PGD_Expenses as registered (PGC_Schema, 2026-11-29); payment_method given a check for the values case.
const REGISTERED = [
  { name: 'id', type: 'serial' }, { name: 'created_at', type: 'timestamptz' }, { name: 'updated_at', type: 'timestamptz' },
  { name: 'date', type: 'date', nullable: false }, { name: 'title', type: 'varchar', nullable: false }, { name: 'title_embedding', type: 'vector(2560)' },
  { name: 'amount', type: 'numeric', nullable: false }, { name: 'currency', type: 'varchar', nullable: false },
  { name: 'category_id', type: 'integer', nullable: false }, { name: 'payment_method', type: 'varchar' },
  { name: 'description', type: 'text' }, { name: 'deleted_at', type: 'timestamptz' },
];
const FKS         = [{ column: 'category_id', references: { table: 'PGD_SpendingCategories', column: 'id' } }];
const CONSTRAINTS = [{ name: 'chk_expenses_amount', type: 'check', columns: ['amount'], expression: 'amount IS NOT NULL' },
                     { name: 'chk_pay', type: 'check', columns: ['payment_method'], expression: "payment_method IN ('cash', 'debit', 'credit')" }];
const DISPLAY = readJson('household/display.json').find(d => d.table_name === 'PGD_Expenses');
const POLICY  = readJson('household/edit-policy.json').find(p => p.table_name === 'PGD_Expenses');
const MONEY   = readJson('household/pages.json').find(p => p.page_key === 'money').panels.find(p => p.id === 'expenses').config;
const TABLE   = sourceTable('PGD_Expenses', REGISTERED, FKS, POLICY, undefined, DISPLAY, CONSTRAINTS);
const COLS    = TABLE.columns;
const col     = name => COLS.find(c => c.name === name);
const ZONE    = 'Europe/Madrid';

describe('PROC sends a check\'s values with the column (openapi 3.17.0)', () => {
  it('a col IN (…) check\'s values, in its order; another check says nothing', () => {
    assert.deepEqual(col('payment_method').values, ['cash', 'debit', 'credit']);
    assert.equal('values' in col('amount'), false);
  });
  it('the editor is a drop-down of them, kept by withSchema', () => {
    const [pm] = withSchema([{ name: 'payment_method', type: 'varchar', label: 'Payment method' }], TABLE);
    assert.deepEqual(pm.values, ['cash', 'debit', 'credit']);
    assert.deepEqual(editorFor(pm), { input_type: 'select' });
  });
});

describe('what each column offers', () => {
  it('by type: a foreign key filters but never sorts; a check\'s values tick; timestamps by day', () => {
    assert.deepEqual(['date', 'title', 'amount', 'category_id', 'payment_method', 'description', 'deleted_at'].map(n => columnKind(col(n))),
      ['date', 'text', 'number', 'fk', 'values', 'text', 'timestamp']);
    assert.equal(columnKind({ type: 'boolean' }), 'boolean');
    assert.equal(columnKind({ type: 'jsonb' }), null);
    assert.equal(sortsFor('fk'), null);
    assert.equal(sortsFor('boolean'), null);
    assert.deepEqual([sortsFor('date'), sortsFor('number'), sortsFor('text')], [['oldest', 'newest'], ['smallest', 'largest'], ['az', 'za']]);
  });
});

describe('a filter as typed', () => {
  it('an amount is read as an edited amount: decimal comma, a currency sign dropped; either end open', () => {
    assert.deepEqual(readFilter('number', { min: '€20', max: '150,50 €' }), { value: { min: 20, max: 150.5 } });
    assert.deepEqual(readFilter('number', { min: '', max: '9' }), { value: { min: null, max: 9 } });
    assert.deepEqual(readFilter('number', { min: 'lots', max: '' }), { problem: 'number' });
    assert.deepEqual(readFilter('number', { min: '10', max: '5' }), { problem: 'order' });
    assert.deepEqual(readFilter('number', { min: ' ', max: '' }), { value: null }, 'nothing set — the column is not filtered');
  });
  it('dates, text, ticks and yes/no', () => {
    assert.deepEqual(readFilter('date', { from: '2026-11-01', to: '' }), { value: { from: '2026-11-01', to: null } });
    assert.deepEqual(readFilter('date', { from: '2026-11-30', to: '2026-11-01' }), { problem: 'order' });
    assert.deepEqual(readFilter('text', { text: '  amazon ' }), { value: { text: 'amazon' } });
    assert.deepEqual(readFilter('fk', { any: [] }), { value: null });
    assert.deepEqual(readFilter('boolean', { is: 'false' }), { value: { is: false } });
  });
  it('a menu opens with the filter in force', () => {
    assert.deepEqual(filterDraft('number', { min: 20, max: null }), { min: 20, max: '' });
    assert.deepEqual(filterDraft('fk', undefined), { any: [] });
  });
});

describe('the rows read it asks', () => {
  it('text contains: ilike, its own wildcards matched as themselves', () => {
    assert.equal(escapeLike('50%_off\\'), '50\\%\\_off\\\\');
    assert.deepEqual(conditionsOf('title', 'text', { text: '50% off' }, ZONE), [{ column: 'title', op: 'ilike', value: '%50\\% off%' }]);
  });

  it('a timestamp\'s days are the user\'s: from its first instant to before the day after the last, across a clock change', () => {
    assert.equal(dayStart('2026-11-14', ZONE), '2026-11-13T23:00:00.000Z');
    assert.equal(dayStart('2026-03-29', ZONE), '2026-03-28T23:00:00.000Z');
    assert.equal(dayStart('2026-03-29', ZONE, 1), '2026-03-29T22:00:00.000Z');
    assert.deepEqual(conditionsOf('deleted_at', 'timestamp', { from: '2026-03-29', to: '2026-03-29' }, ZONE),
      [{ column: 'deleted_at', op: 'gte', value: '2026-03-28T23:00:00.000Z' }, { column: 'deleted_at', op: 'lt', value: '2026-03-29T22:00:00.000Z' }]);
  });

  it('AC11 — the Money panel sorted by amount, filtered to a category and a date range: the panel\'s own filter beneath', () => {
    const choice = { sort: { column: 'amount', dir: 'desc' }, filters: { category_id: { any: ['26'] }, date: { from: '2026-11-01', to: '2026-11-30' } } };
    const viewer = viewerQuery(MONEY, choice, COLS, ZONE);
    assert.deepEqual(viewer, {
      order_by: 'amount DESC NULLS LAST',
      filter: [
        { column: 'deleted_at', op: 'is_null' },
        { column: 'category_id', op: 'in', value: [26] },
        { column: 'date', op: 'gte', value: '2026-11-01' }, { column: 'date', op: 'lte', value: '2026-11-30' },
      ],
    });
    const { query } = rowsRequest(MONEY, 100, false, COLS, viewer);
    assert.equal(query.order_by, 'amount DESC NULLS LAST');
    assert.equal(query.offset, 100, 'reading on continues the same sorted, filtered read');
    assert.deepEqual(JSON.parse(query.filter), viewer.filter);
  });

  it('no sort chosen: the panel\'s own order; no viewer: the panel\'s order and filter as before', () => {
    assert.equal(viewerQuery(MONEY, { sort: null, filters: {} }, COLS, ZONE).order_by, 'date DESC');
    assert.deepEqual(JSON.parse(rowsRequest(MONEY, 0, false, COLS).query.filter), [{ column: 'deleted_at', op: 'is_null' }]);
    assert.equal(rowsRequest(MONEY, 0, false, COLS).query.order_by, 'date DESC');
  });
});

describe('the choice, remembered and checked', () => {
  class Memory { constructor() { this.m = new Map(); } getItem(k) { return this.m.get(k) ?? null; } setItem(k, v) { this.m.set(k, v); } removeItem(k) { this.m.delete(k); } }

  it('kept per panel; an empty choice leaves nothing behind; storage that throws or holds rubbish is no choice', () => {
    const store = new Memory();
    const key   = choiceKey('money', 'expenses');
    assert.equal(key, 'evomind.grid.money.expenses');
    const choice = withFilter(withSort(NO_CHOICE, 'amount', 'desc'), 'title', { text: 'amazon' });
    writeChoice(store, key, choice);
    assert.deepEqual(readChoice(store, key), choice);
    writeChoice(store, key, NO_CHOICE);
    assert.equal(store.getItem(key), null);
    store.setItem(key, '{not json');
    assert.equal(readChoice(store, key), NO_CHOICE);
    const refusing = { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); } };
    assert.equal(readChoice(refusing, key), NO_CHOICE);
    assert.doesNotThrow(() => writeChoice(refusing, key, choice));
  });

  it('checked against the source: a column gone, a foreign key sorted, a filter of the wrong shape — dropped', () => {
    const remembered = { sort: { column: 'category_id', dir: 'asc' },
      filters: { colour: { text: 'red' }, amount: { min: 'x' }, title: { text: 'amazon' }, category_id: { any: ['26', '8'] } } };
    assert.deepEqual(choiceFor(remembered, COLS), { sort: null, filters: { title: { text: 'amazon' }, category_id: { any: ['26', '8'] } } });
    assert.equal(choiceFor({ sort: { column: 'colour', dir: 'asc' }, filters: {} }, COLS), NO_CHOICE);
    assert.equal(choiceFor(null, COLS), NO_CHOICE);
  });

  it('the same sort chosen again clears it; Clear drops a column\'s sort and filter, no other\'s', () => {
    const sorted = withSort(NO_CHOICE, 'amount', 'asc');
    assert.equal(withSort(sorted, 'amount', 'asc').sort, null);
    assert.deepEqual(withSort(sorted, 'date', 'desc').sort, { column: 'date', dir: 'desc' });
    const both = withFilter(withFilter(sorted, 'amount', { min: 5, max: null }), 'title', { text: 'a' });
    assert.deepEqual(clearColumn(both, 'amount'), { sort: null, filters: { title: { text: 'a' } } });
  });

  it('a remembered choice waits for the schema even where the panel names no columns', () => {
    const domain = { source: 'PGD_Expenses' };
    assert.equal(rowsReady(domain, 'loading'), true);
    assert.equal(rowsReady(domain, 'loading', { sort: { column: 'amount', dir: 'asc' }, filters: {} }), false);
    assert.equal(rowsReady(domain, 'failed', { sort: { column: 'amount', dir: 'asc' }, filters: {} }), true);
  });
});

describe('drawn', () => {
  let ui;
  before(async () => {
    const out = await esbuild.build({
      stdin: {
        contents: `export { renderToString } from 'react-dom/server';
                   export { RecordsBody } from './panels/RecordsPanel.jsx';
                   export { ColumnMenu, FilterChips } from './records/SortFilter.jsx';
                   export { initI18n } from './i18n.mjs';
                   export { createElement } from 'react';`,
        resolveDir: APP_DIR, loader: 'jsx',
      },
      bundle: true, format: 'esm', platform: 'node', jsx: 'automatic', write: false, logLevel: 'silent',
      banner: { js: `import { createRequire } from 'module'; const require = createRequire(${JSON.stringify(APP_DIR)});` },
      define: { 'process.env.NODE_ENV': '"production"' },
    });
    ui = await import(`data:text/javascript;base64,${Buffer.from(out.outputFiles[0].contents).toString('base64')}`);
    await ui.initI18n('en');
  });

  const where   = { locale: 'en', timeZone: ZONE };
  const READ    = REGISTERED.filter(c => !c.type.startsWith('vector')).map(c => describeColumn(c, DISPLAY, 'en'));
  const ROW     = { id: 402, date: '2026-11-19T00:00:00.000Z', title: 'Amazon', amount: '179', currency: 'EUR', category_id: 26 };
  const OPTIONS = { category_id: [{ value: '26', label: 'Shopping' }, { value: '8', label: 'Groceries' }] };
  const kinds   = Object.fromEntries(COLS.map(c => [c.name, columnKind(c)]).filter(([, k]) => k));
  // as RecordsPanel builds its menus' columns: the panel's config over the described columns
  const menuCol = name => ({ ...withSchema(mergeColumns(MONEY, READ, 'en'), TABLE).find(c => c.name === name), kind: kinds[name] });
  const html    = el => ui.renderToString(el).replace(/<!-- -->/g, '');

  it('each heading opens its menu, marked when sorted or filtered', () => {
    const choice = { sort: { column: 'amount', dir: 'desc' }, filters: { category_id: { any: ['26'] } } };
    const out = html(ui.createElement(ui.RecordsBody, { config: MONEY, body: { columns: READ, rows: [ROW], more: false }, where, onOpen() {},
      options: OPTIONS, headings: { choice, kinds, menuFor: null, onMenu() {} } }));
    assert.match(out, /<button type="button" class="th active" aria-haspopup="dialog" aria-expanded="false">Amount<span class="mark" aria-label="sorted descending">▼<\/span>/);
    assert.match(out, /class="th active"[^>]*>Category<span class="mark" aria-label="filtered">●<\/span>/);
    assert.match(out, /class="th"[^>]*>Date<span class="caret"/);
  });

  it('no headings — the edit grid\'s and the tests\' — plain labels; nothing matching a filter says so', () => {
    const plain = html(ui.createElement(ui.RecordsBody, { config: MONEY, body: { columns: READ, rows: [ROW], more: false }, where, onOpen() {} }));
    assert.doesNotMatch(plain, /class="th/);
    const none = html(ui.createElement(ui.RecordsBody, { config: MONEY, body: { columns: READ, rows: [], more: false }, where, onOpen() {},
      headings: { choice: { sort: null, filters: { title: { text: 'zzz' } } }, kinds, menuFor: null, onMenu() {} } }));
    assert.match(none, /Nothing matches these filters/);
  });

  it('an amount\'s menu: its sorts, at least and at most', () => {
    const out = html(ui.createElement(ui.ColumnMenu, { column: menuCol('amount'), choice: { sort: { column: 'amount', dir: 'asc' }, filters: {} },
      at: { top: 40, left: 8 }, onSort() {}, onApply() {}, onClear() {}, onClose() {} }));
    assert.match(out, /aria-label="Amount: sort and filter"/);
    assert.match(out, /<button type="button" aria-pressed="true">Smallest first/);
    assert.match(out, /Largest first/);
    assert.match(out, /At least<input id="cm-amount-min"/);
    assert.match(out, />Apply</);
  });

  it('a category\'s menu: no sort, and why; its rows ticked by label', () => {
    const out = html(ui.createElement(ui.ColumnMenu, { column: menuCol('category_id'), choice: { sort: null, filters: { category_id: { any: ['26'] } } },
      at: { top: 40, left: 8 }, options: OPTIONS.category_id, onSort() {}, onApply() {}, onClear() {}, onClose() {} }));
    assert.match(out, /can’t be sorted: it holds a row of another table/);
    assert.doesNotMatch(out, /First|first<\/button/);
    assert.match(out, /<input type="checkbox" checked=""\/> Shopping/);
    assert.match(out, /<input type="checkbox"\/> Groceries/);
  });

  it('every filter in force is a chip, read as a person reads it; Clear filters beside them', () => {
    const columns = ['date', 'title', 'amount', 'category_id'].map(menuCol);
    const choice  = { sort: null, filters: { category_id: { any: ['26'] }, date: { from: '2026-11-01', to: null }, amount: { min: 20, max: 150.5 }, title: { text: 'amazon' } } };
    const out = html(ui.createElement(ui.FilterChips, { choice, columns, options: OPTIONS, where, onRemove() {}, onClearAll() {} }));
    assert.match(out, /Category: Shopping<button type="button" aria-label="Remove filter: Category: Shopping">×/);
    assert.match(out, /Date: Nov 1, 2026 – …/);
    assert.match(out, /Amount: 20 – 150.5/);
    assert.match(out, /Title contains “amazon”/);
    assert.match(out, />Clear filters</);
    assert.equal(html(ui.createElement(ui.FilterChips, { choice: NO_CHOICE, columns, options: OPTIONS, where, onRemove() {}, onClearAll() {} })), '');
  });
});
