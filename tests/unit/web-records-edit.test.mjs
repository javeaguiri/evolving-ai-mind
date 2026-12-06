// Copyright (c) 2026 Javea Guiri. All rights reserved.
// Licensed under the GNU Affero General Public License v3.0 (AGPL-3.0).
// See LICENSE file in the project root for full license terms.
// tests/unit/web-records-edit.test.mjs
//
// A records panel's grid in edit mode (Sprint 19 item 6; docs/arch-web-app.md §6.1, §6.4): which
// cells take an editor, the edits as they stand, what they ask POST /sources/{table}/rows, what a
// save or a conflict leaves — pure — and the grid, its notices and a foreign key's label drawn.

import { describe, it, before } from 'node:test';
import assert                   from 'node:assert/strict';
import { readFileSync }         from 'node:fs';
import * as esbuild             from 'esbuild';

import { editorFor, editsInGrid, withSchema, canEdit, gridTable, cellText, readCell, noEdits, hasEdits, setCell, addRow, setAddedCell,
         dropAdded, toggleRemoved, editProblems, writesOf, applySaved, afterConflict, movedRows, cycleNames, referenceOptions, readReferences,
         isLongText, fitsCell, longTextPlace, longTextFit, LONG_TEXT_FIT_MAX } from '../../src/ui/web/app/records/edits.mjs';
import { rowsRequest, addPageTo, mergeColumns, shownReferences } from '../../src/ui/web/app/records/query.mjs';
import { ApiError }    from '../../src/ui/web/app/api/client.mjs';

