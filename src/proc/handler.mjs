// Copyright (c) 2026 Javea Guiri. All rights reserved.
// Licensed under the GNU Affero General Public License v3.0 (AGPL-3.0).
// See LICENSE file in the project root for full license terms.
// src/proc/handler.mjs
// Lambda entry point for the PROC (Process Orchestration) layer.
// Owns: /api/v1/proc/{proxy+}  (HTTP)
//       SQS WorkflowQueue      (async — added in Step 6)
//
// Dual-trigger dispatch:
//   event.Records   → processSqsBatch() → buildReqFromSqs() → dispatch()
//   event.httpMethod → parseEvent()                         → dispatch()
//
// BatchSize on the SQS trigger is a cost optimisation only — not intra-run
// parallelism. One SQS message per workflowRunId is always in flight.
// processSqsBatch handles concurrent runs across different workflowRunIds
// in a single Lambda invocation.
//
// PROC endpoint modules are transport-agnostic — no AWS SDK, no Slack SDK.
// req.source ('http' | 'sqs') determines response path only.

import { parseEvent, err, ok, buildReqFromSqs } from '../shared/lambda-utils.mjs';
import { enqueueCallback, deleteReceivedBatch } from '../shared/sqs-callback.mjs';
import { sendQueueMessage }                     from '../shared/queue-transport.mjs';
import { getRows, updateRows }                  from '../shared/serv-client.mjs';
import { handle as pingLlm }            from './ping-llm.mjs';
import { handle as pingCore }           from './ping-core.mjs';
import { handle as createDomain }       from './create-domain.mjs';
import { handle as designDomain }       from './design-domain.mjs';
import { handle as reviewOutput }       from './review-output.mjs';
import { handle as shutdown }           from './shutdown.mjs';
import { handle as runWorkflow, dispatchSqs } from './run-workflow.mjs';
import { handle as deleteDomain }       from './delete-domain.mjs';
import { handle as help }               from './help.mjs';
import { handle as classifyIntent }     from './classify-intent.mjs';
import { handle as simulateWorkflow }   from './simulate-workflow.mjs';
import { handle as createWorkflow }     from './create-workflow.mjs';
import { handle as troubleshootWorkflow } from './troubleshoot-workflow.mjs';
import { handle as diagnosePromptSchema } from './diagnose-prompt-schema.mjs';
import { handle as monitorPromptQuality } from './monitor-prompt-quality.mjs';
import { handle as chat }               from './chat.mjs';
import { handle as explain }            from './explain.mjs';
import { handle as deleteWorkflow }     from './delete-workflow.mjs';
import { handle as writeMemory }        from './memory-writer.mjs';
import { handle as mindsEye }           from './minds-eye.mjs';
import { handle as mindsEyeSessions }   from './minds-eye-sessions.mjs';
import { handle as replay }             from './replay.mjs';
import { handle as gates }              from './gates.mjs';
import { handle as inbox }              from './inbox.mjs';
import { handle as runs }               from './runs.mjs';
import { handle as pages }              from './pages.mjs';
import { handle as outputs }            from './outputs.mjs';
import { handle as sources }            from './sources.mjs';
import { handle as domains }            from './domains.mjs';
import { handle as me }                 from './me.mjs';
import { handle as workflows }          from './workflows.mjs';
import { processScheduledRun }          from './scheduled-run.mjs';

/**
 * AWS Lambda handler — called by API Gateway (HTTP) or SQS WorkflowQueue (async).
 */
export async function handler(event) {
  if (event.Records) {
    return processSqsBatch(event.Records);
  }
  return processHttpRequest(event);
}

// ---------------------------------------------------------------------------
// HTTP path
// ---------------------------------------------------------------------------

async function processHttpRequest(event) {
  const req = parseEvent(event);
  return dispatch(req);
}

// ---------------------------------------------------------------------------
// SQS path
// ---------------------------------------------------------------------------

/**
 * Process a batch of SQS WorkflowQueue records.
 * Messages are deleted from SQS immediately on receipt — before any processing.
 * DB state (PGC_WorkflowRun) is the source of truth; Lambda crashes are recovered
 * via Novia or manual restart, not SQS retry. If pre-delete fails, the error
 * propagates and ESM retries the batch normally (fallback to old behaviour).
 * On per-record processing failure, a HUMAN_NOTIFICATION is sent to the
 * originating Slack channel so the user knows the run is stalled.
 */
