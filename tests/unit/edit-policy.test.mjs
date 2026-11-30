// Copyright (c) 2026 Javea Guiri. All rights reserved.
// Licensed under the GNU Affero General Public License v3.0 (AGPL-3.0).
// See LICENSE file in the project root for full license terms.
// tests/unit/edit-policy.test.mjs
//
// planEditPolicies — what dev_scripts/upsert-edit-policy.mjs writes to PGC_EditPolicy from the
// household's file: every entry checked against the live registry before anything is written,
// system-maintained columns never opened, and a rerun with nothing changed writing nothing. A new
// row's defaults (docs/arch-web-app.md §6.4.1): each checked against its column, filled on insert,
// and every new row a policy allows completable — newRowGaps, shared with the display script.

import { describe, it } from 'node:test';
import assert           from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  planEditPolicies, systemMaintained, defaultProblem, newRowGaps, withDefaults, parentKeysByTable, foreignKeyDefaults,
  editableColumns, policyRefusals, stampsOf, withStamps, filledWrites,
} from '../../src/proc/edit-policy.mjs';

const col = (name, type = 'text', extra = {}) => ({ name, type, ...extra });
const SCHEMAS = [
  { table_name: 'PGD_Things', columns: [col('id', 'serial'), col('created_at', 'timestamptz'), col('updated_at', 'timestamptz'),
                                        col('name'), col('size', 'integer'), col('name_embedding', 'vector(4)')] },
  { table_name: 'PGD_Notes',  columns: [col('id', 'serial'), col('text')] },   // no updated_at
  { table_name: 'PGC_Page',   columns: [col('id', 'serial'), col('updated_at', 'timestamptz')] },
];
const THINGS = { table_name: 'PGD_Things', columns: { name: true, size: true }, add_rows: true, delete_rows: false };
const WRITTEN = { ...THINGS, defaults: null };   // a written row always carries defaults — null without any

describe('systemMaintained', () => {
  it('the key, the timestamps and every vector column', () => {
    assert.deepEqual([...systemMaintained(SCHEMAS[0].columns)].sort(), ['created_at', 'id', 'name_embedding', 'updated_at']);
  });
});

describe('planEditPolicies', () => {
  it('a table without a live row is inserted', () => {
    const plan = planEditPolicies([THINGS], [], SCHEMAS);
    assert.deepEqual(plan, { problems: [], inserts: [WRITTEN], updates: [], current: [] });
  });

  it('absent flags are false', () => {
    const { inserts } = planEditPolicies([{ table_name: 'PGD_Things', columns: {} }], [], SCHEMAS);
    assert.deepEqual(inserts, [{ table_name: 'PGD_Things', columns: {}, defaults: null, add_rows: false, delete_rows: false }]);
  });

  it('a live row equal by value is current — key order does not matter', () => {
    const live = [{ table_name: 'PGD_Things', columns: { size: true, name: true }, add_rows: true, delete_rows: false }];
    assert.deepEqual(planEditPolicies([THINGS], live, SCHEMAS), { problems: [], inserts: [], updates: [], current: ['PGD_Things'] });
  });

  it('a live row that differs is updated', () => {
    const live = [{ table_name: 'PGD_Things', columns: { name: true }, add_rows: true, delete_rows: false }];
    assert.deepEqual(planEditPolicies([THINGS], live, SCHEMAS).updates, [WRITTEN]);
  });

  it('a live row the file does not name is left alone', () => {
    const live = [{ table_name: 'PGD_Other', columns: {}, add_rows: false, delete_rows: false }];
    assert.deepEqual(planEditPolicies([THINGS], live, SCHEMAS), { problems: [], inserts: [WRITTEN], updates: [], current: [] });
  });

  for (const [what, entry, pattern] of [
    ['no table_name',                 { columns: {} },                                                  /names no table_name/],
    ['a PGC table',                   { table_name: 'PGC_Page', columns: {} },                          /only a PGD_ table/],
    ['an unregistered table',         { table_name: 'PGD_Missing', columns: {} },                       /not registered/],
    ['a table without updated_at',    { table_name: 'PGD_Notes', columns: { text: true } },             /no updated_at column/],
    ['columns not an object',         { table_name: 'PGD_Things', columns: ['name'] },                  /columns must be an object/],
    ['an unknown column',             { table_name: 'PGD_Things', columns: { colour: true } },          /"colour" not found/],
    ['the primary key',               { table_name: 'PGD_Things', columns: { id: true } },              /"id" is maintained by the system/],
    ['a timestamp',                   { table_name: 'PGD_Things', columns: { updated_at: true } },      /"updated_at" is maintained by the system/],
    ['a vector column',               { table_name: 'PGD_Things', columns: { name_embedding: true } },  /"name_embedding" is maintained by the system/],
    ['a column opened with false',    { table_name: 'PGD_Things', columns: { name: false } },           /"name" must be opened with true/],
    ['a flag that is not a boolean',  { table_name: 'PGD_Things', columns: {}, add_rows: 'yes' },       /add_rows must be true or false/],
  ]) {
    it(`refuses ${what}`, () => {
      const plan = planEditPolicies([entry], [], SCHEMAS);
      assert.equal(plan.problems.length, 1, plan.problems.join('; '));
      assert.match(plan.problems[0], pattern);
      assert.deepEqual([plan.inserts, plan.updates], [[], []]);
    });
  }

  it('refuses a table named twice', () => {
    assert.match(planEditPolicies([THINGS, THINGS], [], SCHEMAS).problems[0], /PGD_Things — named twice/);
  });
});

