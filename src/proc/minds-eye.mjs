// Copyright (c) 2026 Javea Guiri. All rights reserved.
// Licensed under the GNU Affero General Public License v3.0 (AGPL-3.0).
// See LICENSE file in the project root for full license terms.
// src/proc/minds-eye.mjs
// Handles MINDS_EYE and MINDS_EYE_RESUME SQS messages.
//
// Agentic reasoning loop:
//   1. Load preferences (model, turn_limit, max_actions_per_session) from PGC_SystemContext
//   2. Load or create PGC_Session (session_type = 'minds_eye')
//   3. Assemble Layer 1 context (PGC_Workflow summaries)
//   4. Assemble Layer 2 context (relevant PGC_Memory entries)
//   5. Reason loop: callLlmWithTools → a native function_call, dispatched by name
//      - Read tool          → execute → append result → continue loop
//      - Inline write tool  → execute directly → append result → continue loop (no gate)
//      - Gated write tool   → store __pending__ entry → post HUMAN_GATE → end turn
//      - "respond"          → post to Slack → end turn
//      - turn_count >= turn_limit → post turn-limit notification → end
//
// The round's request is built once and then only ever appended to: the constant parts
// (system prompt, both context layers, the standing instruction) go in `instructions`, and
// each turn pushes the gateway's own returned items plus the tool's output onto `input`.
// That shape is what earns incremental prompt-cache credit — measured at read/prev 1.00 per
// turn, against a flat read of the instructions block when the transcript was rendered into
// one string instead. Appending a user turn mid-round forfeits that credit for the turn, so
// only the truncation notice does it, and only when a call never completed.
//
// Write tool gate policy:
//   update_data, insert_data — inline, no confirmation gate
//   propose_workflow_fix — gated (shows step diff for human review before writing)
//   delete_data — gated (destructive; requires explicit approval)
//
// MINDS_EYE_RESUME — gate approval:
//   Load session → find __pending__ entry → execute (approved) or record cancel → continue loop
//
// Transport-agnostic — no AWS SDK, no Slack SDK.

import { ok, err }                                         from '../shared/lambda-utils.mjs';
import { getRows, insertRow, insertRows, updateRows, deleteRows, upsertRows, servPost, withSandbox } from '../shared/serv-client.mjs';
import { callLlmWithTools }                                from '../shared/llm-client.mjs';
import { enqueueCallback, enqueueWorkflow }                from '../shared/sqs-callback.mjs';
import { runSimulation, expectedRunInput }                from './simulation-engine.mjs';
import { loadStepTypeContracts }                          from './step-type-registry.mjs';
import { resolvePath }                                    from './template-resolver.mjs';
import { buildDialog }                                    from './step-executor.mjs';
import { answerGate }                                     from './gates.mjs';
import { displayProblem }                                 from './workflow-display.mjs';
import { createReplayRun, applyBreakResolution, breakReport } from './replay.mjs';
import { preparePage, savePage, latestRows, pageChangeLines } from './pages.mjs';
import { entityJoinProblems }                             from '../shared/schema-utils.mjs';

// The columns every read of one run takes — read_workflow_run and a test run's wake — so the two
// cannot disagree about what she sees of a run.
export const RUN_READ_COLUMNS = ['id', 'workflow_id', 'status', 'triggered_by', 'sandbox', 'label', 'stack', 'state', 'error', 'started_at', 'completed_at'];

// Closes the round's instructions. Constant, so it rides in the cached prefix rather than
// being re-sent with every turn.
//
// It replaces ACTION_SCHEMA, which described a {action, params, reasoning} envelope that was
// never actually enforced: it was passed to callLlm, but response_format is gated to sonar
// models and Novia runs an anthropic/* model, so the schema was dropped at the seam
// every single time. Tool schemas are enforced by the gateway, so the contract is now real.
const STANDING_INSTRUCTION =
  'Decide your next action and call exactly one tool. Call respond when you are holding ' +
  'something the user could accept or reject, or when the task is done.';

const DEFAULT_PREFERENCES = {
  name:                   'Agent',
  model:                  'anthropic/claude-opus-5-5',
  max_output_tokens:      8192,
  // Wall clock for one round, sized under ProcFunction's Lambda timeout with room left for
  // the session writes and the continue gate that follow the last turn. It is a fallback:
  // the live value lives in minds_eye_preferences, where it can be tuned without a deploy.
  round_budget_ms:        195_000,
  turn_limit:             8,
  max_actions_per_session:5,
  max_lifetime_turns:     100,
  tone:                   'concise but friendly',
  advisory_level:         'proactive',
  response_format:        'structured',
  technical_level:        'high',
};

const READ_TOOLS = new Set([
  'query_table', 'query_entity', 'read_memory',
  'read_workflow', 'read_workflow_run', 'read_prompt', 'simulate_workflow',
  'search_domain_help', 'list_tables', 'list_physical_tables',
  'run_sql', 'read_session_entry',
  'list_capabilities', 'list_schedules',
  'read_pages', 'check_entity',
]);

// Inline write tools — execute immediately, no confirmation gate required.
const INLINE_WRITE_TOOLS = new Set([
  'update_data', 'insert_data', 'upsert_data',
  'manage_routing_aliases',
]);

// Gated write tools — post a HUMAN_GATE before executing.
//
// The four capability/schedule tools are gated even while stubbed. Each one, once wired up,
// acts on the physical world or commits the system to acting on it unattended — turning
// something on, or arranging for it to be turned on at 3am. Shipping them ungated now and
// tightening later means the tightening is a thing someone has to remember.
const GATED_WRITE_TOOLS = new Set([
  'register_workflow',
  'propose_workflow_fix', 'propose_schema_fix', 'propose_page_change', 'propose_entity_fix',
  'delete_data', 'drop_table',
  'create_view', 'drop_view',
  'register_capability', 'call_capability', 'schedule_workflow', 'cancel_schedule',
]);

// Trigger tools — dispatch a registered workflow to the step-executor engine.
const TRIGGER_TOOLS = new Set([
  'run_workflow',
]);

// Housekeeping tools — execute immediately, no gate, do not count against action limit.
const HOUSEKEEPING_TOOLS = new Set([
  'write_memory',
]);

// Test tools (docs/arch-minds-eye.md §4.4, docs/arch-sandbox.md) — the sandbox's lifecycle. No
// gate and no action count: they touch only the sandbox.
const TEST_TOOLS = new Set([
  'start_test', 'reset_test', 'end_test',
]);

// Tools that act on the sandbox instead of household data when called with sandbox: true —
// ungated and uncounted there, delete_data and propose_workflow_fix (the test copy) included.
const SANDBOXABLE_TOOLS = new Set([
  'query_table', 'run_sql', 'update_data', 'insert_data', 'upsert_data', 'delete_data', 'propose_workflow_fix',
]);

// Calls that set a test run moving and then wait for it: the run's next gate, completion,
// failure or replay break becomes the call's result. answer_gate, replay_run and
// resolve_replay_break always; run_workflow with test: true.
const WAITING_TOOLS = new Set([
  'answer_gate', 'run_workflow', 'replay_run', 'resolve_replay_break',
]);

// Tables written only by their own gated tool (docs/arch-minds-eye.md §4.2, decision AS): each has
// a contract a generic write would step around — a page the page editor's check, an entity's joins
// the registry's foreign keys.
const OWN_TOOL_TABLES = {
  PGC_Page:         'propose_page_change',
  PGC_EntitySchema: 'propose_entity_fix',
};
const DATA_TOOLS = new Set(['update_data', 'insert_data', 'upsert_data', 'delete_data']);

/**
 * Why a data tool may not write this table, or null. Pure — exported for test.
 *
 * @param {string} action
 * @param {object} params
 * @returns {{ error: string } | null}
 */
export function directWriteRefusal(action, params = {}) {
  if (!DATA_TOOLS.has(action)) return null;
  const tool = OWN_TOOL_TABLES[params?.tableName];
  return tool
    ? { error: `${params.tableName} is written only by ${tool}, which checks it before writing — ${action} refuses it. Nothing was written.` }
    : null;
}

/**
 * The result of a tool that is declared but not yet wired up.
 *
 * Never reports success. A stub returning {ok:true} would have Novia tell the user the lights
 * are on, and the whole value of a stubbed catalog is that she can describe a mechanism
 * truthfully — including that it is not built. `would_have` carries the request that a real
 * implementation would issue, which is what makes the description concrete rather than vague.
 *
 * @param {string} capability  Tool name, echoed so the model can see which call this answers
 * @param {object} wouldHave   The request a real implementation would have made
 * @param {string} note        What is missing, in terms the model can relay to a person
 */
function notImplemented(capability, wouldHave, note) {
  return { status: 'not_implemented', capability, would_have: wouldHave, note };
}

// Every name the loop can actually dispatch. The Sets above stay the authority on that —
// a schema is only sent to the gateway if there is code behind it, because a tool the model
// can call and the loop cannot run is worse than a tool it never sees.
export const DISPATCHABLE_TOOLS = new Set([
  ...READ_TOOLS, ...INLINE_WRITE_TOOLS, ...GATED_WRITE_TOOLS,
  ...TRIGGER_TOOLS, ...HOUSEKEEPING_TOOLS, ...TEST_TOOLS, ...WAITING_TOOLS, 'respond',
]);

/**
 * Reconcile the stored tool schemas against what the loop can dispatch.
 *
 * The schemas live in PGC_SystemContext (minds_eye_tool_schemas) so a description can be
 * retuned without a deploy — triggering quality is mostly description quality. The cost of
 * that is drift: a row can describe a tool the code does not have, or miss one it does.
 * Both directions are reported rather than silently tolerated.
 *
 * `type: 'function'` is added here rather than stored 23 times in the row.
 *
 * @param {object|null} content       The row's content — expects { tools: [{name, description, parameters}] }
 * @param {Set<string>} dispatchable  Names the loop can execute
 * @returns {{tools: Array, undispatchable: string[], undescribed: string[]}}
 */
export function selectToolDefinitions(content, dispatchable = DISPATCHABLE_TOOLS) {
  const declared = Array.isArray(content?.tools) ? content.tools : [];

  const named          = declared.filter(t => typeof t?.name === 'string' && t.name);
  const undispatchable = named.filter(t => !dispatchable.has(t.name)).map(t => t.name);

  const tools = named
    .filter(t => dispatchable.has(t.name))
    .map(({ name, description, parameters }) => ({ type: 'function', name, description, parameters }));

  const describedNames = new Set(tools.map(t => t.name));
  const undescribed    = [...dispatchable].filter(n => !describedNames.has(n));

  return { tools, undispatchable, undescribed };
}

/**
 * Load the tool catalog for a round.
 *
 * Returns null — never [] — when the row cannot be read. An empty array is a valid state
 * meaning "no tools", and sending it would leave Novia mute with no error to explain why;
 * null lets the caller end the round with a real message instead.
 *
 * @returns {Promise<Array|null>} Tool definitions ready for callLlmWithTools, or null
 */
async function loadToolDefinitions(traceId) {
  const resp = await getRows('PGC_SystemContext', [
    { column: 'key', op: 'eq', value: 'minds_eye_tool_schemas' },
  ]);

  if (!resp.success || !resp.rows?.length) {
    console.error('proc/minds-eye: minds_eye_tool_schemas row not readable', { traceId });
    return null;
  }

  const { tools, undispatchable, undescribed } = selectToolDefinitions(resp.rows[0].content);

  if (undispatchable.length > 0) {
    console.warn('proc/minds-eye: tool schemas describe undispatchable tools — dropped', { undispatchable, traceId });
  }
  if (undescribed.length > 0) {
    console.warn('proc/minds-eye: dispatchable tools have no schema — invisible to the model', { undescribed, traceId });
  }
  if (tools.length === 0) {
    console.error('proc/minds-eye: tool schema row yielded no usable tools', { traceId });
    return null;
  }

  return tools;
}

// SERV's getRows defaulted a page to 100 rows and hard-caps it at 1000 (`table.mjs`). Both
// session loads passed no limit, so a session past 100 entries loaded only its OLDEST 100 —
// and `nextSeq`, derived from that page, then collided with an entry that already existed,
// failing uq_pgc_sessionentry_session_seq and killing that resume and every one after it.
// Masked until now only because sessions die on the 240s wall first: the largest is 83 entries.
const MAX_SESSION_ENTRIES = 1000;

/**
 * Load a session's transcript, or refuse to load it at all.
 *
 * A partially loaded transcript is not a degraded transcript — it is a corrupt one, because
 * the write cursor is computed from it. Returning a short page here would resume the session
 * from its own middle and then overwrite its own history. There is no useful partial answer,
 * so the incompleteness is raised rather than returned.
 */
async function loadSessionEntries(sessionId) {
  const resp = await getRows(
    'PGC_SessionEntry',
    [{ column: 'session_id', op: 'eq', value: sessionId }],
    { column: 'sequence_number', direction: 'asc' },
    MAX_SESSION_ENTRIES
  );
  const rows = resp.rows ?? [];
  if (rows.length >= MAX_SESSION_ENTRIES) {
    throw new Error(
      `Session ${sessionId} has at least ${MAX_SESSION_ENTRIES} entries — its transcript does not fit one SERV page, ` +
      'and resuming from a partial load would write a colliding sequence_number.'
    );
  }
  return rows;
}

/**
 * The callback a session keeps (PGC_Session.callback): the incoming one when it names a thread,
 * else the one the session already has — so a reply arriving without a thread never loses it.
 * Pure — exported for test.
 *
 * @param {object|null} stored    The session's callback
 * @param {object|null} incoming  The callback the current message carries
 * @returns {object|null}
 */
export function keptCallback(stored, incoming) {
  return incoming?.threadId ? incoming : (stored ?? incoming ?? null);
}

export async function handle(req) {
  const round = { sessionId: req.body?.sessionId ?? null };
  try {
    return await handleRound(req, round);
  } catch (error) {
    await reportStoppedRound(req, round, error);
    throw error;
  }
}

/**
 * A round that throws ends without a word: its SQS message was deleted on receipt, so nothing
 * retries it, and the person is left on the last message she sent — in 1381 an approval's
 * *applying, then planning a test…* after SERV refused a call under Lambda throttling. The
 * person is told the round stopped, as a failed reasoning turn tells them, and the reply it
 * invites picks the session back up: every completed step is already written.
 */
async function reportStoppedRound(req, round, error) {
  const callback = req.callback ?? req.body?.callback ?? null;
  const traceId  = req.traceId  ?? req.correlationId;
  console.error('proc/minds-eye: round stopped', { traceId, sessionId: round.sessionId, error: error.message });
  if (callback) await enqueueCallback(callback, buildFailureNotification(round.sessionId, traceId, error));
}

async function handleRound(req, round) {
  const body     = req.body ?? {};
  const callback = req.callback ?? body.callback ?? null;
  const traceId  = req.traceId  ?? req.correlationId;

  // MINDS_EYE_RESUME — gate approval/rejection routes here
  if (req.route === 'minds-eye-resume') {
    return handleGateResume(body, callback, traceId, req);
  }

  const { prompt: typed, answers, note, sessionId: existingSessionId, user } = body;

  // A reply is either typed text or answers to the questions her last respond asked.
  if (!typed?.trim() && !Array.isArray(answers)) {
    if (req.source === 'http') return err(400, 'prompt or answers is required', req.correlationId);
    return;
  }

  console.info('proc/minds-eye: received', { traceId, user, existingSessionId });

  const { prefs, systemPrompt } = await loadPrefsAndPrompt();

  // ── Load or create session ────────────────────────────────────────────────
  const threadTs = callback?.threadId ?? null;
  let session;
  let existingEntries = [];

  if (existingSessionId) {
    const sessResp = await getRows('PGC_Session', [
      { column: 'id', op: 'eq', value: existingSessionId },
    ]);
    session = sessResp.rows?.[0] ?? null;
    if (!session) {
      console.warn('proc/minds-eye: session not found', { existingSessionId, traceId });
      if (callback) await enqueueCallback(callback, { type: 'HUMAN_NOTIFICATION', traceId, message: 'Session not found. Start a new conversation.' });
      return;
    }
    existingEntries = await loadSessionEntries(session.id);
  } else {
    const sessResp = await insertRow('PGC_Session', {
      session_type:           'minds_eye',
      callback,
      minds_eye_turn_count:   0,
      minds_eye_action_count: 0,
    });
    if (!sessResp.success) throw new Error(`PGC_Session insert failed: ${sessResp.error}`);
    session = sessResp.row;
    round.sessionId = session.id;
    console.info('proc/minds-eye: session created', { sessionId: session.id, traceId });
  }

  const { layer1Context, layer2Context } = await assembleContext();

  const prompt = typed?.trim() ? typed : composeAnswersPrompt(lastQuestions(existingEntries), answers, note);

  // Save user message
  const nextSeq = existingEntries.length > 0
    ? Math.max(...existingEntries.map(e => e.sequence_number)) + 1
    : 1;

  await insertRow('PGC_SessionEntry', {
    session_id:      session.id,
    sequence_number: nextSeq,
    role:            'user',
    content:         prompt.trim(),
  });

  const workingHistory = [
    ...existingEntries,
    { role: 'user', content: prompt.trim(), sequence_number: nextSeq },
  ];

  await runReasoningLoop({
    session,
    prefs,
    systemPrompt,
    layer1Context,
    layer2Context,
    workingHistory,
    callback,
    traceId,
    currentTurnCount:   session.minds_eye_turn_count   ?? 0,
    currentActionCount: session.minds_eye_action_count ?? 0,
    currentSeq:         nextSeq + 1,
    threadTs:           threadTs ?? session.callback?.threadId,
  });

  if (req.source === 'http') {
    return ok({ success: true, sessionId: session.id }, req.correlationId);
  }
}

// ---------------------------------------------------------------------------
// A gate click is acted on only while the session still stands where the gate was posted
// ---------------------------------------------------------------------------

// What a Continue under one of her replies tells her: the user's answer to it.
export const CONTINUE_AFTER_REPLY = 'Continue — carry on with what you said you would do next.';

/** Whether the session's latest entry is one of her replies. Pure — exported for test. */
export function endsOnReply(entries = []) {
  const last = entries.reduce((a, e) => (!a || e.sequence_number > a.sequence_number ? e : a), null);
  return last?.role === 'assistant';
}

/**
 * Why a gate click must not be acted on, or null when it may. A gate is current only while
 * nothing has been added to the session since it was posted. A click on an older one would
 * act on a session that has moved on: in 1307 a Continue after a follow-up made her answer
 * the same question twice. And an Approve resolves "the latest pending action", so a click on
 * an older gate could run an action already approved, or a newer one it never showed.
 * Gates posted before atSeq existed carry none; an action gate is still held to its pending
 * entry being the latest and a gated write. Pure — exported for test.
 *
 * @param {object} args
 * @param {Array}  args.entries        The session's entries
 * @param {string} args.kind           'continue' or 'action'
 * @param {number} [args.atSeq]        The entry the gate was posted at, from its button
 * @param {object} [args.pendingEntry] For an action gate, the latest __pending__ entry
 * @returns {string|null}
 */
export function staleGateRefusal({ entries = [], kind, atSeq = null, pendingEntry = null }) {
  const latest = Math.max(...entries.map(e => e.sequence_number), 0);
  const moved  = 'That button is out of date: the session has moved on since it was posted, so nothing was done. Use the latest message in the thread.';
  if (kind === 'continue') return atSeq != null && latest !== atSeq ? moved : null;
  if (!pendingEntry || pendingEntry.sequence_number !== latest) return moved;
  if (atSeq != null && pendingEntry.sequence_number !== atSeq) return moved;
  let action = null;
  try { action = JSON.parse(pendingEntry.content)?.action ?? null; } catch { /* unreadable */ }
  return GATED_WRITE_TOOLS.has(action) ? null : moved;
}

async function refuseStaleGate(message, session, callback, traceId) {
  console.warn('proc/minds-eye: stale gate click refused', { sessionId: session.id, traceId });
  if (callback) await enqueueCallback(callback, { type: 'HUMAN_NOTIFICATION', format: 'markdown', traceId, message, sessionId: session.id, invitesReply: true });
}

// ---------------------------------------------------------------------------
// Questions on a respond, and the answers that come back
// ---------------------------------------------------------------------------

/**
 * The questions a respond asks, as the experience layer renders them: each with an id the
 * answer comes back under, its text, and the choices it offers if any. An entry with no text
 * is dropped; an id defaults to its position. Pure — exported for test.
 *
 * @param {*} raw  The respond call's `questions`
 * @returns {Array<{ id: string, text: string, options?: string[] }>}
 */
export function normaliseQuestions(raw) {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter(q => typeof q?.text === 'string' && q.text.trim())
    .map((q, i) => {
      const options = Array.isArray(q.options) ? q.options.map(String).filter(o => o.trim()) : [];
      return { id: String(q.id ?? `q${i + 1}`), text: q.text.trim(), ...(options.length ? { options } : {}) };
    });
}

/**
 * The questions of the last respond in a session, which a set of answers replies to.
 *
 * @param {Array} entries  PGC_SessionEntry rows in sequence order
 * @returns {Array}
 */
export function lastQuestions(entries = []) {
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    if (entries[i]?.role !== 'assistant') continue;
    try { return JSON.parse(entries[i].content)?.questions ?? []; } catch { return []; }
  }
  return [];
}

/**
 * The user message a set of answers becomes: each question she asked, numbered as it was
 * shown, with its answer under it, so neither side has to match answers to questions by
 * position. Pure — exported for test.
 *
 * @param {Array}  questions  From lastQuestions
 * @param {Array}  answers    [{ id, answer?, comment? }]
 * @param {string} [note]     The reply's free text
 * @returns {string}
 */