export const PROC_MESSAGE_HANDLERS = {
  PING_SQS:               { handler: handlePingSqs,           request: 'message' },
  PING_E2E:               { handler: handlePingE2e,           request: 'message' },
  PING_CORE:              { handler: pingCore,                request: 'req' },
  HELP:                   { handler: help,                    request: 'req' },
  DESIGN_DOMAIN:          { handler: designDomain,            request: 'req' },
  WORKFLOW_STEP:          { handler: dispatchSqs,             request: 'message' },
  SCHEDULED_RUN:          { handler: processScheduledRun,     request: 'message' },
  DELETE_WORKFLOW:        { handler: deleteWorkflow,          request: 'req' },
  DELETE_DOMAIN:          { handler: deleteDomain,            request: 'req' },
  CLASSIFY_INTENT:        { handler: classifyIntent,          request: 'req' },
  CREATE_WORKFLOW:        { handler: createWorkflow,          request: 'req' },
  TROUBLESHOOT_WORKFLOW:  { handler: troubleshootWorkflow,    request: 'req' },
  DIAGNOSE_PROMPT_SCHEMA: { handler: diagnosePromptSchema,    request: 'req' },
  MONITOR_PROMPT_QUALITY: { handler: monitorPromptQuality,    request: 'req' },
  CHAT_MESSAGE:           { handler: chat,                    request: 'req' },
  EXPLAIN_QUERY:          { handler: explain,                 request: 'req' },
  SHUTDOWN:               { handler: shutdown,                request: 'req' },
  REPLAY:                 { handler: replay,                  request: 'req' },
  REPLAY_RESUME:          { handler: replay,                  request: 'req' },
  MEMORY_WRITE:           { handler: writeMemory,             request: 'req' },
  MINDS_EYE:              { handler: mindsEye,                request: 'req' },
  MINDS_EYE_RESUME:       { handler: mindsEye,                request: 'req' },
};

export async function dispatchQueueMessage(message, handlers = PROC_MESSAGE_HANDLERS) {
  const entry = handlers[message.type];
  if (entry) {
    return entry.handler(entry.request === 'req' ? buildReqFromSqs(message) : message);
  }
  return dispatch(buildReqFromSqs(message));
}

async function processSqsBatch(records) {
  await deleteReceivedBatch(records);

  for (const record of records) {
    let message;
    try {
      message = JSON.parse(record.body);
      console.info('proc: queue message received', { messageId: record.messageId, type: message.type, action: message.action, workflowRunId: message.workflowRunId, traceId: message.traceId });

      await dispatchQueueMessage(message);

    } catch (error) {
      console.error('proc: queue record failed', {
        messageId:     record.messageId,
        type:          message?.type,
        workflowRunId: message?.workflowRunId,
        error:         error.message,
      });
      if (message?.workflowRunId) {
        try {
          const rows = await getRows('PGC_WorkflowRun',
            [{ column: 'id', op: 'eq', value: message.workflowRunId }],
          );
          const run = rows?.[0];
          await updateRows('PGC_WorkflowRun',
            [{ column: 'id', op: 'eq', value: message.workflowRunId }],
            { status: 'failed', error: { message: error.message } },
          );
          if (run?.callback) {
            await enqueueCallback(run.callback, {
              type:    'HUMAN_NOTIFICATION',
              traceId: message.traceId,
              message: `Run ${run.id} (${run.workflow_name}) failed with an unexpected error. Use Novia to diagnose or re-enqueue the run manually.\n\nError: ${error.message}`,
            });
          }
        } catch (notifyErr) {
          console.error('proc: failed to send failure notification', { notifyErr: notifyErr.message });
        }
      }
    }
  }

  return { batchItemFailures: [] };
}

// ---------------------------------------------------------------------------
// Shared dispatch — called identically from both HTTP and SQS paths
// ---------------------------------------------------------------------------

