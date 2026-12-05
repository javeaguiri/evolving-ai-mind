// Copyright (c) 2026 Javea Guiri. All rights reserved.
// Licensed under the GNU Affero General Public License v3.0 (AGPL-3.0).
// See LICENSE file in the project root for full license terms.
// tests/unit/minds-eye-pages-entities.test.mjs
//
// Sprint 22 (docs/arch-minds-eye.md §4.1–§4.2): Novia's page and entity tools, through her real
// gate and write functions, against a SERV holding the household's real pages
// (household/pages.json at their pulled versions), the live page registry
// (tests/fixtures/page-registry.json) and the live entities and PGD tables as captured while
// Inventory and Spendingcategorie failed every read (tests/fixtures/entity-registry.json).

import { describe, it, beforeEach, afterEach } from 'node:test';
import assert           from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  directWriteRefusal, preGateRefusal, buildGateText, executeWriteTool, executeReadTool,
  gateButtonConfig, selectToolDefinitions,
} from '../../src/proc/minds-eye.mjs';
import { pageChangeLines }           from '../../src/proc/pages.mjs';
import { KIND_KEYS, WIDGET_KEYS, PANEL_WIDTHS, COLUMN_FORMATS } from '../../src/proc/page-config.mjs';
import { entityJoinProblems }        from '../../src/shared/schema-utils.mjs';
import { latestPageChange }          from '../../src/ui/web/app/minds-eye/conversation.mjs';

const pageRegistry   = JSON.parse(readFileSync('tests/fixtures/page-registry.json', 'utf8'));
const entityRegistry = JSON.parse(readFileSync('tests/fixtures/entity-registry.json', 'utf8'));
const household      = JSON.parse(readFileSync('household/pages.json', 'utf8'));
const seed           = JSON.parse(readFileSync('src/serv/templates/pgc/seeds/seed_PGC_SystemContext.json', 'utf8'));
const clone = v => JSON.parse(JSON.stringify(v));
const entity = name => entityRegistry.PGC_EntitySchema.find(e => e.entity_name === name);

describe('decision AS — pages and entities by their own tools only', () => {
  it('the data tools refuse PGC_Page and PGC_EntitySchema, naming the tool to use', () => {
    for (const action of ['update_data', 'insert_data', 'upsert_data', 'delete_data']) {
      assert.match(directWriteRefusal(action, { tableName: 'PGC_Page' }).error, /written only by propose_page_change/);
      assert.match(directWriteRefusal(action, { tableName: 'PGC_EntitySchema' }).error, /written only by propose_entity_fix/);
      assert.equal(directWriteRefusal(action, { tableName: 'PGD_Inventory' }), null);
    }
    assert.equal(directWriteRefusal('query_table', { tableName: 'PGC_Page' }), null);
  });

  it('delete_data is refused before its gate; update_data at once, without reaching SERV', async () => {
    const realFetch = globalThis.fetch;
    globalThis.fetch = async () => { throw new Error('SERV reached'); };
    try {
      assert.match((await preGateRefusal('delete_data', { tableName: 'PGC_Page', filters: [] })).error, /propose_page_change/);
      assert.match((await executeWriteTool('update_data', { tableName: 'PGC_EntitySchema', filters: [], updates: {} })).error, /propose_entity_fix/);
    } finally { globalThis.fetch = realFetch; }
  });

  it('both gated tools are applied with one Apply and no test', () => {
    assert.deepEqual(gateButtonConfig('propose_page_change'), { confirmLabel: 'Apply', confirmStyle: null });
    assert.deepEqual(gateButtonConfig('propose_entity_fix'), { confirmLabel: 'Apply', confirmStyle: null });
  });
});

