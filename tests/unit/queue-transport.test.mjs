// Copyright (c) 2026 Javea Guiri. All rights reserved.
// Licensed under the GNU Affero General Public License v3.0 (AGPL-3.0).
// See LICENSE file in the project root for full license terms.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { createAwsQueueTransport } from '../../src/shared/aws-queue-transport.mjs';
import { configureQueueTransport, sendQueueMessage, deleteQueueMessages } from '../../src/shared/queue-transport.mjs';
import { deleteReceivedBatch, enqueueWorkflow } from '../../src/shared/sqs-callback.mjs';
import { handler as procHandler } from '../../src/proc/handler.mjs';

function sourceFiles(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const path = join(directory, entry.name);
    return entry.isDirectory() ? sourceFiles(path) : path.endsWith('.mjs') ? [path] : [];
  });
}

test('AWS transport preserves queue URLs, JSON envelopes and batch deletion', async t => {
  process.env.SQS_WORKFLOW_URL = 'workflow-url';
  process.env.SQS_SLACK_RESULTS_URL = 'callback-url';
  t.after(() => {
    delete process.env.SQS_WORKFLOW_URL;
    delete process.env.SQS_SLACK_RESULTS_URL;
  });
  const commands = [];
  const transport = createAwsQueueTransport({ send: async command => { commands.push(command); } });
  await transport.send('workflow', { type: 'PING_CORE', traceId: 'trace-1' });
  await transport.send('callback', { type: 'PING_SQS_RESULT', traceId: 'trace-1' });
  await transport.deleteReceived([{ receiptHandle: 'receipt-1' }, { receiptHandle: 'receipt-2' }]);

  assert.equal(commands[0].input.QueueUrl, 'workflow-url');
  assert.deepEqual(JSON.parse(commands[0].input.MessageBody), { type: 'PING_CORE', traceId: 'trace-1' });
  assert.equal(commands[1].input.QueueUrl, 'callback-url');
  assert.deepEqual(JSON.parse(commands[1].input.MessageBody), { type: 'PING_SQS_RESULT', traceId: 'trace-1' });
  assert.equal(commands[2].input.QueueUrl, 'workflow-url');
  assert.deepEqual(commands[2].input.Entries, [
    { Id: '0', ReceiptHandle: 'receipt-1' },
    { Id: '1', ReceiptHandle: 'receipt-2' },
  ]);
});

test('neutral transport delegates to the selected composition root', async t => {
  const calls = [];
  configureQueueTransport({
    send: async (queue, payload) => { calls.push(['send', queue, payload]); },
    deleteReceived: async records => { calls.push(['delete', records]); },
  });
  t.after(() => { configureQueueTransport(null); });
  const payload = { type: 'WORKFLOW_STEP', action: 'resume_gate', workflowRunId: 7 };
  await sendQueueMessage('workflow', payload);
  await deleteQueueMessages([{ messageId: 'message-1' }]);
  assert.deepEqual(calls, [
    ['send', 'workflow', payload],
    ['delete', [{ messageId: 'message-1' }]],
  ]);
});

test('workflow enqueue keeps its envelope and stamps only execute_top', async t => {
  const sent = [];
  configureQueueTransport({ send: async (queue, payload) => { sent.push({ queue, payload }); } });
  t.after(() => { configureQueueTransport(null); });
  await enqueueWorkflow({ type: 'WORKFLOW_STEP', action: 'execute_top', workflowRunId: 7, traceId: 'trace-1' });
  await enqueueWorkflow({ type: 'WORKFLOW_STEP', action: 'resume_gate', workflowRunId: 7, traceId: 'trace-2' });
  assert.equal(sent[0].queue, 'workflow');
  assert.equal(sent[0].payload.type, 'WORKFLOW_STEP');
  assert.equal(sent[0].payload.action, 'execute_top');
  assert.ok(sent[0].payload.stepExecutionId);
  assert.equal(sent[1].payload.stepExecutionId, undefined);
  assert.equal(sent[1].payload.action, 'resume_gate');
});

test('PROC deletes workflow messages on receipt before processing', async t => {
  const events = [];
  configureQueueTransport({
    deleteReceived: async records => { events.push(['delete', records.map(record => record.messageId)]); },
    send: async (queue, payload) => { events.push(['send', queue, payload.type]); },
  });
  t.after(() => { configureQueueTransport(null); });
  const result = await procHandler({ Records: [{
    messageId: 'message-1',
    receiptHandle: 'receipt-1',
    body: JSON.stringify({
      type: 'PING_SQS',
      traceId: 'trace-1',
      callback: { provider: 'slack', channel: 'C1', threadId: '1.2' },
    }),
  }] });
  assert.deepEqual(result, { batchItemFailures: [] });
  assert.deepEqual(events, [
    ['delete', ['message-1']],
    ['send', 'callback', 'PING_SQS_RESULT'],
  ]);
});

test('deleteReceivedBatch retains the shared delete-on-receipt contract', async t => {
  let deleted = false;
  configureQueueTransport({ deleteReceived: async () => { deleted = true; } });
  t.after(() => { configureQueueTransport(null); });
  await deleteReceivedBatch([{ messageId: 'message-1', receiptHandle: 'receipt-1' }]);
  assert.equal(deleted, true);
});

test('application modules do not import cloud queue SDKs directly', () => {
  const allowed = new Set([
    'src/shared/aws-queue-transport.mjs',
  ]);
  const offenders = sourceFiles('src')
    .filter(file => !allowed.has(file))
    .filter(file => readFileSync(file, 'utf8').includes("from '@aws-sdk/client-sqs'"));
  assert.deepEqual(offenders, []);
});
