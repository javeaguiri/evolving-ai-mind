// Copyright (c) 2026 Javea Guiri. All rights reserved.
// Licensed under the GNU Affero General Public License v3.0 (AGPL-3.0).
// See LICENSE file in the project root for full license terms.
// tests/unit/web-grid-widths.test.mjs
//
// A long text in a grid and a column's width (Sprint 22 items 5, 6; docs/arch-web-app.md §6.2.2):
// the widths a drag leaves — pure — and both grids drawn from the household's Spending categories
// as read live (rows and schema through PROC), clamped, fitted and sized.

import { describe, it, before } from 'node:test';
import assert                   from 'node:assert/strict';
import { readFileSync }         from 'node:fs';
import * as esbuild             from 'esbuild';

import { dragWidth, resized, isSized, tableWidth, columnWidth, MIN_COLUMN_WIDTH, UNSIZED_COLUMN_WIDTH } from '../../src/ui/web/app/records/widths.mjs';
import { withSchema, noEdits, LONG_TEXT_FIT_MAX, hoverTipPlace, HOVER_TIP_WIDTH } from '../../src/ui/web/app/records/edits.mjs';
import { mergeColumns } from '../../src/ui/web/app/records/query.mjs';

const APP_DIR  = new URL('../../src/ui/web/app/', import.meta.url).pathname;
const readJson = path => JSON.parse(readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8'));

// Live captures: GET /sources/PGD_SpendingCategories/rows (2026-11-30) and …/schema (2026-12-06).
const ROWS   = readJson('tests/fixtures/source-rows-spendingcategories.json');
const SCHEMA = readJson('tests/fixtures/source-schema-spendingcategories.json');
// The Money page's Spending categories panel, as household/pages.json holds it.
const PAGES  = readJson('household/pages.json');
const PANEL  = (PAGES.pages ?? PAGES).find(p => (p.pageKey ?? p.page_key) === 'money').panels.find(p => p.id === 'categories');

describe('widths', () => {
  it('dragWidth: the drawn width moved by the pointer, toward the line end in either direction, never under 4rem', () => {
    assert.equal(dragWidth(120, 30), 150);
    assert.equal(dragWidth(120, -30), 90);
    assert.equal(dragWidth(120, 30, true), 90, 'right to left: travel right narrows');
    assert.equal(dragWidth(120, -500), MIN_COLUMN_WIDTH);
    assert.equal(dragWidth(100.6, 0), 101);
  });

  it('resized: the first drag holds every column at its drawn width; later drags keep the widths set', () => {
    const drawn = { name: 140.4, type: 120, description: 330.2 };
    const first = resized({}, drawn, 'description', 200);
    assert.deepEqual(first, { name: 140, type: 120, description: 200 });
    assert.deepEqual(resized(first, { name: 999, type: 999, description: 999 }, 'name', 90), { name: 90, type: 120, description: 200 });
  });

  it('hoverTipPlace: a cut text\'s box beneath its cell, aligned with it, kept on the screen; above it at the screen\'s foot (item 9)', () => {
    const screen = { width: 1280, height: 800 };
    assert.deepEqual(hoverTipPlace({ top: 300, bottom: 340, left: 400 }, screen), { left: 400, top: 344 });
    assert.deepEqual(hoverTipPlace({ top: 300, bottom: 340, left: 1200 }, screen), { left: 1280 - HOVER_TIP_WIDTH - 8, top: 344 }, 'pulled back from the edge');
    assert.deepEqual(hoverTipPlace({ top: 700, bottom: 740, left: 40 }, screen), { left: 40, bottom: 104 }, 'above the cell, its foot 4px over the text');
  });

  it('isSized, tableWidth, columnWidth: a column given none is drawn at its fallback', () => {
    assert.equal(isSized({}), false);
    assert.equal(isSized({ a: 80 }), true);
    assert.equal(tableWidth({ a: 80, b: 100 }, ['a', 'b', ':remove']), 180 + UNSIZED_COLUMN_WIDTH);
    assert.equal(columnWidth({}, 'a'), UNSIZED_COLUMN_WIDTH);
  });
});

describe('drawn from the live Spending categories', () => {
  let ui;
  before(async () => {
    const out = await esbuild.build({
      stdin: {
        contents: `export { renderToString } from 'react-dom/server';
                   export { RecordsBody } from './panels/RecordsPanel.jsx';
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

  const where = { locale: 'en', timeZone: 'Europe/Madrid' };
  const body  = (extra = {}) => ui.renderToString(ui.createElement(ui.RecordsBody, {
    config: PANEL.config, body: ROWS, where, onOpen() {}, table: SCHEMA.table, ...extra,
  }));
  const longest = name => Math.max(...ROWS.rows.map(r => [...String(r[name] ?? '')].length));

  it('the panel and the capture agree: name, type and description shown, description the longest text', () => {
    assert.deepEqual(PANEL.config.columns, ['name', 'type', 'description']);
    assert.ok(longest('description') > LONG_TEXT_FIT_MAX, 'a description longer than its column, to clamp');
  });

  it('a long text shows two lines at most, its column fitted to its longest text up to the limit; no browser tooltip (item 9)', () => {
    const html = body();
    const vacations = ROWS.rows.find(r => r.name === 'Vacations (monthly reserve)');
    assert.ok(html.includes(`<div class="lt" style="--lt-fit:${LONG_TEXT_FIT_MAX}ch">${vacations.description}</div>`));
    assert.ok(html.includes(`<div class="lt" style="--lt-fit:${longest('name')}ch">Medical</div>`), 'a name is a free text too');
    assert.doesNotMatch(html, /title="|role="tooltip"/, 'the hover box is drawn only while a mouse rests on a cut text');
  });

  it('a fixed set of values is not a long text, nor an empty one', () => {
    const html = body();
    assert.match(html, /<td>non_discretionary<\/td>/);
    const clothing = ROWS.rows.find(r => r.description === null);
    assert.ok(clothing, 'the capture holds a category without a description');
    assert.doesNotMatch(html, /title=""/);
  });

  it('before the schema is read nothing is clamped: a fixed set of values is known only from it', () => {
    assert.doesNotMatch(body({ table: null }), /class="lt"/);
  });

  it('each heading carries its column and, given a resize, its handle; none without', () => {
    const html = body({ onResize() {} });
    assert.equal((html.match(/role="separator"/g) ?? []).length, 3);
    assert.match(html, /<th scope="col" data-col="description">Description<span class="grip" role="separator" aria-orientation="vertical" tabindex="0" aria-label="Width of Description: drag, or use the left and right arrow keys"><\/span><\/th>/);
    assert.doesNotMatch(body(), /role="separator"/);
  });

  it('sized: a fixed table as wide as its columns, each held at its width, a short text kept to two lines', () => {
    const html = body({ widths: { name: 90, type: 120, description: 260 }, onResize() {} });
    assert.match(html, /<table class="grid sized" style="inline-size:470px"><colgroup><col style="inline-size:90px"\/><col style="inline-size:120px"\/><col style="inline-size:260px"\/><\/colgroup>/);
    assert.match(html, /<td><div class="clip">non_discretionary<\/div><\/td>/);
    assert.ok(html.includes('class="lt"'), 'a long text clamped as before');
    assert.doesNotMatch(body(), /colgroup|class="grid sized"/);
  });

  it('the edit grid: sized with its remove column, its handles, and a long text it does not edit shown clamped', () => {
    const columns = withSchema(mergeColumns(PANEL.config, ROWS.columns, 'en'), SCHEMA.table).filter(c => c.shown)
      .map(c => (c.name === 'description' ? { ...c, editable: false } : c));
    const html = ui.renderToString(ui.createElement(ui.EditGrid, {
      columns, rows: ROWS.rows, edits: noEdits(), problems: {}, options: {}, allow: { addRows: false, deleteRows: true }, where,
      onCell() {}, onAddedCell() {}, onRemove() {}, onDropAdded() {}, widths: { name: 90, type: 120, description: 260 }, onResize() {},
    }));
    assert.match(html, /<table class="grid edit records sized" style="inline-size:518px"><colgroup><col style="inline-size:90px"\/><col style="inline-size:120px"\/><col style="inline-size:260px"\/><col style="inline-size:48px"\/><\/colgroup>/);
    assert.equal((html.match(/role="separator"/g) ?? []).length, 3);
    assert.match(html, /<th scope="col" data-col=":remove" aria-label="Remove"><\/th>/);
    assert.match(html, new RegExp(`<div class="lt" style="--lt-fit:${LONG_TEXT_FIT_MAX}ch">Travel and vacation`));
    assert.match(html, /<div class="ltwrap" style="--lt-fit:\d+ch"><textarea[^>]*name="\d+-name"/, 'an edited long text as before');
  });
});