export function composeAnswersPrompt(questions = [], answers = [], note = null) {
  const byId  = new Map((answers ?? []).map(a => [String(a.id), a]));
  const known = new Set(questions.map(q => q.id));
  const lines = ['My answers to your questions:'];
  questions.forEach((q, i) => {
    const a = byId.get(q.id);
    lines.push('', `${i + 1}. ${q.text}`, `Answer: ${a?.answer ?? '(no answer)'}`);
    if (a?.comment) lines.push(`Comment: ${a.comment}`);
  });
  for (const a of answers ?? []) {
    if (known.has(String(a.id))) continue;
    lines.push('', `Question ${a.id}`, `Answer: ${a.answer ?? '(no answer)'}`);
    if (a.comment) lines.push(`Comment: ${a.comment}`);
  }
  if (note?.trim()) lines.push('', `Also: ${note.trim()}`);
  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// MINDS_EYE_RESUME — execute an approved gated write tool and continue the loop
// ---------------------------------------------------------------------------

async function handleGateResume(body, callback, traceId, req) {
  const { sessionId, approved, resumeType, test, atSeq, afterTruncation = false } = body;

  const sessResp = await getRows('PGC_Session', [{ column: 'id', op: 'eq', value: sessionId }]);
  const session  = sessResp.rows?.[0] ?? null;
  if (!session) {
    console.warn('proc/minds-eye: resume session not found', { sessionId, traceId });
    if (callback) await enqueueCallback(callback, { type: 'HUMAN_NOTIFICATION', traceId, message: 'Session not found — cannot resume.' });
    return;
  }

  const entries = await loadSessionEntries(session.id);

  // A test run she is waiting on reached a gate, completed or failed (docs/arch-minds-eye.md §4.4).
  if (resumeType === 'run_event') {
    return handleRunEvent({ session, entries, runEvent: body.runEvent, callback, traceId, req });
  }

  // Follow-up question — add user message, reset turns and actions (a human just
  // engaged with the session), run loop, re-post continue gate after response.
  if (resumeType === 'followup') {
    const { followupText } = body;
    if (!followupText?.trim()) {
      console.warn('proc/minds-eye: followup missing text', { sessionId, traceId });
      return;
    }
    const newSeq = Math.max(...entries.map(e => e.sequence_number), 0) + 1;
    await insertRow('PGC_SessionEntry', {
      session_id:      session.id,
      sequence_number: newSeq,
      role:            'user',
      content:         followupText.trim(),
    });
    // minds_eye_turn_count is a cumulative lifetime tally — never reset here,
    // only minds_eye_action_count (a human just engaged with the session).
    await updateRows('PGC_Session', [{ column: 'id', op: 'eq', value: session.id }], {
      minds_eye_action_count: 0,
    });
    const { prefs, systemPrompt } = await loadPrefsAndPrompt();
    const { layer1Context, layer2Context } = await assembleContext();
    await runReasoningLoop({
      session,
      prefs,
      systemPrompt,
      layer1Context,
      layer2Context,
      workingHistory:               [...entries, { role: 'user', content: followupText.trim(), sequence_number: newSeq }],
      callback,
      traceId,
      currentTurnCount:             session.minds_eye_turn_count ?? 0,
      currentActionCount:           0,
      currentSeq:                   newSeq + 1,
      threadTs:                     callback?.threadId ?? session.callback?.threadId,
      postContinueGateAfterRespond: true,
      afterTruncation,
    });
    if (req?.source === 'http') return ok({ success: true, sessionId: session.id }, req.correlationId);
    return;
  }

  // Turn-limit or action-limit continue — a human just reviewed and explicitly
  // authorized more budget. Only minds_eye_action_count resets (a human
  // touchpoint); minds_eye_turn_count is a cumulative lifetime tally that never
  // resets — it's checked against max_lifetime_turns inside runReasoningLoop.
  if (resumeType === 'continue') {
    const stale = staleGateRefusal({ entries, kind: 'continue', atSeq });
    if (stale) return refuseStaleGate(stale, session, callback, traceId);
    if (!approved) {
      console.info('proc/minds-eye: continue gate cancelled', { sessionId, traceId });
      return;
    }
    await updateRows('PGC_Session', [{ column: 'id', op: 'eq', value: session.id }], {
      minds_eye_action_count: 0,
    });
    const { prefs, systemPrompt } = await loadPrefsAndPrompt();
    const { layer1Context, layer2Context } = await assembleContext();
    // A Continue under one of her replies is the user's answer to it. Delivered as nothing,
    // she answered the same question again (session 1307, entries 44 and 45).
    const history = [...entries];
    let nextSeq = Math.max(...entries.map(e => e.sequence_number), 0) + 1;
    if (endsOnReply(entries)) {
      await insertRow('PGC_SessionEntry', { session_id: session.id, sequence_number: nextSeq, role: 'user', content: CONTINUE_AFTER_REPLY });
      history.push({ role: 'user', content: CONTINUE_AFTER_REPLY, sequence_number: nextSeq });
      nextSeq += 1;
    }
    await runReasoningLoop({
      session,
      prefs,
      systemPrompt,
      layer1Context,
      layer2Context,
      workingHistory:     history,
      callback,
      traceId,
      currentTurnCount:   session.minds_eye_turn_count ?? 0,
      currentActionCount: 0,
      currentSeq:         nextSeq,
      threadTs:           callback?.threadId ?? session.callback?.threadId,
      afterTruncation,
    });
    if (req?.source === 'http') return ok({ success: true, sessionId: session.id }, req.correlationId);
    return;
  }

  // Action gate — find the most recent __pending__ entry and execute or cancel it.
  const pendingEntry = [...entries].reverse().find(e => {
    if (e.role !== 'tool') return false;
    try { return JSON.parse(e.content)?.tool === '__pending__'; }
    catch { return false; }
  });

  if (!pendingEntry) {
    console.warn('proc/minds-eye: no pending action found for resume', { sessionId, traceId });
    if (callback) await enqueueCallback(callback, { type: 'HUMAN_NOTIFICATION', traceId, message: 'No pending action to resume.', sessionId: session.id });
    return;
  }

  const staleAction = staleGateRefusal({ entries, kind: 'action', atSeq, pendingEntry });
  if (staleAction) return refuseStaleGate(staleAction, session, callback, traceId);

  let pendingData;
  try { pendingData = JSON.parse(pendingEntry.content); }
  catch { pendingData = {}; }

  const { action, params } = pendingData;
  const currentSeq    = Math.max(...entries.map(e => e.sequence_number)) + 1;
  const workingHistory = [...entries];

  if (!approved) {
    const cancelEntry = JSON.stringify({ tool: '__cancelled__', action, params });
    await insertRow('PGC_SessionEntry', {
      session_id:      session.id,
      sequence_number: currentSeq,
      role:            'tool',
      content:         cancelEntry,
    });
    // A rejection is still a human touchpoint — reset the action count same as approval.
    await updateRows('PGC_Session', [{ column: 'id', op: 'eq', value: session.id }], {
      minds_eye_action_count: 0,
    });
    if (callback) {
      await enqueueCallback(callback, {
        type:      'HUMAN_NOTIFICATION',
        format:    'markdown',
        traceId,
        message:   'Action cancelled.',
        sessionId: session.id,
        invitesReply: true,
      });
    }
    console.info('proc/minds-eye: action cancelled', { sessionId, action, traceId });
    return;
  }

  // Execute the approved gated action
  const result    = withTestRequest(await executeWriteTool(action, params, traceId), test, params.testPlan);
  const resultStr = JSON.stringify({ tool: action, params, result });
  await insertRow('PGC_SessionEntry', {
    session_id:      session.id,
    sequence_number: currentSeq,
    role:            'tool',
    content:         resultStr,
  });
  workingHistory.push({ role: 'tool', content: resultStr, sequence_number: currentSeq });

  await writeFactualMemory(action, params, result, session.id, traceId);
  if (action === 'propose_page_change') await notifyPageChanged(callback, session.id, result, traceId);

  // Any gate resumption is a human touchpoint, so the action count resets here
  // rather than accumulating across approvals — this action becomes the first
  // of a fresh count, not the Nth of a running session total. This means the
  // action limit only ever fires on a streak of INLINE (ungated) writes with no
  // human involved in between; a fully human-supervised sequence of gated
  // actions never artificially hits the ceiling.
  const newActionCount = 1;
  await updateRows('PGC_Session', [{ column: 'id', op: 'eq', value: session.id }], {
    minds_eye_action_count: newActionCount,
  });

  console.info('proc/minds-eye: gated action executed', { sessionId, action, traceId });

  const { prefs, systemPrompt } = await loadPrefsAndPrompt();
  const { layer1Context, layer2Context } = await assembleContext();

  await runReasoningLoop({
    session,
    prefs,
    systemPrompt,
    layer1Context,
    layer2Context,
    workingHistory,
    callback,
    traceId,
    currentTurnCount:   session.minds_eye_turn_count ?? 0,
    currentActionCount: newActionCount,
    currentSeq:         currentSeq + 1,
    threadTs:           callback?.threadId ?? session.callback?.threadId,
  });

  if (req?.source === 'http') {
    return ok({ success: true, sessionId: session.id }, req.correlationId);
  }
}

/**
 * Resolve the call she left waiting on a test run, and carry on.
 *
 * Every message a test run sends arrives here. It ends the wait only when the session's last
 * entry is the open call for that run and the message is one that ends it (describeRunEvent);
 * anything else — a notification on the way to a gate, an event nobody is waiting for — is
 * dropped. The resolution takes the next sequence number, and (session_id, sequence_number) is
 * unique, so two events racing for the same wait resolve it once.
 */
async function handleRunEvent({ session, entries, runEvent, callback, traceId, req }) {
  const last = entries[entries.length - 1];
  let waiting = null;
  try { waiting = last?.role === 'tool' ? JSON.parse(last.content) : null; } catch { waiting = null; }
  if (waiting?.tool !== '__pending__' || !WAITING_TOOLS.has(waiting.action) || waiting.runId !== runEvent?.workflowRunId) {
    console.info('proc/minds-eye: run event with no call waiting on it — dropped', {
      sessionId: session.id, runId: runEvent?.workflowRunId, type: runEvent?.type, traceId,
    });
    return;
  }

  const runId = waiting.runId;
  const run   = (await getRows('PGC_WorkflowRun', [{ column: 'id', op: 'eq', value: runId }], undefined, 1, undefined,
    RUN_READ_COLUMNS)).rows?.[0];
  if (!run) return;
  const [wfResp, stepResp] = await Promise.all([
    getRows('PGC_Workflow', [{ column: 'id', op: 'eq', value: run.workflow_id }], undefined, 1, undefined, ['name', 'version', 'steps']),
    getRows('PGC_WorkflowRunStep', [{ column: 'run_id', op: 'eq', value: runId }, { column: 'id', op: 'gt', value: waiting.sinceStepId ?? 0 }],
      'id ASC', undefined, undefined,
      ['id', 'step_number', 'step_type', 'status', 'retry_count', 'input_snapshot', 'output_snapshot', 'error', 'duration_ms', 'executed_at']),
  ]);
  const result = describeRunEvent({ message: runEvent, run, workflow: wfResp.rows?.[0] ?? null, stepRows: stepResp.rows ?? [] });
  if (!result) return;

  const { prefs, systemPrompt } = await loadPrefsAndPrompt();
  const limit = prefs.max_test_events ?? 40;
  if (countTestEvents(entries) + 1 >= limit) {
    result.note = `This is the last test event this session allows (${limit}). Call end_test and report what you have.`;
  }

  const seq     = last.sequence_number + 1;
  const content = JSON.stringify({ tool: waiting.action, params: waiting.params, result });
  try {
    await insertRow('PGC_SessionEntry', { session_id: session.id, sequence_number: seq, role: 'tool', content });
  } catch (error) {
    console.info('proc/minds-eye: run event already resolved by another wake', { sessionId: session.id, runId, error: error.message, traceId });
    return;
  }
  console.info('proc/minds-eye: test run event delivered', { sessionId: session.id, runId, event: result.event, traceId });

  const { layer1Context, layer2Context } = await assembleContext();
  await runReasoningLoop({
    session,
    prefs,
    systemPrompt,
    layer1Context,
    layer2Context,
    workingHistory:     [...entries, { role: 'tool', content, sequence_number: seq }],
    callback,
    traceId,
    currentTurnCount:   session.minds_eye_turn_count ?? 0,
    currentActionCount: session.minds_eye_action_count ?? 0,
    currentSeq:         seq + 1,
    threadTs:           callback?.threadId ?? session.callback?.threadId,
  });
  if (req?.source === 'http') return ok({ success: true, sessionId: session.id }, req.correlationId);
}

// ---------------------------------------------------------------------------
// Shared reasoning loop — called from both handle() and handleGateResume()
// ---------------------------------------------------------------------------

// Cumulative, never-reset lifetime turn ceiling — a defense-in-depth guard
// against a runaway session, distinct from turn_limit (a per-invocation budget
// that always starts fresh). Checked both before starting a round (cheapest —
// refuses before spending an LLM call) and after a round ends without a
// response (so a session can't slip past it one continue-gate at a time).
/**
 * The notification for a round that ended on a failed reasoning turn, or that threw.
 *
 * A failure exit skips the loop-exit block, so no continue gate is posted and the thread
 * ends on an error with no way back in — twice the user has had to hunt an older message to
 * resume. `invitesReply` is all the renderer needs to attach the follow-up button it already
 * builds (`mindsEyeReplyBlocks`), so the session stays reachable without a second gate type or
 * a new mechanism. The session itself was never damaged: every
 * completed turn is already written to PGC_SessionEntry.
 */
export function buildFailureNotification(sessionId, traceId, error) {
  return {
    type:      'HUMAN_NOTIFICATION',
    format:    'markdown',
    sessionId,
    invitesReply: true,
    traceId,
    message:   `Agent reasoning stopped: ${error.message}\n\nEverything up to this point is saved — use **Ask follow-up** to pick the session back up.`,
  };
}

/**
 * Whether there is room for another turn inside this round's wall-clock budget.
 *
 * The loop runs its turns inside ONE Lambda invocation, so `turn_limit` is not the budget
 * that binds — wall clock is. Session 1121 spent 7s, 85s and 46s on three turns and the
 * fourth was still running when the invocation hit its ceiling. A Lambda timeout is not an
 * exception: nothing catches it, no notification is posted, the turn in flight writes
 * nothing, and the SQS message was deleted on receipt so there is no retry. The round
 * simply vanishes, which from Slack is indistinguishable from hanging.
 *
 * The estimate is the longest turn already seen this round, because that is the only
 * evidence this round offers about what the next one costs. Early turns are cheap and the
 * expensive ones cluster late, as the transcript grows — so the estimate rises exactly when
 * caution starts to matter. It cannot be a guarantee: a turn may always exceed every turn
 * before it. A guarantee would need the invocation's real remaining time, and PROC endpoint
 * modules must not learn they are running on Lambda (architecture.md §3.5) — hence a
 * configured budget rather than getRemainingTimeInMillis.
 *
 * With no turn observed yet the estimate is 0, so the first turn of a round always runs.
 */
export function roundBudgetExhausted(elapsedMs, longestTurnMs, budgetMs) {
  if (!budgetMs) return false;
  return elapsedMs + longestTurnMs > budgetMs;
}

/**
 * What a failed `callLlm` gets: another try, a correction, or the end of the round.
 *
 * `reask` — the response was severed at the output ceiling, not malformed. Feeding the raw
 * output back for correction is exactly wrong here: that output IS what exhausted the
 * budget, so re-sending it guarantees a second truncation. The same question is asked
 * again instead, with the cut-off stated, and the pacing instruction does the rest.
 *
 * Once only. A second truncation in a row means the notice did not land, and looping on it
 * would spend the whole round generating responses nobody ever sees.
 *
 * `correct` — the content was complete but the JSON escaping was not, which the raw output
 * is exactly what is needed to fix.
 */
export function classifyLlmFailure(llmError, lastTurnTruncated) {
  if (llmError?.isTruncated)  return lastTurnTruncated ? 'fail' : 'reask';
  if (llmError?.isParseError && llmError.rawOutput) return 'correct';
  return 'fail';
}

// Sent in place of the cut-off response, not alongside it — the severed text is never
// echoed back, since its length is the problem. States what happened, what survived, and
// that the work can be split; how to split it is the pacing instruction's business.
const TRUNCATION_NOTICE =
  'Your previous response reached the output limit before it was finished, so none of it ' +
  'was recorded and this is the same question again. Nothing else was lost — the ' +
  'conversation above is intact, and only that one unfinished response is gone. Keep this ' +
  'response short enough to complete. If what you were producing does not fit, produce the ' +
  'part that does, say what remains, and take the rest on the next turn.';

async function notifyLifetimeCeiling(session, callback, traceId, count) {
  console.warn('proc/minds-eye: session at/over lifetime turn ceiling', { sessionId: session.id, count, traceId });
  if (callback) {
    await enqueueCallback(callback, {
      type:      'HUMAN_NOTIFICATION',
      traceId,
      message:   `This session has run ${count} turns in total — that's unusually long. Please start a fresh session rather than continuing this one.`,
      sessionId: session.id,
    });
  }
}

async function runReasoningLoop({ session, prefs, systemPrompt, layer1Context, layer2Context, workingHistory, callback, traceId, currentTurnCount, currentActionCount, currentSeq, threadTs, postContinueGateAfterRespond = false, afterTruncation = false }) {
  if (currentTurnCount >= prefs.max_lifetime_turns) {
    await notifyLifetimeCeiling(session, callback, traceId, currentTurnCount);
    return;
  }

  const toolDefs = await loadToolDefinitions(traceId);
  if (!toolDefs) {
    // Ending the round with a real message beats running tool-less: a Novia with no tools
    // can only talk, and the user would have no way to tell that from a bad answer.
    if (callback) {
      await enqueueCallback(callback, {
        type:      'HUMAN_NOTIFICATION',
        traceId,
        message:   `Could not load the tool catalog, so this round was not started. Check the minds_eye_tool_schemas system context row.\n\n_Session ${session.id}_`,
        sessionId: session.id,
      });
    }
    return;
  }

  // Everything constant for the round goes in `instructions`, which is cached and read back
  // at a tenth of write price on every later turn. What must NOT go here is anything that
  // changes per turn: `instructions` sits ahead of the whole transcript, so a change to it
  // invalidates the round's entire prefix.
  const roundInstructions = [systemPrompt, layer1Context, layer2Context, STANDING_INSTRUCTION]
    .filter(Boolean)
    .join('\n\n---\n\n');

  // Rebuilt once, from what is persisted. From here the array only ever grows, and it grows
  // by appending the gateway's own returned items — that is what earns the prefix credit.
  let input = toInputItems(workingHistory);

  let turnCount      = currentTurnCount;  // cumulative lifetime tally — never reset, persisted
  let turnsThisRound  = 0;                // per-invocation budget — always starts fresh
  let actionCount     = currentActionCount;
  let seq             = currentSeq;
  let responded       = false;
  let earlyExit       = false;
  // Carried into the next message when a turn was cut off — across a round boundary too: a round
  // that ended before the re-ask hands it to the next through its continue gate (afterTruncation).
  let truncationNotice = afterTruncation ? TRUNCATION_NOTICE : null;
  let lastTurnTruncated = false;
  const roundStart   = Date.now();
  let longestTurnMs  = 0;
  let budgetExhausted = false;

  // The turn's open call, so each dispatch branch can close it with the tool's result.
  let activeCall = null;
  const recordToolOutput = (result) => {
    if (!activeCall) return;
    input.push({
      type:    'function_call_output',
      call_id: activeCall.call_id,
      // `seq` is the entry this result was just persisted under — the same number the rebuild
      // reads back off the row, so both renderings of a capped result are byte-identical.
      output:  capOutput(JSON.stringify(result ?? null), seq, activeCall.name),
    });
  };

  while (turnsThisRound < prefs.turn_limit) {
    // Stop before starting a turn there is no room to finish. Ending here is a clean exit
    // down the same path the turn limit uses — turnCount persisted, continue gate posted —
    // rather than the invocation dying mid-call with nothing written.
    if (roundBudgetExhausted(Date.now() - roundStart, longestTurnMs, prefs.round_budget_ms)) {
      console.info('proc/minds-eye: round budget reached — ending round', {
        sessionId:     session.id,
        turnsThisRound,
        elapsedMs:     Date.now() - roundStart,
        longestTurnMs,
        budgetMs:      prefs.round_budget_ms,
        traceId,
      });
      budgetExhausted = true;
      break;
    }

    const turnStart = Date.now();

    // A notice is the one thing that has to arrive as a user turn: it follows a call that
    // never completed, so there is no call_id to attach it to. That costs this turn's prefix
    // credit and only this turn's — an accepted trade, since re-asks are rare.
    if (truncationNotice) {
      input.push({ role: 'user', content: truncationNotice });
      truncationNotice = null;
    }

    let turn;
    try {
      turn = await callLlmWithTools(prefs.model, roundInstructions, input, toolDefs, traceId, prefs.max_output_tokens);
      lastTurnTruncated = false;
    } catch (llmError) {
      // The old 'correct' branch is gone with the JSON contract it served: callLlmWithTools
      // parses nothing, so it cannot raise a parse error. Malformed arguments now come back
      // as a successful call and are answered below, on the chain, for free.
      if (classifyLlmFailure(llmError, lastTurnTruncated) === 'reask') {
        console.warn('proc/minds-eye: response truncated at output ceiling — re-asking', {
          traceId,
          maxOutputTokens: prefs.max_output_tokens,
        });
        truncationNotice  = TRUNCATION_NOTICE;
        lastTurnTruncated = true;
        longestTurnMs   = Math.max(longestTurnMs, Date.now() - turnStart);
        turnCount      += 1;
        turnsThisRound += 1;
        continue;
      }

      console.error('proc/minds-eye: LLM call failed', { traceId, error: llmError.message });
      if (callback) await enqueueCallback(callback, buildFailureNotification(session.id, traceId, llmError));
      earlyExit = true;
      break;
    }

    // The model's own items go on the chain before anything it asked for is executed —
    // they are what the next turn reads back from cache.
    const turnItems = turn.output.map(item => ({ ...item }));
    input.push(...turnItems);

    // A turn may carry SEVERAL tool calls. The model is free to ask for two independent
    // reads at once, and when it does that is cheaper than two turns, not a mistake to
    // suppress. But every call it makes has to come back with a result: an unpaired call
    // is a 400 from the gateway, which is exactly how this loop first failed in prod
    // (session 1130 — two parallel search_domain_help calls, one result returned).
    const calls = turn.output.filter(o => o.type === 'function_call');

    // Items that are not calls — reasoning, a message block — ride with the first call's
    // entry, so a rebuilt transcript keeps them ahead of it in the order the gateway sent.
    const leadingItems = turn.output.filter(o => o.type !== 'function_call').map(i => ({ ...i }));

    // Measured across the whole turn — the budget check cares what a turn costs in wall
    // clock, not how many tool calls it asked for.
    longestTurnMs = Math.max(longestTurnMs, Date.now() - turnStart);

    // A turn costs exactly 1 regardless of how many calls it carries: the cost is the LLM
    // round trip, and parallel calls are one round trip.
    turnCount += 1;
    turnsThisRound += 1;

    // The top-of-function check only stops a *new* round from starting — a
    // round already in progress could still push turnCount past the ceiling
    // before turn_limit naturally ends it. Stop here too, before any of this
    // iteration's branches try to persist turnCount (chk_pgc_session_turn_ceiling
    // would reject anything over 100).
    if (turnCount >= prefs.max_lifetime_turns) {
      await notifyLifetimeCeiling(session, callback, traceId, turnCount);
      earlyExit = true;
      break;
    }

    if (calls.length === 0 && !turn.text) {
      console.error('proc/minds-eye: turn produced neither a tool call nor text', { traceId });
      if (callback) await enqueueCallback(callback, buildFailureNotification(session.id, traceId, new Error('empty turn')));
      earlyExit = true;
      break;
    }

    // Answered in prose without calling respond. Treat it as the reply it plainly is,
    // rather than failing the round on a technicality the user would never see.
    const decisions = calls.length > 0
      ? calls.map(call => ({ call, args: call.arguments }))
      : [{ call: null, args: null, textReply: turn.text }];

    if (calls.length === 0) {
      console.info('proc/minds-eye: text reply with no tool call — treating as respond', { traceId });
    }

    // 'next' — carry on to the next call; 'break' — the round ends here.
    let control = 'next';

    for (const [callIndex, entry] of decisions.entries()) {
      activeCall = entry.call;

      // Only the first call of a turn carries the turn's non-call items.
      const entryItems = entry.call
        ? (callIndex === 0 ? [...leadingItems, { ...entry.call }] : [{ ...entry.call }])
        : [];

      let decision;
      if (entry.call) {
        let args;
        try {
          args = JSON.parse(entry.args);
        } catch {
          // Answer the malformed call as its own tool result. This keeps the chain intact
          // and costs nothing, where a correction prompt used to cost a whole extra LLM
          // call. The other calls in this turn still run — one bad argument string is not
          // a reason to drop work the model correctly asked for.
          console.warn('proc/minds-eye: tool arguments would not parse — returning the error', {
            action: entry.call.name, traceId,
          });
          // Persisted like any tool entry, so the rebuild replays the malformed call and its
          // error exactly as this round sent them.
          const parseErrorEntry = unparseableCallEntry(entry.call.name, entryItems, turnCount);
          await insertRow('PGC_SessionEntry', {
            session_id:      session.id,
            sequence_number: seq,
            role:            'tool',
            content:         parseErrorEntry,
          });
          recordToolOutput(UNPARSEABLE_ARGUMENTS_RESULT);
          workingHistory.push({ role: 'tool', content: parseErrorEntry, sequence_number: seq });
          seq += 1;
          activeCall = null;
          continue;
        }
        const { reasoning, message, advisory, ...params } = args;
        decision = { action: entry.call.name, params, reasoning, message, advisory };
      } else {
        decision = { action: 'respond', params: {}, message: entry.textReply };
      }

      const { action, params = {}, reasoning, message, advisory } = decision;

      if (action === 'respond') {
        // `items` carries the gateway's own function_call for this respond, exactly as every
        // tool entry does. A typed follow-up becomes that call's output on rebuild, so the
        // resumed round appends rather than ending on a user item — see toInputItems.
        const questions = normaliseQuestions(params.questions);
        const assistantContent = JSON.stringify({ action: 'respond', message, reasoning, advisory, ...(questions.length ? { questions } : {}), items: entryItems, turn: turnCount });
        await insertRow('PGC_SessionEntry', {
          session_id:      session.id,
          sequence_number: seq,
          role:            'assistant',
          content:         assistantContent,
        });

        await updateRows('PGC_Session',
          [{ column: 'id', op: 'eq', value: session.id }],
          { minds_eye_turn_count: turnCount, callback: keptCallback(session.callback, callback) }
        );

        if (callback) {
          let replyText = message ?? '(no message)';
          // Slack requires ``` to be on its own line; normalize before sending.
          replyText = replyText.replace(/([^\n])(`{3})/g, '$1\n$2').replace(/(`{3})([^\n])/g, '$1\n$2');
          if (advisory && prefs.advisory_level !== 'off') {
            replyText += `\n\n---\n_Advisory: ${advisory}_`;
          }
          replyText += `\n\n_Session ${session.id}_`;
          await enqueueCallback(callback, {
            type:      'HUMAN_NOTIFICATION',
            format:    'markdown',
            traceId,
            message:   replyText,
            queryId:   session.query_id,
            sessionId: session.id,
            invitesReply: true,
            ...(questions.length ? { questions } : {}),
          });
        }

        responded = true;
        console.info('proc/minds-eye: responded', { sessionId: session.id, traceId, turns: turnCount });
        control = 'break';
        break;

      } else if (params.sandbox === true && SANDBOXABLE_TOOLS.has(action)) {
        // The sandbox, not household data: ungated and uncounted, whatever the tool is outside it.
        const sbResult = await executeInSandbox(action, params, traceId, session);
        const sbEntry  = JSON.stringify({ tool: action, params, result: sbResult, items: entryItems, turn: turnCount });
        await insertRow('PGC_SessionEntry', { session_id: session.id, sequence_number: seq, role: 'tool', content: sbEntry });
        recordToolOutput(sbResult);
        workingHistory.push({ role: 'tool', content: sbEntry, sequence_number: seq });
        seq += 1;
        await notifyTurnProgress({ callback, sessionId: session.id, traceId, turn: turnCount, action, reasoning, result: sbResult });
        console.info('proc/minds-eye: sandbox tool executed', { action, sessionId: session.id, traceId });

      } else if (TEST_TOOLS.has(action)) {
        const testResult = await executeTestTool(action, params, traceId);
        const testEntry  = JSON.stringify({ tool: action, params, result: testResult, items: entryItems, turn: turnCount });
        await insertRow('PGC_SessionEntry', { session_id: session.id, sequence_number: seq, role: 'tool', content: testEntry });
        recordToolOutput(testResult);
        workingHistory.push({ role: 'tool', content: testEntry, sequence_number: seq });
        seq += 1;
        await notifyTurnProgress({ callback, sessionId: session.id, traceId, turn: turnCount, action, reasoning, result: testResult });
        console.info('proc/minds-eye: test tool executed', { action, sessionId: session.id, traceId });

      } else if (WAITING_TOOLS.has(action) && (action !== 'run_workflow' || params.test === true)) {
        // Sets a test run moving and waits: the round ends on an open call, and the run's next
        // gate, completion or failure becomes its result when the run wakes the session
        // (handleRunEvent). The call is recorded before the run is touched, so nothing the run
        // does can arrive before she is waiting for it.
        const pend = async (runId, sinceStepId) => {
          const pendingEntry = JSON.stringify({ tool: '__pending__', action, params, runId, sinceStepId, items: entryItems, turn: turnCount });
          await insertRow('PGC_SessionEntry', { session_id: session.id, sequence_number: seq, role: 'tool', content: pendingEntry });
          workingHistory.push({ role: 'tool', content: pendingEntry, sequence_number: seq });
          seq += 1;
        };
        const limit = prefs.max_test_events ?? 40;
        const started = countTestEvents(workingHistory) >= limit
          ? { error: `This session has used its ${limit} test events. Call end_test and report what you have.` }
          : action === 'answer_gate'          ? await startAnswerGate(params, session, traceId, pend)
          : action === 'replay_run'           ? await startReplayRun(params, session, callback, traceId, threadTs, pend)
          : action === 'resolve_replay_break' ? await startResolveBreak(params, session, traceId, pend)
          :                                     await startTestRun(params, session, callback, traceId, threadTs, pend);

        if (started.waiting) {
          await updateRows('PGC_Session', [{ column: 'id', op: 'eq', value: session.id }], { minds_eye_turn_count: turnCount });
          await notifyTurnProgress({ callback, sessionId: session.id, traceId, turn: turnCount, action, reasoning, result: started });
          console.info('proc/minds-eye: waiting on test run', { action, sessionId: session.id, traceId });
          earlyExit = true;
          control = 'break';
          break;
        }

        // Refused, or failed before anything happened: answered now. Same tool name as any
        // open call it follows, so a rebuild reads it as that call's output.
        const failedEntry = JSON.stringify({ tool: action, params, result: started, items: entryItems, turn: turnCount });
        await insertRow('PGC_SessionEntry', { session_id: session.id, sequence_number: seq, role: 'tool', content: failedEntry });
        recordToolOutput(started);
        workingHistory.push({ role: 'tool', content: failedEntry, sequence_number: seq });
        seq += 1;

      } else if (READ_TOOLS.has(action)) {
        const toolResult = await executeReadTool(action, params, traceId, session);
        const toolEntry  = JSON.stringify({ tool: action, params, result: toolResult, items: entryItems, turn: turnCount });

        await insertRow('PGC_SessionEntry', {
          session_id:      session.id,
          sequence_number: seq,
          role:            'tool',
          content:         toolEntry,
        });

        recordToolOutput(toolResult);
        workingHistory.push({ role: 'tool', content: toolEntry, sequence_number: seq });
        seq += 1;

        await notifyTurnProgress({ callback, sessionId: session.id, traceId, turn: turnCount, action, reasoning, result: toolResult });
        console.info('proc/minds-eye: read tool executed', { action, sessionId: session.id, traceId });

      } else if (HOUSEKEEPING_TOOLS.has(action)) {
        const enrichedParams = action === 'write_memory'
          ? { ...params, scope: mergeMemoryScope(deriveScope(workingHistory), params.scope) }
          : params;
        const hkResult = await executeWriteTool(action, enrichedParams, traceId);
        const hkEntry  = JSON.stringify({ tool: action, params: enrichedParams, result: hkResult, items: entryItems, turn: turnCount });

        await insertRow('PGC_SessionEntry', {
          session_id:      session.id,
          sequence_number: seq,
          role:            'tool',
          content:         hkEntry,
        });

        recordToolOutput(hkResult);
        workingHistory.push({ role: 'tool', content: hkEntry, sequence_number: seq });
        seq += 1;

        await notifyTurnProgress({ callback, sessionId: session.id, traceId, turn: turnCount, action, reasoning, result: hkResult });
        console.info('proc/minds-eye: housekeeping tool executed', { action, sessionId: session.id, traceId });

      } else if (INLINE_WRITE_TOOLS.has(action)) {
        if (actionCount >= prefs.max_actions_per_session) {
          await postContinueGate({ sessionId: session.id, callback, traceId, atSeq: seq - 1, reason: 'action_limit' });
          earlyExit = true;
          control = 'break';
          break;
        }

        const writeResult = await executeWriteTool(action, params, traceId);
        const writeEntry  = JSON.stringify({ tool: action, params, result: writeResult, items: entryItems, turn: turnCount });

        await insertRow('PGC_SessionEntry', {
          session_id:      session.id,
          sequence_number: seq,
          role:            'tool',
          content:         writeEntry,
        });

        actionCount += 1;
        await updateRows('PGC_Session',
          [{ column: 'id', op: 'eq', value: session.id }],
          { minds_eye_action_count: actionCount }
        );

        recordToolOutput(writeResult);
        workingHistory.push({ role: 'tool', content: writeEntry, sequence_number: seq });
        seq += 1;

        await notifyTurnProgress({ callback, sessionId: session.id, traceId, turn: turnCount, action, reasoning, result: writeResult });
        console.info('proc/minds-eye: write tool executed', { action, sessionId: session.id, traceId });

      } else if (GATED_WRITE_TOOLS.has(action)) {
        // Refused before the gate, not at it — the loop continues so the next turn can
        // correct, instead of ending the round on a decision nobody gets to make.
        const refusal = await preGateRefusal(action, params, traceId);
        if (refusal) {
          const refusalEntry = JSON.stringify({ tool: action, params, result: refusal, items: entryItems, turn: turnCount });

          await insertRow('PGC_SessionEntry', {
            session_id:      session.id,
            sequence_number: seq,
            role:            'tool',
            content:         refusalEntry,
          });

          recordToolOutput(refusal);
          workingHistory.push({ role: 'tool', content: refusalEntry, sequence_number: seq });
          seq += 1;

          // No progress line: this is a failed attempt about to be corrected, which is the
          // case notifyTurnProgress deliberately stays quiet about.
          console.info('proc/minds-eye: gated write refused before gate', {
            action,
            sessionId: session.id,
            issueCount: refusal.issues?.length ?? 0,
            traceId,
          });
          continue;
        }

        if (actionCount >= prefs.max_actions_per_session) {
          await postContinueGate({ sessionId: session.id, callback, traceId, atSeq: seq - 1, reason: 'action_limit' });
          earlyExit = true;
          control = 'break';
          break;
        }

        await postActionGate({ session, action, params, items: entryItems, turn: turnCount, callback, traceId, currentTurnCount: turnCount, currentSeq: seq });
        earlyExit = true;
        control = 'break';
        break;

      } else if (TRIGGER_TOOLS.has(action)) {
        const triggerResult = await executeTriggerTool(action, params, callback, traceId, threadTs);
        const triggerEntry  = JSON.stringify({ tool: action, params, result: triggerResult, items: entryItems, turn: turnCount });

        await insertRow('PGC_SessionEntry', {
          session_id:      session.id,
          sequence_number: seq,
          role:            'tool',
          content:         triggerEntry,
        });

        recordToolOutput(triggerResult);
        workingHistory.push({ role: 'tool', content: triggerEntry, sequence_number: seq });
        seq += 1;

        await notifyTurnProgress({ callback, sessionId: session.id, traceId, turn: turnCount, action, reasoning, result: triggerResult });
        console.info('proc/minds-eye: trigger tool executed', { action, sessionId: session.id, traceId });

      } else {
        console.warn('proc/minds-eye: unknown action', { action, traceId });
        if (callback) {
          await enqueueCallback(callback, {
            type:    'HUMAN_NOTIFICATION',
            traceId,
            message: `Agent returned unknown action: ${action}. Reasoning: ${reasoning ?? '(none)'}`,
            sessionId: session.id,
          });
        }
        earlyExit = true;
        control = 'break';
        break;
      }
      }

    if (control === 'break') break;
  }

  if ((!responded && !earlyExit) || (responded && postContinueGateAfterRespond)) {
    // A round that ends WITHOUT responding never persisted its turns: minds_eye_turn_count
    // is written on respond and at the action gate, and neither happens here. So every
    // turn-limit and budget exit was invisible to max_lifetime_turns — a session could
    // burn turns the lifetime ceiling never counted, one continue at a time, which is the
    // exact leak that ceiling exists to stop. Safe to write: the in-loop ceiling check
    // breaks with earlyExit before turnCount could exceed the DB constraint.
    await updateRows('PGC_Session',
      [{ column: 'id', op: 'eq', value: session.id }],
      { minds_eye_turn_count: turnCount, callback: keptCallback(session.callback, callback) }
    );

    if (turnCount >= prefs.max_lifetime_turns) {
      await notifyLifetimeCeiling(session, callback, traceId, turnCount);
    } else {
      await postContinueGate({
        sessionId: session.id, callback, traceId, atSeq: seq - 1,
        reason:    continueGateReason({ responded, budgetExhausted, cutOff: truncationNotice !== null }),
        afterTruncation: truncationNotice !== null,
      });
    }
  }
}

// ---------------------------------------------------------------------------
// Per-turn progress line
//
// A build runs for many turns during which the only visible tool output is a
// gate or the final reply — from Slack it reads as silence. Every decision
// already carries `reasoning`, which until now went only to CloudWatch, so
// surfacing it costs no extra tokens: one notification per turn, no second
// model call.
//
// Only successful turns are reported. A tool call that came back with an error
// is an attempt the agent is about to correct, and narrating both the malformed
// request and the corrected one describes flailing rather than progress. The
// error still reaches the model through the tool result, which is what has to
// act on it.
//
// `respond` and gated writes post nothing here — each already produces the
// message the user is meant to read, and a progress line in front of it is noise.
// ---------------------------------------------------------------------------

export function turnSucceeded(result) {
  if (!result || typeof result !== 'object') return true;   // no result object = nothing failed
  if (result.error) return false;
  if (result.success === false) return false;
  return true;
}

/**
 * The tool part of a progress line.
 *
 * A recall page is labelled with what it pages. `read_session_entry` alone reads as "looking
 * at the conversation", while the entry is usually a stored tool result — session 1211's
 * pages of a PGC_StepType query were reported beside reasoning about step type contracts,
 * which was accurate and read as a contradiction. Pure, and exported for tests.
 */
export function describeTurnAction(action, result) {
  if (action !== 'read_session_entry' || typeof result?.total_chars !== 'number') return `\`${action}\``;
  const n    = v => Number(v).toLocaleString('en-US');
  const what = result.tool ? `saved \`${result.tool}\` result` : 'saved message';
  const end  = result.offset + result.returned_chars;
  return `\`${action}\` · ${what} (entry ${result.sequence}), characters ${n(result.offset)}–${n(end)} of ${n(result.total_chars)}`;
}

async function notifyTurnProgress({ callback, sessionId, traceId, turn, action, reasoning, result }) {
  if (!callback) return;
  if (!turnSucceeded(result)) {
    console.info('proc/minds-eye: turn not reported — tool returned an error', { action, turn, traceId });
    return;
  }

  const detail = String(reasoning ?? '').trim();
  const label  = describeTurnAction(action, result);
  const line   = detail
    ? `_Turn ${turn} · ${label}_ — ${detail}`
    : `_Turn ${turn} · ${label}_`;

  // The line for a reader, and its parts as facts beside it (decision T): the web groups a
  // turn's calls by `turn` and never parses the text; Slack draws `message` alone.
  await enqueueCallback(callback, {
    type:      'HUMAN_NOTIFICATION',
    format:    'markdown',
    traceId,
    message:   line,
    sessionId,
    turn,
    call:      label,
    ...(detail ? { detail } : {}),
  });
}

// ---------------------------------------------------------------------------
// Post an action gate — stores __pending__ entry, posts HUMAN_GATE
// ---------------------------------------------------------------------------

export function gateButtonConfig(action, params = {}) {
  if (action === 'delete_data')          return { confirmLabel: 'Delete', confirmStyle: 'danger' };
  if (action === 'drop_table')           return { confirmLabel: 'Drop',   confirmStyle: 'danger' };
  if (action === 'drop_view')            return { confirmLabel: 'Drop',   confirmStyle: 'danger' };
  if (action === 'create_view')          return { confirmLabel: 'Create', confirmStyle: null };
  // A workflow change can be approved with a test: the second approval applies it and asks her to
  // plan one (sop_test_cycle). Not offered for a test copy, which is never gated.
  if (action === 'register_workflow')    return { confirmLabel: 'Register', confirmStyle: null, testLabel: 'Register and test' };
  if (action === 'propose_workflow_fix') return { confirmLabel: 'Apply',  confirmStyle: null, testLabel: 'Apply and test' };
  if (action === 'propose_page_change' || action === 'propose_entity_fix') return { confirmLabel: 'Apply', confirmStyle: null };
  if (action === 'propose_schema_fix') {
    const isDrop = schemaOperations(params).some(op => op.operation === 'dropColumn');
    return { confirmLabel: isDrop ? 'Drop' : 'Apply', confirmStyle: isDrop ? 'danger' : null };
  }
  return                                        { confirmLabel: 'Approve', confirmStyle: null };
}

async function postActionGate({ session, action, params, items, turn, callback, traceId, currentTurnCount, currentSeq }) {
  const { confirmLabel, confirmStyle, testLabel } = gateButtonConfig(action, params);
  const gateText = withTestPlan(await buildGateText(action, params, traceId), params, testLabel);

  await insertRow('PGC_SessionEntry', {
    session_id:      session.id,
    sequence_number: currentSeq,
    role:            'tool',
    content:         JSON.stringify({ tool: '__pending__', action, params, items, turn }),
  });

  await updateRows('PGC_Session',
    [{ column: 'id', op: 'eq', value: session.id }],
    { minds_eye_turn_count: currentTurnCount }
  );

  if (callback) {
    await enqueueCallback(callback, {
      type:         'HUMAN_GATE',
      gate_type:    'minds_eye_gate',
      sessionId:    session.id,
      atSeq:        currentSeq,
      dialog:       { fields: [{ type: 'typography', value: gateText }] },
      confirmLabel,
      confirmStyle,
      ...(testLabel ? { testLabel } : {}),
      traceId,
    });
  }

  console.info('proc/minds-eye: gated action posted', { action, sessionId: session.id, traceId });
}

// ---------------------------------------------------------------------------
// PGC_IntentMap rows for a newly registered workflow — one row per phrase
// (the Sprint 7 shape), plus the workflow's own name, since the phrase a user is
// most likely to type is the thing the workflow is called. `source` records which
// of the two a row came from. Pure — exported for test.
// ---------------------------------------------------------------------------

export function buildIntentMapRows(name, intentPhrases = [], workflowId = null) {
  const seen    = new Set([name]);
  const phrases = [{ pattern: name, source: 'name' }];

  for (const raw of Array.isArray(intentPhrases) ? intentPhrases : []) {
    if (typeof raw !== 'string') continue;
    const pattern = raw.trim();
    if (!pattern || seen.has(pattern)) continue;
    seen.add(pattern);
    phrases.push({ pattern, source: 'auto' });
  }

  return phrases.map(({ pattern, source }) => ({
    pattern,
    intent_category: name,
    action_type:     'workflow',
    workflow_id:     workflowId,
    source,
  }));
}

/**
 * Fill in intent_keywords from the invocation phrases when the caller omitted them.
 *
 * Pass 1 matches an exact PGC_IntentMap pattern; Pass 2 scans intent_keywords for a
 * word-boundary hit anywhere in the input. A workflow registered with no keywords cannot
 * win a scan it is nominally part of — matchWorkflowByKeywords builds its candidate set
 * as `r.domain === domain || r.domain === null`, so the generic CRUD workflows compete
 * inside every domain, and update_entity claims "update", "edit", "modify", "change".
 * Any phrasing Pass 1 does not cover exactly then lands on the generic row editor rather
 * than the purpose-built workflow. Workflow 357 is the specimen.
 *
 * The phrases are already in the same call and a phrase reads as a keyword unchanged, so
 * an omitted field is derived rather than left null. Supplied keywords always win: this
 * fills a gap, it does not overrule a decision.
 */
export function deriveIntentKeywords(intentPhrases = [], intentKeywords = null) {
  if (Array.isArray(intentKeywords) && intentKeywords.length > 0) return intentKeywords;

  const seen    = new Set();
  const derived = [];
  for (const raw of Array.isArray(intentPhrases) ? intentPhrases : []) {
    if (typeof raw !== 'string') continue;
    const phrase = raw.trim();
    const key    = phrase.toLowerCase();
    if (!phrase || seen.has(key)) continue;
    seen.add(key);
    derived.push(phrase);
  }
  return derived.length > 0 ? derived : null;
}

/**
 * Apply an add/remove delta to an alias list.
 *
 * Case-insensitive throughout: a user who types a phrase differently the second time means
 * the same phrase. `protect` is never removed — for a workflow that is its own name, the
 * row buildIntentMapRows seeds and /help falls back to when nothing friendlier exists.
 * Order is preserved, additions land at the end, and the result carries no duplicates.
 */
export function applyAliasDelta(current = [], { add = [], remove = [] } = {}, protect = null) {
  const clean      = v => (typeof v === 'string' ? v.trim() : '');
  const key        = v => clean(v).toLowerCase();
  const removeSet  = new Set((Array.isArray(remove) ? remove : []).map(key).filter(Boolean));
  const protectKey = key(protect);

  const seen = new Set();
  const out  = [];
  const push = (v) => {
    const t = clean(v);
    if (!t || seen.has(key(t))) return;
    seen.add(key(t));
    out.push(t);
  };

  for (const v of Array.isArray(current) ? current : []) {
    if (removeSet.has(key(v)) && key(v) !== protectKey) continue;
    push(v);
  }
  for (const v of Array.isArray(add) ? add : []) push(v);
  return out;
}

// ---------------------------------------------------------------------------
// Validation shared by the register_workflow gate and its write
//
// The gate tells the user whether the array validates; the write refuses if it
// does not. Both need the same verdict, and deriving it twice is how a gate ends
// up promising something the write then declines to do.
// ---------------------------------------------------------------------------

async function simulateForRegistration(steps, traceId) {
  const result = runSimulation({
    steps,
    mockOutputs:       null,
    simulationPaths:   null,
    stepTypeContracts: await loadStepTypeContracts(traceId),
    traceId,
  });
  return {
    passed:        result.passed,
    error_summary: result.error_summary,
    // Every level that can fail the verdict contributes its issues. The smoke test was
    // missing, so a run whose ONLY failure was L2b reported `issues: []` — the narrative
    // in error_summary carried the defect while the structured field said there wasn't
    // one. Seen live: session 1121 at 10:12:13, routing matrix green, smoke test red,
    // issueCount 0.
    issues: [
      ...(result.shape_analysis?.issues  ?? []),
      ...(result.static_analysis?.issues ?? []),
      ...(result.routing_matrix?.issues  ?? []),
      ...(result.smoke_test?.issues      ?? []),
    ],
  };
}

/**
 * A refusal that is already decided does not need a human to confirm it.
 *
 * `register_workflow` re-runs the same simulation at execution and refuses anything that
 * fails, so a failing array can only ever produce one outcome. Posting the gate anyway
 * asked the user to approve something guaranteed to fail — and, because a gate ends the
 * round, it stopped Novia on a defect she could have corrected on the very next turn
 * (session 1121: 23 steps, every one missing its `step` key, sent for approval).
 *
 * Returning the issues as a tool result instead keeps the loop running and hands her the
 * same list the executor would have. The gate stays what it is for: deciding whether a
 * *valid* workflow should exist.
 *
 * Returns null when there is nothing decided yet — including for shape errors the executor
 * reports better than a simulation would, and for every other gated write, whose outcome
 * genuinely is the human's to determine.
 */
export async function preGateRefusal(action, params, traceId) {
  const planRefusal = testPlanRefusal(params);
  if (planRefusal) return planRefusal;

  if (action === 'register_workflow' || action === 'propose_workflow_fix') {
    const problem = displayProblem(params?.display) ?? (action === 'propose_workflow_fix' ? descriptionProblem(params?.description) : null);
    if (problem) return { error: `${problem} — nothing was written, and it was not sent for approval.` };
  }

  if (action === 'register_workflow') {
    const steps = params?.steps;
    if (!Array.isArray(steps) || steps.length === 0) return null;

    const sim = await simulateForRegistration(steps, traceId);
    if (sim.passed) return null;

    return {
      error:      'Workflow failed validation — not registered, and not sent for approval. Correct the steps and simulate again.',
      validation: sim.error_summary,
      issues:     sim.issues,
    };
  }

  // The repair path had no validation gate at either end: nothing here, and no runSimulation
  // in the write. A workflow could be edited into a state register_workflow would have
  // refused outright, which is the wrong way round — the array being changed is already live.
  if (action === 'propose_workflow_fix') {
    const resolved = await resolveProposedSteps(params);
    if (resolved.error) return resolved;
    if (!Array.isArray(resolved.merged) || resolved.merged.length === 0) return null;

    const sim = await simulateForRegistration(resolved.merged, traceId);
    if (sim.passed) return null;

    return {
      error:      'The merged workflow fails validation — nothing was written, and it was not sent for approval. Correct the patch and simulate again.',
      validation: sim.error_summary,
      issues:     sim.issues,
      ...mergeOutcome(resolved.mergeReport, resolved.merged),
    };
  }

  if (action === 'propose_schema_fix') return schemaOperationsRefusal(params);

  if (action === 'delete_data') return directWriteRefusal(action, params);

  if (action === 'propose_page_change') {
    const prepared = await preparePage(params?.pageKey, pageBody(params));
    return prepared.refusal ? pageRefusal(prepared.refusal) : null;
  }

  if (action === 'propose_entity_fix') {
    const checked = await checkEntityFix(params);
    return checked.error ? checked : null;
  }

  return null;
}

// ---------------------------------------------------------------------------
// propose_page_change and propose_entity_fix (docs/arch-minds-eye.md §4.2)
// ---------------------------------------------------------------------------

/** The page editor's save body from her call: the page whole. */
function pageBody(params = {}) {
  const { baseVersion, title, after, panels } = params;
  return { baseVersion, title, after, panels };
}

/** A refused page save, told to her: the save's own code and detail, and that nothing was written. */
function pageRefusal({ status, body }, { approved = false } = {}) {
  const why = {
    page_moved:   'the page moved since you read it — read_pages again and send its latest version as baseVersion',
    page_exists:  'a page with this key exists — send its latest version as baseVersion to change it, or choose another key',
    invalid_page: 'the page fails its contract (sop_page_config) — correct every problem and send the whole page again',
  }[body.error] ?? body.message ?? body.error;
  return { ...body, code: body.error, status, error: `${approved ? 'Approved, but not written' : 'Not sent for approval — nothing was written'}: ${why}.` };
}

/** Every entity and the PGD tables, as entityJoinProblems reads them. */
async function readEntityRegistry() {
  const [entities, tables] = await Promise.all([
    getRows('PGC_EntitySchema', [], 'entity_name ASC', 1000, undefined, ['id', 'entity_name', 'domain', 'root_table', 'joins', 'aggregations']),
    getRows('PGC_Schema', [{ column: 'target', op: 'eq', value: 'pgd' }], undefined, 1000, undefined, ['table_name', 'columns', 'foreign_keys']),
  ]);
  if (entities.truncated || tables.truncated) throw new Error('the registry read was cut short — nothing checked');
  return { entities: entities.rows ?? [], tables: tables.rows ?? [] };
}

/** An entity fix checked against the registry: the entity as it is, and as proposed, or why not. */
async function checkEntityFix(params = {}) {
  const { entityName, joins, aggregations } = params;
  if (!entityName || !Array.isArray(joins) || !Array.isArray(aggregations)) {
    return { error: 'entityName, joins and aggregations are required — the joins and aggregations whole, as they should be. Nothing was written.' };
  }
  const { entities, tables } = await readEntityRegistry();
  const entity = entities.find(e => e.entity_name === entityName);
  if (!entity) return { error: `No entity "${entityName}" in PGC_EntitySchema. Nothing was written.` };
  const proposed = { ...entity, joins, aggregations };
  const { problems, joins: relations } = entityJoinProblems(proposed, tables);
  if (problems.length) return { error: 'Not sent for approval — nothing was written: the entity would still fail its reads. Correct these and send it again.', problems };
  return { entity, proposed, relations };
}

/** Novia's notification that a page was written, with the fact the web draws it again by (arch-web-app.md §4.5). */
async function notifyPageChanged(callback, sessionId, result, traceId) {
  if (!callback || !result?.success) return;
  await enqueueCallback(callback, {
    type:        'HUMAN_NOTIFICATION',
    format:      'markdown',
    traceId,
    message:     `Page \`${result.pageKey}\` saved as v${result.version}.`,
    sessionId,
    pageChanged: { pageKey: result.pageKey, version: result.version },
  });
}

// ---------------------------------------------------------------------------
// propose_schema_fix — one operation, or an ordered list of them under one approval
// ---------------------------------------------------------------------------

const SCHEMA_OPERATIONS = new Set(['addColumn', 'modifyColumn', 'dropColumn', 'modifyConstraint', 'dropConstraint']);

/**
 * The operations a propose_schema_fix call asks for, in order. A schema change is usually a
 * sequence (a column, then its CHECK), and one approval per operation stopped the session at
 * each: session 1307 took four for two columns. `operations` is that sequence, as a migration
 * lists it; an operation without its own tableName takes the call's. Without `operations`,
 * the call itself is the one operation. Pure — exported for test.
 *
 * @param {object} params  The call's params
 * @returns {Array<object>} [{ operation, tableName, ...fields }]
 */
export function schemaOperations(params = {}) {
  const { operations, ...single } = params ?? {};
  if (!Array.isArray(operations)) return [single];
  return operations.map(op => ({ ...op, tableName: op?.tableName ?? params.tableName }));
}

/**
 * Why a propose_schema_fix call cannot be sent for approval, or null when it can. Refused
 * before the gate, so the user is never asked to approve a change that cannot run. Pure.
 *
 * @param {object} params
 * @returns {object|null}
 */
export function schemaOperationsRefusal(params = {}) {
  const ops = schemaOperations(params);
  if (ops.length === 0) return { error: 'operations is empty — send at least one operation.' };
  const problems = ops.flatMap((op, i) => {
    if (!op?.operation || !op?.tableName) return [`operation ${i + 1}: operation and tableName are required`];
    if (!SCHEMA_OPERATIONS.has(op.operation)) return [`operation ${i + 1}: unknown schema operation ${op.operation}`];
    return [];
  });
  return problems.length
    ? { error: 'Not sent for approval — nothing was changed. Correct these and send the call again.', problems }
    : null;
}

/**
 * Apply schema operations in order, stopping at the first that fails. Earlier operations stay
 * applied (each is its own DDL), so the result names what was applied, what failed and what
 * never ran — the next call starts from there, not from the beginning.
 *
 * @param {Array<object>} ops    From schemaOperations
 * @param {Function}      send   (operation, body) → SERV result; throws on an HTTP failure
 * @returns {Promise<object>}
 */
export async function applySchemaOperations(ops, send) {
  const applied = [];
  const label   = (op, i) => ({ operation: i + 1, type: op.operation, tableName: op.tableName });
  for (const [i, op] of ops.entries()) {
    const { operation, tableName, ...rest } = op;
    let error = null;
    try {
      const result = await send(operation, { tableName, ...rest });
      if (result?.success === false) error = result.error ?? 'failed';
    } catch (e) {
      error = e.message;
    }
    if (error) {
      return {
        success: false,
        applied,
        failed:  { ...label(op, i), error },
        not_run: ops.slice(i + 1).map((o, j) => label(o, i + 1 + j)),
      };
    }
    applied.push(label(op, i));
  }
  return { success: true, applied };
}

/**
 * The gate lines for one schema operation. Pure — exported for test.
 *
 * @param {object} op
 * @returns {Array<string>}
 */
export function schemaOperationLines(op) {
  switch (op.operation) {
    case 'addColumn': {
      const { column = {} } = op;
      const hasDefault = column.default !== undefined && column.default !== null;
      return [`Add column: \`${column.name}\` (${column.type}${hasDefault ? `, default \`${column.default}\`` : ''}${column.nullable === false ? ', NOT NULL' : ''})` +
        (hasDefault ? ' — existing rows get the default' : '')];
    }
    case 'modifyColumn': {
      const { columnName, newType, nullable, using: usingExpr, default: newDefault, dropDefault } = op;
      const dropping = dropDefault === true || newDefault === null;
      return [
        ...(newType ? [`Change \`${columnName}\` type → \`${newType}\`${usingExpr ? ` USING ${usingExpr}` : ''}`] : []),
        ...(dropping ? [`Drop \`${columnName}\`'s default`]
          : newDefault !== undefined ? [`Set \`${columnName}\` default → \`${newDefault}\` (new rows only; existing rows keep their value)`] : []),
        ...(nullable !== undefined ? [`Set \`${columnName}\` nullable: ${nullable}`] : []),
      ];
    }
    case 'dropColumn':
      return [`Drop column \`${op.columnName}\` — irreversible, cascades to dependent constraints.`];
    case 'modifyConstraint':
      return [`Replace constraint \`${op.constraintName}\` with: \`CHECK (${op.expression})\``];
    case 'dropConstraint':
      return [`Drop constraint \`${op.constraintName}\` — irreversible, removes from DB and PGC_Schema.`];
    default:
      return [`\`\`\`json\n${JSON.stringify(op, null, 2)}\n\`\`\``];
  }
}

