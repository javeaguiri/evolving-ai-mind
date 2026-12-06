// Copyright (c) 2026 Javea Guiri. All rights reserved.
// Licensed under the GNU Affero General Public License v3.0 (AGPL-3.0).
// See LICENSE file in the project root for full license terms.
// tests/unit/web-column-display.test.mjs
//
// Sprint 20 items 2 and 3 (docs/arch-web-app.md §6.3.1, §6.3.2, §6.4.1): the web's views reading a
// column's description — its label, `hidden` and format — and a new row's `initial`. Reads are
// built by PROC's own describeColumn from the household's display.json over PGD_Expenses' registered
// columns, and shown through the household's Money panel config, so no view is fed a hand-made shape.

import { describe, it, before } from 'node:test';
import assert                   from 'node:assert/strict';
import { readFileSync }         from 'node:fs';
import * as esbuild             from 'esbuild';

import { describeColumn }       from '../../src/proc/table-display.mjs';
import { formatValue }          from '../../src/ui/web/app/records/format.mjs';
import { mergeColumns, rowsRequest } from '../../src/ui/web/app/records/query.mjs';
import { rowsReady }            from '../../src/ui/web/app/records/sort-filter.mjs';
import { withSchema, addRow, noEdits, writesOf, readCell, cellText } from '../../src/ui/web/app/records/edits.mjs';
import { documentColumns }      from '../../src/ui/web/app/records/document.mjs';