describe('Novia\'s page and entity tools, against the live pages and registry', () => {
  const realFetch = globalThis.fetch;
  let pages, entities, writes;

  beforeEach(() => {
    process.env.SERV_API_URL = 'https://serv.test';
    pages = clone(household);
    entities = clone(entityRegistry.PGC_EntitySchema);
    writes = [];
    globalThis.fetch = async (url, init) => {
      const op = new URL(url).pathname.split('/').pop();
      const body = JSON.parse(init.body);
      const reply = (status, data) => new Response(JSON.stringify({ success: status < 300, ...data }), { status });
      const matches = r => (body.filters ?? []).every(f => r[f.column] === f.value);
      const forEntities = (body.columns ?? []).some(c => c === 'joins' || c === 'foreign_keys');
      if (op === 'getRows') {
        if (body.tableName === 'PGC_Page') return reply(200, { rows: pages.filter(matches) });
        if (body.tableName === 'PGC_EntitySchema') return reply(200, { rows: forEntities ? entities : pageRegistry.PGC_EntitySchema });
        if (body.tableName === 'PGC_Schema') return reply(200, { rows: forEntities ? entityRegistry.PGC_Schema : pageRegistry.PGC_Schema });
        return reply(200, { rows: pageRegistry[body.tableName] });
      }
      writes.push({ op, ...body });
      if (op === 'insertRow') {
        if (pages.some(r => r.page_key === body.row.page_key && r.version === body.row.version)) return reply(409, { error: 'Duplicate key' });
        pages.push(body.row);
        return reply(200, { rows: [body.row] });
      }
      if (op === 'updateRows') {
        const table = body.tableName === 'PGC_Page' ? pages : entities;
        table.filter(r => (body.filters ?? []).every(f => String(r[f.column]) === String(f.value))).forEach(r => Object.assign(r, body.updates));
        return reply(200, {});
      }
      throw new Error(`unexpected SERV call ${op}`);
    };
  });
  afterEach(() => { globalThis.fetch = realFetch; });

  const inventory = () => household.find(p => p.page_key === 'inventory');

  it('read_pages gives each page\'s latest version, its title as stored', async () => {
    pages.push({ ...inventory(), version: 3, title: 'Old' });
    const all = await executeReadTool('read_pages', {});
    assert.deepEqual(all.pages.map(p => [p.pageKey, p.version]), household.map(p => [p.page_key, p.version]));
    const one = await executeReadTool('read_pages', { pageKey: 'inventory' });
    assert.deepEqual(one, { pageKey: 'inventory', version: 4, title: 'Inventory', position: 20, panels: inventory().panels });
    assert.match((await executeReadTool('read_pages', { pageKey: 'garden' })).error, /No page "garden"/);
  });

  it('a panel added and one retitled: passes before the gate, the gate says what changes, written as v5 by novia', async () => {
    const [flows, items, categories] = inventory().panels;
    const low = { id: 'low', kind: 'records', title: 'Low stock', width: '1/2',
      config: { source: 'PGD_Inventory', columns: ['name', 'quantity', 'target_quantity'], filter: [{ column: 'quantity', op: 'lt', value: 1 }] } };
    const params = { pageKey: 'inventory', baseVersion: 4, title: 'Inventory', panels: [flows, { ...items, title: 'All items' }, low, categories] };

    assert.equal(await preGateRefusal('propose_page_change', params), null);
    assert.equal(await buildGateText('propose_page_change', params), [
      '**Change page: Inventory** — v4 → v5',
      'Renames *Items* → *All items*',
      'Adds *Low stock* — records, `PGD_Inventory`, 1/2 width, after *All items*',
      '',
      'Checked against the page contract: **passed**',
    ].join('\n'));
    assert.equal(writes.length, 0, 'nothing written before approval');

    assert.deepEqual(await executeWriteTool('propose_page_change', params), { success: true, pageKey: 'inventory', version: 5 });
    assert.deepEqual(writes.map(w => w.op), ['insertRow']);
    assert.deepEqual(writes[0].row, { page_key: 'inventory', title: 'Inventory', position: 20, panels: params.panels, version: 5, created_by: 'novia' });
  });

  it('a page failing its contract is refused before the gate, every problem on its panel; nothing written', async () => {
    const panels = inventory().panels.map(p => p.id === 'items' ? { ...p, config: { ...p.config, columns: [...p.config.columns, 'colour'] } } : p);
    const refusal = await preGateRefusal('propose_page_change', { pageKey: 'inventory', baseVersion: 4, title: 'Inventory', panels: [...panels, { id: 'x', kind: 'chart', width: 'full', config: {} }] });
    assert.match(refusal.error, /^Not sent for approval — nothing was written: the page fails its contract/);
    assert.deepEqual(refusal.problems, [
      { panel: 'items', message: 'no column "colour"' },
      { panel: 'x', message: 'kind is one of workflow, records, summary, minds_eye — not chart' },
    ]);
    assert.equal(writes.length, 0);
  });

  it('a page that moved between the gate and the write is refused at the write; nothing written', async () => {
    const params = { pageKey: 'inventory', baseVersion: 4, title: 'Inventory', panels: inventory().panels.slice(0, 2) };
    assert.equal(await preGateRefusal('propose_page_change', params), null);
    pages.push({ ...inventory(), version: 5, created_by: 'user' });          // saved in the editor meanwhile
    const result = await executeWriteTool('propose_page_change', params);
    assert.match(result.error, /^Approved, but not written: the page moved since you read it/);
    assert.deepEqual([result.status, result.latestVersion], [409, 5]);
    assert.equal(writes.length, 0);
  });

  it('a new page is made without baseVersion; onto a key that is taken it is refused', async () => {
    const panels = [{ id: 'ask', kind: 'minds_eye', width: 'full', config: { topic: 'Garden' } }];
    assert.equal(await preGateRefusal('propose_page_change', { pageKey: 'garden', title: 'Garden', after: 'home', panels }), null);
    assert.equal((await buildGateText('propose_page_change', { pageKey: 'garden', title: 'Garden', after: 'home', panels })).split('\n')[0],
      '**New page: Garden** (`garden`), v1');
    assert.match((await preGateRefusal('propose_page_change', { pageKey: 'inventory', title: 'Inventory', panels })).error, /a page with this key exists/);
  });

  it('check_entity reads both live failures, and passes the rest', async () => {
    const result = await executeReadTool('check_entity', {});
    assert.equal(result.count, entities.length);
    assert.deepEqual(result.entities.filter(e => e.problems.length).map(e => [e.entityName, e.problems]), [
      ['Spendingcategorie', ['aggregation budgets: PGD_Budgets has no column type']],
      ['Inventory', [
        'join inventorycategory: PGD_InventoryCategory has no column inventory_id',
        'aggregation inventorycategory: PGD_InventoryCategory has no column inventory_id',
      ]],
    ].sort((a, b) => result.entities.findIndex(e => e.entityName === a[0]) - result.entities.findIndex(e => e.entityName === b[0])));
    assert.equal(result.failing, 2);
  });

  it('Inventory\'s category join dropped: passes before the gate, the gate shows now and after, the row is written', async () => {
    const inv = entity('Inventory');
    const params = { entityName: 'Inventory', joins: inv.joins.filter(j => j.alias === 'inventoryalias'), aggregations: inv.aggregations.filter(a => a.alias === 'inventoryalias') };
    assert.equal(await preGateRefusal('propose_entity_fix', params), null);
    const text = await buildGateText('propose_entity_fix', params);
    assert.match(text, /^\*\*Fix entity: `Inventory`\*\* \(root `PGD_Inventory`\)/);
    assert.match(text, /\*\*Now:\*\*\n- join `inventorycategory` → `PGD_InventoryCategory` on `inventorycategory.inventory_id = r.id`/);
    assert.match(text, /\*\*After:\*\*\n- join `inventoryalias` → `PGD_InventoryAlias` on `inventoryalias.inventory_id = r.id`\n- aggregation `inventoryalias` from `inventoryalias`: inventory_id, alias_name\n/);
    assert.match(text, /\*\*passed\*\* — `inventoryalias` a child$/);
    assert.equal(writes.length, 0);

    const result = await executeWriteTool('propose_entity_fix', params);
    assert.equal(result.success, true);
    assert.deepEqual(writes.map(w => [w.op, w.tableName, w.filters]), [['updateRows', 'PGC_EntitySchema', [{ column: 'id', op: 'eq', value: inv.id }]]]);
    assert.deepEqual(entities.find(e => e.entity_name === 'Inventory').joins, params.joins);
    assert.equal((await executeReadTool('check_entity', { entityName: 'Inventory' })).failing, 0);
  });

  it('an entity fix that would still fail is refused before the gate, every problem named; nothing written', async () => {
    const inv = entity('Inventory');
    const refusal = await preGateRefusal('propose_entity_fix', { entityName: 'Inventory', joins: inv.joins, aggregations: inv.aggregations });
    assert.match(refusal.error, /^Not sent for approval/);
    assert.equal(refusal.problems.length, 2);
    assert.match((await preGateRefusal('propose_entity_fix', { entityName: 'Nothing', joins: [], aggregations: [] })).error, /No entity "Nothing"/);
    assert.match((await preGateRefusal('propose_entity_fix', { entityName: 'Inventory' })).error, /entityName, joins and aggregations are required/);
    assert.equal(writes.length, 0);
  });
});

