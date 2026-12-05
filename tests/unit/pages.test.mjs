// Copyright (c) 2026 Javea Guiri. All rights reserved.
// Licensed under the GNU Affero General Public License v3.0 (AGPL-3.0).
// See LICENSE file in the project root for full license terms.
// tests/unit/pages.test.mjs
//
// Sprint 16 scope 3 (docs/arch-web-app.md §2.3, §4.2, v0.6): PGC_Page's contract — each panel's
// config checked against its kind before it is stored — and GET /proc/pages.

import { describe, it, beforeEach, afterEach } from 'node:test';
import assert                      from 'node:assert/strict';
import { readFileSync }            from 'node:fs';

import { pageProblems, viewsFor }               from '../../src/proc/page-config.mjs';
import { resolveLanguageMap }                   from '../../src/shared/language-map.mjs';
import { latestPages, latestRows, staleFilePages, sameValue, handle, placePage } from '../../src/proc/pages.mjs';

const registry = {
  sources:   new Map([
    ['PGD_Items', { type: 'table', columns: new Set(['id', 'name', 'qty', 'price', 'price_currency', 'share', 'bought']) }],
    ['PGD_ItemSummary', { type: 'view', columns: new Set(['name', 'total']) }],
  ]),
  entities:  new Map([['Item', 'PGD_Items']]),
  workflows: new Set(['do_thing', 'report_thing']),
  domains:   new Set(['things']),
};
const page = panels => ({ page_key: 'p', title: 'P', position: 1, panels });
const panel = (kind, config, extra = {}) => ({ id: 'a', kind, width: '1/2', config, ...extra });

describe('pageProblems — a valid page', () => {
  it('accepts every kind, with a records panel that names no widget', () => {
    const ok = page([
      panel('workflow', { workflow: 'do_thing', limit: 5 }, { id: 'w' }),
      panel('workflow', { domain: 'things', show_output: true }, { id: 'd' }),
      panel('records',  { source: 'PGD_Items', view: 'document', columns: ['name', { name: 'qty', label: 'Qty' }], filter: [{ column: 'qty', op: 'gt', value: 0 }], title_column: 'name' }, { id: 'r' }),
      panel('records',  { entity: 'Item' }, { id: 'e' }),
      panel('summary',  { widget: 'chart', source: 'PGD_ItemSummary', kind: 'bar', category_column: 'name', value_columns: ['total'] }, { id: 'c' }),
      panel('summary',  { widget: 'metric', source: 'PGD_ItemSummary', value_column: 'total' }, { id: 'm' }),
      panel('summary',  { widget: 'report', workflow: 'report_thing' }, { id: 'rep', title: { en: 'Report', es: 'Informe' } }),
      panel('minds_eye', { topic: 'Things' }, { id: 'n' }),
      panel('minds_eye', { domain: 'things' }, { id: 'nd' }),
    ]);
    assert.deepEqual(pageProblems(ok, registry), []);
  });

  it('a view has no document view', () => {
    assert.deepEqual(viewsFor('view'), ['grid']);
    assert.deepEqual(viewsFor('table'), ['grid', 'document']);
  });
});

