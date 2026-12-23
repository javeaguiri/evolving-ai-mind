// Copyright (c) 2026 Javea Guiri. All rights reserved.
// Licensed under the GNU Affero General Public License v3.0 (AGPL-3.0).
// See LICENSE file in the project root for full license terms.
// src/shared/sqs-callback.mjs
// Builds callback and workflow envelopes and sends them through the neutral
// queue transport so the originating UI receives them on AWS or OVH.
// Cloud SDK imports live only in the selected composition-root adapter.
//
// Called by: PROC endpoint modules when req.source === 'sqs'
// Never called on the HTTP path — HTTP responses go directly to API Gateway.

import { randomUUID } from 'crypto';
import { insertRow }  from './serv-client.mjs';
import { sendQueueMessage, deleteQueueMessages } from './queue-transport.mjs';

// What reaches the inbox: the messages a person reads, for the providers a person reads them on.
const INBOX_PROVIDERS = new Set(['slack', 'web']);
const INBOX_TYPES     = new Set(['HUMAN_GATE', 'HUMAN_NOTIFICATION', 'WORKFLOW_ERROR', 'GATE_ANSWERED']);

/**
 * Enqueue a result to SYSSQSCallbackResults.
 * SlackCallbackListenerFunction consumes this queue and routes on callback.provider.
 *
 * @param {{ provider: string, channel: string, threadId: string }} callback
 *   Provider-agnostic UI routing — carried end-to-end from the originating Slack message.
 * @param {object} payload
 *   The result body — merged with callback for the outbound SQS message.
 *   Must include at minimum: { type, traceId }.
 * @returns {Promise<void>}
 */
export async function enqueueCallback(callback, payload) {
  // A test run Novia started reports to her session, never to a person: every message the run
  // would have sent becomes a wake, and minds-eye.mjs decides which ones end her wait
  // (docs/arch-minds-eye.md §4.4). callback.reply is her own thread, for her to answer in.
  if (callback?.provider === 'novia') {
    const { callback: _runCallback, ...runEvent } = payload;
    await sendQueueMessage('workflow', {
      type:       'MINDS_EYE_RESUME',
      resumeType: 'run_event',
      sessionId:  callback.sessionId,
      runEvent,
      callback:   callback.reply ?? null,
      traceId:    payload.traceId,
    });
    console.info('queue-callback: run event sent to Novia', { type: payload.type, sessionId: callback.sessionId, traceId: payload.traceId });
    return;
  }

  // Only a test run listens for completion; no person is sent one.
  if (payload.type === 'WORKFLOW_COMPLETED') return;

  // Every message to a person is written to the inbox first, for every provider
  // (docs/arch-web-app.md §2.1): for the web the row is the delivery, for Slack it is also
  // enqueued below. A failed write throws, so Slack never shows a message the inbox lacks.
  const provider = callback?.provider;
  if (INBOX_PROVIDERS.has(provider) && INBOX_TYPES.has(payload.type)) {
    const { callback: _callback, ...message } = payload;
    await insertRow('PGC_UiMessage', {
      provider,
      channel:         callback.channel ?? null,
      thread_id:       callback.threadId ?? null,
      workflow_run_id: payload.workflowRunId ?? null,
      session_id:      payload.sessionId ?? null,
      message_type:    payload.type,
      payload:         message,
    });
  }
  if (provider === 'web') return;

  await sendQueueMessage('callback', {
    ...payload,
    callback,
  });

  console.info('queue-callback: result enqueued', {
    type:     payload.type,
    traceId:  payload.traceId,
    provider: callback?.provider,
    channel:  callback?.channel,
  });
}

/**
 * Enqueue a WORKFLOW_STEP message to SYSSQSWorkflowQueue.
 * Used by the Step Processor to continue execution after each step,
 * and by resume_gate to advance after a human_gate response.
 *
 * @param {object} payload  Must include { type, action, workflowRunId, traceId }
 * @returns {Promise<void>}
 */
export async function enqueueWorkflow(payload) {
  // Stamp every execute_top message with a unique stepExecutionId so the
  // idempotency check can distinguish SQS redeliveries from legitimate loop
  // re-entries (same step key, different iteration).
  const enriched = (payload.action === 'execute_top' && !payload.stepExecutionId)
    ? { ...payload, stepExecutionId: randomUUID() }
    : payload;
  await sendQueueMessage('workflow', enriched);

  console.info('queue-callback: workflow message enqueued', {
    type:    payload.type,
    action:  payload.action,
    traceId: payload.traceId,
  });
}

/**
 * Immediately delete a batch of received SQS records from WorkflowQueue.
 * Called at the top of processSqsBatch before any processing so SQS is freed
 * regardless of how long the Lambda runs or whether it crashes mid-step.
 * DB state (PGC_WorkflowRun) is the source of truth for recovery.
 *
 * @param {object[]} records  Lambda SQS event Records (each has .messageId, .receiptHandle)
 * @returns {Promise<void>}
 */
export async function deleteReceivedBatch(records) {
  await deleteQueueMessages(records);
  console.info('queue-callback: batch pre-deleted from queue', { count: records.length });
}
