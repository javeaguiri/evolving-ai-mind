// Copyright (c) 2026 Javea Guiri. All rights reserved.
// Licensed under the GNU Affero General Public License v3.0 (AGPL-3.0).
// See LICENSE file in the project root for full license terms.
// tests/unit/runs.test.mjs
//
// Sprint 16 scope 2 (docs/arch-web-app.md §2.4, §3.1): a workflow's display, the run label the
// engine resolves from it, GET /proc/runs and starting a named workflow for the web.

import { describe, it, afterEach } from 'node:test';
import assert                      from 'node:assert/strict';
import { readFileSync }            from 'node:fs';
import { SQSClient }               from '@aws-sdk/client-sqs';

import { displayProblem, resolveRunLabel }                     from '../../src/proc/workflow-display.mjs';
import { labelUpdate, LOAD_RUN_COLUMNS }                       from '../../src/proc/run-workflow.mjs';
import { parseRunsQuery, toRunsPage, handle, RUNS_MAX_LIMIT }  from '../../src/proc/runs.mjs';
import { resolveProposedSteps, displayLine, descriptionProblem, workflowFixColumns, buildGateText, preGateRefusal } from '../../src/proc/minds-eye.mjs';

const realFetch = globalThis.fetch;
const realSend  = SQSClient.prototype.send;

/** Stub SERV: answer each call from `answer(path, body)` and record it. */
function stubServ(answer) {
  const calls = [];
  process.env.SERV_API_URL = 'https://serv.test';
  globalThis.fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    calls.push({ path: url.replace('https://serv.test', ''), body });
    return new Response(JSON.stringify({ success: true, ...answer(calls.at(-1).path, body) }), { status: 200 });
  };
  return calls;
}

describe('displayProblem — the display contract', () => {
  it('accepts absent, null, and the three Phase 0 keys', () => {
    for (const d of [undefined, null, {}, { label: 'Edit' }, { label: { en: 'Edit', es: 'Editar' } }, { menu: false }, { run_label: '{{period}} · {{count}} edits' }]) {
      assert.equal(displayProblem(d), null, JSON.stringify(d));
    }
  });

  it('refuses an unknown key, naming the ones it accepts', () => {
    assert.match(displayProblem({ icon: 'wallet' }), /accepts label, menu, run_label — not icon/);
  });

  it('refuses malformed values', () => {
    for (const d of [[], 'x', { label: '' }, { label: { english: 'x' } }, { label: { en: '' } }, { menu: 'no' }, { run_label: 3 }]) {
      assert.ok(displayProblem(d), JSON.stringify(d));
    }
  });
});

describe('resolveRunLabel — filled once, never formatted', () => {
  it('returns the label once every token resolves, the values as stored', () => {
    assert.equal(resolveRunLabel('{{period}} · {{count}} edits', { period: 'Nov', count: 4 }), 'Nov · 4 edits');
  });

  it('is null while any token is unresolved, or with no template', () => {
    assert.equal(resolveRunLabel('{{period}} · {{count}} edits', { period: 'Nov' }), null);
    assert.equal(resolveRunLabel(undefined, { a: 1 }), null);
    assert.equal(resolveRunLabel('  ', {}), null);
  });
});

describe('labelUpdate — written with the step, once', () => {
  const run = over => ({ label: null, workflow_display: { run_label: '{{period}}' }, stack: [{ local_state: { period: 'Nov' } }, { local_state: {} }], ...over });

  it('reads the root frame, and marks the run labelled', () => {
    const r = run();
    assert.deepEqual(labelUpdate(r), { label: 'Nov' });
    assert.equal(r.label, 'Nov');
    assert.deepEqual(labelUpdate(r), {});
  });

  it('writes nothing while unresolved, without a run_label, or once labelled', () => {
    assert.deepEqual(labelUpdate(run({ stack: [{ local_state: {} }] })), {});
    assert.deepEqual(labelUpdate(run({ workflow_display: null })), {});
    assert.deepEqual(labelUpdate(run({ label: 'Oct' })), {});
  });

  it('the run is loaded with its label', () => {
    assert.ok(LOAD_RUN_COLUMNS.includes('label'));
  });
});