// ---------------------------------------------------------------------------
// Build human-readable gate text for gated write tools
// ---------------------------------------------------------------------------

/**
 * Every field that differs between two versions of a step.
 *
 * Replaces a fixed allow-list that existed in two copies and named six fields:
 * type, expression, on_success, on_else, message, description. It omitted the fields that
 * actually carry a workflow change — message_template, output_key, input, items_key,
 * item_step, fields, options, execution_mode, on_complete — so the v5→v6 gate printed a
 * heading for step 13 and listed nothing beneath it, and four unagreed changes were approved
 * without ever being rendered. This is the human control point on every workflow write Novia
 * makes: it must not decide in advance which fields are worth showing.
 *
 * @param {object} current   The step as stored
 * @param {object} proposed  The step as submitted
 * @returns {object}         { field: { from, to } } for every field that differs
 */
export function diffStepFields(current = {}, proposed = {}) {
  const fields = [...new Set([...Object.keys(current ?? {}), ...Object.keys(proposed ?? {})])].sort();
  const changes = {};
  for (const field of fields) {
    if (JSON.stringify(current?.[field]) !== JSON.stringify(proposed?.[field])) {
      changes[field] = { from: current?.[field], to: proposed?.[field] };
    }
  }
  return changes;
}

// A gate that renders a 4,000-character step array in full is as unreadable as one that hides
// it. Values are bounded for display and say so — the same rule the transcript cap follows.
const GATE_VALUE_CHARS = 300;

