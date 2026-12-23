// Copyright (c) 2026 Javea Guiri. All rights reserved.
// Licensed under the GNU Affero General Public License v3.0 (AGPL-3.0).
// See LICENSE file in the project root for full license terms.

import test from 'node:test';
import assert from 'node:assert/strict';
import { createPostgresSchedulerAdapter, createSchedulerTimer } from '../../src/shared/postgres-scheduler-adapter.mjs';

const NOW = new Date('2026-01-01T01:00:00Z');

function scheduleRow(overrides = {}) {
  return {
    id: 1,
    name: 'nightly',
    workflow_name: 'home_check',
    input: { room: 'kitchen' },
    expression: 'rate(30 minutes)',
    timezone: 'UTC',
    enabled: true,
    description: 'Runs home_check',
    next_fire_at: new Date('2026-01-01T00:00:00Z'),
    last_fire_at: null,
    ...overrides,
  };
}

function dueHarness(row) {
  const queries = [];
  const client = {
    query: async (text, params) => {
      queries.push({ text, params });
      if (text.includes('FOR UPDATE SKIP LOCKED')) return { rows: row ? [row] : [] };
      return { rows: [] };
    },
    release: () => { queries.push({ text: 'RELEASE' }); },
  };
  return {
    queries,
    pool: { connect: async () => client, end: async () => {} },
  };
}

test('PostgreSQL upsert stores the original contract and calculated next fire', async () => {
  const calls = [];
  const pool = {
    query: async (text, params) => {
      calls.push({ text, params });
      return { rows: [scheduleRow({
        name: params[0], workflow_name: params[1], input: JSON.parse(params[2]),
        expression: params[3], timezone: params[4], enabled: params[5],
        description: params[6], next_fire_at: params[7], created: true,
      })] };
    },
  };
  const adapter = createPostgresSchedulerAdapter({ pool, now: () => NOW });
  const result = await adapter.upsertSchedule({
    scheduleName: 'nightly', workflowName: 'home_check', schedule: 'rate(30 minutes)',
    input: { room: 'kitchen' }, timezone: 'UTC', enabled: true,
  });
  assert.equal(result.created, true);
  assert.equal(result.scheduleName, 'nightly');
  assert.equal(result.nextFireAt, '2026-01-01T01:30:00.000Z');
  assert.match(calls[0].text, /ON CONFLICT \(name\) DO UPDATE/);
  assert.deepEqual(JSON.parse(calls[0].params[2]), { room: 'kitchen' });
});

test('disabled schedules have no next fire and invalid OVH cron never reaches the database', async () => {
  let queries = 0;
  const pool = { query: async (text, params) => {
    queries += 1;
    return { rows: [scheduleRow({ enabled: params[5], next_fire_at: params[7], created: false })] };
  } };
  const adapter = createPostgresSchedulerAdapter({ pool, now: () => NOW });
  const disabled = await adapter.upsertSchedule({
    scheduleName: 'nightly', workflowName: 'home_check', schedule: 'rate(30 minutes)', enabled: false,
  });
  assert.equal(disabled.updated, true);
  assert.equal(disabled.nextFireAt, null);
  const invalid = await adapter.upsertSchedule({
    scheduleName: 'nightly', workflowName: 'home_check', schedule: 'cron(0 7 * * ? 2027)',
  });
  assert.match(invalid.error, /year \* only/);
  assert.equal(queries, 1);
});

test('list and delete preserve the existing scheduler tool result shapes', async () => {
  const calls = [];
  const pool = { query: async (text, params) => {
    calls.push({ text, params });
    if (text.startsWith('DELETE')) return { rows: [] };
    return { rows: [scheduleRow()] };
  } };
  const adapter = createPostgresSchedulerAdapter({ pool, now: () => NOW });
  const list = await adapter.listSchedules('home_check');
  assert.equal(list.count, 1);
  assert.equal(list.schedules[0].scheduleName, 'nightly');
  assert.equal(list.schedules[0].input.room, 'kitchen');
  assert.deepEqual(calls[0].params, ['home_check']);
  const missing = await adapter.deleteSchedule('missing');
  assert.match(missing.error, /No schedule named/);
});