describe('parseRunsQuery', () => {
  it('defaults, and reads every filter', () => {
    assert.deepEqual(parseRunsQuery({}), { workflow: null, domain: null, status: null, limit: 20, before: null });
    assert.deepEqual(parseRunsQuery({ workflow: 'w', domain: 'd', status: 'completed', limit: '5', before: '90' }),
      { workflow: 'w', domain: 'd', status: 'completed', limit: 5, before: 90 });
  });

  it('refuses out-of-range values', () => {
    for (const q of [{ limit: '0' }, { limit: String(RUNS_MAX_LIMIT + 1) }, { before: 'x' }, { status: 'done' }]) {
      assert.ok(parseRunsQuery(q).error, JSON.stringify(q));
    }
  });
});

describe('toRunsPage — the first limit runs the principal may see', () => {
  const wfs = new Map([[1, { name: 'w', display: { label: 'Do it' } }]]);
  const row = (id, callback) => ({ id, workflow_id: 1, label: id === 9 ? 'Nov' : null, status: 'completed', started_at: null, created_at: `t${id}`, callback });
  const member = { user: 'sub-a', roles: ['household'] };

  it('drops runs the principal may not see; more when another listed run remains, the cursor at the page\'s last', () => {
    const rows = [row(9, { provider: 'web', channel: 'sub-b' }), row(8, { provider: 'slack', channel: 'C1' }), row(7, null)];
    const page = toRunsPage(rows, wfs, member, 1);
    assert.deepEqual(page.runs.map(r => r.runId), [8]);
    assert.equal(page.cursor, 8);
    assert.equal(page.more, true);
    assert.deepEqual(page.runs[0], { runId: 8, workflowName: 'w', workflowLabel: 'Do it', labelFallback: false, label: null, status: 'completed', startedAt: 't8' });
    const all = toRunsPage(rows, wfs, member, 2);
    assert.deepEqual([all.runs.map(r => r.runId), all.cursor, all.more], [[8, 7], 7, false]);
  });

  it('names a workflow with no stored label — a system workflow — by its humanised name', () => {
    const page = toRunsPage([row(8, { provider: 'slack' })], new Map([[1, { name: 'ping_core', display: null }]]), member, 5);
    assert.deepEqual([page.runs[0].workflowLabel, page.runs[0].labelFallback], ['Ping core', true]);
    const gone = toRunsPage([row(8, { provider: 'slack' })], new Map(), member, 5);
    assert.deepEqual([gone.runs[0].workflowName, gone.runs[0].workflowLabel], [null, null]);
  });

  it('Novia\'s test runs are never listed, nor make more; the cursor passes them', () => {
    const page = toRunsPage([row(9, { provider: 'slack', channel: 'C1' }), row(8, { provider: 'novia', sessionId: 1 })], wfs, member, 1);
    assert.deepEqual(page.runs.map(r => r.runId), [9]);
    assert.equal(page.cursor, 8);
    assert.equal(page.more, false);
  });

  it('an empty page has no cursor', () => {
    assert.deepEqual(toRunsPage([], wfs, member, 20), { runs: [], cursor: null, more: false });
  });
});