const APP_DIR  = new URL('../../src/ui/web/app/', import.meta.url).pathname;
const readJson = path => JSON.parse(readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8'));

// PGD_Expenses as registered (PGC_Schema.columns, 2026-11-29), its vector columns left out as the read leaves them.
const REGISTERED = [
  { name: 'id', type: 'serial' }, { name: 'created_at', type: 'timestamptz' }, { name: 'updated_at', type: 'timestamptz' },
  { name: 'date', type: 'date' }, { name: 'title', type: 'varchar' }, { name: 'amount', type: 'numeric' },
  { name: 'currency', type: 'varchar' }, { name: 'category_id', type: 'integer' }, { name: 'payment_method', type: 'varchar' },
  { name: 'description', type: 'text' }, { name: 'deleted_at', type: 'timestamptz' },
];
const DISPLAY = readJson('household/display.json').find(d => d.table_name === 'PGD_Expenses');
const POLICY  = readJson('household/edit-policy.json').find(p => p.table_name === 'PGD_Expenses');
const MONEY   = readJson('household/pages.json').find(p => p.page_key === 'money').panels.find(p => p.id === 'expenses').config;
const READ    = REGISTERED.map(c => describeColumn(c, DISPLAY, 'en'));
const ROW     = { id: 384, date: '2026-11-13T00:00:00.000Z', title: 'Dénia. Us', amount: '5.3', currency: 'EUR', category_id: 10,
                  payment_method: 'cash', description: null, created_at: '2026-11-22T11:57:15.939Z' };
const es      = { locale: 'es', timeZone: 'Europe/Madrid' };
const en      = { locale: 'en', timeZone: 'Europe/Madrid' };
const f       = (value, column, row = {}, where = en) => formatValue(value, column, row, where).replace(/\s/g, ' ');

describe('a column\'s description, read by every view (§6.3.1)', () => {
  it('the read carries the household\'s format and hidden columns', () => {
    const by = name => READ.find(c => c.name === name);
    assert.equal(by('amount').format, 'currency');
    assert.equal(by('amount').currency_column, 'currency');
    assert.equal(by('currency').hidden, true);
    assert.equal(by('payment_method').hidden, true);
  });

  it('the grid with no columns named shows neither a hidden column nor the system\'s', () => {
    const shown = mergeColumns({ source: 'PGD_Expenses' }, READ, 'en').filter(c => c.shown).map(c => c.name);
    assert.deepEqual(shown, ['date', 'title', 'amount', 'category_id', 'description', 'deleted_at']);
  });

  it('the Money panel: its columns shown, amount formatted from the description, a hidden column read for its currency', () => {
    const columns = mergeColumns(MONEY, READ, 'es');
    const amount  = columns.find(c => c.name === 'amount');
    assert.equal(amount.shown, true);
    assert.equal(f(ROW.amount, amount, ROW, es), '5,30 €', 'the description\'s format, with no format of the panel\'s own');
    assert.equal(columns.find(c => c.name === 'currency').shown, false);
  });

  it('a panel that names a hidden column shows it; its own keys override the description key by key', () => {
    const columns = mergeColumns({ columns: ['title', 'currency', { name: 'amount', format: 'number', decimals: 3 }] }, READ, 'en');
    const currency = columns.find(c => c.name === 'currency');
    assert.equal(currency.shown, true);
    assert.equal(currency.hidden, false);
    const amount = columns.find(c => c.name === 'amount');
    assert.equal(amount.currency_column, 'currency', 'a key the panel does not give stays the description\'s');
    assert.equal(f(ROW.amount, amount, ROW), '5.300');
  });

  it('a document shows no hidden column', () => {
    const table = { table: 'PGD_Expenses', columns: READ.map(c => ({ ...c, nullable: true, editable: false })) };
    assert.deepEqual(documentColumns(table).map(c => c.name), ['date', 'title', 'amount', 'category_id', 'description', 'deleted_at']);
  });
});

describe('the view asks for what it formats with', () => {
  it('the Money panel names amount, not currency: the read asks for currency, from amount\'s description', () => {
    assert.equal(rowsRequest(MONEY, 0, false, READ).query.columns, 'date,title,amount,category_id,currency');
    assert.equal(rowsRequest(MONEY, 0, true, READ).query.columns, 'id,date,title,amount,category_id,currency');
  });

  it('a panel\'s own currency wins: a fixed code needs no column, its own currency_column is the one read', () => {
    assert.equal(rowsRequest({ source: 'PGD_Expenses', columns: [{ name: 'amount', format: 'currency', currency: 'USD' }] }, 0, false, READ).query.columns, 'amount');
    assert.equal(rowsRequest({ source: 'PGD_Expenses', columns: [{ name: 'amount', currency_column: 'title' }] }, 0, false, READ).query.columns, 'amount,title');
  });

  it('rowsReady: a panel naming columns waits for its schema, unless the schema failed; one naming none reads at once', () => {
    assert.equal(rowsReady(MONEY, 'loading'), false);
    assert.equal(rowsReady(MONEY, 'ready'), true);
    assert.equal(rowsReady(MONEY, 'failed'), true);
    assert.equal(rowsReady({ source: 'PGD_Expenses' }, 'loading'), true);
  });
});

describe('an amount in a currency, edited', () => {
  const amount = { ...READ.find(c => c.name === 'amount'), nullable: false, editable: true };

  it('its editor holds the number alone, no sign', () => {
    assert.equal(cellText('5.3', amount), '5.3');
  });

  it('a currency sign typed with it is dropped, before or after, a decimal comma still read', () => {
    for (const typed of ['€5,30', '5,30 €', '€ 5.30', '$5.30', '5.30£']) assert.deepEqual(readCell(typed, amount), { value: 5.3 }, typed);
  });

  it('only a currency\'s amount drops a sign; a sign alone is not a number', () => {
    assert.deepEqual(readCell('€5', { type: 'numeric', nullable: true, editable: true }), { problem: 'must be a number' });
    assert.deepEqual(readCell('€', amount), { problem: 'must be a number' });
  });
});

describe('formats (§6.3.2)', () => {
  it('currency: the currency\'s own decimals, unless decimals', () => {
    const column = { type: 'numeric', format: 'currency', currency: 'EUR' };
    assert.equal(f('5.3', column, {}, es), '5,30 €');
    assert.equal(f('5.3', { ...column, decimals: 0 }, {}, es), '5 €');
    assert.equal(f('1200', { ...column, currency: 'JPY' }, {}, en), '¥1,200');
  });

  it('a row whose currency column holds no ISO code shows a plain number, never a guessed symbol', () => {
    const column = { type: 'numeric', format: 'currency', currency_column: 'currency' };
    assert.equal(f('5.3', column, { currency: 'EUR ' }, es), '5,3');
    assert.equal(f('5.3', column, { currency: 'euro' }, es), '5,3');
  });

  it('percent: a fraction, at most one decimal by default, else at most decimals', () => {
    assert.equal(f('0.125', { type: 'numeric', format: 'percent' }, {}, es), '12,5 %');
    assert.equal(f('0.12345', { type: 'numeric', format: 'percent', decimals: 2 }, {}, en), '12.35%');
    assert.equal(f('0.5', { type: 'numeric', format: 'percent', decimals: 2 }, {}, en), '50%');
  });

  it('number: exactly decimals places, grouped', () => {
    assert.equal(f('1234.5', { type: 'numeric', format: 'number', decimals: 2 }, {}, es), '1234,50');
    assert.equal(f('12345.5', { type: 'numeric', format: 'number', decimals: 2 }, {}, es), '12.345,50');
    assert.equal(f('7', { type: 'integer', format: 'number', decimals: 0 }, {}, en), '7');
  });

  it('no format: grouped, with the decimals it was stored with', () => {
    assert.equal(f('5.30', { type: 'numeric' }, {}, es), '5,30');
    assert.equal(f('0.333333', { type: 'numeric' }, {}, en), '0.333333');
    assert.equal(f('12345', { type: 'numeric' }, {}, en), '12,345');
  });

  it('date: a timestamp as its day in the user\'s timezone', () => {
    assert.equal(f('2026-11-13T23:30:00Z', { type: 'timestamptz', format: 'date' }, {}, es), '14 nov 2026');
  });
});

describe('a new row opens with the edit policy\'s values (§6.4.1)', () => {
  const schema = {
    columns: REGISTERED.map(c => ({
      ...describeColumn(c, DISPLAY, 'en'), nullable: true, editable: POLICY.columns[c.name] === true,
      ...(POLICY.defaults[c.name] !== undefined ? { initial: POLICY.defaults[c.name] } : {}),
    })),
  };

  it('withSchema keeps initial; a column the grid edits opens with it, a closed one is left to PROC', () => {
    const open    = { ...schema, columns: schema.columns.map(c => (c.name === 'currency' ? { ...c, editable: true } : c)) };
    const columns = withSchema(mergeColumns({ columns: ['date', 'title', 'amount', 'currency'] }, READ, 'en'), open).filter(c => c.shown);
    assert.equal(columns.find(c => c.name === 'currency').initial, 'EUR');
    const edits = addRow(noEdits(), 'new-1', columns);
    assert.deepEqual(edits.added[0].cells, { currency: 'EUR' });
    assert.deepEqual(writesOf(edits, [], columns), { insert: [{ currency: 'EUR' }] });
  });

  it('with the household\'s policy, currency and payment_method are closed: the new row sends neither', () => {
    const columns = withSchema(mergeColumns(MONEY, READ, 'en'), schema).filter(c => c.shown);
    assert.deepEqual(addRow(noEdits(), 'new-1', columns).added[0].cells, {});
  });
});

describe('drawn', () => {
  let ui;
  before(async () => {
    const out = await esbuild.build({
      stdin: {
        contents: `export { renderToString } from 'react-dom/server';
                   export { RecordsBody, RecordDetail } from './panels/RecordsPanel.jsx';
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

  it('the record drawer leaves out a hidden column and formats amount from the description', () => {
    const html = ui.renderToString(ui.createElement(ui.RecordDetail, { columns: mergeColumns(MONEY, READ, 'en'), row: ROW, where: en }));
    assert.match(html, /<dt>Amount<\/dt><dd>€5.30<\/dd>/);
    assert.doesNotMatch(html, /Currency|Payment method/);
  });

  it('the grid over a whole read shows no hidden column', () => {
    const html = ui.renderToString(ui.createElement(ui.RecordsBody, {
      config: { source: 'PGD_Expenses' }, body: { columns: READ, rows: [ROW], more: false }, where: en, onOpen() {},
    }));
    assert.match(html, /<th scope="col" data-col="amount" class="num">Amount<\/th>/);
    assert.match(html, /€5.30/);
    assert.doesNotMatch(html, /Currency|Payment method/);
  });
});