// And a budget for the diff as a whole. Slack caps a message at 50 blocks, so a gate that
// renders every value of every changed field on a large fix is a message Slack rejects — and a
// gate nobody sees leaves the run suspended, which is the failure this whole change is about.
const GATE_DIFF_CHARS = 6000;

export function renderGateValue(value) {
  const text = JSON.stringify(value);
  if (text === undefined) return '_(absent)_';
  return text.length > GATE_VALUE_CHARS
    ? `${text.slice(0, GATE_VALUE_CHARS)} …[${text.length} chars total]`
    : text;
}

/**
 * Merge a patch of complete steps into a stored step array, keyed by `step` identifier.
 *
 * The unit is the step, never the field. A patch entry REPLACES the stored step of that
 * identifier outright, so every submitted step stays a valid simulatable unit and the gate
 * diff is exact rather than inferred. Field-level merging would put the engine in the
 * business of reassembling fragments, and would let a half-specified step reach the gate.
 *
 * Absence means unchanged — that is the whole point of a patch — so deletion cannot be
 * expressed by omission and is named explicitly in `removeSteps`. The full-array form could
 * always delete by leaving a step out; without an explicit list that capability would be
 * lost silently.
 *
 * Order is preserved for steps that already exist, and new steps are appended in patch
 * order. Routing is explicit in each step, so array position carries no meaning of its own
 * — except at index 0, which `run-workflow.mjs` uses to seed the root frame. Replacing a
 * step in place rather than re-appending it is what keeps that stable.
 *
 * Pure. Reports what it did rather than deciding what to do about it: a caller refuses on
 * `duplicatePatchKeys` or `unknownRemovals`, and the simulation refuses on the result.
 */
export function mergeStepPatch(currentSteps = [], { patch = [], removeSteps = [] } = {}) {
  const removals   = new Set(removeSteps.map(String));
  const patchByKey = new Map();
  const duplicatePatchKeys = [];

  for (const step of patch) {
    const key = String(step?.step);
    if (patchByKey.has(key)) duplicatePatchKeys.push(key);
    patchByKey.set(key, step);
  }

  const currentKeys    = new Set(currentSteps.map(s => String(s.step)));
  const unknownRemovals = [...removals].filter(k => !currentKeys.has(k));

  const replaced = [];
  const removed  = [];
  const merged   = [];

  for (const step of currentSteps) {
    const key = String(step.step);
    if (removals.has(key)) { removed.push(key); continue; }
    if (patchByKey.has(key)) {
      merged.push(patchByKey.get(key));
      replaced.push(key);
      patchByKey.delete(key);
      continue;
    }
    merged.push(step);
  }

  // An added step is placed after the step that routes to it, never appended.
  //
  // Appending looks harmless because routing is followed by key, and L1 does reject an
  // unreachable step or a dead target. But L1's data-flow trace walks the array in what it
  // calls "canonical (top-to-bottom) execution order", so a step appended at the end is
  // treated as writing its output_key AFTER every step already in the array. Session 1196:
  // a patch replaced steps 16 and 17 and added 16b between them; 16b landed at index 37,
  // past 17 and past the `end` step, and the merged array was refused with
  // `unresolved_template_variable` on step 17 for a key 16b plainly writes. The patch was
  // correct and there was no observation available to her that said otherwise.
  //
  // Placing by router, not by name: "16b" sorting after "16" is a convention the engine
  // does not read, and a patch is free to add a step called anything. Chains are resolved
  // by repeating the pass — 16c placed after 16b once 16b itself has a position. Anything
  // nothing routes to is appended, where L1's unreachable-step check is the right answer.
  const added   = [...patchByKey.keys()];
  const pending = new Set(added);

  let placedOne = true;
  while (pending.size && placedOne) {
    placedOne = false;
    for (const key of [...pending]) {
      const routerIdx = merged.findIndex(s => stepRoutesTo(s, key));
      if (routerIdx === -1) continue;
      merged.splice(routerIdx + 1, 0, patchByKey.get(key));
      pending.delete(key);
      placedOne = true;
    }
  }
  for (const key of pending) merged.push(patchByKey.get(key));

  return { merged, added, replaced, removed, unknownRemovals, duplicatePatchKeys };
}

/**
 * What the merge produced, for whoever is being judged on it.
 *
 * A patch is validated against the merged array, and until now nothing ever showed her that
 * array. Session 1196: the refusal said step 17 read a key "not written by any prior step"
 * while her patch wrote it in a step she had just submitted — true of the merged array,
 * false of the patch, and the merged array was the one thing she could not see. Every
 * verification available to her agreed with the refusal, because they were all reading the
 * same hidden order.
 *
 * `step_order` is the field that matters: it is where a placement fault becomes visible at
 * a glance. Returned on refusal and on success alike — a merge that quietly put a step
 * somewhere unintended is worth seeing even when it validates.
 */
export function mergeOutcome(mergeReport, mergedSteps) {
  if (!mergeReport) return {};
  return {
    patched: {
      added:      mergeReport.added,
      replaced:   mergeReport.replaced,
      removed:    mergeReport.removed,
      step_order: (mergedSteps ?? []).map(s => String(s.step)),
    },
  };
}

/**
 * Does this step's routing name `targetKey`?
 *
 * Every field the engine treats as a routing target, including the per-option and
 * per-button ones a human_gate carries — a gate is the commonest place a new step is
 * hung off. `next` is not a match: it is positional, and a step reached only by `next`
 * has no named router to sit behind.
 */
function stepRoutesTo(step, targetKey) {
  const target = String(targetKey);
  const names  = value => value != null && String(value).replace(/^step:/, '') === target;

  for (const field of ['on_success', 'on_else', 'on_cancel', 'on_complete', 'on_empty', 'on_error']) {
    if (names(step?.[field])) return true;
  }
  for (const opt of [...(step?.options ?? []), ...(step?.special_buttons ?? [])]) {
    if (names(opt?.on_select)) return true;
  }
  return false;
}

/**
 * Resolve what a repair is actually proposing, whichever form it arrived in.
 *
 * Both forms end in a complete array, because the simulator only ever sees a complete
 * workflow — a patch changes what crosses the model/engine boundary, not what the validator
 * receives. Shared by the pre-gate refusal, the gate text and the write so none of the three
 * can form a different opinion about what is being written.
 */
export async function resolveProposedSteps(params, { requireBaseVersion = true } = {}) {
  const { workflowName, steps, patch, removeSteps = [], baseVersion, fromSandbox, display, description } = params ?? {};
  if (!workflowName) return { error: 'workflowName is required' };
  if (fromSandbox && (Array.isArray(steps) || Array.isArray(patch))) {
    return { error: 'fromSandbox commits the tested copy as it stands — send it without patch or steps.' };
  }
  if (!fromSandbox && !Array.isArray(steps) && !Array.isArray(patch) && display === undefined && description === undefined) {
    return { error: 'Send either patch (the steps you changed), steps (the whole array), fromSandbox: true to commit the copy you tested, or display or description on their own' };
  }

  const wfResp = await getRows(
    'PGC_Workflow',
    [{ column: 'name', op: 'eq', value: workflowName }],
    { column: 'version', direction: 'desc' },
    1,
  );
  const wf = wfResp.rows?.[0];
  if (!wf) return { error: `Workflow "${workflowName}" not found` };

  const currentSteps = wf.steps ?? [];

  // The tested copy, committed as tested. Session 1293 sent the same patch three times —
  // simulate, sandbox, commit — each with a full step-10 prompt; the third is the one a tested
  // copy makes unnecessary, and the only one that could differ from what passed. The live
  // version must still be the one the copy was taken from.
  if (fromSandbox) {
    if (baseVersion === undefined || baseVersion === null) {
      return { error: 'baseVersion is required with fromSandbox — pass the live version the test copy was made from.' };
    }
    if (Number(baseVersion) !== Number(wf.version)) {
      return {
        error:          `Workflow "${workflowName}" has changed since the test copy was made — not committed.`,
        baseVersion:    Number(baseVersion),
        currentVersion: wf.version,
        remedy:         'Read the live workflow, rebuild the change against it, and test again.',
      };
    }
    const sandbox = await activeSandbox();
    if (!sandbox) return { error: 'No test sandbox exists, so there is no tested copy to commit. Commit before end_test.' };
    const copyResp = await withSandbox(sandbox, () => getRows(
      'PGC_Workflow',
      [{ column: 'name', op: 'eq', value: workflowName }],
      { column: 'version', direction: 'desc' },
      1,
    ));
    const copy = copyResp.rows?.[0];
    if (!copy) return { error: `The sandbox holds no copy of "${workflowName}".` };
    if (JSON.stringify(copy.steps ?? []) === JSON.stringify(currentSteps)) {
      return { error: `The sandbox copy of "${workflowName}" is the same as the live version — there is nothing to commit.` };
    }
    return { wf, currentSteps, merged: copy.steps ?? [], mode: 'from_sandbox', sandbox };
  }

  // Whole-array form: still accepted, and now validated the same way. No version check —
  // it never had one, and the instruction layer steers repairs to the patch form instead.
  if (Array.isArray(steps)) {
    return { wf, currentSteps, merged: steps, mode: 'steps' };
  }

  // A patch is merged against the version it was read from. She reads at T0 and submits at
  // T1; without this, whatever landed in between is overwritten with no trace. Refusing is
  // affordable here precisely because it is a patch — recovery is re-reading the few steps
  // being changed, not the whole workflow.
  // Simulation writes nothing, so it merges against whatever is stored now and skips the
  // check. The version only has to hold at the point something is written.
  if (requireBaseVersion && (baseVersion === undefined || baseVersion === null)) {
    return { error: 'baseVersion is required when sending a patch — pass the version read_workflow returned.' };
  }
  if (requireBaseVersion && Number(baseVersion) !== Number(wf.version)) {
    return {
      error: `Workflow "${workflowName}" has changed since you read it — patch not applied.`,
      baseVersion:    Number(baseVersion),
      currentVersion: wf.version,
      remedy:         'Re-read the steps you are changing with read_workflow, rebuild the patch against them, and resubmit with the current version.',
    };
  }

  const result = mergeStepPatch(currentSteps, { patch, removeSteps });
  if (result.duplicatePatchKeys.length) {
    return { error: `Patch names the same step more than once: ${result.duplicatePatchKeys.join(', ')}` };
  }
  if (result.unknownRemovals.length) {
    return { error: `removeSteps names steps that do not exist: ${result.unknownRemovals.join(', ')}` };
  }

  return { wf, currentSteps, merged: result.merged, mode: 'patch', mergeReport: result };
}

/**
 * A workflow's description, as a fix sends it (docs/arch-minds-eye.md): omitted is left as it is;
 * sent, it must be non-empty text. Returns the problem, or null.
 */
export function descriptionProblem(description) {
  if (description === undefined) return null;
  if (typeof description !== 'string' || !description.trim()) return 'description must be non-empty text';
  return null;
}

/** The columns a workflow fix writes: the merged steps, the next version, and a display or description sent. */
export function workflowFixColumns(wf, steps, params) {
  return {
    steps,
    version: wf.version + 1,
    ...(params.display !== undefined ? { display: params.display } : {}),
    ...(params.description !== undefined ? { description: params.description.trim() } : {}),
  };
}

/** One line for a workflow's display on an approval gate. */
export function displayLine(display) {
  if (!display) return '_(none)_';
  const parts = [];
  if (display.label !== undefined)     parts.push(`label ${typeof display.label === 'string' ? `\`${display.label}\`` : `\`${JSON.stringify(display.label)}\``}`);
  if (display.menu === false)          parts.push('kept out of menus');
  if (display.run_label !== undefined) parts.push(`runs named \`${display.run_label}\``);
  return parts.join(' · ') || '_(empty)_';
}