// A table shaped as a domain's are: required columns with and without a database default, a check
// constraint, a foreign key, and a child table whose parent key the server fills.
const ORDERS = {
  table_name: 'PGD_Orders',
  columns: [col('id', 'serial', { primaryKey: true }), col('created_at', 'timestamptz', { nullable: false, default: 'now()' }),
            col('updated_at', 'timestamptz', { nullable: false, default: 'now()' }),
            col('title', 'varchar', { nullable: false }), col('amount', 'numeric', { nullable: false }),
            col('code', 'varchar', { nullable: false }), col('qty', 'integer'), col('due', 'date'), col('paid', 'boolean'),
            col('status', 'text', { nullable: false, default: "'open'" }), col('shop_id', 'integer'), col('meta', 'jsonb')],
  constraints:  [{ type: 'check', name: 'chk_status', expression: "status IN ('open', 'closed')" }],
  foreign_keys: [{ column: 'shop_id', references: { table: 'PGD_Shops', column: 'id' } }],
  display: null,
};
const LINES = {
  table_name: 'PGD_OrderLines',
  columns: [col('id', 'serial', { primaryKey: true }), col('updated_at', 'timestamptz', { nullable: false, default: 'now()' }),
            col('order_id', 'integer', { nullable: false }), col('item', 'text', { nullable: false })],
  foreign_keys: [{ column: 'order_id', references: { table: 'PGD_Orders', column: 'id' } }],
};
const ORDER_ENTITY = { entity_name: 'Order', root_table: 'PGD_Orders', joins: [{ table: 'PGD_OrderLines' }] };
const OPEN_ALL = { title: true, amount: true, code: true };
const SHOPS = new Map([['PGD_Shops', new Set(['3'])]]);