test('a missed recurring fire publishes once and schedules from the current time', async () => {
  const sent = [];
  const { pool, queries } = dueHarness(scheduleRow());
  const adapter = createPostgresSchedulerAdapter({ pool, send: async (queue, payload) => { sent.push({ queue, payload }); }, now: () => NOW });
  assert.equal(await adapter.fireDue(), true);
  assert.deepEqual(sent, [{ queue: 'workflow', payload: {
    type: 'SCHEDULED_RUN', workflowName: 'home_check', input: { room: 'kitchen' }, scheduleName: 'nightly',
  } }]);
  assert.equal('workflowRunId' in sent[0].payload, false);
  const update = queries.find(query => query.text.includes('UPDATE "PGC_Schedule"'));
  assert.equal(update.params[0].toISOString(), NOW.toISOString());
  assert.equal(update.params[1].toISOString(), '2026-01-01T01:30:00.000Z');
  assert.ok(queries.some(query => query.text === 'COMMIT'));
  assert.match(queries.find(query => query.text.includes('FOR UPDATE SKIP LOCKED')).text, /FOR UPDATE SKIP LOCKED/);
});

test('a due one-time fire leaves no next fire', async () => {
  const row = scheduleRow({ expression: 'at(2025-12-31T23:00:00)' });
  const { pool, queries } = dueHarness(row);
  const adapter = createPostgresSchedulerAdapter({ pool, send: async () => {}, now: () => NOW });
  await adapter.fireDue();
  const update = queries.find(query => query.text.includes('UPDATE "PGC_Schedule"'));
  assert.equal(update.params[1], null);
});

test('publish failure rolls back so a restarted adapter can fire the durable row again', async () => {
  const row = scheduleRow();
  const first = dueHarness(row);
  const failing = createPostgresSchedulerAdapter({ pool: first.pool, send: async () => { throw new Error('broker unavailable'); }, now: () => NOW });
  await assert.rejects(failing.fireDue(), /broker unavailable/);
  assert.ok(first.queries.some(query => query.text === 'ROLLBACK'));
  assert.equal(first.queries.some(query => query.text.includes('UPDATE "PGC_Schedule"')), false);

  const sent = [];
  const restarted = dueHarness(row);
  const adapter = createPostgresSchedulerAdapter({ pool: restarted.pool, send: async (queue, payload) => { sent.push(payload); }, now: () => NOW });
  assert.equal(await adapter.fireDue(), true);
  assert.equal(sent.length, 1);
  assert.ok(restarted.queries.some(query => query.text === 'COMMIT'));
});

test('no due row commits without publishing', async () => {
  const { pool, queries } = dueHarness(null);
  const adapter = createPostgresSchedulerAdapter({ pool, send: async () => { throw new Error('must not send'); }, now: () => NOW });
  assert.equal(await adapter.fireDue(), false);
  assert.ok(queries.some(query => query.text === 'COMMIT'));
});

test('scheduler timer does not overlap ticks and stops cleanly', async () => {
  let calls = 0;
  let release;
  let cleared = false;
  const fireDue = () => {
    calls += 1;
    return new Promise(resolve => { release = resolve; });
  };
  const timer = createSchedulerTimer(fireDue, {
    setInterval: () => 1,
    clearInterval: () => { cleared = true; },
  });
  const active = timer.tick();
  assert.equal(calls, 1);
  release(false);
  await active;
  await timer.stop();
  assert.equal(cleared, true);
});

test('scheduler timer drains all currently due rows serially', async () => {
  let remaining = 2;
  let calls = 0;
  const timer = createSchedulerTimer(async () => {
    calls += 1;
    remaining -= 1;
    return remaining >= 0;
  }, { setInterval: () => 1, clearInterval: () => {} });
  await timer.tick();
  assert.equal(calls, 3);
  await timer.stop();
});