describe('pageProblems — refused, not stored', () => {
  const problemsOf = (...panels) => pageProblems(page(panels), registry);

  it('an unknown kind, widget or key', () => {
    assert.match(problemsOf(panel('data', {}))[0], /kind is one of workflow, records, summary, minds_eye/);
    assert.match(problemsOf(panel('summary', { widget: 'table', source: 'PGD_Items' }))[0], /widget is one of chart, metric, report/);
    assert.match(problemsOf(panel('records', { source: 'PGD_Items', widget: 'table' }))[0], /not widget/);
  });

  it('a view that does not fit, and names the registry does not hold', () => {
    assert.match(problemsOf(panel('records', { source: 'PGD_ItemSummary', view: 'document' }))[0], /view is one of grid for a view/);
    assert.match(problemsOf(panel('records', { source: 'PGD_Items', view: 'list' }))[0], /view is one of grid, document for a table/, 'the list view is retired');
    assert.match(problemsOf(panel('records', { source: 'PGD_Items', detail_columns: ['name'] }))[0], /detail_columns/, 'list-only, retired with it');
    assert.match(problemsOf(panel('records', { source: 'PGD_Nope' }))[0], /no table or view "PGD_Nope"/);
    assert.match(problemsOf(panel('records', { source: 'PGD_Items', title_column: 'colour' }))[0], /no column "colour"/);
    assert.match(problemsOf(panel('summary', { widget: 'report', workflow: 'gone' }))[0], /no workflow "gone"/);
  });

  it('a column\'s label and format (§4.2, §6.3): accepted as defined, refused otherwise', () => {
    const records = columns => problemsOf(panel('records', { source: 'PGD_Items', columns }));
    assert.deepEqual(records([
      'name',
      { name: 'price', label: { en: 'Price', es: 'Precio' }, format: 'currency', currency_column: 'price_currency' },
      { name: 'qty', format: 'currency', currency: 'EUR' },
      { name: 'share', format: 'percent' },
      { name: 'bought', format: 'date', label: 'Bought' },
    ]), []);
    for (const [columns, expected] of [
      [{ name: 'price', format: 'money' }, /column "price": format is one of currency, percent, date/],
      [{ name: 'price', format: 'currency' }, /column "price": a currency names its currency_column or its currency, one of the two/],
      [{ name: 'price', format: 'currency', currency: 'EUR', currency_column: 'price_currency' }, /one of the two/],
      [{ name: 'price', format: 'currency', currency_column: 'colour' }, /no column "colour"/],
      [{ name: 'price', format: 'currency', currency: 'euro' }, /column "price": currency is an ISO 4217 code/],
      [{ name: 'share', currency: 'EUR' }, /column "share": currency only with format currency/],
      [{ name: 'price', width: 3 }, /column "price": unknown key width/],
      [{ name: 'price', label: 7 }, /column "price": label is a string or a language map/],
      [{ label: 'x' }, /a column is a name, or \{ name, label\?, format\? \}/],
      [{ name: 'colour' }, /no column "colour"/],
    ]) {
      const problems = records([columns]);
      assert.equal(problems.length, 1, `${JSON.stringify(columns)} → ${problems.join(' | ')}`);
      assert.match(problems[0], expected);
    }
    assert.match(records('name')[0], /columns is an array/);
  });

  it('a source and an entity together, or a workflow and a domain together', () => {
    assert.match(problemsOf(panel('records', { source: 'PGD_Items', entity: 'Item' }))[0], /not both/);
    assert.match(problemsOf(panel('workflow', { workflow: 'do_thing', domain: 'things' }))[0], /not both/);
  });

  it('a minds_eye panel names a domain the registry holds, or a topic, one of the two', () => {
    assert.match(problemsOf(panel('minds_eye', { domain: 'things', topic: 'Things' }))[0], /name a domain or a topic, not both/);
    assert.match(problemsOf(panel('minds_eye', {}))[0], /name a domain or a topic, not both/);
    assert.match(problemsOf(panel('minds_eye', { domain: 'stuff' }))[0], /no domain "stuff"/);
    assert.match(problemsOf(panel('minds_eye', { topic: ' ' }))[0], /topic is text/);
  });

  it('page-level problems, and every problem rather than the first', () => {
    const bad = pageProblems({ page_key: 'Bad Key', title: '', position: -1, panels: [
      panel('minds_eye', {}, { id: 'x', width: 'half' }), panel('minds_eye', { topic: 't' }, { id: 'x' }),
    ] }, registry);
    assert.ok(bad.length >= 5, bad.join('\n'));
    assert.ok(bad.some(m => /id is used twice/.test(m)));
    assert.ok(bad.some(m => /width is one of/.test(m)));
  });
});