export async function buildGateText(action, params, traceId) {
  try {
    switch (action) {

      case 'register_workflow': {
        const { name, domain = null, description = '', steps = [], intentPhrases = [], intentKeywords = null } = params;
        const effectiveKeywords = deriveIntentKeywords(intentPhrases, intentKeywords);

        // The gate is where a human decides whether this workflow should exist. What
        // makes that decision possible is not the step JSON — it is whether the array
        // validates and what the workflow will answer to. Both go in the message.
        const sim = await simulateForRegistration(steps, traceId);

        const lines = [
          `**Register workflow: \`${name}\`**`,
          domain ? `Domain: \`${domain}\`` : 'Domain: _(none — standalone workflow)_',
          `${steps.length} steps`,
          '',
          description ? `${description}\n` : '',
          params.display ? `Display: ${displayLine(params.display)}` : '',
          sim.passed
            ? `Validation: **passed** (L0 shape, L1 static, L2 routing + data flow)`
            : `Validation: **FAILED** — registration will be refused:\n${sim.error_summary}`,
          '',
          intentPhrases.length
            ? `Invoked by: ${intentPhrases.map(p => `\`${p}\``).join(', ')}`
            : '_No invocation phrases supplied — the workflow will only be reachable by its exact name._',
          effectiveKeywords?.length
            ? `Routing keywords: ${effectiveKeywords.map(k => `\`${k}\``).join(', ')}${intentKeywords?.length ? '' : ' _(derived from the invocation phrases)_'}`
            : domain
              ? '_No invocation phrases and no intent_keywords — **registration will be refused**: a domain workflow must declare at least one phrase._'
              : '_No invocation phrases and no intent_keywords — reachable only by its exact name._',
        ].filter(l => l !== '');

        return lines.join('\n');
      }

      case 'propose_workflow_fix': {
        const { workflowName } = params;
        let currentSteps  = [];
        let proposedSteps = [];
        let currentDisplay = null;
        let currentDescription = null;
        try {
          // The merged array, not the submitted one. Under a patch only the steps she sent
          // can differ, so the diff below stops being an inference and becomes exactly what
          // changed — a whole-array resubmission could previously show spurious differences
          // wherever an untouched step came back reformatted.
          const resolved = await resolveProposedSteps(params);
          currentSteps   = resolved.currentSteps ?? [];
          proposedSteps  = resolved.merged ?? [];
          currentDisplay = resolved.wf?.display ?? null;
          currentDescription = resolved.wf?.description ?? null;
        } catch { /* best-effort */ }

        const currentMap  = Object.fromEntries(currentSteps.map(s => [String(s.step), s]));
        const proposedMap = Object.fromEntries(proposedSteps.map(s => [String(s.step), s]));
        const allKeys     = [...new Set([...Object.keys(currentMap), ...Object.keys(proposedMap)])].sort();

        const added   = allKeys.filter(k => !currentMap[k]);
        const removed = allKeys.filter(k => !proposedMap[k]);
        const changed = allKeys.filter(k => currentMap[k] && proposedMap[k] && JSON.stringify(currentMap[k]) !== JSON.stringify(proposedMap[k]));

        const lines = [
          `**Proposed workflow fix: \`${workflowName}\`**`,
          `${currentSteps.length} steps → ${proposedSteps.length} steps\n`,
        ];
        const displayChanged = params.display !== undefined && JSON.stringify(params.display) !== JSON.stringify(currentDisplay);
        if (displayChanged) lines.push(`Display: ${displayLine(currentDisplay)} → ${displayLine(params.display)}`);
        if (typeof params.description === 'string' && params.description.trim() !== (currentDescription ?? '')) {
          lines.push(`Description: ${currentDescription ? `_${currentDescription}_` : '_(none)_'} → _${params.description.trim()}_`);
        }
        if (added.length)   lines.push(`Added steps: ${added.join(', ')}`);
        if (removed.length) lines.push(`Removed steps: ${removed.join(', ')}`);

        // Every changed field is named, always. Values are rendered until the gate reaches a
        // size Slack will still post, and past that the names stand alone — a field is never
        // dropped without the user seeing it was touched.
        let spent = 0;
        for (const key of changed) {
          const cur     = currentMap[key];
          const prop    = proposedMap[key];
          const changes = Object.entries(diffStepFields(cur, prop));
          lines.push(`\n**Step ${key}** — ${cur.description ?? cur.type}:`);
          if (spent > GATE_DIFF_CHARS) {
            lines.push(`  changed: ${changes.map(([f]) => `\`${f}\``).join(', ')} _(values withheld — gate size)_`);
            continue;
          }
          for (const [field, { from, to }] of changes) {
            const line = `  \`${field}\`: \`${renderGateValue(from)}\` → \`${renderGateValue(to)}\``;
            lines.push(line);
            spent += line.length;
          }
        }

        if (!added.length && !removed.length && !changed.length && !displayChanged) {
          lines.push('_(No differences detected — proposed steps match current version.)_');
        }

        return lines.join('\n');
      }

      case 'propose_schema_fix': {
        if (!Array.isArray(params.operations)) {
          const { operation, tableName } = params;
          if (!operation || !tableName) {
            return `**Proposed schema fix** — missing operation or tableName`;
          }
          return [`**Proposed schema fix: \`${tableName}\`** — \`${operation}\``, ...schemaOperationLines(params)].join('\n');
        }
        const ops   = schemaOperations(params);
        const lines = [`**Proposed schema change — ${ops.length} operations**, applied in order. If one fails, the ones before it stay applied and the rest do not run.`];
        ops.forEach((op, i) => {
          lines.push('', `**${i + 1}. \`${op.tableName}\`** — \`${op.operation}\``, ...schemaOperationLines(op));
        });
        return lines.join('\n');
      }

      case 'manage_routing_aliases': {
        const { workflowName = null, domain = null, add = [], remove = [] } = params;
        const additions = (Array.isArray(add)    ? add    : []).map(s => String(s).trim()).filter(Boolean);
        const removals  = (Array.isArray(remove) ? remove : []).map(s => String(s).trim()).filter(Boolean);

        if (!workflowName && !domain) {
          return { error: 'Name either workflowName or domain. workflowName edits the phrases that start a workflow; domain edits the words that resolve to a domain.' };
        }
        if (workflowName && domain) {
          return { error: 'Name one of workflowName or domain, not both — they are different surfaces.' };
        }
        if (additions.length === 0 && removals.length === 0) {
          return { error: 'Nothing to do — supply add, remove, or both.' };
        }

        if (domain) {
          const helpResp = await getRows('PGC_DomainHelp', [{ column: 'domain', op: 'eq', value: domain }], null, 1, null, ['id', 'domain', 'aliases']);
          const helpRow  = helpResp.rows?.[0];
          if (!helpRow) return { error: `No PGC_DomainHelp row for domain "${domain}".` };

          // An alias bound to another domain would misroute domain resolution, and the caller
          // cannot see that from here — it is a row on a table they did not read.
          const allResp   = await getRows('PGC_DomainHelp', [], null, null, null, ['domain', 'aliases']);
          const conflicts = [];
          for (const other of allResp.rows ?? []) {
            if (other.domain === domain) continue;
            for (const alias of additions) {
              if ((other.aliases ?? []).some(a => String(a).toLowerCase() === alias.toLowerCase())) {
                conflicts.push({ alias, resolves_to: other.domain });
              }
            }
          }
          if (conflicts.length > 0) {
            return { error: 'One or more aliases already resolve to a different domain.', conflicts };
          }

          const before = Array.isArray(helpRow.aliases) ? helpRow.aliases : [];
          const after  = applyAliasDelta(before, { add: additions, remove: removals }, domain);
          const resp   = await updateRows('PGC_DomainHelp', [{ column: 'domain', op: 'eq', value: domain }], { aliases: after });
          if (!resp.success) return { error: `PGC_DomainHelp update failed: ${resp.error}` };

          const lower = list => list.map(v => String(v).toLowerCase());
          return {
            success:  true,
            target:   'domain',
            domain,
            aliases:  after,
            added:    after.filter(a => !lower(before).includes(a.toLowerCase())),
            removed:  before.filter(b => !lower(after).includes(String(b).toLowerCase())),
            // aliases is part of this row's embed_source, so SERV recomputes the domain
            // embedding on the update — the change reaches classify-intent, not just /help.
            note:     'Domain embedding recomputed from the new alias list.',
          };
        }

        const wfResp = await getRows('PGC_Workflow', [{ column: 'name', op: 'eq', value: workflowName }], null, 1, null, ['id', 'name', 'domain', 'intent_keywords']);
        const wf     = wfResp.rows?.[0];
        if (!wf) return { error: `Workflow "${workflowName}" not found.` };

        const imResp = await getRows('PGC_IntentMap', [{ column: 'action_type', op: 'eq', value: 'workflow' }], { column: 'id', direction: 'asc' }, null, null, ['id', 'pattern', 'intent_category', 'workflow_id']);
        const imRows = imResp.rows ?? [];

        // Pass 1 matches an exact pattern and would take one of them. Resolving the collision
        // before it is written beats discovering it when the wrong workflow runs.
        const clashes = [];
        for (const phrase of additions) {
          const clash = imRows.find(r => String(r.pattern).toLowerCase() === phrase.toLowerCase() && r.intent_category !== workflowName);
          if (clash) clashes.push({ phrase, starts: clash.intent_category });
        }
        if (clashes.length > 0) {
          return { error: 'One or more phrases already start a different workflow. Remove it there first, or choose another phrase.', conflicts: clashes };
        }

        // The workflow's own name is the route of last resort — buildIntentMapRows seeds it
        // and /help falls back to it. It is never removed.
        const removable = removals.filter(r => r.toLowerCase() !== String(workflowName).toLowerCase());
        const refused   = removals.length !== removable.length ? workflowName : null;

        const mine     = imRows.filter(r => r.intent_category === workflowName);
        const existing = new Set(mine.map(r => String(r.pattern).toLowerCase()));
        const toInsert = additions.filter(a => !existing.has(a.toLowerCase()));
        if (toInsert.length > 0) {
          const resp = await insertRows('PGC_IntentMap', toInsert.map(pattern => ({
            pattern, intent_category: workflowName, action_type: 'workflow', workflow_id: wf.id, source: 'user',
          })));
          if (!resp.success) return { error: `PGC_IntentMap insert failed: ${resp.error}` };
        }

        let deleted = 0;
        for (const phrase of removable) {
          const row = mine.find(r => String(r.pattern).toLowerCase() === phrase.toLowerCase());
          if (!row) continue;
          const resp = await deleteRows('PGC_IntentMap', [{ column: 'id', op: 'eq', value: String(row.id) }]);
          if (resp.success) deleted += 1;
        }

        // Pass 1 and Pass 2 are two surfaces for one idea — how the user starts this workflow.
        // A phrase added to the map joins the keyword scan; one removed leaves both.
        const keywords = applyAliasDelta(wf.intent_keywords, { add: additions, remove: removable });
        const kwResp   = await updateRows('PGC_Workflow', [{ column: 'id', op: 'eq', value: String(wf.id) }], { intent_keywords: keywords });
        if (!kwResp.success) return { error: `PGC_Workflow intent_keywords update failed: ${kwResp.error}` };

        return {
          success:         true,
          target:          'workflow',
          workflow:        workflowName,
          workflow_id:     wf.id,
          phrases_added:   toInsert.length,
          phrases_removed: deleted,
          intent_keywords: keywords,
          ...(refused ? { refused_removal: `"${refused}" is the workflow's own name and stays — it is the route of last resort.` } : {}),
        };
      }

      case 'delete_data': {
        const { tableName, filters = [] } = params;
        let count = '?';
        try {
          const resp = await getRows(tableName, filters, null, 100);
          count = resp.count ?? resp.rows?.length ?? '?';
        } catch { /* best-effort */ }
        const filterDesc = filters.map(f => `${f.column} ${f.op} ${JSON.stringify(f.value)}`).join(' AND ');
        return `**Proposed deletion:** \`${tableName}\`\nFilter: \`${filterDesc || '(all rows)'}\`\n\nThis will permanently delete **${count}** row(s).`;
      }

      case 'drop_table': {
        const { tableName } = params;
        if (!tableName) return '**Drop table** — missing tableName';
        let registered = false;
        try {
          const { servPost } = await import('../shared/serv-client.mjs');
          const resp = await servPost('/api/v1/serv/schema/listPhysicalTables', { prefix: tableName });
          const match = (resp.tables ?? []).find(t => t.table_name === tableName);
          registered = match?.registered ?? false;
        } catch { /* best-effort */ }
        const regNote = registered
          ? 'This table is registered in PGC_Schema — the registration row will also be removed.'
          : 'This table is **not registered** in PGC_Schema (orphaned) — physical table only will be dropped.';
        return `**Drop table: \`${tableName}\`** (force=true, CASCADE)\n\n${regNote}\n\nThis is irreversible.`;
      }

      case 'create_view': {
        const { tableName, selectSql } = params;
        if (!tableName || !selectSql) return '**Create view** — missing tableName or selectSql';
        return `**Create view: \`${tableName}\`**\n\n\`\`\`sql\n${selectSql}\n\`\`\``;
      }

      case 'drop_view': {
        const { tableName } = params;
        if (!tableName) return '**Drop view** — missing tableName';
        return `**Drop view: \`${tableName}\`**\n\nThis is irreversible.`;
      }

      // The gate says NOT BUILT on its face. Approving one of these approves a description,
      // and a card that reads like every other confirmation would imply otherwise.
      case 'register_capability': {
        const { capabilityKey, description, endpoint, method } = params;
        const target = endpoint ? `\n\n\`${method ?? 'POST'} ${endpoint}\`` : '';
        return `**Register capability: \`${capabilityKey}\`** — _not built yet, nothing will be written_\n\n${description ?? ''}${target}`;
      }

      case 'call_capability': {
        const { capabilityKey, input } = params;
        return `**Call capability: \`${capabilityKey}\`** — _not built yet, nothing will be called_\n\n\`\`\`json\n${JSON.stringify(input ?? {}, null, 2)}\n\`\`\``;
      }

      case 'schedule_workflow': {
        const { scheduleName, workflowName, schedule, timezone = 'UTC', enabled = true } = params;
        const state = enabled ? '' : '\n\nCreated **disabled** — it will not fire until enabled.';
        return `**Schedule \`${workflowName}\` to run unattended**\n\n`
             + `\`${schedule}\` (${timezone}), as \`${scheduleName}\`.\n\n`
             + `This runs with no one present. Approving it means it fires until cancelled.${state}`;
      }

      case 'cancel_schedule': {
        const { scheduleName } = params;
        return `**Cancel schedule: \`${scheduleName}\`**\n\nIt stops firing. The workflow it runs is not affected.`;
      }

      case 'propose_page_change': {
        const prepared = await preparePage(params.pageKey, pageBody(params));
        const current  = prepared.current ?? (prepared.latest ?? []).find(p => p.pageKey === params.pageKey);
        return [
          ...pageChangeLines(current, { pageKey: params.pageKey, title: params.title, panels: params.panels ?? [], after: params.after }),
          '',
          prepared.refusal ? `Checked against the page contract: **refused** (${prepared.refusal.body.error}) — applying will write nothing.` : 'Checked against the page contract: **passed**',
        ].join('\n');
      }

      case 'propose_entity_fix': {
        const checked = await checkEntityFix(params);
        const show = e => [
          ...(e.joins ?? []).map(j => `- join \`${j.alias || j.table}\` → \`${j.table}\` on \`${j.on}\``),
          ...(e.aggregations ?? []).map(a => `- aggregation \`${a.outputKey}\` from \`${a.alias}\`: ${(a.columns ?? []).join(', ') || 'every column'}`),
        ].join('\n') || '- _none_';
        if (checked.error) return `**Fix entity: \`${params.entityName}\`**\n\n${checked.error}`;
        return [
          `**Fix entity: \`${params.entityName}\`** (root \`${checked.entity.root_table}\`)`,
          '', '**Now:**', show(checked.entity), '', '**After:**', show(checked.proposed), '',
          `Checked against the registry's foreign keys: **passed** — ${checked.relations.map(r => `\`${r.alias}\` a ${r.relation}`).join(', ') || 'no joins'}`,
        ].join('\n');
      }

      default:
        return `**Proposed action:** \`${action}\`\n\`\`\`json\n${JSON.stringify(params, null, 2)}\n\`\`\``;
    }
  } catch (error) {
    console.warn('proc/minds-eye: buildGateText error', { action, traceId, error: error.message });
    return `**Proposed action:** \`${action}\``;
  }
}

// ---------------------------------------------------------------------------
// Execute a write tool (inline or gated)
// ---------------------------------------------------------------------------

export async function executeWriteTool(action, params, traceId) {
  try {
    const ownTool = directWriteRefusal(action, params);
    if (ownTool) return ownTool;
    switch (action) {

      case 'propose_page_change': {
        const saved = await savePage(params.pageKey, pageBody(params), { createdBy: 'novia' });
        if (saved.status !== 200) return pageRefusal(saved, { approved: true });
        return { success: true, ...saved.body };
      }

      case 'propose_entity_fix': {
        const checked = await checkEntityFix(params);
        if (checked.error) return checked;
        const resp = await updateRows('PGC_EntitySchema', [{ column: 'id', op: 'eq', value: checked.entity.id }],
          { joins: checked.proposed.joins, aggregations: checked.proposed.aggregations });
        return {
          success: resp.success !== false,
          entityName: params.entityName,
          joins: { from: checked.entity.joins, to: checked.proposed.joins },
          aggregations: { from: checked.entity.aggregations, to: checked.proposed.aggregations },
        };
      }

      case 'update_data': {
        const { tableName, filters = [], updates = {} } = params;
        if (!tableName) return { error: 'tableName is required' };
        return await updateRows(tableName, filters, updates);
      }

      case 'insert_data': {
        const { tableName, row, rows } = params;
        if (!tableName) return { error: 'tableName is required' };
        if (Array.isArray(rows) && rows.length > 0) {
          const CHUNK = 100;
          let inserted = 0;
          for (let i = 0; i < rows.length; i += CHUNK) {
            const resp = await insertRows(tableName, rows.slice(i, i + CHUNK));
            inserted += resp.rows?.length ?? 0;
          }
          return { success: true, count: inserted };
        }
        const resp = await insertRow(tableName, row ?? {});
        return { success: resp.success, row: resp.row };
      }

      case 'upsert_data': {
        const { tableName, matchColumns, rows } = params;
        if (!tableName)                                    return { error: 'tableName is required' };
        if (!Array.isArray(matchColumns) || !matchColumns.length) return { error: 'matchColumns must be a non-empty array' };
        if (!Array.isArray(rows) || !rows.length)           return { error: 'rows must be a non-empty array' };
        const resp = await upsertRows(tableName, matchColumns, rows);
        return {
          success:  resp.success,
          inserted: resp.inserted?.length ?? 0,
          updated:  resp.updated?.length ?? 0,
        };
      }

      case 'delete_data': {
        const { tableName, filters = [] } = params;
        if (!tableName) return { error: 'tableName is required' };
        return await deleteRows(tableName, filters);
      }

      case 'write_memory': {
        const { content, memory_type = 'episodic', scope = {}, tags = [], priority = 5 } = params;
        if (!content) return { error: 'content is required' };
        const resp = await insertRow('PGC_Memory', {
          memory_type,
          scope,
          content,
          tags,
          priority,
          token_estimate: Math.ceil(content.length / 4),
        });
        return { success: resp.success, scope };
      }

      case 'register_workflow': {
        const { name, domain = null, description = '', steps, intentPhrases = [], intentKeywords = null } = params;
        const effectiveKeywords = deriveIntentKeywords(intentPhrases, intentKeywords);
        if (!name || !Array.isArray(steps) || steps.length === 0) {
          return { error: 'name and a non-empty steps array are required' };
        }

        const displayAtWrite = displayProblem(params.display);
        if (displayAtWrite) return { error: `${displayAtWrite} — not registered.` };

        // Registration creates a workflow; changing one is propose_workflow_fix. Keeping
        // them separate means neither tool can silently do the other's job — a name
        // collision here is a mistake to report, not an update to perform.
        const existing = await getRows('PGC_Workflow', [{ column: 'name', op: 'eq', value: name }], null, 1);
        if (existing.rows?.length > 0) {
          return {
            error: `A workflow named "${name}" already exists (id ${existing.rows[0].id}, v${existing.rows[0].version}). ` +
                   'Use propose_workflow_fix to change it, or register under a different name.',
          };
        }

        // A domain workflow with no phrase at all is reachable only by its exact name, and
        // that is not a workflow anybody finds twice. The generic CRUD workflows compete
        // inside every domain — update_entity claims "update", "edit", "modify", "change" —
        // so one with no keywords cannot win a scan it is nominally part of. A domain-less
        // system workflow legitimately has none, which is why this is not a universal rule.
        if (domain && !effectiveKeywords) {
          return {
            error: `A workflow in domain "${domain}" needs at least one invocation phrase. ` +
                   'Pass intentPhrases — intent_keywords derive from them when omitted. ' +
                   'Ask the user what they want to type to start it; the phrases are theirs to choose.',
          };
        }

        // The pre-write guard. dev_scripts/upsert-workflow.mjs refuses to ship a seed
        // that fails validation; a workflow arriving from a conversation gets the same
        // gate. An approved-but-broken registration is worse than a refused one: it is
        // discovered by a user running it.
        const sim = await simulateForRegistration(steps, traceId);
        if (!sim.passed) {
          return {
            error: 'Workflow failed validation — not registered.',
            validation: sim.error_summary,
            issues: sim.issues,
          };
        }

        const wfResp = await insertRow('PGC_Workflow', {
          name,
          domain,
          description,
          steps,
          version: 1,
          state_strategy: 'sequential_with_confirmation',
          intent_keywords: effectiveKeywords,
          display:        params.display ?? null,
        });
        if (!wfResp.success) return { error: `PGC_Workflow insert failed: ${wfResp.error}` };

        const workflowId = wfResp.row?.id ?? wfResp.rows?.[0]?.id ?? null;

        const intentRows = buildIntentMapRows(name, intentPhrases, workflowId);
        const imResp     = await insertRows('PGC_IntentMap', intentRows);

        return {
          success:            wfResp.success,
          workflow_id:        workflowId,
          name,
          domain,
          version:            1,
          step_count:         steps.length,
          intent_keywords:    effectiveKeywords,
          intent_rows_written: imResp.success ? intentRows.length : 0,
          // A failed intent map write leaves a registered workflow that routing cannot
          // reach by phrase. Reported rather than swallowed, so the next turn can fix it.
          intent_map_error:   imResp.success ? null : imResp.error,
          validation:         'passed',
        };
      }

      case 'propose_workflow_fix': {
        const { workflowName } = params;
        const resolved = await resolveProposedSteps(params);
        if (resolved.error) return resolved;

        const { wf, currentSteps, merged: steps, mode, mergeReport } = resolved;

        // The same refusal the gate applied, re-run at the write. preGateRefusal can be
        // bypassed — a gate approved before another session moved the workflow resolves
        // against a different array than the one it was shown.
        const sim = await simulateForRegistration(steps, traceId);
        if (!sim.passed) {
          return {
            error:      'The merged workflow fails validation — nothing was written.',
            validation: sim.error_summary,
            issues:     sim.issues,
            ...mergeOutcome(mergeReport, steps),
          };
        }

        const currentMap   = Object.fromEntries(currentSteps.map(s => [String(s.step), s]));
        const proposedMap  = Object.fromEntries(steps.map(s => [String(s.step), s]));
        const allKeys      = [...new Set([...Object.keys(currentMap), ...Object.keys(proposedMap)])].sort();

        const diff = {};
        for (const key of allKeys) {
          if (!currentMap[key]) {
            diff[key] = { change: 'added' };
          } else if (!proposedMap[key]) {
            diff[key] = { change: 'removed' };
          } else {
            const fieldChanges = diffStepFields(currentMap[key], proposedMap[key]);
            if (Object.keys(fieldChanges).length > 0) diff[key] = fieldChanges;
          }
        }

        const problemAtWrite = displayProblem(params.display) ?? descriptionProblem(params.description);
        if (problemAtWrite) return { error: `${problemAtWrite} — nothing was written.` };
        const resp = await updateRows('PGC_Workflow', [{ column: 'id', op: 'eq', value: wf.id }], workflowFixColumns(wf, steps, params));
        return {
          success:          resp.success,
          newVersion:       wf.version + 1,
          // The most likely source of a stale baseVersion is her own previous write, so the
          // next version she needs is stated rather than left to be inferred from this one.
          nextBaseVersion:  wf.version + 1,
          mode,
          ...mergeOutcome(mergeReport, steps),
          validation:       'passed',
          stepCountBefore:  currentSteps.length,
          stepCountAfter:   steps.length,
          stepCountMismatch: currentSteps.length !== steps.length,
          diff,
          // Under a patch, or a commit of the tested copy, the merged array can be large and she
          // already knows what it holds.
          // Echoing it back spends the round's budget on something she is not missing.
          ...(mode === 'steps' ? { steps_written: steps } : {}),
          ...(resolved.sandbox ? { committed_from: resolved.sandbox } : {}),
          ...(params.display !== undefined ? { display: { from: wf.display ?? null, to: params.display } } : {}),
          ...(params.description !== undefined ? { description: { from: wf.description ?? null, to: params.description.trim() } } : {}),
        };
      }

      case 'propose_schema_fix': {
        const refusal = schemaOperationsRefusal(params);
        if (refusal) return refusal;
        const { servPost } = await import('../shared/serv-client.mjs');
        const send = (operation, body) => servPost(`/api/v1/serv/schema/${operation}`, body);
        if (!Array.isArray(params.operations)) {
          const { operation, ...body } = params;
          return await send(operation, body);
        }
        return await applySchemaOperations(schemaOperations(params), send);
      }

      case 'drop_table': {
        const { tableName } = params;
        if (!tableName) return { error: 'tableName is required' };
        const { servPost } = await import('../shared/serv-client.mjs');
        return await servPost('/api/v1/serv/schema/deleteTable', { tableName, force: true });
      }

      case 'create_view': {
        const { tableName, selectSql, target = 'pgd', domain = null, description = '' } = params;
        if (!tableName || !selectSql) return { error: 'tableName and selectSql are required' };
        const { servPost } = await import('../shared/serv-client.mjs');
        return await servPost('/api/v1/serv/schema/createView', { tableName, selectSql, target, domain, description });
      }

      case 'drop_view': {
        const { tableName } = params;
        if (!tableName) return { error: 'tableName is required' };
        const { servPost } = await import('../shared/serv-client.mjs');
        return await servPost('/api/v1/serv/schema/deleteTable', { tableName });
      }

      // --- Capability and scheduling tools — declared, not yet wired up ------------------
      //
      // Each returns the request a real implementation would issue. PGC_Capability's external
      // columns exist in the template and the registry seed but not in the running database,
      // so nothing here writes a row: registering for real is the same task as invoking for
      // real, and both wait on the same schema step.

      case 'register_capability': {
        const { capabilityKey, category = 'external', description, endpoint, method, authRef,
                inputSchema, outputSchema, status = 'planned' } = params;
        if (!capabilityKey || !description) {
          return { error: 'capabilityKey and description are required' };
        }
        return notImplemented('register_capability', {
          table: 'PGC_Capability',
          row:   { capability_key: capabilityKey, category, description, status,
                   endpoint: endpoint ?? null, method: method ?? null, auth_ref: authRef ?? null,
                   input_schema: inputSchema ?? null, output_schema: outputSchema ?? null },
        },
        'The capability registry accepts no rows yet. The row above is what would be written. ' +
        'auth_ref names an SSM parameter holding the credential — never the credential itself.');
      }

      case 'call_capability': {
        const { capabilityKey, input = {} } = params;
        if (!capabilityKey) return { error: 'capabilityKey is required' };
        return notImplemented('call_capability', {
          capability_key: capabilityKey,
          request:        input,
        },
        `No invocation path exists, so "${capabilityKey}" was NOT called and nothing changed. ` +
        'Describe what calling it would do — do not report an outcome.');
      }

      case 'schedule_workflow': {
        const { scheduleName, workflowName, schedule, input = {},
                enabled = true, timezone, description } = params;

        // Refuse a schedule for a workflow that does not exist, before creating it. An
        // orphaned schedule fires forever into a log line nobody reads, and unlike a
        // Slack-triggered run there is no human present to notice the failure.
        const wfResp = await getRows('PGC_Workflow', [{ column: 'name', op: 'eq', value: workflowName }], null, 1);
        if (!wfResp.rows?.length) {
          return { error: `Workflow "${workflowName}" is not registered — register it before scheduling it.` };
        }

        const { upsertSchedule } = await import('../shared/scheduler-client.mjs');
        return await upsertSchedule({ scheduleName, workflowName, schedule, input, enabled, timezone, description });
      }

      case 'cancel_schedule': {
        const { scheduleName } = params;
        const { deleteSchedule } = await import('../shared/scheduler-client.mjs');
        return await deleteSchedule(scheduleName);
      }

      default:
        return { error: `Unknown write tool: ${action}` };
    }
  } catch (error) {
    console.error('proc/minds-eye: executeWriteTool error', { action, traceId, error: error.message });
    return { error: error.message };
  }
}

