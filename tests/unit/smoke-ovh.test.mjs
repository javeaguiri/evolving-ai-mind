// Copyright (c) 2026 Javea Guiri. All rights reserved.
// Licensed under the GNU Affero General Public License v3.0 (AGPL-3.0).
// See LICENSE file in the project root for full license terms.

import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execute = promisify(execFile);

test('target-only smoke is read-only and skips paid or Slack-async side effects', async t => {
  const requests = [];
  const server = http.createServer(async (request, response) => {
    let body = '';
    for await (const chunk of request) body += chunk;
    requests.push({ url: request.url, key: request.headers['x-api-key'], body });
    response.setHeader('Content-Type', 'application/json');
    if (request.url === '/api/v1/serv/ping-db') {
      response.end(JSON.stringify({ success: true }));
      return;
    }
    if (request.url === '/api/v1/ui/slack/ping') {
      response.end(JSON.stringify({ success: true }));
      return;
    }
    if (request.headers['x-api-key'] !== 'smoke-key') {
      response.writeHead(403);
      response.end(JSON.stringify({ success: false, error: 'Forbidden' }));
      return;
    }
    if (request.url === '/api/v1/serv/table/getRows') {
      response.end(JSON.stringify({ success: true, rows: [] }));
      return;
    }
    if (request.url === '/api/v1/proc/ping-db') {
      response.end(JSON.stringify({ success: true }));
      return;
    }
    response.writeHead(500);
    response.end(JSON.stringify({ success: false, error: 'unexpected side effect' }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const { port } = server.address();
  const { stdout } = await execute(process.execPath, ['dev_scripts/smoke-ovh.mjs'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      OVH_SERV_API_URL: `http://127.0.0.1:${port}`,
      INTERNAL_API_KEY: 'smoke-key',
      SMOKE_TARGET_ONLY: '1',
      SMOKE_BOOTSTRAP: '0',
      SMOKE_VERIFY_TABLES: '0',
      SMOKE_FRESH_BOOTSTRAP: '0',
      SMOKE_LLM: '0',
      SMOKE_SLACK_PING_TYPE: '',
      OVH_DATABASE_URL: '',
    },
  });
  assert.match(stdout, /Smoke suite passed/);
  assert.match(stdout, /light: PROC → SERV database ping/);
  assert.match(stdout, /light: Slack HTTP ping-api/);
  assert.equal(requests.some(request => request.url.includes('bootstrap')), false);
  assert.equal(requests.some(request => request.url.includes('ping-llm')), false);
  assert.equal(requests.some(request => request.body.includes('text=core')), false);
});