describe('defaultProblem — a default is a literal its column takes', () => {
  const c = name => ORDERS.columns.find(x => x.name === name);
  for (const [column, value, expected] of [
    ['title',  'Lunch',      null],
    ['title',  7,            /must be text/],
    ['amount', 4.5,          null],
    ['amount', '4.5',        /must be a number/],
    ['qty',    2,            null],
    ['qty',    2.5,          /whole number/],
    ['due',    '2026-11-28', null],
    ['due',    'today',      /YYYY-MM-DD/],
    ['paid',   false,        null],
    ['paid',   'no',         /true or false/],
    ['meta',   'x',          /jsonb column, which takes no default/],
    ['title',  null,         /must be a literal/],
    ['title',  { a: 1 },     /must be a literal/],
  ]) {
    it(`${column} = ${JSON.stringify(value)}`, () => {
      const problem = defaultProblem(c(column), value);
      if (expected === null) assert.equal(problem, null);
      else assert.match(problem, expected);
    });
  }
  it('one of a check constraint\'s values', () => {
    assert.equal(defaultProblem(c('status'), 'closed', ['open', 'closed']), null);
    assert.match(defaultProblem(c('status'), 'gone', ['open', 'closed']), /one of open, closed/);
  });
  it('a foreign key: an existing row\'s id', () => {
    const ref = { table: 'PGD_Shops' };
    assert.equal(defaultProblem(c('shop_id'), 3, undefined, ref, SHOPS), null);
    assert.match(defaultProblem(c('shop_id'), 4, undefined, ref, SHOPS), /names no row of PGD_Shops \(id 4\)/);
    assert.match(defaultProblem(c('shop_id'), 'Corner', undefined, ref, SHOPS), /its default is a row's id/);
  });
});

describe('newRowGaps — every new row can be completed', () => {
  const policy = (columns, defaults, add_rows = true) => ({ columns, defaults, add_rows });
  it('nothing to check where rows are not added', () => {
    assert.deepEqual(newRowGaps(ORDERS.columns, policy({}, null, false), null), []);
  });
  it('a required column without a database default is a gap unless open and shown, or defaulted', () => {
    assert.deepEqual(newRowGaps(ORDERS.columns, policy({ title: true }, null), null), ['amount', 'code']);
    assert.deepEqual(newRowGaps(ORDERS.columns, policy({ title: true, amount: true }, { code: 'X' }), null), []);
  });
  it('a hidden open column is a gap; with a default it is not', () => {
    const hidden = { columns: { code: { hidden: true } } };
    assert.deepEqual(newRowGaps(ORDERS.columns, policy(OPEN_ALL, null), hidden), ['code']);
    assert.deepEqual(newRowGaps(ORDERS.columns, policy(OPEN_ALL, { code: 'EUR' }), hidden), []);
  });
  it('a column with a database default, the system\'s columns and a parent key are never gaps', () => {
    assert.deepEqual(newRowGaps(LINES.columns, policy({ item: true }, null), null, new Set(['order_id'])), []);
    assert.deepEqual(newRowGaps(LINES.columns, policy({ item: true }, null), null), ['order_id']);
  });
});

describe('planEditPolicies — defaults', () => {
  const SCHEMAS2 = [ORDERS, LINES];
  const parentKeys = parentKeysByTable([ORDER_ENTITY], SCHEMAS2);
  const plan = (entry, live = [], schemas = SCHEMAS2) => planEditPolicies([entry], live, schemas, { parentKeys, existingIds: SHOPS });
  const ENTRY = { table_name: 'PGD_Orders', columns: { title: true, amount: true }, defaults: { code: 'EUR', status: 'closed', shop_id: 3 }, add_rows: true };

  it('parentKeysByTable: an entity\'s child tables, by their parent key', () => {
    assert.deepEqual(parentKeys, new Map([['PGD_OrderLines', new Set(['order_id'])]]));
  });
  it('foreignKeyDefaults: the referenced rows to read', () => {
    assert.deepEqual(foreignKeyDefaults([ENTRY], SCHEMAS2), new Map([['PGD_Shops', new Set(['3'])]]));
  });
  it('sound defaults are written with the row', () => {
    assert.deepEqual(plan(ENTRY).inserts, [{ ...ENTRY, delete_rows: false }]);
  });
  it('an empty defaults object is written as null', () => {
    assert.equal(plan({ ...ENTRY, columns: { ...ENTRY.columns, code: true }, defaults: {} }).inserts[0].defaults, null);
  });
  it('a live row with the same defaults is current; removing them is an update', () => {
    const live = { ...ENTRY, delete_rows: false };
    assert.deepEqual(plan(ENTRY, [live]).current, ['PGD_Orders']);
    const without = { ...ENTRY, columns: { ...ENTRY.columns, code: true }, defaults: undefined };
    assert.equal(plan(without, [live]).updates[0].defaults, null);
  });
  it('a live row without defaults is current when the entry has none', () => {
    const entry = { table_name: 'PGD_Orders', columns: OPEN_ALL, add_rows: true };
    assert.deepEqual(plan(entry, [{ ...entry, delete_rows: false }]).current, ['PGD_Orders']);
  });
  for (const [what, entry, pattern] of [
    ['defaults not an object',        { ...ENTRY, defaults: ['EUR'] },                         /defaults must be an object/],
    ['a default for no column',       { ...ENTRY, defaults: { ...ENTRY.defaults, colour: 'red' } }, /default for "colour" — no such column/],
    ['a default for a system column', { ...ENTRY, defaults: { ...ENTRY.defaults, updated_at: '2026-11-28' } }, /"updated_at" — the system maintains it/],
    ['a default of the wrong type',   { ...ENTRY, defaults: { ...ENTRY.defaults, code: 9 } },  /default for "code" must be text/],
    ['a value the check refuses',     { ...ENTRY, defaults: { ...ENTRY.defaults, status: 'gone' } }, /"status" must be one of open, closed/],
    ['a missing referenced row',      { ...ENTRY, defaults: { ...ENTRY.defaults, shop_id: 9 } }, /names no row of PGD_Shops/],
    ['a new row left incomplete',     { ...ENTRY, defaults: { status: 'open' } },              /PGD_Orders — a new row could not be completed: "code" required/],
  ]) {
    it(`refuses ${what}`, () => {
      const result = plan(entry);
      assert.equal(result.problems.length, 1, result.problems.join('; '));
      assert.match(result.problems[0], pattern);
      assert.deepEqual([result.inserts, result.updates], [[], []]);
    });
  }
  it('refuses a default on a child\'s parent key', () => {
    const result = plan({ table_name: 'PGD_OrderLines', columns: { item: true }, defaults: { order_id: 1 }, add_rows: true });
    assert.match(result.problems[0], /"order_id" — a child row's parent key is set by the server/);
  });
  it('refuses a policy whose open column the live display hides, without a default', () => {
    const hiding = { ...ORDERS, display: { columns: { code: { hidden: true } } } };
    const result = plan({ table_name: 'PGD_Orders', columns: OPEN_ALL, add_rows: true }, [], [hiding, LINES]);
    assert.match(result.problems[0], /"code" required/);
  });
});

describe('withDefaults — a new row given what it does not send', () => {
  const policy = { defaults: { code: 'EUR', status: 'open' } };
  it('fills each missing column, and a value sent wins — even null', () => {
    assert.deepEqual(withDefaults({ title: 'a', status: 'closed' }, policy), { title: 'a', status: 'closed', code: 'EUR' });
    assert.deepEqual(withDefaults({ code: null }, policy), { code: null, status: 'open' });
  });
  it('a policy without defaults leaves the row as it is', () => {
    assert.deepEqual(withDefaults({ title: 'a' }, { defaults: null }), { title: 'a' });
    assert.deepEqual(withDefaults({ title: 'a' }, null), { title: 'a' });
  });
});

// A column's stamp (docs/arch-web-app.md §6.4.2), checked against PGD_Inventory as registered
// (PGC_Schema, 2026-11-30): its quantity counts from quantity_as_of, which a decay measures from.
describe('a column\'s stamp', () => {
  const INVENTORY = JSON.parse(readFileSync(new URL('../fixtures/registry-pgd-inventory.json', import.meta.url), 'utf8'));
  const entry = columns => ({ table_name: 'PGD_Inventory', columns, add_rows: true, delete_rows: true });
  const plan  = columns => planEditPolicies([entry(columns)], [], [INVENTORY]);

  it('a stamp opens its column, and is written as given', () => {
    const p = plan({ name: true, quantity: { stamp: 'quantity_as_of' } });
    assert.deepEqual(p.problems, []);
    assert.deepEqual(p.inserts[0].columns, { name: true, quantity: { stamp: 'quantity_as_of' } });
    assert.deepEqual([...editableColumns(p.inserts[0], INVENTORY.columns)].sort(), ['name', 'quantity']);
    assert.deepEqual([...stampsOf(p.inserts[0])], [['quantity', 'quantity_as_of']]);
  });

  for (const [columns, problem] of [
    [{ name: true, quantity: { stamp: 'counted_at' } },                    /stamp "counted_at" — no such column/],
    [{ name: true, quantity: { stamp: 'purchase_date' } },                 /must be a timestamptz column, not date/],
    [{ name: true, quantity: { stamp: 'updated_at' } },                    /the system maintains it/],
    [{ name: true, quantity: { stamp: 'quantity' } },                      /cannot stamp itself/],
    [{ name: true, quantity: { stamp: 'quantity_as_of' }, quantity_as_of: true }, /set by the server, so it is not opened too/],
    [{ name: true, quantity: { stamp: 'quantity_as_of', when: 'always' } }, /a stamp entry holds only "stamp"/],
    [{ name: true, quantity: 'yes' },                                      /must be opened with true, or \{ "stamp": "<column>" \}/],
  ]) {
    it(`refused: ${problem.source}`, () => {
      const p = plan(columns);
      assert.equal(p.inserts.length, 0);
      assert.match(p.problems.join('\n'), problem);
    });
  }

  it('withStamps and filledWrites: the save\'s time wherever the column is set; nowhere else', () => {
    const policy = { columns: { name: true, quantity: { stamp: 'quantity_as_of' } }, defaults: { item_type: 'regular' } };
    const at = '2026-11-30T15:40:00.000Z';
    assert.deepEqual(withStamps({ quantity: 6 }, policy, at), { quantity: 6, quantity_as_of: at });
    assert.deepEqual(withStamps({ name: 'Milk' }, policy, at), { name: 'Milk' });
    assert.deepEqual(filledWrites({
      update: [{ id: 1, version: 'v', changes: { quantity: 6 } }, { id: 2, version: 'v', changes: { name: 'Oat milk' } }],
      insert: [{ name: 'Rice', quantity: 2 }, { name: 'Salt' }],
      delete: [{ id: 3, version: 'v' }],
    }, policy, at), {
      update: [{ id: 1, version: 'v', changes: { quantity: 6, quantity_as_of: at } }, { id: 2, version: 'v', changes: { name: 'Oat milk' } }],
      insert: [{ name: 'Rice', quantity: 2, item_type: 'regular', quantity_as_of: at }, { name: 'Salt', item_type: 'regular' }],
      delete: [{ id: 3, version: 'v' }],
    });
    assert.deepEqual(filledWrites({ update: 'x' }, policy, at), { update: 'x' }, 'a malformed list is left for SERV to refuse');
  });

  it('the browser may not send a stamp: it is not open', () => {
    const policy = { columns: { quantity: { stamp: 'quantity_as_of' } }, add_rows: true };
    assert.deepEqual(policyRefusals('PGD_Inventory', { update: [{ id: 1, changes: { quantity: 1, quantity_as_of: '2020-01-01' } }] }, policy, INVENTORY.columns),
      [{ name: 'PGD_Inventory.quantity_as_of', problem: 'column_not_editable' }]);
  });
});