describe('entityJoinProblems — an entity\'s joins against the registry', () => {
  const tables = entityRegistry.PGC_Schema;

  it('passes the live entities that read', () => {
    for (const name of ['Recipe', 'Flashcard', 'Budget']) assert.deepEqual(entityJoinProblems(entity(name), tables).problems, [], name);
    assert.deepEqual(entityJoinProblems(entity('Recipe'), tables).joins.map(j => j.relation), ['child', 'child']);
  });

  it('a parent written the parent\'s way is read as one; a join matching no foreign key is named with the registry\'s', () => {
    const inv = entity('Inventory');
    const parent = { table: 'PGD_InventoryCategory', alias: 'cat', on: 'cat.id = r.category_id', type: 'LEFT' };
    assert.deepEqual(entityJoinProblems({ ...inv, joins: [parent], aggregations: [] }, tables),
      { problems: [], joins: [{ alias: 'cat', table: 'PGD_InventoryCategory', relation: 'parent' }] });
    const stray = { table: 'PGD_InventoryCategory', alias: 'cat', on: 'r.id = cat.id' };
    assert.deepEqual(entityJoinProblems({ ...inv, joins: [stray], aggregations: [] }, tables).problems,
      ['join cat: no registered foreign key joins PGD_InventoryCategory to PGD_Inventory on id = id — the registry\'s: cat.id = r.category_id (parent)']);
  });

  it('refuses an on that is not one equality with the root, an alias of r, an unregistered table, an aggregation naming no join', () => {
    const inv = entity('Inventory');
    const { problems } = entityJoinProblems({ ...inv, joins: [
      { table: 'PGD_InventoryAlias', alias: 'a', on: 'a.inventory_id = r.id AND true' },
      { table: 'PGD_InventoryAlias', alias: 'r', on: 'r.id = r.id' },
      { table: 'PGD_Nowhere', alias: 'n', on: 'n.x = r.id' },
    ], aggregations: [{ alias: 'z', columns: [], outputKey: 'z' }] }, tables);
    assert.deepEqual(problems, [
      'join a: on is one equality between a.<column> and r.<column>, not "a.inventory_id = r.id AND true"',
      'join r: the alias r is the root\'s',
      'join n: table PGD_Nowhere is not registered',
      'aggregation z: alias z names no join',
    ]);
  });
});

