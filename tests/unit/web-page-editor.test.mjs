// Copyright (c) 2026 Javea Guiri. All rights reserved.
// Licensed under the GNU Affero General Public License v3.0 (AGPL-3.0).
// See LICENSE file in the project root for full license terms.
// tests/unit/web-page-editor.test.mjs
//
// Sprint 21 item 3 (docs/arch-web-app.md §4.2.1): the page editor. Fed the household's real pages
// (household/pages.json at their live versions) and live reads captured after the state they show
// existed — GET /workflows, GET /domains/inventory, the Expenses schema — and every page the editor
// makes is put through the check PROC's save runs (placedPageProblems against the live registry), so
// what the browser sends is what the server accepts: the sequence across both, not each alone.

import { describe, it, before } from 'node:test';
import assert                   from 'node:assert/strict';
import { readFileSync }         from 'node:fs';
import * as esbuild             from 'esbuild';

import { slugOf, newPageKey, newPanelId, draftOf, newDraft, isNewDraft, movePanel, setPanel, removePanel, addPanel, menuPlace,
  moveInMenu, pageBody, isChanged, placeProblems, hasSettings, panelFrom, domainCopy, columnRows, moveRow, withColumns,
  keepViewerChoice, clearSortFilter, sortFilterParts } from '../../src/ui/web/app/pages/page-edit.mjs';
import { placedPageProblems } from '../../src/proc/page-config.mjs';

const APP_DIR   = new URL('../../src/ui/web/app/', import.meta.url).pathname;
const read      = path => JSON.parse(readFileSync(path, 'utf8'));
const HOUSEHOLD = read('household/pages.json');
const VERSIONS  = { home: 5, money: 9, inventory: 4, flashcards: 1, 'laurie-s': 2 };
// As GET /pages sends them: latest version, title resolved, camelCase key.
const PAGES     = HOUSEHOLD.map(p => ({ pageKey: p.page_key, version: VERSIONS[p.page_key], title: p.title, position: p.position, panels: p.panels }));
// The Pages menu as the household has it: every page but Home, by position — derived, so a page made
// on the web and pulled does not move what these tests expect.
const MENU      = PAGES.filter(p => p.pageKey !== 'home').sort((a, b) => a.position - b.position).map(p => p.pageKey);
const MONEY     = PAGES.find(p => p.pageKey === 'money');
const HOME      = PAGES.find(p => p.pageKey === 'home');
const WORKFLOWS = read('tests/fixtures/web-workflows.json').domains;
const INVENTORY = read('tests/fixtures/web-domain-inventory.json');
const EXPENSES  = read('tests/fixtures/source-schema-expenses.json');
const REGISTRY_READ = read('tests/fixtures/page-registry.json');
const REGISTRY  = {
  sources:   new Map(REGISTRY_READ.PGC_Schema.map(s => [s.table_name, { type: s.type === 'view' ? 'view' : 'table', columns: new Set(s.columns.map(c => c.name)) }])),
  entities:  new Map(REGISTRY_READ.PGC_EntitySchema.map(e => [e.entity_name, e.root_table])),
  workflows: new Set(REGISTRY_READ.PGC_Workflow.map(w => w.name)),
  domains:   new Set([...REGISTRY_READ.PGC_Workflow.map(w => w.domain), ...REGISTRY_READ.PGC_Schema.map(s => s.domain)].filter(Boolean)),
};

/** The problems PROC's save would find with what the editor sends for this draft. */
const serverProblems = (draft, pageKey = draft.pageKey) => {
  const body = pageBody(draft);
  return placedPageProblems({ page_key: pageKey, title: body.title, position: 10, panels: body.panels }, REGISTRY);
};