// ---------------------------------------------------------------------------
// Execute a trigger tool — dispatches a registered workflow to the step executor
// ---------------------------------------------------------------------------

async function executeTriggerTool(action, params, callback, traceId, threadTs, test = null) {
  try {
    switch (action) {

      case 'run_workflow': {
        const { workflowName, input = {} } = params;
        if (!workflowName) return { error: 'workflowName is required' };

        const wfResp = await getRows('PGC_Workflow', [{ column: 'name', op: 'eq', value: workflowName }], { column: 'version', direction: 'desc' }, 1);
        const wf = wfResp.rows?.[0];
        if (!wf) return { error: `Workflow "${workflowName}" not found` };

        // Refuse before dispatching, not after — the same shape as preGateRefusal, and for
        // the same reason: a refusal returned as a tool result costs one turn to correct,
        // where a wrong dispatch costs a whole run and arrives looking like a healthy one.
        // Run 762 is why this exists: create_domain was dispatched with { domain,
        // description }, step 1 read input.userInput, and the run reached a human gate
        // asking approval for a domain nobody had asked for.
        const expected = expectedRunInput(wf.steps);
        const missing  = expected.filter(k => !(k in input));
        if (missing.length > 0) {
          const ignored = Object.keys(input).filter(k => !expected.includes(k));
          console.warn('proc/minds-eye: run_workflow refused — input does not cover what the workflow reads', {
            workflowName, missing, ignored, traceId,
          });
          return {
            error: `"${workflowName}" reads input keys you did not supply. Supply every key it reads — pass null for any that do not apply — and call again.`,
            expected_input:        expected,
            missing,
            ignored_keys_supplied: ignored,
          };
        }

        // Ensure the workflow runs in the Novia session thread. The raw SQS
        // callback may have threadId null (e.g. first-message invocation), but
        // threadTs is resolved from the session's callback by the caller.
        const workflowCallback = (callback && threadTs)
          ? { ...callback, threadId: threadTs }
          : callback;

        // A test run reads and writes its sandbox, and reports to her session rather than to a
        // person: callback.reply is her own thread (docs/arch-minds-eye.md §4.4).
        const runResp = await insertRow('PGC_WorkflowRun', {
          workflow_id:  wf.id,
          trace_id:     traceId,
          triggered_by: 'minds_eye',
          status:       'pending',
          input:        input,
          stack:        [],
          state:        {},
          callback:     test ? { provider: 'novia', sessionId: test.sessionId, reply: workflowCallback } : workflowCallback,
          ...(test ? { sandbox: test.sandbox } : {}),
        });
        if (!runResp.success) return { error: `Failed to create workflow run: ${runResp.error}` };

        // Her call is waiting before the run can produce anything to wake it.
        if (test?.beforeDispatch) await test.beforeDispatch(runResp.row.id);

        await enqueueWorkflow({
          type:          'WORKFLOW_STEP',
          action:        'execute_top',
          workflowRunId: runResp.row.id,
          traceId,
        });

        return { triggered: true, workflowName, workflowRunId: runResp.row.id };
      }

      default:
        return { error: `Unknown trigger tool: ${action}` };
    }
  } catch (error) {
    console.error('proc/minds-eye: executeTriggerTool error', { action, traceId, error: error.message });
    return { error: error.message };
  }
}

// ---------------------------------------------------------------------------
// Test tools — the sandbox, her test runs, and the gates in them (docs/arch-minds-eye.md §4.4)
// ---------------------------------------------------------------------------

/**
 * An approved change the user also asked to have tested (Apply and test). Marked on the result
 * only when the change was applied — there is nothing to test after a refusal.
 */
export function withTestRequest(result, test, testPlan) {
  if (!result || result.error || result.success === false) return result;
  if (!test) {
    return testPlan
      ? { ...result, test_requested: false, next: 'The user applied this change without the test plan on its gate. Do not run the plan.' }
      : result;
  }
  return testPlan
    ? { ...result, test_requested: true, test_plan_approved: true, next: 'The user approved this change and the test plan on its gate together, with Apply and test. Start the test now (sop_test_cycle, step 3) without asking for approval again.' }
    : { ...result, test_requested: true, next: 'The user asked you to test this change. Read sop_test_cycle, then respond with a test plan for their approval.' };
}

// A test plan on a gate is approved with the change, so the user must be able to read all of
// it there: one longer than this is refused before the gate rather than cut.
const GATE_TEST_PLAN_CHARS = 3000;

/**
 * Why a call's testPlan cannot go on its gate, or null. Pure — exported for test.
 *
 * @param {object} params
 * @returns {object|null}
 */
export function testPlanRefusal(params = {}) {
  const plan = params?.testPlan;
  if (plan === undefined || plan === null) return null;
  if (typeof plan !== 'string' || !plan.trim()) return { error: 'testPlan must be the plan as text — nothing was sent for approval.' };
  if (plan.length > GATE_TEST_PLAN_CHARS) {
    return { error: `testPlan is ${plan.length} characters; a plan on the approval gate is at most ${GATE_TEST_PLAN_CHARS}, so the user can read all of what they approve. Shorten it and send the call again — nothing was sent for approval.` };
  }
  return null;
}

/**
 * The gate text with the call's test plan under it, when the gate offers a test. Pure —
 * exported for test.
 *
 * @param {string} gateText
 * @param {object} params
 * @param {string} [testLabel]  The gate's test button, absent when it offers none
 * @returns {string}
 */
export function withTestPlan(gateText, params = {}, testLabel) {
  const plan = typeof params?.testPlan === 'string' ? params.testPlan.trim() : '';
  if (!plan || !testLabel) return gateText;
  return `${gateText}\n\n**Test plan** — *${testLabel}* approves this plan too, and the test starts straight away.\n\n${plan}`;
}

/** Whether a run is a test run this session started — the only runs whose gates she answers. */
export function isOwnTestRun(run, sessionId) {
  return !!run?.sandbox && run.callback?.provider === 'novia' && run.callback?.sessionId === sessionId;
}

/** Test events already delivered in this session: resolved waiting calls. */
export function countTestEvents(history = []) {
  return history.filter(e => {
    if (e?.role !== 'tool') return false;
    try {
      const parsed = JSON.parse(e.content);
      return WAITING_TOOLS.has(parsed?.tool) && parsed?.result?.event !== undefined;
    } catch { return false; }
  }).length;
}

async function activeSandbox() {
  return (await servPost('/api/v1/serv/sandbox/current', {})).sandbox ?? null;
}

async function executeTestTool(action, params, traceId) {
  try {
    const route = { start_test: 'create', reset_test: 'reset', end_test: 'drop' }[action];
    const body  = action === 'start_test' ? { tables: params.tables } : {};
    const { statusCode: _s, correlationId: _c, success: _ok, ...report } = await servPost(`/api/v1/serv/sandbox/${route}`, body);
    return report;
  } catch (error) {
    console.warn('proc/minds-eye: test tool failed', { action, error: error.message, traceId });
    return { error: error.message };
  }
}

/** A read or write tool, run against the sandbox: every SERV call it makes carries x-sandbox. */
async function executeInSandbox(action, params, traceId, session) {
  if (action === 'propose_workflow_fix' && params.fromSandbox) {
    return { error: 'fromSandbox commits the tested copy to the live workflow — call it without sandbox: true.' };
  }
  const sandbox = await activeSandbox();
  if (!sandbox) return { error: 'No test sandbox exists. Call start_test first.' };
  const { sandbox: _flag, ...rest } = params;
  const result = await withSandbox(sandbox, () => (READ_TOOLS.has(action)
    ? executeReadTool(action, rest, traceId, session)
    : executeWriteTool(action, rest, traceId)));
  return { sandbox, ...result };
}

/**
 * Answer a gate in her own test run, then wait. `pend` records the waiting call before the answer
 * is sent, so the event it causes can never arrive first.
 *
 * @returns {Promise<{ waiting: true } | { error: string }>}
 */
async function startAnswerGate(params, session, traceId, pend) {
  const { runId, gateId, asSourceRun } = params;
  if (!runId) return { error: 'runId is required' };
  const run = (await getRows('PGC_WorkflowRun', [{ column: 'id', op: 'eq', value: runId }], undefined, 1, undefined,
    ['id', 'sandbox', 'callback', 'stack', 'replay_source_run_id'])).rows?.[0];
  if (!isOwnTestRun(run, session.id)) {
    return { error: "answer_gate answers only the gates of your own test runs. This run's gates belong to the user." };
  }
  let answer = { action: params.action, formValues: params.formValues, inputValue: params.inputValue,
    listGroup: params.listGroup, selectedValue: params.selectedValue };
  if (asSourceRun) {
    const recorded = await sourceRunAnswer(run);
    if (recorded.error) return recorded;
    answer = recorded.answer;
  }
  const last = await getRows('PGC_WorkflowRunStep', [{ column: 'run_id', op: 'eq', value: runId }], 'id DESC', 1, undefined, ['id']);
  await pend(runId, last.rows?.[0]?.id ?? 0);
  const { status, body } = await answerGate(runId, { gateId, ...answer }, traceId, 'minds_eye');
  return status === 202 ? { waiting: true } : body;
}

/**
 * The answer a replay's source run gave the gate the replay is waiting at: the same gate step,
 * the same visit (the n-th time the step is answered in the replay is the n-th in the source).
 * Session 1293 dug a 4,000-character receipt out of the source run with run_sql and pasted it
 * back, once per replay.
 *
 * @param {Array}  replayRows  The replay's human_gate PGC_WorkflowRunStep rows, in order
 * @param {Array}  sourceRows  The source run's human_gate PGC_WorkflowRunStep rows, in order
 * @param {string} step        The gate step the replay is waiting at
 * @returns {{ userResponse: string, responseData: object|null } | null}
 */
export function pickSourceAnswer({ replayRows = [], sourceRows = [], step }) {
  const answersTo = (rows) => rows.filter(r => r.output_snapshot?.answer && stepOf(r) === String(step));
  const visit = answersTo(replayRows).length;
  return answersTo(sourceRows)[visit]?.output_snapshot.answer ?? null;
}

async function sourceRunAnswer(run) {
  if (run.replay_source_run_id == null) return { error: 'asSourceRun answers a replay with its source run\'s answers; this run is not a replay.' };
  const top = Array.isArray(run.stack) ? run.stack[run.stack.length - 1] : null;
  if (top?.type !== 'human_gate') return { error: `Run ${run.id} is not waiting at a gate.` };
  const gateRows = (id) => getRows('PGC_WorkflowRunStep',
    [{ column: 'run_id', op: 'eq', value: id }, { column: 'step_type', op: 'eq', value: 'human_gate' }],
    'id ASC', undefined, undefined, ['id', 'step_number', 'input_snapshot', 'output_snapshot']);
  const [replayResp, sourceResp] = await Promise.all([gateRows(run.id), gateRows(run.replay_source_run_id)]);
  const recorded = pickSourceAnswer({ replayRows: replayResp.rows ?? [], sourceRows: sourceResp.rows ?? [], step: top.step_number });
  if (!recorded) {
    return { error: `Source run ${run.replay_source_run_id} has no recorded answer for this visit to gate ${top.step_number}. ` +
      'Answers are recorded for gates answered since 2026-11-05; answer this one with action and its values.' };
  }
  const data = recorded.responseData ?? {};
  return { answer: { action: recorded.userResponse, formValues: data.formValues, inputValue: data.inputValue,
    listGroup: data.listGroup, selectedValue: data.selectedValue } };
}

/**
 * Replay a run in the sandbox: its llm_call steps served from the source run's recorded responses,
 * so re-running a failing case after a fix costs no LLM call; its gates are real, and come to her.
 * Waits for the run's first gate, break, completion or failure.
 */
async function startReplayRun(params, session, callback, traceId, threadTs, pend) {
  const sandbox = await activeSandbox();
  if (!sandbox) return { error: 'No test sandbox exists. Call start_test first: a replay reads and writes only the sandbox.' };
  if (params.sourceRunId == null) return { error: 'sourceRunId is required' };
  const reply   = callback && threadTs ? { ...callback, threadId: threadTs } : callback;
  const created = await createReplayRun({
    sourceRunId:    params.sourceRunId,
    breakPolicy:    params.breakPolicy ?? 'on_miss',
    callback:       { provider: 'novia', sessionId: session.id, reply },
    sandbox,
    triggeredBy:    'minds_eye',
    beforeDispatch: (runId) => pend(runId, 0),
    traceId,
  });
  return created.error ? { error: created.error } : { waiting: true };
}

/** Resolve the break her replay is waiting at, then wait for what the run does next. */
async function startResolveBreak(params, session, traceId, pend) {
  const { runId, resolution, response, sessionId } = params;
  if (!runId) return { error: 'runId is required' };
  const run = (await getRows('PGC_WorkflowRun', [{ column: 'id', op: 'eq', value: runId }], undefined, 1, undefined, ['id', 'sandbox', 'callback'])).rows?.[0];
  if (!isOwnTestRun(run, session.id)) {
    return { error: 'resolve_replay_break resolves only breaks in your own replays.' };
  }
  const last = await getRows('PGC_WorkflowRunStep', [{ column: 'run_id', op: 'eq', value: runId }], 'id DESC', 1, undefined, ['id']);
  await pend(runId, last.rows?.[0]?.id ?? 0);
  const applied = await applyBreakResolution(runId, { resolution, response, sessionId }, traceId, 'minds_eye');
  return applied.error ? { error: applied.error } : { waiting: true };
}

/** Start a test run in the sandbox, then wait for its first gate, completion or failure. */
async function startTestRun(params, session, callback, traceId, threadTs, pend) {
  const sandbox = await activeSandbox();
  if (!sandbox) return { error: 'No test sandbox exists. Call start_test first: a test run reads and writes only the sandbox.' };
  const { test: _flag, ...runParams } = params;
  const result = await executeTriggerTool('run_workflow', runParams, callback, traceId, threadTs, {
    sandbox, sessionId: session.id, beforeDispatch: (runId) => pend(runId, 0),
  });
  return result.error ? result : { waiting: true };
}

// ---------------------------------------------------------------------------
// Derive memory scope from session tool call history (pure — no I/O)
// ---------------------------------------------------------------------------

export function deriveScope(workingHistory) {
  const scope = {};
  for (const entry of workingHistory) {
    if (entry.role !== 'tool') continue;
    let parsed;
    try { parsed = JSON.parse(entry.content); } catch { continue; }
    const { tool, params = {}, result = {} } = parsed;
    if (tool === 'register_workflow'    && params.name)                   scope.workflow = params.name;
    if (tool === 'register_workflow'    && params.domain)                 scope.domain   = params.domain;
    if (tool === 'propose_workflow_fix' && params.workflowName)           scope.workflow = params.workflowName;
    if (tool === 'read_workflow'         && params.workflowName && !scope.workflow) scope.workflow = params.workflowName;
    // First writer wins for the exploration tools, last writer wins for the authoritative
    // ones. A help search or a table listing is a guess at the subject; registering or fixing
    // a named workflow states it. Without the guard here the LAST domain searched won, so a
    // session that read up on two domains before designing against the first was scoped to
    // the second — which is how a review_inventory design came to be filed under `recipes`.
    if (tool === 'search_domain_help'   && result.results?.[0]?.domain && !scope.domain) scope.domain = result.results[0].domain;
    if (tool === 'list_tables'          && params.domain && !scope.domain) scope.domain  = params.domain;
    if (tool === 'propose_schema_fix'   && schemaOperations(params)[0]?.tableName) scope.table = schemaOperations(params)[0].tableName;
    if (tool === 'drop_table'           && params.tableName)              scope.table    = params.tableName;
    if (tool === 'create_view'          && params.tableName)              scope.table    = params.tableName;
    if (tool === 'drop_view'            && params.tableName)              scope.table    = params.tableName;
  }
  return scope;
}

// Merge a supplied memory scope over a derived one (pure — no I/O)
//
// The harness can only derive a scope from what the session touched, which names a workflow
// that already exists. The case with no rule is the one that most needs a scope: a design
// recorded for a workflow not yet built, whose subject is knowable only to its author. So the
// derived scope is the floor and every key she states wins over it. A non-object is ignored
// rather than spread — spreading a string would scatter its characters across the scope.
export function mergeMemoryScope(derived, supplied) {
  const isPlainObject = v => typeof v === 'object' && v !== null && !Array.isArray(v);
  return isPlainObject(supplied) ? { ...derived, ...supplied } : derived;
}

// Carry a getRows read's own bounding provenance into a tool result (pure — no I/O)
//
// A bounded view must carry its own provenance. SERV reports how it bounded a read — the
// limit it applied, whether rows were left behind, and how many matched in total — and every
// read tool here reshaped the response to { count, rows } and dropped all three. `count` then
// reads as a total, which is how a ten-row page of PGC_Memory was reported as the whole table
// and a design memory sitting outside the page was reported as not existing. The limit is
// carried too, because the default is chosen here and is otherwise invisible to the caller.
export function withReadProvenance(resp) {
  return {
    count: resp.count,
    ...(resp.limit_applied      ? { limit: resp.limit, limit_applied: resp.limit_applied } : {}),
    ...(resp.truncated          ? { truncated: true } : {}),
    ...(resp.total_matching !== undefined ? { total_matching: resp.total_matching } : {}),
  };
}

// ---------------------------------------------------------------------------
// Write a harness-authored factual memory row after a successful gated write
// ---------------------------------------------------------------------------

async function writeFactualMemory(action, params, result, sessionId, traceId) {
  try {
    let scope   = {};
    let content = '';

    if (action === 'propose_workflow_fix') {
      const { workflowName } = params;
      scope = { workflow: workflowName };
      const diffSummary = result.diff
        ? Object.entries(result.diff).map(([step, changes]) => {
            if (changes.change === 'added')   return `step ${step}: added`;
            if (changes.change === 'removed') return `step ${step}: removed`;
            return Object.entries(changes)
              .map(([field, { from, to }]) => `step ${step} ${field}: ${JSON.stringify(from)} → ${JSON.stringify(to)}`)
              .join('; ');
          }).join('. ')
        : 'diff unavailable';
      const countNote = result.stepCountMismatch
        ? ` (step count changed: ${result.stepCountBefore} → ${result.stepCountAfter})`
        : '';
      const displayNote = result.display ? ` display: ${JSON.stringify(result.display.from)} → ${JSON.stringify(result.display.to)}.` : '';
      const descriptionNote = result.description ? ` description: ${JSON.stringify(result.description.from)} → ${JSON.stringify(result.description.to)}.` : '';
      content = `Session ${sessionId}: fixed ${workflowName} v${(result.newVersion ?? 1) - 1}→v${result.newVersion ?? '?'}. ${diffSummary}${countNote}.${displayNote}${descriptionNote} Outcome: ${result.success ? 'success' : 'failed'}.`;

    } else if (action === 'propose_page_change') {
      scope   = { table: 'PGC_Page', page: params.pageKey };
      content = result.success
        ? `Session ${sessionId}: page ${params.pageKey} written as v${result.version} (${(params.panels ?? []).length} panels) through propose_page_change.`
        : `Session ${sessionId}: page ${params.pageKey} change refused at the write — ${result.error}`;

    } else if (action === 'propose_entity_fix') {
      scope   = { table: 'PGC_EntitySchema', entity: params.entityName };
      content = result.success
        ? `Session ${sessionId}: entity ${params.entityName} joins ${JSON.stringify((result.joins?.to ?? []).map(j => j.on))} and aggregations ${JSON.stringify((result.aggregations?.to ?? []).map(a => a.outputKey))} through propose_entity_fix (were joins ${JSON.stringify((result.joins?.from ?? []).map(j => j.on))}).`
        : `Session ${sessionId}: entity ${params.entityName} fix refused at the write — ${result.error}`;

    } else if (action === 'register_workflow') {
      const { name, domain = null } = params;
      scope   = domain ? { workflow: name, domain } : { workflow: name };
      content = `Session ${sessionId}: registered workflow ${name}` +
                `${domain ? ` in domain ${domain}` : ' (standalone)'} — ` +
                `${result.step_count ?? '?'} steps, ${result.intent_rows_written ?? 0} intent phrase(s). ` +
                `Outcome: ${result.success ? 'success' : 'failed'}` +
                `${result.intent_map_error ? `; intent map write failed: ${result.intent_map_error}` : ''}.`;

    } else if (action === 'propose_schema_fix') {
      const ops       = schemaOperations(params);
      const tableName = ops[0]?.tableName;
      const operation = ops.map(op => op.tableName === tableName ? op.operation : `${op.operation} on ${op.tableName}`).join(', ');
      let domain = null;
      try {
        const schemaResp = await getRows('PGC_Schema', [{ column: 'table_name', op: 'eq', value: tableName }], null, 1);
        domain = schemaResp.rows?.[0]?.domain ?? null;
      } catch { /* best-effort */ }
      scope   = domain ? { domain, table: tableName } : { table: tableName };
      content = `Session ${sessionId}: schema fix on ${tableName} — ${operation}. Outcome: ${result.success ? 'success' : 'failed'}.`;
    }

    if (!content) return;

    await insertRow('PGC_Memory', {
      memory_type:    'episodic',
      scope,
      content,
      tags:           ['novia_fix'],
      priority:       5,
      token_estimate: Math.ceil(content.length / 4),
    });
    console.info('proc/minds-eye: factual memory written', { action, scope, traceId });
  } catch (error) {
    console.warn('proc/minds-eye: writeFactualMemory failed (non-fatal)', { traceId, error: error.message });
  }
}

