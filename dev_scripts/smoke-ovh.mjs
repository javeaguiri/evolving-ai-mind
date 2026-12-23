#!/usr/bin/env node
// Copyright (c) 2026 Javea Guiri. All rights reserved.
// Licensed under the GNU Affero General Public License v3.0 (AGPL-3.0).
// See LICENSE file in the project root for full license terms.
// Target-only checks are read-only by default. Bootstrap, paid LLM calls and
// real Slack messages require their explicit opt-in flags below.

const ovhUrl = process.env.OVH_SERV_API_URL?.replace(/\/$/, '');
const awsUrl = process.env.SERV_API_URL;
const key = process.env.INTERNAL_API_KEY;
const targetOnly = process.env.SMOKE_TARGET_ONLY === '1';
if (!ovhUrl || !key || (!targetOnly && !awsUrl)) {
  console.error('Set OVH_SERV_API_URL and INTERNAL_API_KEY (and SERV_API_URL unless SMOKE_TARGET_ONLY=1).');
  process.exit(1);
}

async function request(base, path, options = {}) {
  const { method = 'GET', body, form, apiKey = true, expected = 200, headers = {} } = options;
  const response = await fetch(`${base}${path}`, {
    method,
    headers: {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(form !== undefined ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}),
      ...(apiKey ? { 'x-api-key': key } : {}),
      ...headers,
    },
    body: body !== undefined ? JSON.stringify(body) : form,
    signal: AbortSignal.timeout(15_000),
  });
  const text = await response.text();
  if (response.status !== expected) {
    throw new Error(`${path} → HTTP ${response.status}, expected ${expected}: ${text.slice(0, 300)}`);
  }
  return text ? JSON.parse(text) : null;
}

const serv = (base, path, options) => request(base, `/api/v1/serv${path}`, options);
const proc = (base, path, options) => request(base, `/api/v1/proc${path}`, options);
const slack = (base, path, options) => request(base, `/api/v1/ui/slack${path}`, options);
const getRows = (base, body) => serv(base, '/table/getRows', { method: 'POST', body });

let failures = 0;
async function check(name, fn) {
  try {
    await fn();
    console.log(`ok    ${name}`);
  } catch (error) {
    console.error(`FAIL  ${name}: ${error.message}`);
    failures++;
  }
}

if (process.env.SMOKE_BOOTSTRAP === '1') {
  await check('bootstrap: explicit install-time write', async () => {
    const report = await serv(ovhUrl, '/bootstrap', { method: 'POST', body: {} });
    const { PGC_TEMPLATES } = await import('../src/serv/init-brain.mjs');
    if (!report.success || report.tables.length !== PGC_TEMPLATES.length) {
      throw new Error(`bootstrap returned ${report.tables?.length} tables, expected ${PGC_TEMPLATES.length}`);
    }
    console.log(`      cached=${report.cached} fresh=${report.freshEnvironment} tables=${report.tables.length}`);
  });
}

await check('alive: OVH SERV getRows', () => getRows(ovhUrl, { tableName: 'PGC_Workflow', limit: 1 }));
await check('security: SERV ping-db keeps its public health exemption', async () => {
  const result = await serv(ovhUrl, '/ping-db', { apiKey: false });
  if (!result.success) throw new Error('ping-db did not return success');
});
await check('security: SERV refuses a missing internal API key', () =>
  serv(ovhUrl, '/table/getRows', { method: 'POST', body: { tableName: 'PGC_Workflow' }, apiKey: false, expected: 403 }));
await check('security: PROC refuses a missing internal API key', () =>
  proc(ovhUrl, '/ping-db', { method: 'POST', body: {}, apiKey: false, expected: 403 }));
await check('light: PROC → SERV database ping', async () => {
  const result = await proc(ovhUrl, '/ping-db', { method: 'POST', body: { source: 'smoke' } });
  if (!result.success) throw new Error('database ping did not return success');
});
await check('light: Slack HTTP ping-api', async () => {
  const result = await slack(ovhUrl, '/ping', {
    method: 'POST', form: 'text=api&user_id=smoke&channel_id=smoke', apiKey: false,
  });
  if (!result.success) throw new Error('Slack ping-api did not return success');
});