describe('pageChangeLines — the gate\'s text, by panel id', () => {
  const [flows, items, categories] = household.find(p => p.page_key === 'inventory').panels;
  const current = { version: 4, title: 'Inventory', panels: [flows, items, categories] };

  it('resized, moved, reconfigured and removed', () => {
    const lines = pageChangeLines(current, { pageKey: 'inventory', title: 'Stock', panels: [{ ...categories, width: '1/3' }, { ...items, config: { ...items.config, limit: 20 } }] });
    assert.deepEqual(lines, [
      '**Change page: Stock** — v4 → v5',
      'Renames the page *Inventory* → *Stock*',
      'Resizes *Inventory categories* 1/2 → 1/3',
      'Moves *Inventory categories* to place 1',
      "Changes *Items*'s limit",
      'Moves *Items* to place 2',
      'Removes *Inventory workflows*',
    ]);
  });

  it('says so when nothing on the page changes', () => {
    assert.deepEqual(pageChangeLines(current, { pageKey: 'inventory', title: 'Inventory', panels: current.panels }),
      ['**Change page: Inventory** — v4 → v5', '_No panel changes._']);
  });
});

describe('the web draws a page she changed again', () => {
  it('latestPageChange is the newest pageChanged message by id', () => {
    const messages = [
      { kind: 'person', id: 1 },
      { kind: 'inbox', id: 7, messageType: 'HUMAN_NOTIFICATION', payload: { message: 'Page `inventory` saved as v5.', pageChanged: { pageKey: 'inventory', version: 5 } } },
      { kind: 'inbox', id: 9, messageType: 'HUMAN_NOTIFICATION', payload: { message: 'Done.' } },
    ];
    assert.equal(latestPageChange(messages), 7);
    assert.equal(latestPageChange(messages.slice(0, 1)), 0);
  });
});

describe('her seed: the tools described and the page contract stated', () => {
  const row = key => seed.find(r => r.key === key);

  it('every new tool is described and dispatchable', () => {
    const { tools, undispatchable } = selectToolDefinitions(row('minds_eye_tool_schemas').content);
    const names = tools.map(t => t.name);
    for (const name of ['read_pages', 'check_entity', 'propose_page_change', 'propose_entity_fix']) assert.ok(names.includes(name), name);
    assert.deepEqual(undispatchable, []);
  });

  it('sop_page_config states every panel kind, config key, width and format the check accepts', () => {
    const text = row('sop_page_config').content;
    const named = [...Object.keys(KIND_KEYS), 'summary', ...Object.values(KIND_KEYS).flat(), ...Object.keys(WIDGET_KEYS),
      ...Object.values(WIDGET_KEYS).flat().filter(k => !['source', 'kind', 'category_column', 'value_columns', 'value_column', 'compare_column'].includes(k)),
      ...PANEL_WIDTHS, ...COLUMN_FORMATS, 'currency_column'];
    for (const word of named) assert.ok(text.includes(word), `sop_page_config names ${word}`);
  });

  it('both SOPs are listed in her system prompt, and fix authority names the two tools', () => {
    const prompt = row('minds_eye_system_prompt').content.text;
    assert.match(prompt, /sop_page_config, sop_panel_data/);
    assert.match(row('sop_fix_authority').content, /except PGC_Page and PGC_EntitySchema/);
    assert.match(row('sop_fix_authority').content, /propose_page_change/);
    assert.match(row('sop_fix_authority').content, /propose_entity_fix/);
  });
});