async function dispatch(req) {
  // Replay endpoints use path params / sub-actions (/replay, /replay/{id},
  // /replay/{id}/resume) that the last-segment `req.route` cannot distinguish — dispatch
  // them by the first proxy segment. SQS reqs have no `proxy`, so this never matches them.
  if ((req.proxy || '').split('/').filter(Boolean)[0] === 'replay') {
    return replay(req);
  }
  // Gate responses carry the run id in the path, as replay does (/gates/{runId}/responses).
  if ((req.proxy || '').split('/').filter(Boolean)[0] === 'gates') {
    return gates(req);
  }
  // A workflow's output and a source's rows name their subject in the path, as gates do.
  if ((req.proxy || '').split('/').filter(Boolean)[0] === 'outputs') {
    return outputs(req);
  }
  if ((req.proxy || '').split('/').filter(Boolean)[0] === 'sources') {
    return sources(req);
  }
  // The household's pages: the list, and one page's save and delete (/pages/{pageKey}).
  if ((req.proxy || '').split('/').filter(Boolean)[0] === 'pages') {
    return pages(req);
  }
  // A domain's records, for its page (/domains/{domain}).
  if ((req.proxy || '').split('/').filter(Boolean)[0] === 'domains') {
    return domains(req);
  }
  // Novia's sessions for the web (/minds-eye/sessions[/{id}[/messages|/responses]]).
  if ((req.proxy || '').split('/').filter(Boolean)[0] === 'minds-eye') {
    return mindsEyeSessions(req);
  }
  // One run names its id in the path (/runs/{runId}); the list and a start are /runs alone.
  if ((req.proxy || '').split('/').filter(Boolean)[0] === 'runs') {
    return runs(req);
  }

  switch (req.route) {
    case 'inbox':
      return inbox(req);

    case 'me':
      return me(req);

    case 'workflows':
      return workflows(req);

    case 'ping-llm':
      return pingLlm(req);

    case 'ping-db':
      return pingDb(req);

    case 'create-domain':
      return createDomain(req);

    case 'design-domain':
      return designDomain(req);

    case 'review-output':
      return reviewOutput(req);

    case 'shutdown':
      return shutdown(req);

    case 'run-workflow':
      return runWorkflow(req);

    case 'delete-domain':
      return deleteDomain(req);

    case 'classify-intent':
      return classifyIntent(req);

    case 'create-workflow':
      return createWorkflow(req);

    case 'troubleshoot-workflow':
      return troubleshootWorkflow(req);

    case 'diagnose-prompt-schema':
      return diagnosePromptSchema(req);

    case 'monitor-prompt-quality':
      return monitorPromptQuality(req);

    case 'simulate-workflow':
      return simulateWorkflow(req);

    case 'chat':
      return chat(req);

    case 'explain':
      return explain(req);

    case 'delete-workflow':
      return deleteWorkflow(req);

    default:
      return err(404, `PROC route "${req.route}" not found`, req.correlationId);
  }
}

// ---------------------------------------------------------------------------
// ping-db — inline handler: proc → serv (correct tier path for HTTP callers)
// Callers: /ping db in ping.mjs (exp → proc HTTP → this handler → serv)
// ---------------------------------------------------------------------------

async function pingDb(req) {
  const traceId = req.traceId ?? req.correlationId;
  try {
    const url = `${process.env.SERV_API_URL}/api/v1/serv/ping-db`;
    const res = await fetch(url, { headers: { 'x-correlation-id': traceId, 'x-api-key': process.env.INTERNAL_API_KEY ?? '' } });
    if (!res.ok) throw new Error(`Serv HTTP ${res.status}: ${await res.text()}`);
    const body = await res.json();
    return ok({ success: true, message: 'DB ping OK', ...body }, traceId);
  } catch (error) {
    console.error('proc: ping-db error:', error.message);
    return err(500, `DB ping failed: ${error.message}`, traceId);
  }
}

// ---------------------------------------------------------------------------
// Ping SQS handlers — inline, not transport-agnostic routes, removed after Step 12
// ---------------------------------------------------------------------------

/**
 * Hop 2 — forward ping-sqs result to SlackResults queue.
 * Passes message.callback through intact — SlackCallbackListenerFunction
 * routes on callback.provider to determine the UI target.
 */
async function handlePingSqs(message) {
  await enqueueSlackResult({
    type:     'PING_SQS_RESULT',
    traceId:  message.traceId,
    callback: message.callback,
    hop:      2,
    result: {
      success:         true,
      message:         'ping-sqs complete — 2 queue hops confirmed',
      traceId:         message.traceId,
      hop1EnqueuedAt:  message.enqueuedAt,
      hop2ProcessedAt: new Date().toISOString(),
    },
  });
  console.info('proc: ping-sqs hop 2 enqueued', { traceId: message.traceId });
}

/**
 * Hop 2 — call SERV ping-db via HTTP fetch, forward result to SlackResults queue.
 * Passes message.callback through intact — SlackCallbackListenerFunction
 * routes on callback.provider to determine the UI target.
 * Replaces the Lambda invoke in step-orchestrator.mjs — uses fetch() instead.
 */
async function handlePingE2e(message) {
  const resp    = await fetch(`${process.env.SERV_API_URL}/api/v1/serv/ping-db`, { headers: { 'x-api-key': process.env.INTERNAL_API_KEY ?? '' } });
  const payload = await resp.json();
  const version = payload?.pgc?.version ?? payload?.pgd?.version ?? 'unknown';

  await enqueueSlackResult({
    type:     'PING_E2E_RESULT',
    traceId:  message.traceId,
    callback: message.callback,
    result: {
      success:     true,
      message:     `ping-e2e complete — full round trip confirmed\n\`${version}\``,
      traceId:     message.traceId,
      enqueuedAt:  message.enqueuedAt,
      completedAt: new Date().toISOString(),
    },
  });
  console.info('proc: ping-e2e result enqueued', { traceId: message.traceId, version });
}

/**
 * Send a result message to SYSSQSSlackResults.
 * Used only by the legacy ping handlers above — all future routes use
 * enqueueCallback() from src/shared/sqs-callback.mjs instead.
 */
async function enqueueSlackResult(payload) {
  await sendQueueMessage('callback', payload);
}