if (process.env.SMOKE_BOOTSTRAP === '1' || process.env.SMOKE_VERIFY_TABLES === '1') {
  await check('bootstrap: every PGC template is readable', async () => {
    const { PGC_TEMPLATES } = await import('../src/serv/init-brain.mjs');
    for (const template of PGC_TEMPLATES) {
      await getRows(ovhUrl, { tableName: template.table_name, limit: 1 });
    }
    console.log(`      verified ${PGC_TEMPLATES.length} PGC templates`);
  });
}

if (process.env.SMOKE_FRESH_BOOTSTRAP === '1') {
  await check('bootstrap: generic system seeds only', async () => {
    const workflows = await getRows(ovhUrl, { tableName: 'PGC_Workflow', columns: ['id', 'name', 'domain'] });
    const rows = workflows.rows || workflows;
    if (!rows.some(row => row.name === 'ping_core')) throw new Error('ping_core seed is missing');
    if (rows.some(row => row.domain !== null)) throw new Error('fresh bootstrap contains domain workflows');
    const schema = await getRows(ovhUrl, { tableName: 'PGC_Schema', columns: ['id', 'table_name'] });
    if ((schema.rows || schema).length !== 21) throw new Error('PGC_Schema does not contain all 21 tables');
    console.log(`      system workflows=${rows.length}; domain workflows=0; PGC tables=21`);
  });
}

if (process.env.SMOKE_LLM === '1') {
  await check('paid opt-in: PROC → LLM ping', async () => {
    const result = await proc(ovhUrl, '/ping-llm', { method: 'POST', body: { source: 'smoke' } });
    if (!result.success) throw new Error('LLM ping did not return success');
  });
}

if (process.env.SMOKE_SLACK_PING_TYPE) {
  const type = process.env.SMOKE_SLACK_PING_TYPE;
  await check(`Slack opt-in: ping-${type} submitted`, async () => {
    if (!['sqs', 'e2e', 'core'].includes(type)) throw new Error('SMOKE_SLACK_PING_TYPE must be sqs, e2e or core');
    const channel = process.env.SMOKE_SLACK_CHANNEL;
    if (!channel) throw new Error('SMOKE_SLACK_CHANNEL is required for a real Slack message');
    const traceId = crypto.randomUUID();
    await slack(ovhUrl, '/ping', {
      method: 'POST',
      form: new URLSearchParams({ text: type, user_id: process.env.SMOKE_SLACK_USER || 'smoke', channel_id: channel }).toString(),
      apiKey: false,
      headers: { 'x-correlation-id': traceId },
    });
    console.log(`      traceId=${traceId} channel=${channel}; verify the Slack thread and queue evidence`);
  });
}

if (!targetOnly) {
  await check('alive: AWS SERV getRows', () => getRows(awsUrl, { tableName: 'PGC_Workflow', limit: 1 }));
  const countTables = ['PGC_Workflow', 'PGC_Prompt', 'PGC_SystemContext', 'PGC_DomainHelp', 'PGC_IntentMap', 'PGC_StepType'];
  for (const table of countTables) {
    await check(`parity: ${table}`, async () => {
      const [aws, ovh] = await Promise.all([
        getRows(awsUrl, { tableName: table, columns: ['id'] }),
        getRows(ovhUrl, { tableName: table, columns: ['id'] }),
      ]);
      const count = payload => Array.isArray(payload) ? payload.length : payload?.rows?.length ?? -1;
      if (count(aws) !== count(ovh)) throw new Error(`AWS ${count(aws)} vs OVH ${count(ovh)} rows`);
    });
  }
}

if (process.env.OVH_DATABASE_URL) {
  await check('env1-schema guard', async () => {
    const { Client } = await import('pg');
    const client = new Client({ connectionString: process.env.OVH_DATABASE_URL });
    await client.connect();
    const { rows } = await client.query(
      "SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'env1' AND c.relkind = 'r'");
    await client.end();
    if (rows.length > 0) throw new Error(`env1 has ${rows.length} table(s) before bootstrap`);
  });
}

if (failures) {
  console.error(`${failures} smoke check(s) failed.`);
  process.exit(1);
}
console.log('Smoke suite passed.');
