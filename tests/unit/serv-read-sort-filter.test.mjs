// Copyright (c) 2026 Javea Guiri. All rights reserved.
// Licensed under the GNU Affero General Public License v3.0 (AGPL-3.0).
// See LICENSE file in the project root for full license terms.
// tests/unit/serv-read-sort-filter.test.mjs
//
// Sprint 20 item 10 (docs/arch-web-app.md §6.2.1, openapi 3.16.0): a grid sorted and filtered on the
// server. SERV's read gains two standard SQL forms: `ilike` among the filter operators, and
// NULLS FIRST / NULLS LAST on an orderBy term. The real getRows route runs against a stubbed
// pg.Client; PROC's rows read runs against a stubbed SERV, so both hops are tested through their routes.

import { describe, it, beforeEach, afterEach } from 'node:test';
import assert                                  from 'node:assert/strict';
import pg                                      from 'pg';

import { handle as table }                     from '../../src/serv/table.mjs';
import { handle as sources }                   from '../../src/proc/sources.mjs';
import { normalizeOrderBy, buildOrderClause }  from '../../src/serv/query-utils.mjs';

const REGISTERED = [
  { name: 'id', type: 'serial' }, { name: 'date', type: 'date' }, { name: 'title', type: 'varchar' },
  { name: 'amount', type: 'numeric' }, { name: 'updated_at', type: 'timestamptz' },
];

describe('normalizeOrderBy and buildOrderClause — NULLS FIRST / NULLS LAST', () => {
  it('a string term may name where rows with no value go, any case, with or without a direction', () => {
    assert.deepEqual(normalizeOrderBy('date DESC NULLS LAST, id ASC'),
      [{ column: 'date', direction: 'desc', nulls: 'last' }, { column: 'id', direction: 'asc' }]);
    assert.deepEqual(normalizeOrderBy('date nulls first'), [{ column: 'date', direction: 'asc', nulls: 'first' }]);
  });

  it('an object term takes nulls: first | last; anything else leaves PostgreSQL\'s default', () => {
    assert.deepEqual(normalizeOrderBy({ column: 'date', direction: 'desc', nulls: 'LAST' }), [{ column: 'date', direction: 'desc', nulls: 'last' }]);
    assert.deepEqual(normalizeOrderBy({ column: 'date', nulls: 'sideways' }), [{ column: 'date', direction: 'asc' }]);
    assert.deepEqual(normalizeOrderBy('date DESC NULLS'), [{ column: 'date', direction: 'desc' }]);
  });

  it('renders NULLS only where a term names it', () => {
    assert.equal(buildOrderClause(normalizeOrderBy('date DESC NULLS LAST, id ASC')), 'ORDER BY "date" DESC NULLS LAST, "id" ASC');
    assert.equal(buildOrderClause(normalizeOrderBy([{ column: 'title', nulls: 'first' }]), 'r.'), 'ORDER BY r."title" ASC NULLS FIRST');
  });
});

describe('SERV getRows — the route', () => {
  const proto = pg.Client.prototype;
  const real  = { connect: proto.connect, query: proto.query, end: proto.end };
  let queries;
  beforeEach(() => {
    queries = [];
    proto.connect = async () => {};
    proto.end     = async () => {};
    proto.query   = async function (sql, values) {
      queries.push({ sql, values });
      if (/PGC_TableMap/.test(sql)) return { rows: [{ id: 1, target: 'pgd', columns: REGISTERED }] };
      return { rows: [{ id: 7, title: 'Amazon' }] };
    };
  });
  afterEach(() => Object.assign(proto, real));

  const read = body => table({ subRoute: 'getRows', body: { tableName: 'PGD_Expenses', ...body }, correlationId: 'c' });
  const select = () => queries.find(q => /^SELECT/i.test(q.sql.trim()) && !/PGC_TableMap/.test(q.sql));

  it('ilike is a parameterised ILIKE: the case ignored, the value never spliced', async () => {
    const r = await read({ filters: [{ column: 'title', op: 'ilike', value: '%amazon%' }], orderBy: 'id ASC' });
    assert.equal(r.statusCode, 200);
    assert.match(select().sql, /"title" ILIKE \$1/);
    assert.deepEqual(select().values.slice(0, 1), ['%amazon%']);
  });

  it('a sort naming NULLS LAST reaches the database as written', async () => {
    const r = await read({ orderBy: 'date DESC NULLS LAST, id ASC' });
    assert.equal(r.statusCode, 200);
    assert.match(select().sql, /ORDER BY "date" DESC NULLS LAST, "id" ASC/);
  });

  it('an unknown operator, or a sort on an unregistered column, is refused', async () => {
    const op = await read({ filters: [{ column: 'title', op: 'similar_to', value: 'x' }] });
    assert.equal(op.statusCode, 400);
    assert.match(JSON.parse(op.body).error, /filter op "similar_to" is not allowed/);
    const order = await read({ orderBy: 'colour DESC NULLS LAST' });
    assert.equal(order.statusCode, 400);
    assert.match(JSON.parse(order.body).error, /orderBy column "colour" not found/);
  });
});

describe('PROC GET /sources/{source}/rows — passes both through', () => {
  const realFetch = globalThis.fetch;
  afterEach(() => { globalThis.fetch = realFetch; delete process.env.HOUSEHOLD_PRINCIPALS; });

  it('the grid\'s sort and filter reach SERV, the order ended on id', async () => {
    process.env.HOUSEHOLD_PRINCIPALS = 'sub-a';
    process.env.SERV_API_URL = 'https://serv.test';
    const calls = [];
    globalThis.fetch = async (url, init) => {
      const body = JSON.parse(init.body);
      calls.push(body);
      const answer = calls.length === 1 ? { rows: [{ table_name: 'PGD_Expenses', type: 'table', columns: REGISTERED }] } : { rows: [] };
      return new Response(JSON.stringify({ success: true, ...answer }), { status: 200 });
    };
    const filter = [{ column: 'title', op: 'ilike', value: '%amazon%' }, { column: 'amount', op: 'gte', value: 20 }];
    const r = await sources({ method: 'GET', proxy: 'sources/PGD_Expenses/rows', route: 'rows', headers: { 'x-principal-user': 'sub-a' },
      query: { order_by: 'amount DESC NULLS LAST', filter: JSON.stringify(filter) }, correlationId: 'c' });
    assert.equal(r.statusCode, 200);
    assert.equal(calls[1].orderBy, 'amount DESC NULLS LAST, id ASC');
    assert.deepEqual(calls[1].filters, filter);
  });
});