describe('GET /proc/runs — reads on past runs it does not list (Sprint 21 item 8)', () => {
  afterEach(() => { globalThis.fetch = realFetch; });
  // Inventory's runs as read live: Novia's five test runs of 2026-12-01 (1111-1115) among the newest ten.
  const inventory = JSON.parse(readFileSync(new URL('../fixtures/runs-inventory.json', import.meta.url))).rows;
  const sub = inventory.find(r => r.callback?.provider === 'web').callback.channel;

  /** SERV answering from the live rows: workflow ids, then runs below `id lt`, newest first, `limit` of them. */
  function stubInventory() {
    return stubServ((path, body) => {
      if (body.tableName === 'PGC_Workflow') return { rows: [{ id: 358, name: 'process_receipt', display: null }, { id: 359, name: 'review_inventory', display: null }] };
      const below = body.filters.find(f => f.column === 'id')?.value ?? Infinity;
      return { rows: inventory.filter(r => r.id < below).slice(0, body.limit) };
    });
  }
  const list = query => handle({ method: 'GET', proxy: 'runs', route: 'runs', headers: { 'x-principal-user': sub }, query: { domain: 'inventory', ...query }, correlationId: 'c' });

  it('a page of 10 holds ten runs, none of Novia\'s, and more', async () => {
    process.env.HOUSEHOLD_PRINCIPALS = sub;
    const calls = stubInventory();
    const body = JSON.parse((await list({ limit: '10' })).body);
    const expected = inventory.filter(r => r.callback?.provider !== 'novia').slice(0, 10).map(r => r.id);
    assert.deepEqual(body.runs.map(r => r.runId), expected);
    assert.equal(body.more, true);
    assert.equal(body.cursor, expected.at(-1));
    assert.ok(calls.filter(c => c.body.tableName === 'PGC_WorkflowRun').length >= 2, 'read on past the test runs');
  });

  it('5 holds five, and the next page starts at the cursor with no run twice', async () => {
    process.env.HOUSEHOLD_PRINCIPALS = sub;
    stubInventory();
    const first = JSON.parse((await list({ limit: '5' })).body);
    const next  = JSON.parse((await list({ limit: '5', before: String(first.cursor) })).body);
    const shown = [...first.runs, ...next.runs].map(r => r.runId);
    assert.deepEqual(shown, inventory.filter(r => r.callback?.provider !== 'novia').slice(0, 10).map(r => r.id));
  });

  it('the last page says no more', async () => {
    process.env.HOUSEHOLD_PRINCIPALS = sub;
    stubInventory();
    const body = JSON.parse((await list({ limit: '100' })).body);
    assert.equal(body.runs.length, inventory.filter(r => r.callback?.provider !== 'novia').length);
    assert.equal(body.more, false);
  });
});