describe('page-edit — a draft of the real Money page', () => {
  it('opens on the page as read; unchanged, Save would send its panels against v9 and no menu move', () => {
    const draft = draftOf(MONEY, PAGES);
    assert.equal(isChanged(draft, MONEY), false);
    assert.deepEqual(pageBody(draft), { title: 'Money', panels: MONEY.panels, baseVersion: 9 });
    assert.deepEqual(serverProblems(draft), []);
  });

  it('moves, resizes, retitles and removes panels — the page the server accepts', () => {
    let draft = draftOf(MONEY, PAGES);
    draft = movePanel(draft, 0, 1);
    assert.deepEqual(draft.panels.slice(0, 2).map(p => p.id), ['expense-flows', 'expenses']);
    assert.equal(movePanel(draft, 0, -1), draft, 'the first stays first');
    draft = setPanel(draft, 1, { ...draft.panels[1], width: '2/3', title: 'Spending' });
    draft = removePanel(draft, draft.panels.findIndex(p => p.id === 'budgets'));
    assert.equal(isChanged(draft, MONEY), true);
    assert.equal(MONEY.panels[0].id, 'expenses', 'the page as read is never changed');
    assert.deepEqual(draft.panels.map(p => p.id), ['expense-flows', 'expenses', 'budget-summary', 'ask-money', 'categories', 'recurring']);
    assert.deepEqual(serverProblems(draft), []);
  });

  it('moves in the Pages menu: earlier than Money is first after Home; Home has no place to move', () => {
    const inventory = draftOf(PAGES.find(p => p.pageKey === 'inventory'), PAGES);
    assert.deepEqual(menuPlace(inventory), { index: MENU.indexOf('inventory'), count: MENU.length });
    assert.equal(pageBody(moveInMenu(inventory, -1)).after, 'home');
    assert.equal(pageBody(moveInMenu(inventory, 1)).after, 'flashcards');
    assert.equal(pageBody(moveInMenu(moveInMenu(inventory, 1), -1)).after, undefined, 'back where it was: no move sent');
    assert.equal(menuPlace(draftOf(HOME, PAGES)), null);
  });
});