// ---------------------------------------------------------------------------
// Load preferences and system prompt from PGC_SystemContext
// ---------------------------------------------------------------------------

async function loadPrefsAndPrompt() {
  const [prefResp, sysCtxResp, formattingResp] = await Promise.all([
    getRows('PGC_SystemContext', [{ column: 'key', op: 'eq', value: 'minds_eye_preferences' }]),
    getRows('PGC_SystemContext', [{ column: 'key', op: 'eq', value: 'minds_eye_system_prompt' }]),
    getRows('PGC_SystemContext', [{ column: 'key', op: 'eq', value: 'markdown_formatting_syntax' }]),
  ]);

  const prefContent = prefResp.rows?.[0]?.content ?? {};
  const prefs       = { ...DEFAULT_PREFERENCES, ...prefContent };

  const rawSysPrompt     = sysCtxResp.rows?.[0]?.content;
  const baseSystemPrompt = (typeof rawSysPrompt === 'object' ? rawSysPrompt?.text : rawSysPrompt)
    ?? 'You are a helpful AI assistant for evolving-ai-mind. Respond in JSON: { action, params, reasoning } or { action: "respond", message, reasoning }.';

  // Shared with generate_workflow_steps/design_workflow_prompts/design_workflow_dialogs
  // (PGC_SystemContext.markdown_formatting_syntax, injected there via inject_for) so
  // formatting guidance has one source of truth instead of drifting copies.
  const formattingGuidance = formattingResp.rows?.[0]?.content ?? '';

  const systemPrompt = `${baseSystemPrompt}\n\n${formattingGuidance}\n\nYour name is ${prefs.name}. Style guide — tone: ${prefs.tone} | format: ${prefs.response_format} | technical level: ${prefs.technical_level}.`;

  return { prefs, systemPrompt };
}

// ---------------------------------------------------------------------------
// Assemble Layer 1 (workflows) and Layer 2 (memory) context
// ---------------------------------------------------------------------------

// How many memories ride in front of every round. Named because the header states it: a
// bound the reader can see is a bound the reader can decide to go past.
const MEMORY_CONTEXT_LIMIT = 5;

async function assembleContext() {
  // Both sorts carry a unique trailing term. priority ties across most of PGC_Memory, and
  // LIMIT 5 cuts the tied group at a point Postgres does not promise to keep stable — so
  // without the tiebreaker two identical queries can return different memories. This block
  // goes into `instructions`, ahead of the whole transcript, so a reshuffle between rounds
  // invalidates the round's entire cached prefix. PGC_Workflow.name is already unique; the
  // term is there so the guarantee rests on the sort rather than on that fact staying true.
  //
  // priority ASC is the documented scale (arch-memory.md 4.4) and the direction
  // memory-client.mjs reads it in. Sorted DESC with an ascending id tiebreak, this block
  // selected the OLDEST rows of the LEAST important band: every session opened on the same
  // five June workflow-completion one-liners, and nothing written since could reach it.
  // created_at DESC restores recency within a band; id DESC keeps the tiebreak unique, so
  // the cached prefix is as stable as it was before.
  const [workflowsResp, memResp] = await Promise.all([
    getRows('PGC_Workflow', [], [{ column: 'name', direction: 'asc' }], 50),
    getRows('PGC_Memory',   [], [{ column: 'priority', direction: 'asc' }, { column: 'created_at', direction: 'desc' }, { column: 'id', direction: 'desc' }], MEMORY_CONTEXT_LIMIT),
  ]);

  // No version: every approved propose_workflow_fix bumps one, and a changed line here
  // rewrites the whole cached prefix — 4 rewrites of a ~200K transcript on 2026-10-24, $4.11.
  // The version Novia patches against comes from read_workflow and nextBaseVersion, not here.
  const workflowSummary = (workflowsResp.rows ?? [])
    .map(w => `- ${w.name}${w.domain ? ` (domain: ${w.domain})` : ''}`)
    .join('\n');
  const layer1Context = `REGISTERED WORKFLOWS:\n${workflowSummary || '(none)'}`;

  const memSummary = (memResp.rows ?? [])
    .map(m => `[${m.memory_type}] ${m.content}`)
    .join('\n');
  // Named for what the sort actually returns. "RECENT" was a claim the ordering did not keep,
  // and read_memory is the tool for going past these five.
  const layer2Context = memSummary ? `MEMORIES (highest priority first, ${MEMORY_CONTEXT_LIMIT} of them — read_memory for the rest):\n${memSummary}` : '';

  return { layer1Context, layer2Context };
}

// ---------------------------------------------------------------------------
// Rebuild the round's LLM input from persisted session entries
// ---------------------------------------------------------------------------

// Matches the render cap this replaces: a single tool result cannot dominate the
// rebuilt transcript. Applied to outputs only — never to a call's arguments, which
// carry Novia's own submitted work. Sprint 9's largest defect was her losing sight of
// step arrays she had submitted, and truncating them here would reintroduce it.
const MAX_TOOL_OUTPUT_CHARS = 15000;

// What one read_session_entry page may return. Deliberately below the cap above, with room for
// the envelope: a recall window that could itself be capped would truncate the very tail it was
// called to recover, and the model would have no way to tell the two truncations apart.
const MAX_RECALL_CHARS = 12000;

// How each re-runnable read tool is asked for less — only the arguments its schema accepts.
// A tool absent here (a simulation, a prompt, a recalled page) has no narrower form.
const NARROWER_READ = {
  query_table:          'call query_table again with `columns` naming only the fields you need, or `filters` selecting only the rows you need',
  query_entity:         'call query_entity again with narrower `filters` or a smaller `limit`',
  read_memory:          'call read_memory again with narrower `filters` or a smaller `limit`',
  read_workflow:        'call read_workflow again with `outline: true`, or `steps` naming only the steps you need',
  read_workflow_run:    'call read_workflow_run again with `outline: true`, or `steps` naming only the steps you need',
  run_sql:              'call run_sql again with a SELECT that returns only the columns and rows you need',
  list_tables:          'call list_tables again with `domain` or `prefix`',
  list_physical_tables: 'call list_physical_tables again with `prefix`',
  list_capabilities:    'call list_capabilities again with `category` or `status`',
  list_schedules:       'call list_schedules again with `workflowName`',
};

const AWAITING_APPROVAL_OUTPUT = JSON.stringify({ status: 'awaiting_approval' });

// A respond whose round ended without the user typing anything back. The call is real and the
// gateway rejects a call with no output, so it closes here rather than being left open.
const RESPONSE_DELIVERED_OUTPUT = JSON.stringify({ status: 'delivered_to_user' });

/**
 * Bound a tool result for the transcript, and say so where it is bounded.
 *
 * A bounded view must carry its own provenance — how much was withheld, and how to get the
 * rest. Truncating silently is what left Novia rewriting step 13 of `process_receipt` from
 * memory: `read_workflow` returned 19,125 characters, the last 4,125 were dropped, and nothing
 * in the transcript said so. The full result is always in PGC_SessionEntry — the cap applies
 * to the copy handed to the gateway, never to the persisted row — so what was missing was the
 * handle, not the store.
 *
 * The handle is the entry's `sequence_number`, never its `id`. In-round the history carries
 * only { role, content, sequence_number }; on rebuild it carries the whole row. A marker built
 * from `id` would render one way in-round and another on resume, diverging the prefix and
 * forfeiting the round's cache credit. Both paths know the sequence number, so the function
 * stays pure and both renderings stay byte-identical.
 *
 * A read that can be asked for less is pointed at the narrower read first. The source is live
 * and the stored result is a snapshot, and paging a snapshot to find one record costs far more
 * than asking for that record: session 1211 paged 24,000 characters of a 55,512-character
 * step-type dump to reach one contract a `step_type` filter would have returned. Paging stays
 * the fallback, and the only route for a result that cannot be asked for in part. The tool is
 * known on both render paths — the in-round call's name and the stored entry's `tool` — so the
 * two renderings stay byte-identical.
 *
 * @param {string} text    The serialised tool result
 * @param {number} [seq]   Sequence number of the entry holding the full result
 * @param {string} [tool]  The tool that produced it
 */
export function capOutput(text, seq, tool) {
  if (text.length <= MAX_TOOL_OUTPUT_CHARS) return text;
  const narrower = NARROWER_READ[tool] ? ` To see only what you need, ${NARROWER_READ[tool]}.` : '';
  const recall = seq === undefined || seq === null
    ? ''
    : narrower
      ? ` The full result is also stored as session entry sequence ${seq}; read_session_entry({ sequence: ${seq}, offset: ${MAX_TOOL_OUTPUT_CHARS} }) pages it when a narrower read cannot express what you need.`
      : ` The full result is session entry sequence ${seq} — call read_session_entry({ sequence: ${seq}, offset: ${MAX_TOOL_OUTPUT_CHARS} }) to read the rest.`;
  return `${text.slice(0, MAX_TOOL_OUTPUT_CHARS)} ...[truncated: ${MAX_TOOL_OUTPUT_CHARS} of ${text.length} characters shown.${narrower}${recall}]`;
}

export const UNPARSEABLE_ARGUMENTS_RESULT = { error: 'arguments were not valid JSON — resend this call with valid JSON arguments' };

/**
 * The session entry for a call whose arguments would not parse. `items` carries the gateway's
 * own function_call, malformed arguments included, so toInputItems replays the call as sent.
 *
 * @param {string} tool          The call's name
 * @param {Array}  items         The turn's gateway items for this call
 * @param {number} turn          The turn number
 * @returns {string}             The entry's content
 */
export function unparseableCallEntry(tool, items, turn) {
  return JSON.stringify({ tool, params: {}, result: UNPARSEABLE_ARGUMENTS_RESULT, items, turn });
}

// An earlier request's tool result or call arguments above this size is rendered as a stub.
// Small ones ("newVersion": 14, an error) stay: they cost little and are often what a later
// request refers back to.
const EARLIER_REQUEST_STUB_CHARS = 1000;

/**
 * The transcript copy of a tool result. In the current request it is the result, bounded by
 * capOutput. From an earlier request — before the user's latest typed message — a large one is
 * a stub naming the entry that holds it.
 *
 * Session 1293 is why: seven requests in one session, and every call of the last one re-read
 * all six before it — 235K tokens of diagnosis and replay output a small checklist change did
 * not need. Her own replies summarise each request and stay whole; the stub is the recall
 * handle for the rest, worded as an instruction because the failure it guards against is
 * rebuilding a withheld value from memory (the step 13 rewrite).
 *
 * Pure in (result, seq, tool, earlier): every round of one request renders it identically, so
 * the cache holds within a request and is rewritten once, smaller, at the next typed message.
 *
 * @param {*}       result   The tool's result
 * @param {number}  [seq]    Sequence number of the entry holding it
 * @param {string}  [tool]   The tool that produced it
 * @param {boolean} earlier  Whether the entry precedes the current request
 * @returns {string}
 */
export function renderToolOutput(result, seq, tool, earlier) {
  const text = JSON.stringify(result ?? null);
  if (!earlier || text.length <= EARLIER_REQUEST_STUB_CHARS || seq === undefined || seq === null) {
    return capOutput(text, seq, tool);
  }
  return JSON.stringify({
    earlier_request: `${tool ?? 'This tool'} returned ${text.length} characters during an earlier request. ` +
      `Recall them with read_session_entry({ sequence: ${seq} }) before building on them, or repeat the call for current data.`,
  });
}

/**
 * An earlier request's function_call items with large arguments replaced by a stub — the same
 * rule renderToolOutput applies to results. A respond call is never stubbed: her reply is the
 * request's summary, and the one thing a later request must not lose.
 *
 * @param {Array}   callItems  Gateway items of one entry
 * @param {number}  [seq]      Sequence number of the entry holding the call's params
 * @param {boolean} earlier    Whether the entry precedes the current request
 * @returns {Array}
 */
export function renderCallItems(callItems, seq, earlier) {
  if (!earlier || seq === undefined || seq === null) return callItems;
  return callItems.map(it => {
    if (it?.type !== 'function_call' || it.name === 'respond') return it;
    const args = String(it.arguments ?? '');
    if (args.length <= EARLIER_REQUEST_STUB_CHARS) return it;
    return {
      ...it,
      arguments: JSON.stringify({
        earlier_request: `This call's ${args.length}-character arguments are withheld. ` +
          `Recall them with read_session_entry({ sequence: ${seq}, part: "arguments" }) before building on them.`,
      }),
    };
  });
}

/**
 * Convert persisted PGC_SessionEntry rows into the canonical item array the gateway takes.
 *
 * Runs once per round, at the start. Within a round the loop appends the gateway's own
 * output items instead, because those carry server-assigned call_ids and are what earn
 * incremental cache credit.
 *
 * A round that resumes has to reproduce the previous round's items BYTE FOR BYTE or the
 * credit is lost at the first divergence, so each tool entry persists the raw `items` the
 * gateway returned and they are replayed verbatim here. Reconstructing them from {tool,
 * params} cannot work: `params` has already had reasoning/message/advisory stripped out of
 * the model's own `arguments` string, so the rebuilt call differs from the one sent.
 *
 * This matters on every resume path, because all three now re-enter with the transcript
 * ending on a tool result — the shape that earns full credit. The continue gate and an
 * approved action gate always did. The followup path did NOT: it appended the typed reply as
 * a trailing user item, and one trailing user item forfeits the round's whole prefix credit
 * (measured twice with everything else held constant — $0.219 on a 56k transcript, growing
 * linearly). A typed reply is delivered as the respond call's output instead, which is also
 * what it plainly is.
 *
 * `items` is additive — /explain, chat.mjs and deriveScope go on reading tool/params/result
 * unchanged — and absent on every entry written before it existed, which is why the
 * synthesised form below stays as the fallback rather than being replaced.
 *
 * Entry shapes in, items out:
 *   role 'user'                              -> the open respond's output, else { role: 'user' }
 *   role 'assistant' {action:'respond',...}  -> function_call, output supplied by what follows
 *   role 'tool' {tool, params, result}       -> function_call + function_call_output
 *   role 'tool' {tool:'__pending__', ...}    -> function_call, output supplied by what follows
 *   role 'tool' {tool:'__cancelled__', ...}  -> the pending call's output
 *
 * A gated action spans two entries — the __pending__ that posted the gate and whatever
 * resolved it — and must come back as ONE call with one output, or the model sees the same
 * destructive action requested twice.
 *
 * A respond is stored as an assistant entry carrying the gateway's own items, and comes back
 * as the function_call it was. It closes with the user's typed reply when one follows, and
 * with RESPONSE_DELIVERED_OUTPUT otherwise — the gateway rejects a call with no output, and
 * a respond that nobody replied to genuinely has none. Entries predating `items`, and prose
 * replies that never called respond, keep the older assistant rendering.
 *
 * Synthesised call_ids (the fallback path) only have to be unique and consistent inside this
 * array. They cannot collide with replayed gateway ids, which carry a provider prefix.
 *
 * A request starts at each typed user message. Entries before the latest one belong to earlier
 * requests, and their large results and call arguments render as stubs (renderToolOutput,
 * renderCallItems). Continue, a gate approval and a test-run wake add no user entry, so they
 * stay inside the request and render it exactly as the round before did.
 *
 * @param {Array} workingHistory  PGC_SessionEntry rows in sequence order
 * @returns {Array} canonical items for callLlmWithTools
 */
export function toInputItems(workingHistory = []) {
  const items   = [];
  let   pending = null;   // { callId, name, kind } — a function_call still waiting for its output

  // The current request starts at the latest typed message; everything before it is earlier.
  const requestStart = workingHistory.reduce(
    (latest, e) => (e?.role === 'user' && typeof e.sequence_number === 'number' ? Math.max(latest, e.sequence_number) : latest),
    -Infinity,
  );
  const isEarlier = (entry) => typeof entry?.sequence_number === 'number' && entry.sequence_number < requestStart;

  // A turn that made several calls is, in the loop's own input, every call and then every
  // output. Its entries are stored one per call, so closing each call as it is read gives
  // call, output, call, output instead, and the next round's cache read stops at the first
  // parallel turn (session 1307, call 28: 25K tokens written again). The outputs of the turn
  // being read are held until its last call is in. Entries with no turn are not grouped.
  let turnGroup = null;   // { turn, outputs } — the turn whose calls are in and outputs held
  const flushTurn = () => {
    if (turnGroup) items.push(...turnGroup.outputs);
    turnGroup = null;
  };
  const pushCalls = (callItems, turn) => {
    const grouped = turn !== undefined && turn !== null;
    if (!grouped || turnGroup?.turn !== turn) flushTurn();
    items.push(...callItems);
    if (grouped) turnGroup ??= { turn, outputs: [] };
  };
  const pushOutput = (item) => {
    if (turnGroup) turnGroup.outputs.push(item);
    else items.push(item);
  };

  // With no output supplied, what closes the call depends on what opened it: a gated write is
  // still awaiting approval, a respond was already delivered to the user.
  const closePending = (output) => {
    const resolved = output
      ?? (pending.kind === 'respond' ? RESPONSE_DELIVERED_OUTPUT : AWAITING_APPROVAL_OUTPUT);
    pushOutput({ type: 'function_call_output', call_id: pending.callId, output: resolved });
    pending = null;
  };

  // Replay the gateway's own items for this turn, and report which call the output attaches
  // to. Returns null when the entry predates `items` or carries none the loop can pair an
  // output with, so the caller falls back to synthesising the call.
  const replayItems = (parsed, entry) => {
    if (!Array.isArray(parsed?.items) || parsed.items.length === 0) return null;
    const call = parsed.items.find(it => it?.type === 'function_call');
    if (!call?.call_id) return null;
    pushCalls(renderCallItems(parsed.items, entry?.sequence_number, isEarlier(entry)), parsed.turn);
    return call.call_id;
  };

  // A call rebuilt from { name, params } when the entry predates `items`.
  const synthesiseCall = (entry, callId, name, params, turn) => {
    pushCalls(renderCallItems([{
      type:      'function_call',
      call_id:   callId,
      name,
      arguments: JSON.stringify(params ?? {}),
    }], entry?.sequence_number, isEarlier(entry)), turn);
  };

  workingHistory.forEach((entry, i) => {
    const callId = `call_${entry?.sequence_number ?? i}`;

    if (entry?.role === 'user') {
      const text = String(entry.content ?? '');
      // A typed follow-up IS the respond call's output, and delivering it there is what keeps
      // a resumed round append-only. The alternative — a trailing user item — forfeits the
      // round's entire prefix credit, measured at $0.219 on a 56k transcript.
      if (pending?.kind === 'respond') {
        closePending(capOutput(JSON.stringify({ user_reply: text }), entry?.sequence_number));
        flushTurn();
        return;
      }
      // Otherwise the user ignored a gate and sent a new message instead of answering it.
      // The call still has to be closed — an unpaired call followed by a user turn is not
      // a shape the gateway accepts.
      if (pending) closePending();
      flushTurn();
      items.push({ role: 'user', content: text });
      return;
    }

    let parsed = null;
    try { parsed = JSON.parse(entry?.content); } catch { /* not a JSON entry */ }

    if (entry?.role === 'assistant') {
      if (pending) closePending();
      // A respond persisted with the gateway's own items comes back as the function_call it
      // actually was, left open for whatever resolves it.
      const respondId = replayItems(parsed, entry);
      if (respondId) {
        pending = { callId: respondId, name: 'respond', kind: 'respond' };
        return;
      }
      // A respond with no gateway call to replay — a prose reply that never called respond,
      // or an entry written before `items` existed — is rebuilt as the respond call it stands
      // for, so the user's follow-up closes it rather than arriving as a user turn. Rendered as
      // an assistant message instead, every round after one read back only tools + instructions:
      // 4 of 4 on session 1261, against a full prefix read after a real respond call.
      // reasoning and advisory are deliberately dropped: reasoning is per-turn scratch, and the
      // advisory was already delivered to the user when the round ended.
      if (parsed?.action === 'respond') {
        pushCalls([{
          type:      'function_call',
          call_id:   callId,
          name:      'respond',
          arguments: JSON.stringify({ message: parsed.message ?? '' }),
        }], parsed.turn);
        pending = { callId, name: 'respond', kind: 'respond' };
        return;
      }
      // Content that is not a respond entry at all keeps the assistant rendering.
      flushTurn();
      items.push({ role: 'assistant', content: parsed?.message ?? String(entry?.content ?? '') });
      return;
    }

    if (!parsed?.tool) return;   // an unreadable tool entry contributes nothing

    if (parsed.tool === '__pending__') {
      if (pending) closePending();
      const replayedId = replayItems(parsed, entry);
      if (!replayedId) synthesiseCall(entry, callId, parsed.action, parsed.params, parsed.turn);
      pending = { callId: replayedId ?? callId, name: parsed.action, kind: 'tool' };
      return;
    }

    if (parsed.tool === '__cancelled__') {
      if (pending) closePending(JSON.stringify({ cancelled: true }));
      return;   // a cancellation with no open call has nothing to attach to
    }

    // The entry a gate resolves into carries the same action as the pending call, so it
    // becomes that call's output rather than a second call.
    if (pending && pending.name === parsed.tool) {
      closePending(renderToolOutput(parsed.result, entry?.sequence_number, parsed.tool, isEarlier(entry)));
      return;
    }

    if (pending) closePending();

    const replayedId = replayItems(parsed, entry);
    if (!replayedId) synthesiseCall(entry, callId, parsed.tool, parsed.params, parsed.turn);
    pushOutput({
      type:    'function_call_output',
      call_id: replayedId ?? callId,
      output:  renderToolOutput(parsed.result, entry?.sequence_number, parsed.tool, isEarlier(entry)),
    });
  });

  if (pending) closePending();
  flushTurn();

  return items;
}

/**
 * Project a workflow's step array down to what was actually asked for.
 *
 * `read_workflow` returning all 28 steps of `process_receipt` is 19,125 characters, past the
 * transcript cap, so the last two steps never arrived — which is how a step 13 rewrite lost
 * the alias count. The remedy is not a bigger cap: it is not fetching what was not wanted.
 *
 * `outline` gives shape before content — step, type, what it writes, where it routes, how big
 * it is — so a specific step can be named and then read whole. Neither view is silent about
 * being partial: both report the full step count, and a selector reports what it could not find.
 *
 * @param {Array}  steps            The workflow's full step array
 * @param {object} [opts]
 * @param {Array}  [opts.selected]  Step identifiers to return whole
 * @param {boolean}[opts.outline]   Return one summary line per step instead of the steps
 */
export function projectWorkflowSteps(steps, { selected, outline } = {}) {
  const all = Array.isArray(steps) ? steps : [];

  if (outline) {
    return {
      step_count: all.length,
      outline: all.map(s => ({
        step:        s?.step ?? null,
        type:        s?.type ?? null,
        output_key:  s?.output_key ?? null,
        on_success:  s?.on_success ?? null,
        on_else:     s?.on_else ?? null,
        description: s?.description ?? null,
        chars:       JSON.stringify(s ?? null).length,
      })),
      note: 'Outline only. Call read_workflow again with steps: ["<step>"] to read any of these whole.',
    };
  }

  if (Array.isArray(selected) && selected.length > 0) {
    const wanted = selected.map(String);
    const picked = all.filter(s => wanted.includes(String(s?.step)));
    const missing = wanted.filter(w => !all.some(s => String(s?.step) === w));
    return {
      step_count: all.length,
      steps:      picked,
      returned:   picked.map(s => s?.step),
      omitted:    all.length - picked.length,
      ...(missing.length && { not_found: missing }),
    };
  }

  return { step_count: all.length, steps: all };
}

// A PGC_WorkflowRunStep row's step identifier, and its one-line outline.
const stepOf = (row) => String(row.input_snapshot?.step ?? row.step_number);
const stepLine = (row) => ({
  step:         stepOf(row),
  type:         row.step_type,
  status:       row.status,
  duration_ms:  row.duration_ms ?? null,
  ...(row.retry_count ? { retry_count: row.retry_count } : {}),
  ...(row.error       ? { error: row.error } : {}),
  ...(row.output_snapshot?.answer ? { answered: row.output_snapshot.answer.userResponse } : {}),
  output_chars: row.output_snapshot?.chars ?? null,
});

