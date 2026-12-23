// Copyright (c) 2026 Javea Guiri. All rights reserved.
// Licensed under the GNU Affero General Public License v3.0 (AGPL-3.0).
// See LICENSE file in the project root for full license terms.

import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { createHttpServer } from '../../src/shared/http-adapter.mjs';
import { handler as slackHandler } from '../../src/ui/slackbot/handler.mjs';
import { ok } from '../../src/shared/lambda-utils.mjs';

async function serve(t, handler, options) {
  const server = createHttpServer(handler, options);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const { port } = server.address();
  return `http://127.0.0.1:${port}`;
}

test('HTTP adapter preserves the raw body, proxy, query and headers', async t => {
  let received;
  const base = await serve(t, async event => {
    received = event;
    return ok({ success: true }, event.headers['x-correlation-id']);
  }, { basePath: '/api/v1/ui/slack' });
  const raw = 'text=hello+world&channel_id=C1';
  const response = await fetch(`${base}/api/v1/ui/slack/ping?source=test`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-correlation-id': 'trace-1' },
    body: raw,
  });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('x-correlation-id'), 'trace-1');
  assert.equal(received.body, raw);
  assert.equal(received.pathParameters.proxy, 'ping');
  assert.deepEqual(received.queryStringParameters, { source: 'test' });
  assert.equal(received.httpMethod, 'POST');
});

test('HTTP adapter enforces the internal API key before dispatch', async t => {
  process.env.INTERNAL_API_KEY = 'test-internal-key';
  t.after(() => { delete process.env.INTERNAL_API_KEY; });
  let calls = 0;
  const base = await serve(t, async () => {
    calls += 1;
    return ok({ success: true });
  }, { basePath: '/api/v1/proc', apiKeyRequired: true });

  const missing = await fetch(`${base}/api/v1/proc/ping-db`, { method: 'POST' });
  assert.equal(missing.status, 403);
  const wrong = await fetch(`${base}/api/v1/proc/ping-db`, {
    method: 'POST', headers: { 'x-api-key': 'wrong' },
  });
  assert.equal(wrong.status, 403);
  assert.equal(calls, 0);
  const valid = await fetch(`${base}/api/v1/proc/ping-db`, {
    method: 'POST', headers: { 'x-api-key': 'test-internal-key' },
  });
  assert.equal(valid.status, 200);
  assert.equal(calls, 1);
});

test('HTTP adapter exempts only the configured SERV ping-db route', async t => {
  process.env.INTERNAL_API_KEY = 'test-internal-key';
  t.after(() => { delete process.env.INTERNAL_API_KEY; });
  const base = await serve(t, async event => ok({ route: event.pathParameters.proxy }), {
    basePath: '/api/v1/serv', apiKeyRequired: true, exemptRoutes: ['ping-db'],
  });
  const health = await fetch(`${base}/api/v1/serv/ping-db`);
  assert.equal(health.status, 200);
  const table = await fetch(`${base}/api/v1/serv/table/getRows`, { method: 'POST' });
  assert.equal(table.status, 403);
  const nested = await fetch(`${base}/api/v1/serv/table/ping-db`, { method: 'POST' });
  assert.equal(nested.status, 403);
});

test('HTTP adapter refuses requests when the internal API key is not configured', async t => {
  delete process.env.INTERNAL_API_KEY;
  const base = await serve(t, async () => ok({ success: true }), {
    basePath: '/api/v1/serv', apiKeyRequired: true,
  });
  const response = await fetch(`${base}/api/v1/serv/table/getRows`, { method: 'POST' });
  assert.equal(response.status, 500);
});

test('HTTP adapter bounds request bodies', async t => {
  const base = await serve(t, async () => ok({ success: true }), {
    basePath: '/api/v1/proc', bodyLimitBytes: 4,
  });
  const response = await fetch(`${base}/api/v1/proc/ping-db`, { method: 'POST', body: '12345' });
  assert.equal(response.status, 413);
});

test('Slack HTTP path verifies HMAC against the exact raw body', async t => {
  process.env.SLACK_SIGNING_SECRET = 'slack-signing-test';
  t.after(() => { delete process.env.SLACK_SIGNING_SECRET; });
  const base = await serve(t, slackHandler, { basePath: '/api/v1/ui/slack' });
  const raw = 'text=hello&user_id=U1&channel_id=C1';
  const timestamp = String(Math.floor(Date.now() / 1000));
  const signature = `v0=${createHmac('sha256', process.env.SLACK_SIGNING_SECRET)
    .update(`v0:${timestamp}:${raw}`, 'utf8').digest('hex')}`;
  const verified = await fetch(`${base}/api/v1/ui/slack/not-a-route`, {
    method: 'POST',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      'x-slack-request-timestamp': timestamp,
      'x-slack-signature': signature,
    },
    body: raw,
  });
  assert.equal(verified.status, 404);
  const rejected = await fetch(`${base}/api/v1/ui/slack/not-a-route`, {
    method: 'POST',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      'x-slack-request-timestamp': timestamp,
      'x-slack-signature': signature,
    },
    body: `${raw}&changed=true`,
  });
  assert.equal(rejected.status, 401);
});

test('Slack ping remains signature-exempt and parses form input', async t => {
  const base = await serve(t, slackHandler, { basePath: '/api/v1/ui/slack' });
  const response = await fetch(`${base}/api/v1/ui/slack/ping`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: 'text=api&user_id=U1&channel_id=C1',
  });
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.success, true);
  assert.equal(body.user, 'U1');
  assert.equal(body.channel, 'C1');
});