describe('page-edit — a new page, its key and its panels', () => {
  it('a key from the first title: never new, never taken, accents dropped', () => {
    assert.equal(slugOf('Gastos del hogar — 2027'), 'gastos-del-hogar-2027');
    assert.equal(slugOf('Laurie\u2019s'), 'lauries', 'an apostrophe is dropped, not a hyphen (Javear, 2026-12-01)');
    assert.equal(slugOf("Kids' rooms"), 'kids-rooms');
    assert.equal(newPageKey('Money', PAGES), 'money-2');
    assert.equal(newPageKey('New', PAGES), 'new-2');
    assert.equal(newPageKey('¿?', PAGES), 'page');
    assert.equal(newPanelId('Expenses', MONEY.panels), 'expenses-2');
  });

  it('a new page is last in the menu, sends no baseVersion, and is changed from the start', () => {
    const draft = newDraft(PAGES);
    assert.equal(isNewDraft(draft), true);
    assert.equal(isChanged(draft, null), true);
    assert.deepEqual(menuPlace(draft), { index: MENU.length, count: MENU.length + 1 });
    assert.deepEqual(pageBody({ ...draft, title: ' Garden ' }), { title: 'Garden', panels: [] });
    assert.equal(pageBody(moveInMenu({ ...draft, title: 'Garden' }, -1)).after, MENU.at(-2));
  });

  it('+ Add panel makes each kind from the live reads, and the server accepts every one', () => {
    const inventory = WORKFLOWS.find(d => d.domain === 'inventory');
    const money     = WORKFLOWS.find(d => d.domain === 'budgets_expenses');
    let draft = newDraft(PAGES, { title: 'Garden' });
    for (const choice of [
      { kind: 'records', source: INVENTORY.sources[0], title: 'Items', width: 'full' },
      { kind: 'records', source: INVENTORY.sources[1], title: 'Categories', width: '1/2' },
      { kind: 'workflow', domain: 'inventory', workflow: null, title: 'Workflows', width: '1/2' },
      { kind: 'workflow', domain: 'inventory', workflow: inventory.workflows[0].name, title: inventory.workflows[0].label, width: '1/3' },
      { kind: 'report', domain: 'budgets_expenses', workflow: money.workflows[0].name, title: 'Report', width: '1/2' },
      { kind: 'minds_eye', domain: 'inventory', title: 'Ask about inventory', width: '1/2' },
      { kind: 'minds_eye', topic: 'Garden plans', title: 'Garden plans', width: '1/2' },
    ]) draft = addPanel(draft, panelFrom(choice, draft.panels));
    assert.deepEqual(draft.panels.map(p => [p.id, p.kind, Object.keys(p.config).join('+')]), [
      ['items', 'records', 'entity'], ['categories', 'records', 'source'], ['workflows', 'workflow', 'domain'],
      [newPanelId(inventory.workflows[0].label, []), 'workflow', 'workflow'], ['report', 'summary', 'widget+workflow'],
      ['ask-about-inventory', 'minds_eye', 'domain'], ['garden-plans', 'minds_eye', 'topic'],
    ]);
    assert.deepEqual(serverProblems(draft, 'garden'), []);
    assert.ok(draft.panels.every(hasSettings));
  });

  it('a copy of the Inventory domain page: its workflows, then each source — an entity named as one', () => {
    const draft = domainCopy({ domain: 'inventory', label: 'Inventory' }, INVENTORY.sources, 'Workflows', PAGES);
    assert.equal(draft.title, 'Inventory');
    assert.deepEqual(draft.panels.map(p => p.config), [{ domain: 'inventory' }, { entity: 'Inventory' }, { source: 'PGD_InventoryCategory' }]);
    assert.deepEqual(serverProblems(draft, newPageKey(draft.title, PAGES)), []);
    assert.equal(newPageKey(draft.title, PAGES), 'inventory-2');
  });

  it('a refusal\'s problems go back to their panels; the rest are the page\'s', () => {
    assert.deepEqual(placeProblems([{ message: 'title: text' }, { panel: 'a', message: 'x' }, { panel: 'a', message: 'y' }]),
      { page: ['title: text'], panels: { a: ['x', 'y'] } });
    assert.equal(hasSettings({ kind: 'summary', config: { widget: 'chart' } }), false, 'a widget not yet drawn keeps its config');
  });
});

describe('page-edit — a records panel\'s settings, on the real Expenses panel and schema', () => {
  const panel     = MONEY.panels.find(p => p.id === 'expenses');
  const described = EXPENSES.table.columns;

  it('lists the panel\'s columns first, in its order and ticked, then the rest; an override is kept', () => {
    const rows = columnRows(panel.config, described);
    assert.deepEqual(rows.slice(0, 4).map(r => [r.name, r.ticked]), [['date', true], ['title', true], ['amount', true], ['category_id', true]]);
    assert.ok(rows.slice(4).every(r => !r.ticked));
    assert.deepEqual(rows.find(r => r.name === 'category_id').entry, { name: 'category_id', label: 'Category' });
    assert.ok(rows.some(r => r.hidden), 'the registry hides some of Expenses\' columns');
    const unticked = rows.map(r => (r.name === 'title' ? { ...r, ticked: false } : r));
    const moved    = moveRow(unticked, 2, -1);   // amount above title
    assert.deepEqual(withColumns(panel.config, moved).columns, ['date', 'amount', { name: 'category_id', label: 'Category' }]);
    assert.equal('columns' in withColumns(panel.config, rows.map(r => ({ ...r, ticked: false }))), false, 'none ticked: the table\'s own');
  });

  it('keeps the grid\'s sort and filter as the panel\'s own — its own filter beneath — and the server accepts it', () => {
    const choice = { sort: { column: 'amount', dir: 'desc' }, filters: { category_id: { any: ['26'] } } };
    const kept = keepViewerChoice(panel.config, choice, described, 'Europe/Madrid');
    assert.equal(kept.order_by, 'amount DESC NULLS LAST');
    assert.deepEqual(kept.filter[0], { column: 'deleted_at', op: 'is_null' });
    assert.equal(kept.filter.length, 2);
    const draft = setPanel(draftOf(MONEY, PAGES), 0, { ...panel, config: kept });
    assert.deepEqual(serverProblems(draft), []);
    assert.deepEqual(clearSortFilter(kept), { source: 'PGD_Expenses', columns: panel.config.columns });
  });

  it('names the panel\'s own sort and filter for the words, by the columns\' labels', () => {
    const parts = sortFilterParts({ ...panel.config, filter: [...panel.config.filter, { column: 'title', op: 'ilike', value: '%amazon\\_uk%' }] }, described);
    assert.deepEqual(parts.sort, [{ label: described.find(c => c.name === 'date').label, dir: 'desc' }]);
    assert.deepEqual(parts.filter.map(f => [f.op, f.value]), [['is_null', undefined], ['ilike', 'amazon_uk']]);
  });
});