describe('/proc/runs — the principal, and starting a run', () => {
  afterEach(() => { globalThis.fetch = realFetch; SQSClient.prototype.send = realSend; delete process.env.HOUSEHOLD_PRINCIPALS; });
  const req = (method, headers, extra = {}) => ({ method, proxy: 'runs', route: 'runs', headers, query: {}, correlationId: 'c', ...extra });
  const out = r => [r.statusCode, JSON.parse(r.body)];

  it('401 without a principal, for both methods', async () => {
    const calls = stubServ(() => ({ rows: [] }));
    assert.equal((await handle(req('GET', {}))).statusCode, 401);
    assert.equal((await handle(req('POST', {}, { body: { workflow: 'w' } }))).statusCode, 401);
    assert.equal(calls.length, 0);
  });

  it('403 when a principal outside the household starts a run', async () => {
    process.env.HOUSEHOLD_PRINCIPALS = 'sub-a';
    const calls = stubServ(() => ({ rows: [] }));
    const [status, body] = out(await handle(req('POST', { 'x-principal-user': 'sub-z' }, { body: { workflow: 'w' } })));
    assert.deepEqual([status, body.error], [403, 'household_required']);
    assert.equal(calls.length, 0);
  });

  it('400 missing_fields when no workflow is named, before any read', async () => {
    process.env.HOUSEHOLD_PRINCIPALS = 'sub-a';
    const calls = stubServ(() => ({ rows: [] }));
    for (const body of [{}, { workflow: '' }, { workflow: 7 }]) {
      const [status, resp] = out(await handle(req('POST', { 'x-principal-user': 'sub-a' }, { body })));
      assert.deepEqual([status, resp.error, resp.message], [400, 'missing_fields', 'workflow is required']);
    }
    assert.equal(calls.length, 0);
  });

  it('404 for a system workflow (domain null) and for an unknown name', async () => {
    process.env.HOUSEHOLD_PRINCIPALS = 'sub-a';
    for (const rows of [[{ id: 1, domain: null }], []]) {
      stubServ(() => ({ rows }));
      const [status, body] = out(await handle(req('POST', { 'x-principal-user': 'sub-a' }, { body: { workflow: 'w' } })));
      assert.deepEqual([status, body.error], [404, 'workflow_not_found']);
    }
  });

  it('starts a domain workflow for the web: its callback names the principal, no threadId', async () => {
    process.env.HOUSEHOLD_PRINCIPALS = 'sub-a';
    process.env.SQS_WORKFLOW_URL = 'workflow-queue';
    const sent = [];
    SQSClient.prototype.send = async function (command) { sent.push(command.input); };
    const calls = stubServ(path => path.endsWith('insertRow') ? { row: { id: 77 } } : { rows: [{ id: 5, domain: 'd' }] });
    const [status, body] = out(await handle(req('POST', { 'x-principal-user': 'sub-a' }, { body: { workflow: 'w' } })));
    assert.deepEqual([status, body.runId], [202, 77]);
    const inserted = calls.find(c => c.path.endsWith('insertRow')).body.row;
    assert.deepEqual(inserted.callback, { provider: 'web', channel: 'sub-a' });
    assert.equal(inserted.triggered_by, 'web');
    assert.deepEqual(inserted.input, { domain: 'd' });
    assert.equal(JSON.parse(sent[0].MessageBody).workflowRunId, 77);
  });

  it('GET /runs/{runId}: the list\'s entry for one run, checked against the principal', async () => {
    process.env.HOUSEHOLD_PRINCIPALS = 'sub-a,sub-b';
    const one = id => req('GET', { 'x-principal-user': 'sub-a' }, { proxy: `runs/${id}` });
    const runRow = callback => ({ id: 12, workflow_id: 5, label: 'Nov', status: 'awaiting_human_gate', started_at: 's', created_at: 'c', callback });

    let calls = stubServ(path => ({ rows: calls.length === 1 ? [runRow({ provider: 'slack', channel: 'C1' })] : [{ id: 5, name: 'w', display: { label: 'Do it' } }] }));
    assert.deepEqual(out(await handle(one(12))), [200, { success: true, runId: 12, workflowName: 'w', workflowLabel: 'Do it', labelFallback: false, label: 'Nov', status: 'awaiting_human_gate', startedAt: 's' }]);
    assert.deepEqual(calls[0].body.filters, [{ column: 'id', op: 'eq', value: 12 }]);
    assert.ok(!calls[0].body.columns.includes('stack'));

    calls = stubServ(() => ({ rows: [runRow({ provider: 'web', channel: 'sub-b' })] }));
    assert.deepEqual(out(await handle(one(12))).map(x => x.error ?? x), [403, 'run_forbidden']);
    assert.equal(calls.length, 1, 'refused before its workflow is read');

    calls = stubServ(() => ({ rows: [runRow({ provider: 'novia', sessionId: 1355, reply: { provider: 'slack' } })] }));
    assert.deepEqual(out(await handle(one(12))).map(x => x.error ?? x), [403, 'run_forbidden'], 'a Novia test run');
    assert.equal(calls.length, 1);

    stubServ(() => ({ rows: [] }));
    assert.deepEqual(out(await handle(one(13))).map(x => x.error ?? x), [404, 'run_not_found']);
  });

  it('runs/{runId} is a GET of a run id, or 404 before the principal is read', async () => {
    const calls = stubServ(() => ({ rows: [] }));
    for (const [method, proxy] of [['GET', 'runs/0'], ['GET', 'runs/x'], ['POST', 'runs/12'], ['GET', 'runs/12/steps']]) {
      assert.equal((await handle(req(method, {}, { proxy }))).statusCode, 404, `${method} ${proxy}`);
    }
    assert.equal((await handle(req('GET', {}, { proxy: 'runs/12' }))).statusCode, 401);
    assert.equal(calls.length, 0);
  });

  it('lists with explicit columns — never the stack — newest first', async () => {
    process.env.HOUSEHOLD_PRINCIPALS = 'sub-a';
    const calls = stubServ(() => ({ rows: [] }));
    const r = await handle(req('GET', { 'x-principal-user': 'sub-a' }, { query: { status: 'completed', before: '50' } }));
    assert.equal(r.statusCode, 200);
    const list = calls[0].body;
    assert.equal(list.tableName, 'PGC_WorkflowRun');
    assert.ok(!list.columns.includes('stack'));
    assert.equal(list.orderBy, 'id DESC');
    assert.deepEqual(list.filters, [{ column: 'status', op: 'eq', value: 'completed' }, { column: 'id', op: 'lt', value: 50 }]);
  });
});

