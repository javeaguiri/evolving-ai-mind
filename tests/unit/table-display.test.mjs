// Copyright (c) 2026 Javea Guiri. All rights reserved.
// Licensed under the GNU Affero General Public License v3.0 (AGPL-3.0).
// See LICENSE file in the project root for full license terms.
// tests/unit/table-display.test.mjs
//
// A table's display (docs/arch-web-app.md §6.3): describeColumn, the one description of a column
// every view reads, and planTableDisplays — what dev_scripts/upsert-table-display.mjs writes to
// PGC_Schema.display from the household's file: every entry checked against the live registry and
// edit policy before anything is written, and a rerun with nothing changed writing nothing.

import { describe, it } from 'node:test';
import assert           from 'node:assert/strict';

import { describeColumn, columnDisplayProblems, planTableDisplays } from '../../src/proc/table-display.mjs';

const col = (name, type = 'text', extra = {}) => ({ name, type, ...extra });
const ORDERS = {
  table_name: 'PGD_Orders',
  columns: [col('id', 'serial', { primaryKey: true }), col('updated_at', 'timestamptz', { nullable: false, default: 'now()' }),
            col('title', 'varchar', { nullable: false }), col('amount', 'numeric'), col('rate', 'numeric'), col('qty', 'integer'),
            col('code', 'varchar', { nullable: false }), col('due', 'date'), col('placed_at', 'timestamptz'), col('paid', 'boolean'),
            col('title_embedding', 'vector(4)')],
  display: null,
};
const POLICY = { table_name: 'PGD_Orders', columns: { title: true, code: true }, add_rows: true, defaults: null };

describe('describeColumn', () => {
  it('without a display: the humanised name, marked labelFallback, and no display keys', () => {
    assert.deepEqual(describeColumn(col('due_date', 'date'), null, 'en'), { name: 'due_date', type: 'date', label: 'Due date', labelFallback: true });
  });
  it('the registry\'s label, in the household\'s language, and only the keys it sets', () => {
    const display = { columns: { amount: { label: { en: 'Amount', es: 'Importe' }, format: 'currency', currency_column: 'code' } } };
    assert.deepEqual(describeColumn(col('amount', 'numeric'), display, 'es'),
      { name: 'amount', type: 'numeric', label: 'Importe', labelFallback: false, format: 'currency', currency_column: 'code' });
  });
  it('hidden is carried; a column the display does not name is described as without one', () => {
    const display = { columns: { code: { hidden: true } } };
    assert.equal(describeColumn(col('code'), display, 'en').hidden, true);
    assert.equal(describeColumn(col('title'), display, 'en').labelFallback, true);
  });
});

describe('columnDisplayProblems', () => {
  const c = name => ORDERS.columns.find(x => x.name === name);
  const check = (name, own) => columnDisplayProblems(own, c(name), ORDERS.columns);
  for (const [name, own] of [
    ['amount',    { format: 'currency', currency_column: 'code' }],
    ['amount',    { format: 'currency', currency: 'EUR', decimals: 0 }],
    ['rate',      { format: 'percent' }],
    ['rate',      { format: 'percent', decimals: 2 }],
    ['qty',       { format: 'number', decimals: 0 }],
    ['due',       { format: 'date' }],
    ['placed_at', { format: 'date', label: 'Placed' }],
    ['code',      { hidden: true }],
    ['title',     { label: { en: 'Title', es: 'Título' }, hidden: false }],
  ]) {
    it(`accepts ${name} ${JSON.stringify(own)}`, () => assert.deepEqual(check(name, own), []));
  }
  for (const [what, name, own, pattern] of [
    ['an unknown key',                 'title',  { width: 3 },                                         /not width/],
    ['an empty label',                 'title',  { label: '' },                                        /label must be text/],
    ['hidden not a boolean',           'code',   { hidden: 'yes' },                                    /hidden must be true or false/],
    ['an unknown format',              'amount', { format: 'money' },                                  /format must be one of/],
    ['a numeric format on text',       'title',  { format: 'percent' },                                /needs a numeric column, not varchar/],
    ['date on a number',               'amount', { format: 'date' },                                   /needs a date or timestamp column/],
    ['currency with neither option',   'amount', { format: 'currency' },                               /exactly one of currency/],
    ['currency with both options',     'amount', { format: 'currency', currency: 'EUR', currency_column: 'code' }, /exactly one of currency/],
    ['a currency code not ISO',        'amount', { format: 'currency', currency: 'eur' },              /three capital letters/],
    ['a currency_column not there',    'amount', { format: 'currency', currency_column: 'curr' },      /"curr" not found/],
    ['a currency_column not text',     'amount', { format: 'currency', currency_column: 'qty' },       /"qty" must be a text column/],
    ['a currency without its format',  'amount', { currency: 'EUR' },                                  /belong to format currency/],
    ['number without decimals',        'qty',    { format: 'number' },                                 /format number needs decimals/],
    ['decimals out of range',          'qty',    { format: 'number', decimals: 7 },                    /from 0 to 6/],
    ['decimals on date',               'due',    { format: 'date', decimals: 1 },                      /decimals belongs to format/],
    ['not an object',                  'title',  'Title',                                              /must be an object/],
  ]) {
    it(`refuses ${what}`, () => {
      const problems = check(name, own);
      assert.equal(problems.length, 1, problems.join('; '));
      assert.match(problems[0], pattern);
    });
  }
});