describe('the editor drawn', () => {
  let ui;
  before(async () => {
    const out = await esbuild.build({
      stdin: {
        contents: `export { renderToString } from 'react-dom/server';
                   export { PageEditor, SourceChoices, SheetFailed } from './pages/PageEditor.jsx';
                   export { Shell, AppFailed } from './App.jsx';
                   export { ErrorBoundary } from './ErrorBoundary.jsx';
                   export { initI18n } from './i18n.mjs';
                   export { createElement } from 'react';
                   export { matchLocation } from './router.mjs';`,
        resolveDir: APP_DIR, loader: 'jsx',
      },
      bundle: true, format: 'esm', platform: 'node', jsx: 'automatic', write: false, logLevel: 'silent',
      banner: { js: `import { createRequire } from 'module'; const require = createRequire(${JSON.stringify(APP_DIR)});` },
      define: { 'process.env.NODE_ENV': '"production"' },
    });
    ui = await import(`data:text/javascript;base64,${Buffer.from(out.outputFiles[0].contents).toString('base64')}`);
    await ui.initI18n('en');
  });

  const api     = { get: () => new Promise(() => {}) };
  const context = { api, domains: WORKFLOWS, locale: 'en', timeZone: 'Europe/Madrid', onSignInRequired() {} };
  const html    = el => ui.renderToString(el).replace(/<!-- -->/g, '');
  const editor  = (page, initial) => html(ui.createElement(ui.PageEditor, {
    initial, page, pages: PAGES, context, onSaved() {}, onDiscard() {}, onReread() {}, onDeleted() {},
  }));

  it('the Money page in edit mode: title in place, its menu place, Delete, Discard and Save', () => {
    const out = editor(MONEY, draftOf(MONEY, PAGES));
    assert.match(out, /<input class="ptitle" placeholder="Page title" aria-label="Page title" value="Money"\/>/);
    assert.match(out, /disabled="" aria-label="Earlier in the Pages menu"/, 'Money is first after Home');
    assert.match(out, />Delete<\/button><button type="button" class="btn sm">Discard<\/button><button type="button" class="btn sm primary">Save<\/button>/);
    assert.match(out, /\+ Add panel/);
  });

  it('each panel keeps its title and gains ↑ ↓, its width, ✎ and ✕; its own controls rest', () => {
    const out = editor(MONEY, draftOf(MONEY, PAGES));
    assert.equal((out.match(/class="panel [^"]* editing"/g) ?? []).length, MONEY.panels.length);
    assert.match(out, /<h2>Expenses<\/h2><span class="pctl"><button type="button" class="ib sm" disabled="" aria-label="Move earlier on the page"/);
    assert.match(out, /<option value="full" selected="">Full width<\/option>/);
    assert.equal((out.match(/aria-label="Settings"/g) ?? []).length, MONEY.panels.length);
    assert.equal((out.match(/aria-label="Remove from the page"/g) ?? []).length, MONEY.panels.length);
    assert.match(out, /<fieldset class="rest body" disabled="">/);
  });

  it('Home has no menu place and no Delete; a new page no Delete and an empty body', () => {
    const home = editor(HOME, draftOf(HOME, PAGES));
    assert.doesNotMatch(home, /Pages menu|>Delete</);
    const fresh = editor(null, newDraft(PAGES));
    assert.doesNotMatch(fresh, />Delete</);
    assert.match(fresh, /This page has no panels yet\./);
    assert.match(fresh, /class="btn sm primary" disabled="">Save/, 'no title, no Save');
  });

  // + Add panel → A domain's records → Inventory (Javear's iPhone, 2026-12-01): the draw after the
  // domain's choice comes before its read begins, and drew `null.map` — a black screen.
  it('a records panel\'s domain chosen: loading before its read begins, then its sources', () => {
    const step = sources => html(ui.createElement(ui.SourceChoices, { sources, which: null, onPick() {} }));
    assert.match(step(null), /<p class="muted">Loading…<\/p>/);
    assert.match(step('loading'), /<p class="muted">Loading…<\/p>/);
    const read = step(INVENTORY.sources);
    assert.match(read, /<div class="choices" role="group" aria-label="Which one">/);
    assert.match(read, />Inventory<small>Records with their details<\/small><\/button>/);
    assert.match(read, />Inventory category<small>Table<\/small><\/button>/);
  });

  // The same draw failing anywhere it is not a panel: a message and a way on, never a black screen.
  const failedWith = (element, error) => {
    const boundary = new ui.ErrorBoundary(element.props);
    boundary.state = ui.ErrorBoundary.getDerivedStateFromError(error);
    return html(boundary.render());
  };
  const error = new TypeError("Cannot read properties of null (reading 'map')");

  it('an editor sheet that fails says so in a drawer that closes it; a site that fails, with Reload', () => {
    const sheet = failedWith(ui.createElement(ui.ErrorBoundary, { name: 'editor add sheet',
      fallback: message => ui.createElement(ui.SheetFailed, { message, onClose() {} }) }), error);
    assert.match(sheet, /role="dialog" aria-modal="true" aria-label="Something went wrong"/);
    assert.match(sheet, /<div class="failed" role="alert"><p class="msg error">This ran into a problem — your page(&#x27;|')s changes are kept: <code>Cannot read properties of null \(reading (&#x27;|')map(&#x27;|')\)<\/code><\/p>/);
    assert.match(sheet, />Close<\/button>/);
    const app = failedWith(ui.createElement(ui.ErrorBoundary, { name: 'app', fallback: message => ui.createElement(ui.AppFailed, { message }) }), error);
    assert.match(app, /<h1>Home Brain<\/h1><div class="failed" role="alert"><p class="msg error">The site ran into a problem: <code>/);
    assert.match(app, /<button type="button">Reload<\/button>/);
  });

  it('a household page has the pencil beside its title; a domain page offers its copy, no pencil', () => {
    const shell = location => html(ui.createElement(ui.Shell, {
      route: { ...ui.matchLocation(location), location, from: null }, me: { name: 'J', email: 'j@x', roles: ['household'], locale: 'en', timezone: 'Europe/Madrid' },
      pages: PAGES, domains: WORKFLOWS, problem: false, api, onSignInRequired() {}, onSignOut() {}, reloadPages: async () => PAGES,
    }));
    assert.match(shell('/p/money'), /<h1>Money<\/h1><button type="button" class="ib" aria-label="Edit page" title="Edit page"><svg/);
    assert.match(shell('/'), /<h1>Home<\/h1><button type="button" class="ib" aria-label="Edit page"/);
    const domain = shell('/d/inventory');
    assert.doesNotMatch(domain, /Edit page/);
    assert.match(domain, /<h1>Inventory<\/h1><button type="button" class="ib" aria-label="Copy to a new page" title="Copy to a new page"><svg/, 'a copy icon, named');
    assert.match(shell('/p/new'), /<h1>New page<\/h1>|Loading…/);
  });
});