describe('Novia writes a workflow\'s display', () => {
  afterEach(() => { globalThis.fetch = realFetch; });

  it('a display can be proposed on its own, against the version she read', async () => {
    stubServ(() => ({ rows: [{ id: 3, version: 4, steps: [{ step: '1', type: 'end' }], display: null }] }));
    const resolved = await resolveProposedSteps({ workflowName: 'w', display: { run_label: '{{period}}' }, baseVersion: 4 });
    assert.equal(resolved.error, undefined);
    assert.deepEqual(resolved.merged, [{ step: '1', type: 'end' }]);
    const stale = await resolveProposedSteps({ workflowName: 'w', display: { run_label: '{{period}}' }, baseVersion: 3 });
    assert.match(stale.error, /has changed since you read it/);
  });

  it('the gate shows a display in one line', () => {
    assert.equal(displayLine(null), '_(none)_');
    assert.equal(displayLine({ label: 'Do it', menu: false, run_label: '{{period}}' }), 'label `Do it` · kept out of menus · runs named `{{period}}`');
  });
});

// review_inventory's description after Novia removed its paging (v16, session 1466), and the
// sentence she proposed for it — her change tool could not send one.
describe('Novia keeps a workflow\'s description true', () => {
  afterEach(() => { globalThis.fetch = realFetch; });
  const LIVE = "Interactive inventory review: browse items with pagination (100/page), edit a single item's fields and aliases, merge 2+ items into one, delete items, and generate a 7-day shopping list based on consumption rates.";
  const HERS = "browse items by type, edit one item's fields and aliases, merge 2+ items, delete items, and generate a 7-day shopping list.";
  const row  = { id: 359, name: 'review_inventory', version: 16, steps: [{ step: '1', type: 'end' }], display: null, description: LIVE };

  it('a description can be proposed on its own, against the version she read', async () => {
    stubServ(() => ({ rows: [row] }));
    const resolved = await resolveProposedSteps({ workflowName: 'review_inventory', description: HERS, baseVersion: 16 });
    assert.equal(resolved.error, undefined);
    assert.deepEqual(resolved.merged, row.steps);
    assert.match((await resolveProposedSteps({ workflowName: 'review_inventory', description: HERS, baseVersion: 15 })).error, /has changed since you read it/);
    assert.match((await resolveProposedSteps({ workflowName: 'review_inventory', baseVersion: 16 })).error, /display or description on their own/);
  });

  it('the gate shows it changed, old to new — and says nothing of one sent unchanged', async () => {
    stubServ(() => ({ rows: [row] }));
    const text = await buildGateText('propose_workflow_fix', { workflowName: 'review_inventory', description: HERS, baseVersion: 16 }, 't');
    assert.ok(text.includes(`Description: _${LIVE}_ → _${HERS}_`), text);
    const same = await buildGateText('propose_workflow_fix', { workflowName: 'review_inventory', description: LIVE, baseVersion: 16 }, 't');
    assert.ok(!same.includes('Description:'), same);
  });

  it('an empty one is refused before the gate, and the write sets only what was sent', async () => {
    assert.equal(descriptionProblem(undefined), null);
    for (const d of ['', '   ', 5, null]) assert.equal(descriptionProblem(d), 'description must be non-empty text', JSON.stringify(d));
    assert.match((await preGateRefusal('propose_workflow_fix', { workflowName: 'review_inventory', description: ' ' }, 't')).error, /description must be non-empty text — nothing was written, and it was not sent for approval/);
    assert.deepEqual(workflowFixColumns(row, row.steps, { description: ` ${HERS} ` }), { steps: row.steps, version: 17, description: HERS });
    assert.deepEqual(workflowFixColumns(row, row.steps, {}), { steps: row.steps, version: 17 });
  });
});