const APP_DIR = new URL('../../src/ui/web/app/', import.meta.url).pathname;
const readJson = path => JSON.parse(readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8'));
const V1 = '2026-11-21 10:02:11.120391+00';
const V2 = '2026-11-22 09:14:03.551210+00';

const COLUMNS = withSchema([
  { name: 'id', type: 'serial', label: 'Id' },
  { name: 'day', type: 'date', label: 'Day' },
  { name: 'title', type: 'varchar', label: 'Title' },
  { name: 'amount', type: 'numeric', label: 'Amount' },
  { name: 'count', type: 'integer', label: 'Count' },
  { name: 'kind_id', type: 'integer', label: 'Kind' },
  { name: 'done', type: 'boolean', label: 'Done' },
  { name: 'stamp', type: 'timestamptz', label: 'Stamp' },
], { columns: [
  { name: 'id', nullable: false, editable: false },
  { name: 'day', nullable: false, editable: true },
  { name: 'title', nullable: false, editable: true },
  { name: 'amount', nullable: true, editable: true },
  { name: 'count', nullable: true, editable: true },
  { name: 'kind_id', nullable: true, editable: true, references: { table: 'PGD_Kinds', column: 'id' } },
  { name: 'done', nullable: true, editable: true },
  { name: 'stamp', nullable: true, editable: true },
] });
const by = name => COLUMNS.find(c => c.name === name);
const ROWS = [
  { id: 1, day: '2026-11-20T00:00:00.000Z', title: 'Shop A', amount: '30.10', count: 2, kind_id: 8, done: false, stamp: null, _version: V1 },
  { id: 2, day: '2026-11-21T00:00:00.000Z', title: 'Shop B', amount: '5.00',  count: 1, kind_id: null, done: true, stamp: null, _version: V1 },
];

describe('which cells take an editor', () => {
  it('by type: a foreign key a select, never a typed id; numbers, dates, text; timestamps not in the grid', () => {
    assert.deepEqual(['kind_id', 'done', 'count', 'amount', 'day', 'title', 'stamp'].map(n => editorFor(by(n))), [
      { input_type: 'select' }, { input_type: 'select' }, { input_type: 'number', decimal: false }, { input_type: 'number', decimal: true },
      { input_type: 'date' }, { input_type: 'text' }, null,
    ]);
  });
  it('only what the policy opens, and the grid can edit', () => {
    assert.deepEqual(COLUMNS.filter(editsInGrid).map(c => c.name), ['day', 'title', 'amount', 'count', 'kind_id', 'done']);
  });
  it('withSchema: a column the schema does not name is read-only', () => {
    assert.deepEqual(withSchema([{ name: 'x', type: 'text' }], { columns: [] })[0], { name: 'x', type: 'text', editable: false, nullable: true });
  });
  it('canEdit: a versioned table or entity root opening something the panel shows; never a view', () => {
    const table = { versioned: true, addRows: false, deleteRows: false };
    assert.equal(canEdit({ kind: 'table', table }, [by('title')]), true);
    assert.equal(canEdit({ kind: 'table', table }, [by('id'), by('stamp')]), false);
    assert.equal(canEdit({ kind: 'table', table: { ...table, addRows: true } }, []), true);
    assert.equal(canEdit({ kind: 'table', table: { ...table, versioned: false } }, [by('title')]), false);
    assert.equal(canEdit({ kind: 'entity', table }, [by('title')]), true);
    assert.equal(canEdit({ kind: 'view', table }, [by('title')]), false);
    assert.equal(canEdit(null, [by('title')]), false);
  });
});

// Sprint 20 item 4: an entity's grid edits its root table. The reads are GET /sources/{entity}/schema
// as PROC answered them live (2026-11-30); the decks' policy then opened nothing, and is opened here
// as decision AE opens it.
describe('an entity\'s grid edits its root table', () => {
  const DECKS  = readJson('tests/fixtures/source-schema-flashcard.json');
  const SPEND  = readJson('tests/fixtures/source-schema-spendingcategorie.json');
  const AE     = new Set(['title', 'description', 'parent_id']);
  const OPENED = { ...DECKS, table: { ...DECKS.table, addRows: true, deleteRows: true,
    columns: DECKS.table.columns.map(c => (AE.has(c.name) ? { ...c, editable: true } : c)) } };
  const shownOf = schema => withSchema(mergeColumns({ source: schema.source }, schema.table.columns, 'en'), schema.table).filter(c => c.shown);

  it('no Edit while the root table\'s policy opens nothing — a child\'s policy is not the grid\'s', () => {
    assert.equal(canEdit(DECKS, shownOf(DECKS)), false);
    assert.equal(SPEND.children.find(c => c.table === 'PGD_Expenses').addRows, true);
    assert.equal(canEdit(SPEND, shownOf(SPEND)), false);
  });
  it('Edit once the root table\'s policy opens a column the grid shows', () => {
    assert.equal(canEdit(OPENED, shownOf(OPENED)), true);
    assert.deepEqual(shownOf(OPENED).filter(editsInGrid).map(c => c.name), ['title', 'description', 'parent_id']);
  });
  it('the save goes to the root table, as its rows; a table\'s to itself', () => {
    assert.equal(gridTable(OPENED), 'PGD_Decks');
    assert.equal(gridTable(SPEND), 'PGD_SpendingCategories');
    assert.equal(gridTable({ kind: 'table', table: { table: 'PGD_Expenses' } }), 'PGD_Expenses');
  });
  it('a new deck under another is the root table\'s insert', () => {
    const shown = shownOf(OPENED);
    let e = addRow(noEdits(), 'new-1', shown);
    e = setAddedCell(e, 'new-1', shown.find(c => c.name === 'title'), 'Verbs');
    e = setAddedCell(e, 'new-1', shown.find(c => c.name === 'parent_id'), '3');
    assert.deepEqual(writesOf(e, [], shown).insert, [{ title: 'Verbs', parent_id: 3 }]);
  });
});

describe('a cell, as text and as saved', () => {
  it('cellText: a date as its day, null empty', () => {
    assert.deepEqual([cellText(ROWS[0].day, by('day')), cellText(null, by('amount')), cellText(8, by('kind_id'))], ['2026-11-20', '', '8']);
  });
  it('readCell: a decimal comma read; a whole number required where the type is integer', () => {
    assert.deepEqual(readCell('31,20', by('amount')), { value: 31.2 });
    assert.deepEqual(readCell('2.5', by('count')), { problem: 'must be a whole number' });
    assert.deepEqual(readCell('abc', by('amount')), { problem: 'must be a number' });
  });
  it('readCell: empty is null where allowed, required where not', () => {
    assert.deepEqual(readCell('  ', by('amount')), { value: null });
    assert.deepEqual(readCell('', by('title')), { problem: 'is required' });
  });
  it('readCell: text without its leading and trailing spaces — a code typed "EUR " is "EUR"', () => {
    assert.deepEqual([readCell('EUR ', by('title')), readCell('  Shop  A ', by('title'))], [{ value: 'EUR' }, { value: 'Shop  A' }]);
  });
  it('writesOf: a new row\'s text cell sent trimmed', () => {
    const e = setAddedCell(addRow(noEdits(), 'new-1'), 'new-1', by('title'), 'Shop C ');
    assert.deepEqual(writesOf(e, ROWS, COLUMNS).insert, [{ title: 'Shop C' }]);
  });
  it('readCell: a foreign key as its id, a boolean, a date', () => {
    assert.deepEqual([readCell('9', by('kind_id')), readCell('true', by('done')), readCell('2026-12-01', by('day')), readCell('1/12', by('day'))],
      [{ value: 9 }, { value: true }, { value: '2026-12-01' }, { problem: 'must be a date' }]);
  });
});

describe('the edits', () => {
  it('setCell: a cell set back to what was read is no longer changed, nor its row', () => {
    let e = setCell(noEdits(), ROWS[0], by('amount'), '31');
    assert.deepEqual(e.changes, { 1: { amount: '31' } });
    assert.equal(hasEdits(e), true);
    e = setCell(e, ROWS[0], by('amount'), '30.10');
    assert.deepEqual(e.changes, {});
    assert.equal(hasEdits(e), false);
  });
  it('new rows first; one dropped; a row removed and put back', () => {
    let e = addRow(addRow(noEdits(), 'new-1'), 'new-2');
    assert.deepEqual(e.added.map(a => a.key), ['new-2', 'new-1']);
    e = dropAdded(setAddedCell(e, 'new-1', by('title'), 'x'), 'new-2');
    assert.deepEqual(e.added, [{ key: 'new-1', cells: { title: 'x' } }]);
    assert.deepEqual(toggleRemoved(toggleRemoved(noEdits(), 2), 2).removed, []);
  });
  it('editProblems: changed cells, and every editable cell of a new row; a removed row is not checked', () => {
    let e = setCell(noEdits(), ROWS[0], by('count'), '1.5');
    e = setCell(e, ROWS[1], by('title'), '');
    e = toggleRemoved(e, 2);
    e = setAddedCell(addRow(e, 'new-1'), 'new-1', by('amount'), '4');
    assert.deepEqual(editProblems(e, COLUMNS), { '1:count': 'must be a whole number', 'new-1:day': 'is required', 'new-1:title': 'is required' });
  });
});

describe('what a save asks, and what it leaves', () => {
  it('writesOf: changed rows with their version, new rows with the cells given, removed rows with their version', () => {
    let e = setCell(noEdits(), ROWS[0], by('amount'), '31,2');
    e = setCell(e, ROWS[0], by('kind_id'), '');
    e = toggleRemoved(setCell(e, ROWS[1], by('title'), 'gone anyway'), 2);
    e = setAddedCell(setAddedCell(addRow(e, 'new-1'), 'new-1', by('title'), 'Shop C'), 'new-1', by('amount'), ' ');
    assert.deepEqual(writesOf(e, ROWS, COLUMNS), {
      update: [{ id: 1, version: V1, changes: { amount: 31.2, kind_id: null } }],
      insert: [{ title: 'Shop C' }],
      delete: [{ id: 2, version: V1 }],
    });
  });
  it('writesOf: nothing asked of a row no longer read', () => {
    const e = toggleRemoved(setCell(noEdits(), ROWS[0], by('title'), 'x'), 2);
    assert.deepEqual(writesOf(e, [], COLUMNS), {});
  });
  it('applySaved: changed rows replaced with their new version, new rows first, removed rows gone', () => {
    const rows = applySaved(ROWS, { updated: [{ id: 1, amount: '31.20', _version: V2 }], inserted: [{ id: 3, title: 'Shop C', _version: V2 }], deleted: [2] });
    assert.deepEqual(rows.map(r => [r.id, r._version]), [[3, V2], [1, V2]]);
    assert.equal(rows[1].title, 'Shop A');
  });
  it('afterConflict: edits to rows that moved dropped, the rest and new rows kept', () => {
    let e = setCell(setCell(noEdits(), ROWS[0], by('title'), 'a'), ROWS[1], by('title'), 'b');
    e = addRow(toggleRemoved(e, 2), 'new-1');
    const left = afterConflict(e, [{ table: 'PGD_X', id: 2, reason: 'changed' }]);
    assert.deepEqual([left.changes, left.removed, left.added.length], [{ 1: { title: 'a' } }, [], 1]);
  });
  it('movedRows: named by the label column, else the id', () => {
    assert.deepEqual(movedRows([{ id: 1, reason: 'changed' }, { id: 9, reason: 'deleted' }], ROWS, COLUMNS),
      [{ name: 'Shop A', reason: 'changed' }, { name: '#9', reason: 'deleted' }]);
  });
  it('referenceOptions: by id, labelled by the label column, in label order', () => {
    const body = { columns: [{ name: 'id', type: 'serial' }, { name: 'name', type: 'varchar' }], rows: [{ id: 8, name: 'Travel' }, { id: 3, name: 'Food' }] };
    assert.deepEqual(referenceOptions(body, 'en'), [{ value: '3', label: 'Food' }, { value: '8', label: 'Travel' }]);
  });
  it('rowsRequest: a panel naming its columns, read for editing, also reads each row\'s id', () => {
    const config = { source: 'PGD_X', columns: ['day', { name: 'amount', format: 'currency', currency_column: 'cur' }] };
    assert.equal(rowsRequest(config, 0, true).query.columns, 'id,day,amount,cur');
    assert.equal(rowsRequest(config).query.columns, 'day,amount,cur');
  });
  it('setCell: an edit to one row marks that row only', () => {
    const e = setCell(noEdits(), ROWS[0], by('amount'), '99');
    assert.deepEqual(Object.keys(e.changes), ['1']);
    assert.equal(e.changes[ROWS[1].id], undefined);
  });
  it('rowsRequest asks for versions only while editing', () => {
    assert.equal(rowsRequest({ source: 'PGD_X' }, 0, true).query.with_version, 'true');
    assert.ok(!('with_version' in rowsRequest({ source: 'PGD_X' }).query));
  });
  it('addPageTo: a page joins the read it continues', () => {
    const state = { status: 'ready', read: 3, body: { rows: [{ id: 1 }], more: true, totalMatching: 2 } };
    assert.deepEqual(addPageTo(state, { rows: [{ id: 2 }], more: false }, 3).body.rows, [{ id: 1 }, { id: 2 }]);
  });
  it('addPageTo: Edit read the rows again while the next page was on its way — the page is dropped, not added to nothing', () => {
    const page = { rows: [{ id: 2 }], more: false };
    assert.deepEqual(addPageTo({ status: 'loading' }, page, 3), { status: 'loading' }, 'the new read has not arrived');
    const fresh = { status: 'ready', read: 4, body: { rows: [{ id: 1, _version: 'v' }], more: true } };
    assert.equal(addPageTo(fresh, page, 3), fresh, 'the new read arrived first: the old page is not its');
  });
  it('ApiError keeps a conflict\'s rows', () => {
    assert.deepEqual(new ApiError(409, 'version_conflict', 'm', { conflicts: [{ id: 1 }] }).conflicts, [{ id: 1 }]);
  });
  it('ApiError keeps a cycle\'s rows; cycleNames names them by label', () => {
    const cycles = [{ table: 'PGD_X', id: 1, column: 'parent_id' }, { table: 'PGD_X', id: 99, column: 'parent_id' }];
    assert.deepEqual(new ApiError(422, 'ancestor_cycle', 'm', { cycles }).cycles, cycles);
    assert.deepEqual(cycleNames(cycles, ROWS, COLUMNS), ['Shop A', '#99']);
  });
});

describe('drawn', () => {
  let ui;
  before(async () => {
    const out = await esbuild.build({
      stdin: {
        contents: `export { renderToString } from 'react-dom/server';
                   export { RecordsBody, EditNotice } from './panels/RecordsPanel.jsx';
                   export { EditGrid } from './records/EditGrid.jsx';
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

  const where   = { locale: 'en', timeZone: 'Europe/Madrid' };
  const options = { kind_id: [{ value: '8', label: 'Travel' }] };
  const shown   = ['title', 'amount', 'kind_id', 'stamp'].map(by);
  const grid    = (edits, extra = {}) => ui.renderToString(ui.createElement(ui.EditGrid, {
    columns: shown, rows: ROWS, edits, problems: {}, options, allow: { addRows: true, deleteRows: true }, where,
    onCell() {}, onAddedCell() {}, onRemove() {}, onDropAdded() {}, ...extra,
  }));

  it('an editable cell is an input — a free text a long text; a foreign key a select of its rows by label; the rest shown as read', () => {
    const html = grid(noEdits());
    assert.match(html, /<textarea[^>]*name="1-title"[^>]*class="cell longtext" rows="1"[^>]*>Shop A<\/textarea>/);
    assert.match(html, /<select[^>]*name="1-kind_id"[^>]*><option value="">[^<]*<\/option><option value="8" selected="">Travel<\/option><\/select>/);
    assert.doesNotMatch(html, /name="1-stamp"/);
  });

  it('a changed cell is marked, a problem too; a new row first; a removed row struck, with its undo', () => {
    let e = setCell(noEdits(), ROWS[0], by('title'), 'Shop Z');
    e = addRow(toggleRemoved(e, 2), 'new-1');
    const html = grid(e, { problems: { 'new-1:title': 'is required' } });
    assert.match(html, /<td class="changed"><div class="ltwrap" style="--lt-fit:\d+ch"><textarea[^>]*>Shop Z<\/textarea>/);
    assert.match(html, /<tr class="new"><td class="bad">/);
    assert.match(html, /<tr class="removed">/);
    assert.match(html, /aria-label="Keep #2"[^>]*>↺</);
    assert.ok(html.indexOf('new-1-title') < html.indexOf('1-title"'));
  });

  it('an edit to one row shows in that row only', () => {
    const html = grid(setCell(noEdits(), ROWS[0], by('amount'), '99'));
    assert.equal((html.match(/value="99"/g) ?? []).length, 1);
    assert.match(html, /<input[^>]*name="2-amount"[^>]*value="5.00"/);
  });

  it('without delete, no remove control on a read row', () => {
    assert.doesNotMatch(grid(noEdits(), { allow: { addRows: false, deleteRows: false } }), /Remove #1/);
  });

  it('view mode shows a foreign key by the label of the row it names', () => {
    const html = ui.renderToString(ui.createElement(ui.RecordsBody, {
      config: { source: 'PGD_X', columns: ['title', 'kind_id'] }, where, onOpen() {}, options,
      body: { columns: [{ name: 'title', type: 'varchar', label: 'Title' }, { name: 'kind_id', type: 'integer', label: 'Kind' }], rows: ROWS, more: false },
    }));
    assert.match(html, /<th scope="col" data-col="title">Title<\/th><th scope="col" data-col="kind_id">Kind<\/th>/);
    assert.match(html, /<td>Shop A<\/td><td>Travel<\/td>/);
    assert.match(html, /<td>Shop B<\/td><td><\/td>/);
  });

  for (const [notice, pattern] of [
    [{ kind: 'cycle', names: ['Verbs'] }, /role="alert">Not saved — Verbs can’t be placed under itself or one of its own\. Your changes are kept/],
    [{ kind: 'saved' }, /role="status">Saved\./],
    [{ kind: 'moved', rows: [{ name: 'Shop A', reason: 'changed' }, { name: '#9', reason: 'deleted' }] }, /role="alert">Not saved — changed by someone else since you opened it: Shop A was changed; #9 was deleted\./],
    [{ kind: 'refused', fields: [{ name: 'PGD_X.title', problem: 'column_not_editable' }, { name: 'PGD_X', problem: 'add_rows' }] }, /PGD_X\.title can’t be edited; rows can’t be added to PGD_X/],
    [{ kind: 'invalid', message: 'update[0].version must be…' }, /Couldn’t save: update\[0\]\.version must be…/],
    [{ kind: 'failed' }, /Couldn’t save — try again\./],
  ]) {
    it(`a notice: ${notice.kind}`, () => {
      assert.match(ui.renderToString(ui.createElement(ui.EditNotice, { notice, onClose() {} })), pattern);
    });
  }
});

// A foreign key's choices are read again at each Edit (decision AD): a category added in its own
// grid, or anywhere, is then offered in an expense's Category drop-down without a reload. Fed the
// household's Money › Expenses panel config and the live reads (2026-11-30): PGD_Expenses' schema,
// and PGD_SpendingCategories' rows — the first read as it stood before *IBI* (#29) was added.
describe('a foreign key\'s choices, read again at each Edit', () => {
  const EXPENSES = readJson('household/pages.json').find(p => p.page_key === 'money').panels.find(p => p.id === 'expenses').config;
  const SCHEMA   = readJson('tests/fixtures/source-schema-expenses.json');
  const NOW      = readJson('tests/fixtures/source-rows-spendingcategories.json');
  const BEFORE   = { ...NOW, rows: NOW.rows.filter(r => r.id !== 29) };

  it('shownReferences: the keys the panel shows, each with the table it reads', () => {
    assert.deepEqual(shownReferences(EXPENSES, SCHEMA.table.columns, 'en').map(c => [c.name, c.references.table]),
      [['category_id', 'PGD_SpendingCategories']]);
    assert.deepEqual(shownReferences({ ...EXPENSES, columns: ['date', 'title'] }, SCHEMA.table.columns, 'en'), []);
  });

  it('each read asks again; a row added between two reads is offered on the second', async () => {
    const asked = [];
    let reply = BEFORE;
    const api = { get: async (path, query) => { asked.push([path, query]); return reply; } };
    const tables = shownReferences(EXPENSES, SCHEMA.table.columns, 'en').map(c => c.references.table);
    const read = async () => { const got = {}; await readReferences(api, tables, 'en', (t, o) => { got[t] = o; }, e => { throw e; }); return got; };

    const first = await read();
    assert.equal(first.PGD_SpendingCategories.some(o => o.label === 'IBI'), false);
    reply = NOW;
    const second = await read();
    assert.deepEqual(second.PGD_SpendingCategories.find(o => o.label === 'IBI'), { value: '29', label: 'IBI' });
    assert.deepEqual(asked, [['sources/PGD_SpendingCategories/rows', { limit: 500 }], ['sources/PGD_SpendingCategories/rows', { limit: 500 }]]);
  });

  it('one read per referenced table, however many keys name it; a refusal handed on', async () => {
    const asked = [];
    const refused = [];
    const api = { get: async path => { asked.push(path); if (path.includes('PGD_B')) throw new Error('gone'); return NOW; } };
    await readReferences(api, ['PGD_A', 'PGD_A', 'PGD_B'], 'en', () => {}, e => refused.push(e.message));
    assert.deepEqual([asked, refused], [['sources/PGD_A/rows', 'sources/PGD_B/rows'], ['gone']]);
  });
});

// Long text expanded in place (Sprint 20 item 1, decision AF), fed the live Cards schema read
// (GET /sources/PGD_Cards/schema as PROC answered it once the policy opened cards, 2026-11-30) and the
// household's Cards panel.
describe('a long text in the grid', () => {
  const CARDS  = readJson('household/pages.json').find(p => p.page_key === 'flashcards').panels.find(p => p.id === 'cards').config;
  const READ   = readJson('tests/fixtures/source-schema-cards.json').table;
  const shown  = withSchema(mergeColumns(CARDS, READ.columns, 'en'), READ).filter(c => c.shown);

  it('isLongText: every free text the grid edits, text or varchar — not a key, not a fixed set of values (Sprint 21 item 9)', () => {
    assert.deepEqual(shown.filter(isLongText).map(c => c.name), ['front', 'back'], 'the panel shows deck, front and back (flashcards v2)');
    // The live Expenses schema read: title and payment_method are varchar, description text.
    const expenses = readJson('tests/fixtures/source-schema-expenses.json').table.columns;
    assert.deepEqual(expenses.filter(isLongText).map(c => c.name), ['title', 'currency', 'payment_method', 'description']);
    assert.equal(isLongText({ type: 'varchar', references: { table: 'PGD_A' } }), false);
    assert.equal(isLongText({ type: 'text', values: ['a', 'b'] }), false);
  });

  it('fitsCell: opens only when the line does not hold the text — wider than its cell, or a line break', () => {
    assert.equal(fitsCell('kg', { scrollWidth: 60, clientWidth: 120 }), true, 'a short unit size stays one line');
    assert.equal(fitsCell('finely chopped, then soaked overnight', { scrollWidth: 310, clientWidth: 120 }), false);
    assert.equal(fitsCell('Iron gate,\nwrought-iron gate', { scrollWidth: 100, clientWidth: 120 }), false);
    assert.equal(fitsCell(null, { scrollWidth: 0, clientWidth: 120 }), true);
  });

  it('longTextPlace: over its cell, at least 22rem, kept on the screen; a phone\'s full width', () => {
    const screen = { width: 1280, height: 800 };
    assert.deepEqual(longTextPlace({ top: 300, left: 400, width: 120 }, screen, false), { top: 300, left: 400, width: 352 });
    assert.deepEqual(longTextPlace({ top: 300, left: 1200, width: 120 }, screen, false), { top: 300, left: 920, width: 352 }, 'pulled back from the edge');
    assert.deepEqual(longTextPlace({ top: 760, left: 40, width: 500 }, screen, false), { top: 572, left: 40, width: 500 }, 'lifted to leave it room');
    assert.deepEqual(longTextPlace({ top: 300, left: 210, width: 120 }, { width: 390, height: 844 }, true), { top: 300, left: 16, width: 358 });
  });

  it('drawn: a long text is one text area, closed; a key a select; nothing else an input', async () => {
    const card = { id: 14, deck_id: 2, front: 'La Verja', back: 'Iron gate,\nwrought-iron gate', tags: null, category: null, source: null, _version: V1 };
    const out = await esbuild.build({
      stdin: { contents: `export { renderToString } from 'react-dom/server'; export { EditGrid } from './records/EditGrid.jsx';
                          export { initI18n } from './i18n.mjs'; export { createElement } from 'react';`, resolveDir: APP_DIR, loader: 'jsx' },
      bundle: true, format: 'esm', platform: 'node', jsx: 'automatic', write: false, logLevel: 'silent',
      banner: { js: `import { createRequire } from 'module'; const require = createRequire(${JSON.stringify(APP_DIR)});` },
      define: { 'process.env.NODE_ENV': '"production"' },
    });
    const ui = await import(`data:text/javascript;base64,${Buffer.from(out.outputFiles[0].contents).toString('base64')}`);
    await ui.initI18n('en');
    const html = ui.renderToString(ui.createElement(ui.EditGrid, {
      columns: shown, rows: [card], edits: noEdits(), problems: {}, options: { deck_id: [{ value: '2', label: 'Nov 19, 2024' }] },
      allow: { addRows: true, deleteRows: true }, where: { locale: 'en', timeZone: 'Europe/Madrid' },
      onCell() {}, onAddedCell() {}, onRemove() {}, onDropAdded() {},
    }));
    assert.match(html, /<div class="ltwrap" style="--lt-fit:17ch"><textarea id="f-14-back" name="14-back" aria-label="#14 — Back" aria-expanded="false" data-cell="0:2" class="cell longtext" rows="1" spellCheck="true">Iron gate,\nwrought-iron gate<\/textarea><\/div>/);
    assert.equal((html.match(/class="cell longtext"/g) ?? []).length, 2);
    assert.match(html, /<select[^>]*name="14-deck_id"/);
    assert.doesNotMatch(html, /<input/);
  });

  // Sprint 22: an alias column drawn at the long text's minimum, about 15 characters, on a wide
  // panel. A long text's column is drawn to fit its longest text, up to LONG_TEXT_FIT_MAX — tested
  // on a live document read of an item's aliases (tests/fixtures/document-inventory-aliases.json).
  it('a long text column is drawn to fit its longest text, up to the limit', async () => {
    const live = JSON.parse(readFileSync('tests/fixtures/document-inventory-aliases.json', 'utf8'));
    const aliases = live.children.PGD_InventoryAlias;
    const alias = live.columns.find(c => c.name === 'alias_name');
    assert.equal(longTextFit(aliases.map(a => cellText(a.alias_name, alias))), [...'CAFÉ MOLIDO 100% ARABICA INTENS.'].length);
    assert.equal(longTextFit(['x'.repeat(90)]), LONG_TEXT_FIT_MAX);
    assert.equal(longTextFit(['short', 'a\nlonger second line']), 18, 'its longest line, not its length');
    assert.equal(longTextFit([]), 0);
  });
});