describe('the system seed stays generic', () => {
  it('holds only an empty Home', () => {
    const seed = JSON.parse(readFileSync('src/serv/templates/pgc/seeds/seed_PGC_Page.json', 'utf8'));
    assert.deepEqual(seed, [{ page_key: 'home', title: 'Home', position: 0, panels: [] }]);
  });
});

describe('latestPages and resolveLanguageMap', () => {
  it('keeps each page\'s latest version, ordered by position', () => {
    const rows = [
      { page_key: 'money', version: 1, title: 'Money', position: 10, panels: [] },
      { page_key: 'home',  version: 2, title: { es: 'Inicio', en: 'Home' }, position: 0, panels: [{ id: 'a' }] },
      { page_key: 'home',  version: 1, title: 'Home', position: 0, panels: [] },
    ];
    assert.deepEqual(latestPages(rows), [
      { pageKey: 'home',  version: 2, title: 'Home',  position: 0,  panels: [{ id: 'a' }] },
      { pageKey: 'money', version: 1, title: 'Money', position: 10, panels: [] },
    ]);
  });

  it('a title falls back to English, then to the first language held', () => {
    assert.equal(resolveLanguageMap({ es: 'Inicio', en: 'Home' }, 'es'), 'Inicio');
    assert.equal(resolveLanguageMap({ es: 'Inicio', en: 'Home' }, 'fr'), 'Home');
    assert.equal(resolveLanguageMap({ es: 'Inicio' }), 'Inicio');
  });
});

describe('GET /proc/pages — the household\'s, and never part of them', () => {
  const realFetch = globalThis.fetch;
  afterEach(() => { globalThis.fetch = realFetch; delete process.env.HOUSEHOLD_PRINCIPALS; });
  const req = headers => ({ method: 'GET', proxy: 'pages', route: 'pages', headers, query: {}, correlationId: 'c' });
  const stub = body => { process.env.SERV_API_URL = 'https://serv.test'; globalThis.fetch = async () => new Response(JSON.stringify({ success: true, ...body }), { status: 200 }); };

  it('401 without a principal, 403 outside the household', async () => {
    process.env.HOUSEHOLD_PRINCIPALS = 'sub-a';
    stub({ rows: [] });
    assert.equal((await handle(req({}))).statusCode, 401);
    assert.equal((await handle(req({ 'x-principal-user': 'sub-z' }))).statusCode, 403);
  });

  it('a read SERV cut short is refused rather than served without a page', async () => {
    process.env.HOUSEHOLD_PRINCIPALS = 'sub-a';
    stub({ rows: [], truncated: true, total_matching: 9000, limit: 1000 });
    const r = await handle(req({ 'x-principal-user': 'sub-a' }));
    assert.equal(r.statusCode, 500);
    assert.equal(JSON.parse(r.body).error, 'pages_truncated');
  });
});