// Consecutive executed steps of one type and status, this many or more, are one outline line.
const COLLAPSE_STEP_RUN = 3;

/**
 * Collapse runs of consecutive executed steps that share a type and status into one line with
 * their count. An iterator's passes are the case that matters: in session 1293 one test-run
 * event listed 111 lines, 51 of them the same `serv_query` once per receipt item, and a run's
 * outline (194 steps) passed the transcript cap. A line carrying an error, a retry or a notify
 * step's message is never folded in, because it is the line someone is looking for.
 *
 * @param {Array} lines  Outline lines in execution order ({ step, type, status, duration_ms, output_chars, … })
 * @returns {Array}
 */
export function collapseStepLines(lines = []) {
  const plain = (l) => !('error' in l) && !('retry_count' in l) && !('notified' in l) && !('answered' in l);
  const sum   = (run, key) => run.every(l => l[key] == null) ? null : run.reduce((t, l) => t + (l[key] ?? 0), 0);
  const out = [];
  for (let i = 0; i < lines.length;) {
    let j = i;
    while (j + 1 < lines.length && plain(lines[i]) && plain(lines[j + 1])
      && lines[j + 1].type === lines[i].type && lines[j + 1].status === lines[i].status) j++;
    const run = lines.slice(i, j + 1);
    out.push(...(run.length >= COLLAPSE_STEP_RUN
      ? [{ steps: `${run[0].step}…${run[run.length - 1].step}`, type: run[0].type, status: run[0].status,
          count: run.length, duration_ms: sum(run, 'duration_ms'), output_chars: sum(run, 'output_chars') }]
      : run));
    i = j + 1;
  }
  return out;
}

// A list in a gate dialog longer than this shows its first GATE_LIST_SHOWN entries.
const GATE_LIST_MAX   = 20;
const GATE_LIST_SHOWN = 10;

/**
 * Bound a gate dialog's long lists for a run event, and say where the rest is. A receipt gate
 * carried all 51 items in its reveal on every event — a few thousand characters re-read on every
 * later turn. The dialog in full stays one read away: read_workflow_run renders the waiting gate
 * whole.
 *
 * @param {*}      dialog
 * @param {number} runId
 * @returns {*}
 */
export function boundGateDialog(dialog, runId) {
  const walk = (v) => {
    if (Array.isArray(v)) {
      if (v.length <= GATE_LIST_MAX) return v.map(walk);
      return [...v.slice(0, GATE_LIST_SHOWN).map(walk), {
        withheld: `${v.length - GATE_LIST_SHOWN} more of ${v.length}. read_workflow_run({ runId: ${runId} }) shows the waiting gate in full.`,
      }];
    }
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]));
    return v;
  };
  return walk(dialog);
}

/**
 * What a test run's message means for the call waiting on it, or null when it does not end the
 * wait — a notification the run sent on its way to its next gate. A gate, an error, completion,
 * or any message once the run has stopped all end it. The steps run since the call are listed,
 * with what each notify step said, since notifications do not wake her on their own.
 *
 * @param {object} args
 * @param {object} args.message   The run's message (HUMAN_GATE, HUMAN_NOTIFICATION, WORKFLOW_ERROR, WORKFLOW_COMPLETED)
 * @param {object} args.run       PGC_WorkflowRun row
 * @param {object} [args.workflow]
 * @param {Array}  args.stepRows  PGC_WorkflowRunStep rows executed since the call, in order
 * @returns {object|null}
 */
export function describeRunEvent({ message, run, workflow = null, stepRows = [] }) {
  const stopped  = ['completed', 'failed', 'cancelled'].includes(run.status);
  const atBreak  = run.status === 'awaiting_llm_break';
  const endsWait = ['HUMAN_GATE', 'WORKFLOW_ERROR', 'WORKFLOW_COMPLETED'].includes(message?.type)
    || ((stopped || atBreak) && message?.type === 'HUMAN_NOTIFICATION');
  if (!endsWait) return null;

  const { outline: _outline, note: _note, executed_step_count: _count, ...summary } =
    projectWorkflowRun({ run, workflow, stepRows, outline: true });
  // A replay break: the llm_call whose recorded response could not be served. The assembled
  // prompt is left out — it is the size of a whole prompt; the drift says what changed.
  const report = atBreak ? breakReport(run) : null;
  const { instructions: _prompt, ...breakSummary } = report ?? {};
  return {
    event: atBreak ? 'LLM_BREAK' : message.type === 'HUMAN_NOTIFICATION' ? run.status : message.type,
    ...summary,
    ...(report ? { break: breakSummary, resolutions: (message.breakActions ?? []).map(a => ({ resolution: a.resolution, ...(a.sessionId != null ? { sessionId: a.sessionId } : {}) })) } : {}),
    // The gate as it was sent, which can carry what the plain gate does not — a form redrawn
    // with "Please complete …" is the same gate, and the warning is the whole event.
    ...(summary.waiting_gate
      ? { waiting_gate: { ...summary.waiting_gate, dialog: boundGateDialog(
          message.type === 'HUMAN_GATE' && message.dialog ? message.dialog : summary.waiting_gate.dialog, run.id) } }
      : {}),
    steps_since: collapseStepLines(stepRows.map(row => (
      row.step_type === 'notify' && row.output_snapshot?.summary
        ? { ...stepLine(row), notified: row.output_snapshot.summary } : stepLine(row)
    ))),
    ...(message.message ? { message: message.message } : {}),
  };
}

/**
 * Project a workflow run down to what was asked for, as projectWorkflowSteps does a workflow.
 *
 * A run's live state is its stack: PGC_WorkflowRun.state is written only when the run
 * completes, so the top frame's local_state is read while the run is live or has failed, and
 * state.local_state once it has completed. A waiting gate is rendered with buildDialog from
 * the gate frame — the call the resume paths use to redraw it — so the dialog is what the
 * person answering it sees, every {{token}} resolved.
 *
 * A step's output_snapshot is a bounded summary. `steps` therefore also returns the value now
 * held at that step's output_key, which is the output in full.
 *
 * @param {object} args
 * @param {object} args.run        PGC_WorkflowRun row
 * @param {object} [args.workflow] The PGC_Workflow row the run executes (its own version)
 * @param {Array}  args.stepRows   PGC_WorkflowRunStep rows, in execution order
 * @param {boolean} [args.outline] One line per executed step
 * @param {Array}  [args.selected] Step identifiers to return in full
 * @param {string} [args.path]     Dot or JSONPath into each selected step's value — one field
 *                                 instead of six run_sql calls to dig it out (session 1293)
 * @returns {object}
 */
export function projectWorkflowRun({ run, workflow = null, stepRows = [], outline, selected, path }) {
  const stack      = Array.isArray(run.stack) ? run.stack : [];
  const top        = stack.length > 0 ? stack[stack.length - 1] : null;
  const localState = top?.local_state ?? run.state?.local_state ?? null;

  const waitingGate = run.status === 'awaiting_human_gate' && top?.type === 'human_gate'
    ? {
        gate_id:       top.gate_id ?? null,
        gate_type:     top.gate_type,
        step:          String(top.step_number),
        waiting_since: top.pushed_at ?? null,
        dialog:        buildDialog(top.step_ref ?? {}, top.local_state ?? {}),
      }
    : null;

  const summary = {
    run_id:              run.id,
    workflow:            workflow?.name ?? null,
    workflow_version:    workflow?.version ?? null,
    // The run's label (docs/arch-web-app.md §2.4) — null until display.run_label can be filled.
    label:               run.label ?? null,
    status:              run.status,
    triggered_by:        run.triggered_by ?? null,
    test_run:            run.sandbox != null,
    started_at:          run.started_at ?? null,
    completed_at:        run.completed_at ?? null,
    current_step:        top?.current_step ?? top?.step_number ?? null,
    error:               run.error ?? null,
    waiting_gate:        waitingGate,
    executed_step_count: stepRows.length,
  };

  if (outline) {
    return {
      ...summary,
      outline: collapseStepLines(stepRows.map(stepLine)),
      note:    'Outline only; consecutive steps of one type and status are one line with their count. Call read_workflow_run again with steps: ["<step>"] for each execution of a step and its output in full.',
    };
  }

  if (Array.isArray(selected) && selected.length > 0) {
    const wanted   = selected.map(String);
    const defs     = Array.isArray(workflow?.steps) ? workflow.steps : [];
    const picked   = stepRows.filter(row => wanted.includes(stepOf(row)));
    const notRun   = wanted.filter(w => !picked.some(row => stepOf(row) === w));
    const current  = Object.fromEntries(wanted.map(w => {
      const outputKey = defs.find(s => String(s?.step) === w)?.output_key;
      if (!outputKey) return [w, { output_key: null }];
      const value = localState ? resolvePath(localState, outputKey) ?? null : null;
      return [w, path
        ? { output_key: outputKey, path, value: value === null ? null : resolvePath(value, path) ?? null }
        : { output_key: outputKey, value }];
    }));
    return {
      ...summary,
      executions: picked.map(row => ({ ...stepLine(row), executed_at: row.executed_at ?? null, output_summary: row.output_snapshot?.summary ?? null })),
      current_output: current,
      ...(localState ? {} : { note: 'This run kept no state (it was cancelled), so no output value can be read back.' }),
      ...(notRun.length && { not_run: notRun }),
    };
  }

  return {
    ...summary,
    last_step: stepRows.length > 0 ? stepLine(stepRows[stepRows.length - 1]) : null,
    note:      'Pass outline: true for every executed step, or steps: ["<step>"] for named steps\' outputs in full.',
  };
}

// ---------------------------------------------------------------------------
// Execute a read tool and return the result object
// ---------------------------------------------------------------------------

export async function executeReadTool(action, params, traceId, session) {
  try {
    switch (action) {

      case 'query_table': {
        const { tableName, filters = [], orderBy, limit, vectorSearch, columns } = params;
        if (!tableName) return { error: 'tableName is required' };
        // `columns` projects at SERV rather than returning whole rows for one field. This is
        // the largest single source of capped results — 28 of the 50 tool results that have
        // ever exceeded the transcript cap were query_table, the worst at 120,821 characters,
        // because a JSONB column comes back whole. getRows has taken the whitelist since
        // Sprint 10; it simply was never passed through here.
        const resp = await getRows(tableName, filters, orderBy, limit ?? 20, vectorSearch, columns);
        return { ...withReadProvenance(resp), rows: resp.rows ?? [] };
      }

      case 'run_sql': {
        const { selectSql, target } = params;
        if (!selectSql) return { error: 'selectSql is required' };
        const { servPost } = await import('../shared/serv-client.mjs');
        const resp = await servPost('/api/v1/serv/table/runSql', { selectSql, target });
        return { count: resp.count, rows: resp.rows ?? [] };
      }

      // The other half of the cap: every tool result is persisted to PGC_SessionEntry in full,
      // and only the copy handed to the gateway is bounded. This reads the stored row back, so
      // a truncated tail is recoverable rather than lost. Bounded itself, and it says how much
      // is left — paging is the caller's decision, not a silent one.
      case 'read_session_entry': {
        const { sequence, offset = 0, limit, path, part = 'result' } = params;
        if (sequence === undefined || sequence === null) return { error: 'sequence is required' };
        if (!session?.id) return { error: 'read_session_entry is only available inside a session' };

        const resp = await getRows(
          'PGC_SessionEntry',
          [
            { column: 'session_id',      op: 'eq', value: session.id },
            { column: 'sequence_number', op: 'eq', value: sequence },
          ],
          null,
          1
        );
        const row = resp.rows?.[0];
        if (!row) return { error: `No entry at sequence ${sequence} in session ${session.id}` };

        let stored = null;
        try { stored = JSON.parse(row.content); } catch { /* a plain user message, not a JSON entry */ }
        // The stored envelope is { tool, params, result, items }. `result` is what the model
        // saw; `items` is the gateway's own echo of the call and is noise on the way back.
        // `part: 'arguments'` reads what the call was made with — `params`, the arguments less
        // reasoning — which an earlier request's stub withholds as well as its result.
        const payload  = part === 'arguments'
          ? (stored?.params ?? null)
          : stored && 'result' in stored ? stored.result : (stored ?? row.content);
        const selected = path ? resolvePath(payload, path) : payload;
        const text     = typeof selected === 'string' ? selected : JSON.stringify(selected ?? null);

        const start     = Math.max(0, Number(offset) || 0);
        const window    = Math.min(Number(limit) || MAX_RECALL_CHARS, MAX_RECALL_CHARS);
        const slice     = text.slice(start, start + window);
        const remaining = Math.max(0, text.length - (start + slice.length));

        return {
          sequence,
          tool:           stored?.tool ?? null,
          ...(part === 'arguments' && { part }),
          ...(path && { path }),
          total_chars:    text.length,
          offset:         start,
          returned_chars: slice.length,
          remaining,
          content:        slice,
          ...(remaining > 0 && {
            note: `Call again with offset: ${start + slice.length} for the next ${Math.min(remaining, MAX_RECALL_CHARS)} characters.`,
          }),
        };
      }

      case 'list_capabilities': {
        const { category, status } = params;
        const filters = [];
        if (category) filters.push({ column: 'category', op: 'eq', value: category });
        if (status)   filters.push({ column: 'status',   op: 'eq', value: status });
        const resp = await getRows('PGC_Capability', filters, { column: 'capability_key', direction: 'asc' }, 100);
        return { ...withReadProvenance(resp), capabilities: resp.rows ?? [] };
      }

      case 'list_schedules': {
        const { listSchedules } = await import('../shared/scheduler-client.mjs');
        return await listSchedules(params.workflowName);
      }

      case 'query_entity': {
        const { entityName, filters = [], limit } = params;
        if (!entityName) return { error: 'entityName is required' };
        const { servPost } = await import('../shared/serv-client.mjs');
        const resp = await servPost('/api/v1/serv/entity/listEntities', {
          entityName,
          ...(filters.length && { filters }),
          ...(limit          && { limit }),
        });
        return { count: resp.count, entities: resp.entities ?? [] };
      }

      case 'read_memory': {
        const { filters = [], limit } = params;
        // PGC_Memory.priority is 1-10 with LOWER meaning more important (arch-memory.md 4.4),
        // which is the direction memory-client.mjs has always read it in. This sorted DESC and
        // so ranked the least important band first: the fire-and-forget run_complete rows sit
        // at 8, and ten of them filled every page of a domain's memories.
        const resp = await getRows(
          'PGC_Memory',
          filters,
          [{ column: 'priority', direction: 'asc' }, { column: 'created_at', direction: 'desc' }, { column: 'id', direction: 'desc' }],
          limit ?? 10
        );
        return { ...withReadProvenance(resp), rows: resp.rows ?? [] };
      }

      case 'read_workflow': {
        const { workflowName, steps: selected, outline } = params;
        if (!workflowName) return { error: 'workflowName is required' };
        const resp = await getRows(
          'PGC_Workflow',
          [{ column: 'name', op: 'eq', value: workflowName }],
          { column: 'version', direction: 'desc' },
          1
        );
        const wf = resp.rows?.[0];
        if (!wf) return { error: `Workflow "${workflowName}" not found` };
        return {
          name:        wf.name,
          version:     wf.version,
          domain:      wf.domain,
          description: wf.description ?? null,
          display:     wf.display ?? null,
          // Derived from the steps, because PGC_Workflow declares no input schema. These
          // are the keys the workflow READS — supplying a key it does not read is silently
          // discarded, and omitting one it does read resolves to undefined with no error.
          expected_input: expectedRunInput(wf.steps),
          ...projectWorkflowSteps(wf.steps, { selected, outline }),
        };
      }

      case 'read_workflow_run': {
        const { runId, steps: selected, outline, path } = params;
        if (!runId) return { error: 'runId is required' };
        const runResp = await getRows(
          'PGC_WorkflowRun',
          [{ column: 'id', op: 'eq', value: runId }],
          undefined, 1, undefined,
          RUN_READ_COLUMNS
        );
        const run = runResp.rows?.[0];
        if (!run) return { error: `Workflow run ${runId} not found` };
        const [wfResp, stepResp] = await Promise.all([
          getRows('PGC_Workflow', [{ column: 'id', op: 'eq', value: run.workflow_id }], undefined, 1, undefined,
            ['name', 'version', 'steps']),
          getRows('PGC_WorkflowRunStep', [{ column: 'run_id', op: 'eq', value: runId }], 'id ASC', undefined, undefined,
            ['step_number', 'step_type', 'status', 'retry_count', 'input_snapshot', 'output_snapshot', 'error', 'duration_ms', 'executed_at']),
        ]);
        return {
          ...projectWorkflowRun({ run, workflow: wfResp.rows?.[0] ?? null, stepRows: stepResp.rows ?? [], outline, selected, path }),
          ...(stepResp.limit_applied && { step_rows: withReadProvenance(stepResp) }),
        };
      }

      case 'read_prompt': {
        const { intentCategory } = params;
        if (!intentCategory) return { error: 'intentCategory is required' };
        const resp = await getRows(
          'PGC_Prompt',
          [{ column: 'intent_category', op: 'eq', value: intentCategory }],
          { column: 'version', direction: 'desc' },
          1
        );
        const p = resp.rows?.[0];
        if (!p) return { error: `Prompt "${intentCategory}" not found` };
        return { id: p.id, intent_category: p.intent_category, version: p.version, domain: p.domain, prompt_text: p.prompt_text, output_schema: p.output_schema, max_output_tokens: p.max_output_tokens ?? null, error_log: p.error_log ?? null };
      }

      case 'simulate_workflow': {
        const { steps, patch, level } = params;

        // A patch is merged here too. Without this the tool that checks a fix would demand
        // the whole array to check it, which defeats the patch it is meant to validate.
        let toSimulate = steps;
        let merge      = {};
        if (!Array.isArray(steps) && Array.isArray(patch)) {
          const resolved = await resolveProposedSteps(params, { requireBaseVersion: false });
          if (resolved.error) return resolved;
          toSimulate = resolved.merged;
          // What was simulated is not what she sent — it is her patch merged into the stored
          // array. Saying which array was judged, and in what order, is the difference
          // between a result she can act on and one she can only disbelieve.
          merge = mergeOutcome(resolved.mergeReport, resolved.merged);
        }

        if (!Array.isArray(toSimulate)) return { error: 'Send either steps, or workflowName with patch' };
        const { servPost } = await import('../shared/serv-client.mjs');
        const resp = await servPost('/api/v1/proc/simulate-workflow', { steps: toSimulate, ...(level !== undefined ? { level } : {}) });
        return { ...resp, ...merge };
      }

      case 'search_domain_help': {
        const { query } = params;
        if (!query) return { error: 'query is required' };
        const resp = await getRows(
          'PGC_DomainHelp',
          [],
          null,
          5,
          { column: 'embedding', queryText: query, threshold: 0.4 }
        );
        const rows = resp.rows ?? [];

        // What a domain can do is read from PGC_Workflow, never cached in
        // PGC_DomainHelp.commands — the same rule /help follows. Without this the tool
        // that resolves which domain a request is about cannot see any workflow
        // registered after the domain was created, including the ones this tool's own
        // caller built.
        const domains  = rows.map(r => r.domain).filter(Boolean);
        const wfResp   = domains.length > 0
          ? await getRows(
              'PGC_Workflow',
              [{ column: 'domain', op: 'in', value: domains }],
              { column: 'id', direction: 'asc' },
              null,
              null,
              ['id', 'name', 'domain', 'description', 'intent_keywords']
            )
          : { rows: [] };
        const byDomain = {};
        for (const wf of wfResp.rows ?? []) {
          (byDomain[wf.domain] = byDomain[wf.domain] ?? []).push({
            id:              wf.id,
            name:            wf.name,
            description:     wf.description,
            intent_keywords: wf.intent_keywords,
          });
        }

        return {
          count: resp.count,
          results: rows.map(r => ({
            domain:      r.domain,
            description: r.description,
            aliases:     r.aliases,
            commands:    r.commands,
            workflows:   byDomain[r.domain] ?? [],
            similarity:  r.similarity,
          })),
        };
      }

      case 'list_tables': {
        const { domain, prefix } = params;
        const filters = [];
        if (domain) filters.push({ column: 'domain',     op: 'eq',   value: domain });
        if (prefix) filters.push({ column: 'table_name', op: 'like', value: `${prefix}%` });
        const resp = await getRows('PGC_Schema', filters, { column: 'table_name', direction: 'asc' }, 100);
        return {
          tables: (resp.rows ?? []).map(r => ({
            name:    r.table_name,
            domain:  r.domain,
            columns: (r.columns ?? []).map(c => c.name),
          })),
        };
      }

      case 'read_pages': {
        const resp = await getRows('PGC_Page', [], 'id DESC', undefined, undefined, ['page_key', 'version', 'title', 'position', 'panels']);
        if (resp.truncated) return { error: 'PGC_Page read was cut short — pages withheld', total_matching: resp.total_matching };
        // Titles as stored (text or a language map), so a page sent back whole keeps its own.
        const pages = latestRows(resp.rows ?? []).map(r => ({ pageKey: r.page_key, version: r.version, title: r.title, position: r.position, panels: r.panels }));
        if (params.pageKey === undefined) return { count: pages.length, pages };
        const page = pages.find(p => p.pageKey === params.pageKey);
        return page ?? { error: `No page "${params.pageKey}". Pages: ${pages.map(p => p.pageKey).join(', ')}` };
      }

      case 'check_entity': {
        const { entities, tables } = await readEntityRegistry();
        const chosen = params.entityName === undefined ? entities : entities.filter(e => e.entity_name === params.entityName);
        if (!chosen.length) return { error: `No entity "${params.entityName}". Entities: ${entities.map(e => e.entity_name).join(', ')}` };
        const results = chosen.map(e => ({ entityName: e.entity_name, domain: e.domain, rootTable: e.root_table, ...entityJoinProblems(e, tables) }));
        return { count: results.length, failing: results.filter(r => r.problems.length).length, entities: results };
      }

      case 'list_physical_tables': {
        const { prefix = 'PGD_' } = params;
        const { servPost } = await import('../shared/serv-client.mjs');
        const resp = await servPost('/api/v1/serv/schema/listPhysicalTables', { prefix });
        return { count: resp.count, tables: resp.tables ?? [] };
      }

      default:
        return { error: `Unknown tool: ${action}` };
    }
  } catch (error) {
    console.error('proc/minds-eye: tool error', { action, traceId, error: error.message });
    return { error: error.message };
  }
}

// ---------------------------------------------------------------------------
// Post a turn-limit notification
// ---------------------------------------------------------------------------

/**
 * Why a round ended on a continue gate, for the experience layer to say so: after a reply to a
 * follow-up (the gate is re-posted so the earlier task can be resumed), on the round's time
 * budget, or on the turn limit. The action limit is decided where it is hit. Pure — exported
 * for test.
 */
export function continueGateReason({ responded, budgetExhausted, cutOff = false }) {
  if (responded)       return 'after_followup';
  // Her last response was cut off and not yet asked again: it was not kept, so the person is
  // never told nothing went wrong (session 1467).
  if (cutOff)          return 'cut_off';
  if (budgetExhausted) return 'round_budget';
  return 'turn_limit';
}

/**
 * The continue gate (`minds_eye_continue_gate`). `reason` is why it was posted —
 * `turn_limit`, `action_limit`, `round_budget`, `cut_off` or `after_followup` — and only what the user is
 * told differs; a round that stopped on time means nothing is wrong. `afterTruncation` says the
 * round ended before a cut-off response was asked for again, so the next round must open with
 * the notice. `atSeq` is the entry it was posted after: a click is refused once the session has
 * moved past it (staleGateRefusal).
 */
async function postContinueGate({ sessionId, callback, traceId, reason, atSeq = null, afterTruncation = false }) {
  if (!callback) return;
  await enqueueCallback(callback, {
    type:             'HUMAN_GATE',
    gate_type:        'minds_eye_continue_gate',
    sessionId,
    atSeq,
    traceId,
    reason,
    resetActionCount: reason === 'action_limit',
    ...(afterTruncation ? { afterTruncation: true } : {}),
  });
}