describe('planTableDisplays', () => {
  const ENTRY = { table_name: 'PGD_Orders', columns: { amount: { format: 'currency', currency_column: 'code' }, title: { label: 'What' } } };
  const plan = (entries, schemas = [ORDERS], policies = [POLICY]) => planTableDisplays(entries, schemas, policies);

  it('a new display is written as the table\'s whole display', () => {
    assert.deepEqual(plan([ENTRY]), { problems: [], writes: [{ table_name: 'PGD_Orders', display: { columns: ENTRY.columns } }], current: [], stale: [] });
  });
  it('a live display equal by value is current — key order does not matter', () => {
    const live = { ...ORDERS, display: { columns: { title: { label: 'What' }, amount: { currency_column: 'code', format: 'currency' } } } };
    assert.deepEqual(plan([ENTRY], [live]), { problems: [], writes: [], current: ['PGD_Orders'], stale: [] });
  });
  it('a table the file does not name keeps its display, and its stale columns are reported', () => {
    const other = { table_name: 'PGD_Other', columns: [col('id', 'serial')], display: { columns: { gone: { label: 'Gone' } } } };
    assert.deepEqual(plan([ENTRY], [ORDERS, other]), {
      problems: [], writes: [{ table_name: 'PGD_Orders', display: { columns: ENTRY.columns } }], current: [], stale: ['PGD_Other.gone'],
    });
  });
  it('hiding a required column the policy gives no default is refused; with one it is written', () => {
    const hide = { table_name: 'PGD_Orders', columns: { code: { hidden: true } } };
    assert.match(plan([hide]).problems[0], /PGD_Orders — a new row could not be completed: "code" required/);
    assert.deepEqual(plan([hide], [ORDERS], [{ ...POLICY, defaults: { code: 'EUR' } }]).problems, []);
  });
  it('hiding where rows are not added is allowed', () => {
    assert.deepEqual(plan([{ table_name: 'PGD_Orders', columns: { code: { hidden: true } } }], [ORDERS], [{ ...POLICY, add_rows: false }]).problems, []);
  });
  for (const [what, entry, pattern] of [
    ['no table_name',           { columns: {} },                                                 /names no table_name/],
    ['a PGC table',             { table_name: 'PGC_Page', columns: {} },                         /only a PGD_ table/],
    ['an unregistered table',   { table_name: 'PGD_Missing', columns: {} },                      /not registered/],
    ['columns not an object',   { table_name: 'PGD_Orders', columns: ['title'] },                /columns must be an object/],
    ['an unknown column',       { table_name: 'PGD_Orders', columns: { colour: {} } },           /"colour" not found/],
    ['a vector column',         { table_name: 'PGD_Orders', columns: { title_embedding: { hidden: true } } }, /vector column/],
    ['a column\'s bad display', { table_name: 'PGD_Orders', columns: { qty: { format: 'number' } } }, /column "qty" — format number needs decimals/],
  ]) {
    it(`refuses ${what}`, () => {
      const result = plan([entry]);
      assert.equal(result.problems.length, 1, result.problems.join('; '));
      assert.match(result.problems[0], pattern);
      assert.deepEqual(result.writes, []);
    });
  }
  it('refuses a table named twice', () => {
    assert.match(plan([ENTRY, ENTRY]).problems[0], /PGD_Orders — named twice/);
  });
});