// Sprint 21 item 2 (docs/arch-web-app.md §3.2, §4.2.1): the page editor's save and delete, each
// through the route, against a SERV that holds the household's real pages (household/pages.json,
// at their live versions) and the live registry (tests/fixtures/page-registry.json).
describe('PUT and DELETE /proc/pages/{pageKey} — the page editor\'s writes', () => {
  const realFetch = globalThis.fetch;
  const registryRead = JSON.parse(readFileSync('tests/fixtures/page-registry.json', 'utf8'));
  const household = JSON.parse(readFileSync('household/pages.json', 'utf8'));
  const LIVE_VERSIONS = { home: 5, money: 9, inventory: 4, flashcards: 1, 'laurie-s': 2 };
  let rows, writes;

  beforeEach(() => {
    process.env.HOUSEHOLD_PRINCIPALS = 'sub-a';
    process.env.SERV_API_URL = 'https://serv.test';
    rows = household.map(p => ({ ...p, version: LIVE_VERSIONS[p.page_key] }));
    writes = [];
    globalThis.fetch = async (url, init) => {
      const op = new URL(url).pathname.split('/').pop();
      const body = JSON.parse(init.body);
      const reply = (status, data) => new Response(JSON.stringify({ success: status < 300, ...data }), { status });
      const matches = r => (body.filters ?? []).every(f => r[f.column] === f.value);
      if (op === 'getRows') {
        if (body.tableName !== 'PGC_Page') return reply(200, { rows: registryRead[body.tableName] });
        const found = rows.filter(matches);
        if (body.orderBy === 'version DESC') found.sort((a, b) => b.version - a.version);
        return reply(200, { rows: found });
      }
      writes.push({ op, ...body });
      if (op === 'insertRow') {
        if (rows.some(r => r.page_key === body.row.page_key && r.version === body.row.version)) return reply(409, { error: 'Duplicate key' });
        rows.push(body.row);
        return reply(200, { rows: [body.row] });
      }
      if (op === 'updateRows') { rows.filter(matches).forEach(r => Object.assign(r, body.updates)); return reply(200, {}); }
      if (op === 'deleteRows') { const n = rows.length; rows = rows.filter(r => !matches(r)); return reply(200, { count: n - rows.length }); }
      throw new Error(`unexpected SERV call ${op}`);
    };
  });
  afterEach(() => { globalThis.fetch = realFetch; delete process.env.HOUSEHOLD_PRINCIPALS; });

  const call = (method, pageKey, { body, query = {}, principal = 'sub-a' } = {}) => handle({
    method, proxy: `pages/${pageKey}`, route: pageKey, headers: principal ? { 'x-principal-user': principal } : {}, query, body, correlationId: 'c',
  });
  const result = r => ({ status: r.statusCode, ...JSON.parse(r.body) });
  const money = () => household.find(p => p.page_key === 'money');
  const latestOf = key => rows.filter(r => r.page_key === key).sort((a, b) => b.version - a.version)[0];

  it('401 without a principal, 403 outside the household, 404 for another method or depth', async () => {
    assert.equal((await call('PUT', 'money', { body: {}, principal: null })).statusCode, 401);
    assert.equal((await call('PUT', 'money', { body: {}, principal: 'sub-z' })).statusCode, 403);
    assert.equal((await handle({ method: 'POST', proxy: 'pages/money', headers: { 'x-principal-user': 'sub-a' }, correlationId: 'c' })).statusCode, 404);
    assert.equal((await handle({ method: 'PUT', proxy: 'pages', headers: { 'x-principal-user': 'sub-a' }, correlationId: 'c' })).statusCode, 404);
    assert.equal(writes.length, 0);
  });

  it('saves an edit of the real Money page as its next version, created_by user, in its place', async () => {
    const panels = [...money().panels].reverse().map(p => p.id === 'expenses' ? { ...p, width: '2/3', title: 'Spending' } : p);
    const r = result(await call('PUT', 'money', { body: { baseVersion: 9, title: 'Money', panels } }));
    assert.deepEqual(r, { status: 200, success: true, pageKey: 'money', version: 10 });
    assert.deepEqual(writes.map(w => w.op), ['insertRow']);
    assert.deepEqual(writes[0].row, { page_key: 'money', title: 'Money', position: 10, panels, version: 10, created_by: 'user' });
    assert.equal(rows.filter(r => r.page_key === 'money').length, 2, 'the earlier version is kept');
  });

  it('creates a new page last in the menu, then the Pages list holds it', async () => {
    const panels = [{ id: 'items', kind: 'records', width: 'full', title: 'Items', config: { entity: 'Inventory' } },
      { id: 'ask', kind: 'minds_eye', width: '1/2', config: { topic: 'Garden' } }];
    const r = result(await call('PUT', 'garden', { body: { title: 'Garden', panels } }));
    assert.deepEqual(r, { status: 200, success: true, pageKey: 'garden', version: 1 });
    const last = Math.max(...household.map(p => p.position));
    assert.equal(writes[0].row.position, last + 10, 'after the last page in the menu');
    const list = result(await handle({ method: 'GET', proxy: 'pages', route: 'pages', headers: { 'x-principal-user': 'sub-a' }, query: {}, correlationId: 'c' }));
    assert.deepEqual(list.pages.map(p => p.pageKey), [...[...household].sort((a, b) => a.position - b.position).map(p => p.page_key), 'garden']);
  });

  it('refuses a page that fails its contract whole — every problem placed on its panel — and writes nothing', async () => {
    const panels = money().panels.map(p => p.id === 'expenses' ? { ...p, config: { ...p.config, columns: [...p.config.columns, 'colour'] } }
      : p.id === 'budget-summary' ? { ...p, config: { ...p.config, view: 'document' } } : p);
    const r = result(await call('PUT', 'money', { body: { baseVersion: 9, title: '', panels } }));
    assert.equal(r.status, 422);
    assert.equal(r.error, 'invalid_page');
    assert.deepEqual(r.problems, [
      { message: 'title: text, or a language map such as { "en": "…" }' },
      { panel: 'expenses', message: 'no column "colour"' },
      { panel: 'budget-summary', message: 'view is one of grid for a view' },
    ]);
    assert.equal(writes.length, 0);
  });

  it('refuses a save onto a page that moved, and a create onto a key that is taken — nothing written', async () => {
    const moved = result(await call('PUT', 'money', { body: { baseVersion: 8, title: 'Money', panels: money().panels } }));
    assert.deepEqual([moved.status, moved.error, moved.latestVersion], [409, 'page_moved', 9]);
    const taken = result(await call('PUT', 'money', { body: { title: 'Money', panels: [] } }));
    assert.deepEqual([taken.status, taken.error], [409, 'page_exists']);
    assert.equal(writes.length, 0);
  });

  it('refuses the key new, and a body that is not a page', async () => {
    const reserved = result(await call('PUT', 'new', { body: { title: 'New', panels: [] } }));
    assert.equal(reserved.status, 422);
    assert.match(reserved.problems[0].message, /page_key: "new" is the address of a page not yet written/);
    assert.equal(result(await call('PUT', 'money', { body: { baseVersion: 'nine', title: 'Money', panels: [] } })).error, 'invalid_body');
    assert.equal(result(await call('PUT', 'money', { body: { baseVersion: 9, title: 'Money', panels: [], after: 'nowhere' } })).error, 'invalid_body');
    assert.equal(result(await call('PUT', 'home', { body: { baseVersion: 5, title: 'Home', panels: [], after: 'money' } })).error, 'invalid_body');
    assert.equal(writes.length, 0);
  });

  it('moves a page in the menu by after, writing no version of the pages it passes', async () => {
    const r = result(await call('PUT', 'flashcards', { body: { baseVersion: 1, title: 'Flashcards', panels: household.find(p => p.page_key === 'flashcards').panels, after: 'home' } }));
    assert.equal(r.status, 200);
    assert.deepEqual(writes.map(w => w.op), ['insertRow']);
    assert.equal(writes[0].row.position, 5, 'between Home (0) and Money (10)');
  });

  it('deletes every version of a page, only from its latest; never Home', async () => {
    rows.push({ ...money(), version: 8 });
    const stale = result(await call('DELETE', 'money', { query: { baseVersion: '8' } }));
    assert.deepEqual([stale.status, stale.error, stale.latestVersion], [409, 'page_moved', 9]);
    assert.equal(writes.length, 0);

    const done = result(await call('DELETE', 'money', { query: { baseVersion: '9' } }));
    assert.deepEqual(done, { status: 200, success: true, pageKey: 'money', versions: 2 });
    assert.equal(latestOf('money'), undefined);

    assert.deepEqual(Object.values(result(await call('DELETE', 'home', { query: { baseVersion: '5' } }))).slice(0, 3), [403, false, 'not_deletable']);
    assert.equal(result(await call('DELETE', 'money', { query: { baseVersion: '9' } })).error, 'page_not_found');
    assert.equal(result(await call('DELETE', 'inventory', { query: {} })).error, 'invalid_body');
    assert.deepEqual(writes.map(w => w.op), ['deleteRows']);
  });
});

