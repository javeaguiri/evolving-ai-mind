// Copyright (c) 2026 Javea Guiri. All rights reserved.
// Licensed under the GNU Affero General Public License v3.0 (AGPL-3.0).
// See LICENSE file in the project root for full license terms.

import test from 'node:test';
import assert from 'node:assert/strict';
import { PROC_MESSAGE_HANDLERS, dispatchQueueMessage } from '../../src/proc/handler.mjs';
import { CALLBACK_MESSAGE_HANDLERS, dispatchCallbackMessage } from '../../src/ui/slackbot/callback.mjs';
import { configureQueueTransport } from '../../src/shared/queue-transport.mjs';
import { enqueueWorkflow } from '../../src/shared/sqs-callback.mjs';

const PROC_TYPES = [
  'PING_SQS', 'PING_E2E', 'PING_CORE', 'HELP', 'DESIGN_DOMAIN', 'WORKFLOW_STEP',
  'SCHEDULED_RUN', 'DELETE_WORKFLOW', 'DELETE_DOMAIN', 'CLASSIFY_INTENT',
  'CREATE_WORKFLOW', 'TROUBLESHOOT_WORKFLOW', 'DIAGNOSE_PROMPT_SCHEMA',
  'MONITOR_PROMPT_QUALITY', 'CHAT_MESSAGE', 'EXPLAIN_QUERY', 'SHUTDOWN', 'REPLAY',
  'REPLAY_RESUME', 'MEMORY_WRITE', 'MINDS_EYE', 'MINDS_EYE_RESUME',
];

const RAW_MESSAGE_TYPES = new Set(['PING_SQS', 'PING_E2E', 'WORKFLOW_STEP', 'SCHEDULED_RUN']);
const CALLBACK_TYPES = [
  'PING_SQS_RESULT', 'PING_E2E_RESULT', 'HUMAN_GATE', 'HUMAN_NOTIFICATION',
  'WORKFLOW_ERROR', 'EXPLAIN_STEP_SELECT', 'GATE_MOVED', 'GATE_ANSWERED', 'GATE_PAGE',
];

test('PROC dispatch covers exactly all 22 existing queue types', () => {
  assert.deepEqual(Object.keys(PROC_MESSAGE_HANDLERS).sort(), [...PROC_TYPES].sort());
  assert.equal(PROC_TYPES.length, 22);
});

test('every PROC type dispatches with its existing raw-message or normalized-request contract', async () => {
  for (const type of PROC_TYPES) {
    const message = {
      type,
      traceId: 'trace-1',
      callback: { provider: 'slack', channel: 'C1', threadId: '1.2' },
      workflowRunId: 7,
      payload: 'kept',
    };
    let received;
    const handlers = {
      [type]: {
        request: PROC_MESSAGE_HANDLERS[type].request,
        handler: async argument => { received = argument; return 'handled'; },
      },
    };
    assert.equal(await dispatchQueueMessage(message, handlers), 'handled', type);
    if (RAW_MESSAGE_TYPES.has(type)) {
      assert.equal(received, message, type);
      assert.equal(PROC_MESSAGE_HANDLERS[type].request, 'message', type);
    } else {
      assert.equal(PROC_MESSAGE_HANDLERS[type].request, 'req', type);
      assert.equal(received.route, type.toLowerCase().replace(/_/g, '-'), type);
      assert.equal(received.source, 'sqs', type);
      assert.equal(received.traceId, 'trace-1', type);
      assert.deepEqual(received.callback, message.callback, type);
      assert.deepEqual(received.body, { workflowRunId: 7, payload: 'kept' }, type);
    }
  }
});

test('every workflow action passes through the same WORKFLOW_STEP envelope', async () => {
  for (const action of ['execute_top', 'resume_gate', 'page_gate', 'resume_llm', 'cancel']) {
    const message = { type: 'WORKFLOW_STEP', action, workflowRunId: 7, traceId: 'trace-1' };
    let received;
    await dispatchQueueMessage(message, {
      WORKFLOW_STEP: { request: 'message', handler: async argument => { received = argument; } },
    });
    assert.equal(received, message);
    assert.equal(received.action, action);
  }
});

test('unknown PROC types retain the existing 404 dispatch behavior', async () => {
  const response = await dispatchQueueMessage({ type: 'NOT_A_TYPE', traceId: 'trace-1' }, {});
  assert.equal(response.statusCode, 404);
  assert.match(response.body, /PROC route/);
});

test('callback dispatch covers every existing Slack callback type', async () => {
  assert.deepEqual(Object.keys(CALLBACK_MESSAGE_HANDLERS).sort(), [...CALLBACK_TYPES].sort());
  for (const type of CALLBACK_TYPES) {
    const message = { type, traceId: 'trace-1' };
    let received;
    await dispatchCallbackMessage(message, {
      [type]: async argument => { received = argument; },
    });
    assert.equal(received, message, type);
  }
});

test('explicit restart messages receive new execution ids and never broker-redeliver workflows', async t => {
  const sent = [];
  configureQueueTransport({ send: async (queue, payload) => { sent.push({ queue, payload }); } });
  t.after(() => { configureQueueTransport(null); });
  const restart = { type: 'WORKFLOW_STEP', action: 'execute_top', workflowRunId: 7, traceId: 'trace-1' };
  await enqueueWorkflow(restart);
  await enqueueWorkflow(restart);
  assert.equal(sent.length, 2);
  assert.notEqual(sent[0].payload.stepExecutionId, sent[1].payload.stepExecutionId);
  assert.equal(sent[0].payload.workflowRunId, 7);
  assert.equal(sent[1].payload.workflowRunId, 7);
});