describe('placePage — a page\'s place in the Pages menu', () => {
  const pages = [{ pageKey: 'home', position: 0 }, { pageKey: 'a', position: 10 }, { pageKey: 'b', position: 11 }, { pageKey: 'c', position: 30 }];
  it('keeps an existing page\'s place, puts a new one last, and Home first always', () => {
    assert.deepEqual(placePage(pages, 'b'), { position: 11, respace: [] });
    assert.deepEqual(placePage(pages, 'd'), { position: 40, respace: [] });
    assert.deepEqual(placePage(pages, 'home'), { position: 0, respace: [] });
    assert.ok(placePage(pages, 'home', 'a').error);
  });
  it('lays the pages out afresh when no whole number lies between, returning only those that moved', () => {
    assert.deepEqual(placePage(pages, 'c', 'a'), { position: 15, respace: [{ pageKey: 'b', position: 20 }] });
    assert.deepEqual(placePage(pages, 'd', 'home'), { position: 5, respace: [] });
  });
});

// Sprint 21 item 4 (decision AH): the database is where pages live, household/pages.json their record.
describe('the file follows the database — what upsert-page.mjs refuses', () => {
  const household = JSON.parse(readFileSync('household/pages.json', 'utf8'));
  const live = household.map(p => ({ page_key: p.page_key, version: p.version }));

  it('the household file carries the version each page was pulled at', () => {
    assert.ok(household.every(p => Number.isInteger(p.version)), 'pulled by dev_scripts/pull-page.mjs');
    assert.deepEqual(staleFilePages(household, live), []);
  });

  it('refuses a page edited on the web since the pull, one never pulled, and one deleted since', () => {
    const money = household.find(p => p.page_key === 'money');
    const newer = live.map(r => (r.page_key === 'money' ? { ...r, version: money.version + 1 } : r));
    assert.deepEqual(staleFilePages(household, newer),
      [`money: the file was pulled at v${money.version}, live is v${money.version + 1} — pull the pages first, or the newer version is lost`]);
    const { version: _, ...unpulled } = money;
    assert.match(staleFilePages([unpulled], live)[0], /money: the file holds no version, live is v\d+ — pull the pages first/);
    assert.match(staleFilePages([money], live.filter(r => r.page_key !== 'money'))[0], /money: the file was pulled at v\d+, and the page has been deleted since/);
  });

  it('a page the database does not hold, never pulled, is new and may be created', () => {
    assert.deepEqual(staleFilePages([{ page_key: 'garden', title: 'Garden', position: 40, panels: [] }], live), []);
  });

  it('latestRows keeps each page\'s latest row as stored; sameValue ignores key order', () => {
    const rows = [{ page_key: 'b', version: 1, position: 10 }, { page_key: 'a', version: 2, position: 10, title: { en: 'A' } }, { page_key: 'a', version: 1, position: 10 }];
    assert.deepEqual(latestRows(rows).map(r => [r.page_key, r.version]), [['a', 2], ['b', 1]]);
    assert.equal(latestRows(rows)[0].title.en, 'A', 'the title as stored, not resolved');
    assert.ok(sameValue({ a: 1, b: { c: [1, { d: 2, e: 3 }] } }, { b: { c: [1, { e: 3, d: 2 }] }, a: 1 }));
    assert.ok(!sameValue({ a: 1 }, { a: 2 }));
  });
});
