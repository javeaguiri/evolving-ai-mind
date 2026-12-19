// Copyright (c) 2026 Javea Guiri. All rights reserved.
// Licensed under the GNU Affero General Public License v3.0 (AGPL-3.0).
// See LICENSE file in the project root for full license terms.
// src/ui/slackbot/callback.mjs
// SQS-triggered Lambda — consumes SYSSQSCallbackResults messages.
// Routes on callback.provider and posts replies back to the originating UI.
// No HTTP trigger — fires only when a message lands on SYSSQSCallbackResults.
//
// Message type taxonomy:
//   HUMAN_GATE          — suspends workflow, renders interactive dialog via dialogToBlocks()
//   HUMAN_NOTIFICATION  — informational text message, rendered via textToBlocks()
//   WORKFLOW_ERROR      — workflow failure summary (error summarisation applied in EXP tier)
//   EXPLAIN_STEP_SELECT — /explain <run_id> matched multiple llm_call steps; posts a
//                         button per step so the user can pick which one to ask about
//   PING_SQS_RESULT     — dev/system ping with hop timing context
//   PING_E2E_RESULT     — dev/system ping with round-trip timing context
//
// Adding a new UI provider:
//   1. Add a case to routeCallback() below.
//   2. No new queue or Lambda needed for the common case.

import { randomUUID }        from 'node:crypto';
import { WebClient }         from '@slack/web-api';
import { FORM_BLOCK_PREFIX, FORM_PAGER_PREFIX, LIST_PAGER_PREFIX, EMPTY_OPTION_VALUE, listIdBlockId, numberActionId, NOVIA_ANSWER_PREFIX, NOVIA_COMMENT_PREFIX, NOVIA_NOTE_BLOCK, preservedContentBlocks } from './form-fields.mjs';
import { summariseWorkflowError } from '../shared/workflow-error.mjs';
import { formatColumnHeader }    from '../shared/column-header.mjs';

const slack = new WebClient(process.env.SLACK_BOT_TOKEN);

// ---------------------------------------------------------------------------
// Provider router — add new UI providers here.
// callback: { provider, channel, threadId }
// ---------------------------------------------------------------------------
async function routeCallback(callback, text, blocks) {
  switch (callback?.provider) {
    case 'slack':
      await slack.chat.postMessage({
        channel:   callback.channel,
        thread_ts: callback.threadId || undefined,
        text,
        blocks,
      });
      break;

    // Future providers:
    // case 'teams': await postToTeams(callback, text, blocks); break;
    // case 'webhook': await postToWebhook(callback, text); break;

    default:
      console.warn('callback: unknown provider', callback?.provider);
  }
}

export async function handler(event) {
  const failures = [];

  for (const record of event.Records) {
    const success = await processRecord(record);
    if (!success) {
      failures.push({ itemIdentifier: record.messageId });
    }
  }

  return { batchItemFailures: failures };
}

// A Slack rejection that will recur identically on every retry. These are payload
// defects — the message we built is not renderable — as opposed to rate limits, 5xx or
// network faults, which are worth retrying. Retrying a payload defect just posts the
// same failure three times and then loses it.
const PERMANENT_SLACK_ERRORS = new Set([
  'invalid_blocks',
  'invalid_blocks_format',
  'invalid_arguments',
  'msg_too_long',
  'msg_blocks_too_long', // total block payload size — fires well under the documented 40k (run 872)
  'too_many_attachments',
]);

export function isPermanentRenderFailure(error) {
  return PERMANENT_SLACK_ERRORS.has(error?.data?.error);
}

// Last resort: plain text, no blocks. Whatever Slack just refused was in the blocks, so
// the fallback deliberately carries none — there is nothing left for it to reject.
async function notifyRenderFailure(message, error) {
  const { callback, traceId, workflowRunId } = message;
  if (!callback?.channel) return;

  const reason = error?.data?.errors?.[0] ?? error?.data?.error ?? error.message;
  const text =
    `⚠️ *This step couldn't be displayed* — Slack rejected the message.\n\n` +
    `\`${reason}\`\n\n` +
    (workflowRunId
      ? `The workflow is paused and cannot continue on its own (runId: ${workflowRunId}).`
      : `traceId: ${traceId}`);

  try {
    await slack.chat.postMessage({
      channel:   callback.channel,
      thread_ts: callback.threadId,
      text,
    });
    console.info('callback: render failure reported to user', { workflowRunId, traceId });
  } catch (fallbackError) {
    // If a bare-text post fails too, the channel or token is broken — nothing can reach
    // the user, and there is no further fallback worth attempting.
    console.error('callback: could not report render failure', {
      traceId, error: fallbackError.message,
    });
  }
}

async function processRecord(record) {
  const messageId = record.messageId;

  let message;
  try {
    message = JSON.parse(record.body);
  } catch (error) {
    console.error('callback: invalid JSON', { messageId, error: error.message });
    return true; // discard unparseable messages
  }

  console.info('callback received', {
    type:      message.type,
    traceId:   message.traceId,
    messageId,
  });

  try {
    switch (message.type) {

      case 'PING_SQS_RESULT':
        await postPingSqsResult(message);
        break;

      case 'PING_E2E_RESULT':
        await postPingE2eResult(message);
        break;

      case 'HUMAN_GATE':
        await postHumanGate(message);
        break;

      case 'HUMAN_NOTIFICATION':
        await postHumanNotification(message);
        break;

      case 'WORKFLOW_ERROR':
        await postWorkflowError(message);
        break;

      case 'EXPLAIN_STEP_SELECT':
        await postExplainStepSelect(message);
        break;

      case 'GATE_MOVED':
        await postGateMoved(message);
        break;

      case 'GATE_ANSWERED':
        await postGateAnswered(message);
        break;

      case 'GATE_PAGE':
        await postGatePage(message);
        break;

      default:
        console.warn('callback: unknown message type', message.type);
    }

    return true;

  } catch (error) {
    console.error('callback: Slack post error', {
      type:     message.type,
      traceId:  message.traceId,
      error:    error.message,
      // @slack/web-api errors carry the full API response body here (e.g. which
      // block/field triggered a validation error) — error.message alone is often
      // just the bare error code with no positional detail.
      slackData: error.data,
    });

    // The Experience tier exists to deliver results to the user. A failure it swallows
    // is worse than no tier at all: until now a rejected post was logged, retried three
    // times, and dropped into the DLQ, leaving the user staring at a thread where
    // nothing ever arrived and a run parked at awaiting_human_gate forever (run 711).
    //
    // A rendering rejection is PERMANENT — the same blocks will be rejected on every
    // retry, so retrying only re-runs the failure. Tell the user in plain text (no
    // blocks, so nothing about the payload that Slack just rejected can fail again) and
    // stop. Transient failures (rate limits, 5xx, network) still retry untouched.
    if (isPermanentRenderFailure(error)) {
      await notifyRenderFailure(message, error);
      return true; // discard — a retry would reproduce it verbatim
    }
    return false; // transient — return to queue for retry
  }
}

// ---------------------------------------------------------------------------
// textToBlocks — shared utility for HUMAN_NOTIFICATION and WORKFLOW_ERROR.
// Splits text on newlines into ≤2800-char section blocks to stay safely under
// Slack's 3000-character hard limit. Appends a context block when contextText
// is provided. All notification handlers call this — the limit is never missed.
// ---------------------------------------------------------------------------

// toSlackMrkdwn — translate standard markdown into Slack's `mrkdwn` flavor.
//
// The procedure layer authors standard markdown and must stay ignorant of how any
// experience layer renders it (MISTRAL.md, experience/procedure partition). `mrkdwn`
// supports a narrower and differently-spelled set than standard markdown
// (docs/slack-block-kit.md "mrkdwn vs markdown syntax"), so every gap is closed here
// rather than by a prompt rule teaching /proc this layer's syntax:
//
//   **bold** / __bold__  -> *bold*        ~~strike~~   -> ~strike~
//   # Heading            -> *Heading*     - [ ] item   -> ☐ item  (- [x] -> ☑)
//   [text](url)          -> <url|text>    ![alt](url)  -> <url|alt>  (never embedded)
//
// Order matters: headings normalise to standard `**`, so the bold pass then spells them
// for this layer — one place that knows `mrkdwn` bold is a single asterisk. Inline and
// fenced code are split out first and passed through literally. A lone `*`/`_`/`~` is
// left alone, since those are already Slack's own marks.
//
// The `markdown` block path is NOT normalized — it accepts standard markdown as-is, so
// converting there would turn bold into italic.
export function toSlackMrkdwn(text) {
  if (typeof text !== 'string') return text;
  if (!/[*_~#[]/.test(text)) return text;                // no mark of any kind
  return text.split(/(```[\s\S]*?```|`[^`]*`)/g).map((seg, i) => {
    if (i % 2 === 1) return seg;                         // a code span/block — leave literal
    return seg
      // ATX heading -> a bold line. Emitted as standard `**` so the bold pass below
      // spells it; already-bold heading text is passed through rather than double-wrapped.
      .replace(/^ {0,3}#{1,6}[ \t]+(.+?)[ \t]*#*[ \t]*$/gm,
        (_, h) => (/^\*\*[\s\S]*\*\*$/.test(h.trim()) ? h.trim() : `**${h.trim()}**`))
      .replace(/\*\*(?=\S)([\s\S]*?\S)\*\*/g, '*$1*')    // **bold** -> *bold*
      .replace(/__(?=\S)([\s\S]*?\S)__/g, '*$1*')        // __bold__ -> *bold*
      .replace(/~~(?=\S)([\s\S]*?\S)~~/g, '~$1~')        // ~~strike~~ -> ~strike~
      .replace(/^(\s*)[-*+][ \t]+\[([ xX])\][ \t]+/gm,   // - [ ] / - [x] -> ☐ / ☑
        (_, indent, mark) => `${indent}${mark === ' ' ? '☐' : '☑'} `)
      .replace(/!?\[([^\]]*)\]\(([^)\s]+)\)/g,           // [text](url) -> <url|text>
        (m, label, url) => (label ? `<${url}|${label}>` : `<${url}>`));
  }).join('');
}

function textToBlocks(text, contextText) {
  const BLOCK_CHAR_LIMIT = 2800;
  const blocks = [];
  text = toSlackMrkdwn(text);

  if (text.length <= BLOCK_CHAR_LIMIT) {
    blocks.push({ type: 'section', text: { type: 'mrkdwn', text } });
  } else {
    const lines = text.split('\n');
    let chunk = '';
    for (const line of lines) {
      const candidate = chunk ? chunk + '\n' + line : line;
      if (candidate.length > BLOCK_CHAR_LIMIT) {
        if (chunk) blocks.push({ type: 'section', text: { type: 'mrkdwn', text: chunk } });
        chunk = line.length > BLOCK_CHAR_LIMIT ? line.slice(0, BLOCK_CHAR_LIMIT - 3) + '...' : line;
      } else {
        chunk = candidate;
      }
    }
    if (chunk) blocks.push({ type: 'section', text: { type: 'mrkdwn', text: chunk } });
  }

  if (contextText) {
    blocks.push({
      type: 'context',
      elements: [{ type: 'mrkdwn', text: contextText }],
    });
  }

  return blocks;
}

// ---------------------------------------------------------------------------
// markdownToBlocks — Novia reply renderer using Slack's markdown block type.
// Splits text into heading, code-block, and prose segments first.
//
// Heading lines (`#` through `######`) become dedicated `header` blocks with a
// real `level` (1-4, capped — Slack's header block only supports H1-H4; `####`
// and deeper all render as H4). This is a different mechanism from the `#`
// syntax inside a `markdown` block's own text, which Slack renders at a single
// fixed size regardless of level (verified against docs.slack.dev/reference/
// block-kit/blocks/markdown-block — see docs/slack-block-kit.md). Splitting
// headings out into their own `header` blocks is the only way to get real
// visual hierarchy (Sprint 7 Track D2).
//
// Code blocks become a dedicated single block each — splitting on \n\n inside
// a code block would break the ``` pair across separate Slack blocks (each
// renders independently), leaving fences unclosed. Prose segments are then
// split on paragraph boundaries as before.
// ---------------------------------------------------------------------------

const HEADER_TEXT_LIMIT  = 150; // Slack header block text.text max length
const SLACK_BLOCK_LIMIT  = 50;  // Slack rejects any message with more than 50 blocks (invalid_blocks)

export function markdownToBlocks(text, contextText) {
  const blocks = [];

  // Split on heading lines first (capturing so they're isolated from prose).
  const headingSegments = text.split(/^(#{1,6}[ \t]+.+)$/m);

  for (const seg of headingSegments) {
    const headingMatch = seg.match(/^(#{1,6})[ \t]+(.+)$/);
    if (headingMatch) {
      const level = Math.min(headingMatch[1].length, 4);
      let headingText = headingMatch[2].trim();
      if (headingText.length > HEADER_TEXT_LIMIT) {
        headingText = `${headingText.slice(0, HEADER_TEXT_LIMIT - 3)}...`;
      }
      blocks.push({ type: 'header', text: { type: 'plain_text', text: headingText, emoji: true }, level });
    } else if (seg.trim()) {
      blocks.push(...markdownProseToBlocks(seg));
    }
  }

  if (contextText) {
    blocks.push({ type: 'context', elements: [{ type: 'mrkdwn', text: contextText }] });
  }
  return blocks;
}

// markdownProseToBlocks — code-block and paragraph chunking for non-heading
// markdown text. Extracted from markdownToBlocks so heading segments never
// enter this path (a heading line is never chunked as prose).
//
// A paragraph holding a table is never cut at BLOCK_CHAR_LIMIT: Slack sets no
// per-block limit on a markdown block, only MARKDOWN_CUMULATIVE_LIMIT across the
// payload, and a table cut at 2800 lost every row past ~40 with no sign of it
// (run 908). Past 2800 it goes out whole as one block — one scrolling table — up
// to that limit; see markdownTableBlock. Under 2800 nothing changes.
function markdownProseToBlocks(text) {
  const BLOCK_CHAR_LIMIT = 2800;
  const blocks = [];

  // Split on fenced code blocks (capturing so delimiters stay in array).
  const segments = text.split(/(```[\s\S]*?```)/);

  for (const seg of segments) {
    if (seg.startsWith('```')) {
      // Code block — single block, never split internally.
      const block = seg.length > BLOCK_CHAR_LIMIT
        ? `${seg.slice(0, BLOCK_CHAR_LIMIT - 7)}...\n\`\`\``
        : seg;
      blocks.push({ type: 'markdown', text: block });
    } else {
      // Prose — split on paragraph boundaries and accumulate into chunks.
      const paragraphs = seg.split(/\n\n+/);
      let chunk = '';
      for (const para of paragraphs) {
        if (!para.trim()) continue;
        if (para.length > BLOCK_CHAR_LIMIT && containsMarkdownTable(para)) {
          if (chunk) blocks.push({ type: 'markdown', text: chunk });
          chunk = '';
          blocks.push(markdownTableBlock(para));
          continue;
        }
        const candidate = chunk ? `${chunk}\n\n${para}` : para;
        if (candidate.length > BLOCK_CHAR_LIMIT) {
          if (chunk) blocks.push({ type: 'markdown', text: chunk });
          chunk = para.length > BLOCK_CHAR_LIMIT ? `${para.slice(0, BLOCK_CHAR_LIMIT - 3)}...` : para;
        } else {
          chunk = candidate;
        }
      }
      if (chunk) blocks.push({ type: 'markdown', text: chunk });
    }
  }
  return blocks;
}

// containsMarkdownTable — a paragraph with at least one `| … |` row. A table often
// sits directly under a line of text with no blank line between (a list's heading).
const isTableRow            = l => /^\s*\|.*\|\s*$/.test(l);
const containsMarkdownTable = para => para.split('\n').some(isTableRow);

// markdownTableBlock — a paragraph holding a table as one markdown block, whole
// when it fits within MARKDOWN_CUMULATIVE_LIMIT. Past that it is cut between
// lines, never inside a row, and says how many rows it withheld — a silent cut
// cannot be told from a complete table.
function markdownTableBlock(para) {
  if (para.length <= MARKDOWN_CUMULATIVE_LIMIT) return { type: 'markdown', text: para };
  const lines = para.split('\n');
  const note  = i => `\n\n_…and ${lines.slice(i).filter(isTableRow).length} more rows not shown — narrow the list_`;
  let kept = lines[0];
  let i = 1;
  while (i < lines.length && kept.length + 1 + lines[i].length + note(i + 1).length <= MARKDOWN_CUMULATIVE_LIMIT) {
    kept += `\n${lines[i]}`;
    i++;
  }
  return { type: 'markdown', text: kept + note(i) };
}

// groupBlocksForSlack — splits content blocks into per-message groups honoring
// both the 50-block-per-message limit (maxBlocksPerGroup) and Slack's documented
// 12,000-character cumulative limit across all `markdown` blocks in one payload
// (docs.slack.dev/reference/block-kit/blocks/markdown-block). markdownToBlocks
// caps each individual block at 2800 chars, so no single block can exceed the
// cumulative limit on its own — a group always makes progress.
const MARKDOWN_CUMULATIVE_LIMIT = 12000;

function groupBlocksForSlack(blocks, maxBlocksPerGroup) {
  const groups = [];
  let current = [];
  let currentMarkdownChars = 0;

  for (const block of blocks) {
    const blockMarkdownChars = block.type === 'markdown' ? block.text.length : 0;
    const exceedsBlockCount   = current.length >= maxBlocksPerGroup;
    const exceedsMarkdownChars = currentMarkdownChars + blockMarkdownChars > MARKDOWN_CUMULATIVE_LIMIT;

    if (current.length > 0 && (exceedsBlockCount || exceedsMarkdownChars)) {
      groups.push(current);
      current = [];
      currentMarkdownChars = 0;
    }

    current.push(block);
    currentMarkdownChars += blockMarkdownChars;
  }

  if (current.length > 0) groups.push(current);
  return groups;
}

// ---------------------------------------------------------------------------
// Dev / system ping handlers — unique timing context, always short.
// Not merged into HUMAN_NOTIFICATION because their context blocks carry
// hop-specific timing fields that differ from the standard runId | traceId shape.
// ---------------------------------------------------------------------------

async function postPingSqsResult(message) {
  const { callback, result } = message;
  const contextText = `traceId: ${result.traceId} | hop1: ${result.hop1EnqueuedAt} | hop2: ${result.hop2ProcessedAt}`;
  await routeCallback(callback, result.message, textToBlocks(result.message, contextText));
  console.info('callback: PING_SQS_RESULT posted', {
    channel: callback.channel,
    traceId: message.traceId,
  });
}

async function postPingE2eResult(message) {
  const { callback, result } = message;
  const contextText = `traceId: ${result.traceId} | enqueued: ${result.enqueuedAt} | completed: ${result.completedAt}`;
  await routeCallback(callback, result.message, textToBlocks(result.message, contextText));
  console.info('callback: PING_E2E_RESULT posted', {
    channel: callback.channel,
    traceId: message.traceId,
  });
}

// ---------------------------------------------------------------------------
// noviaQuestionBlocks — Novia's questions, each with its own answer box, in a message.
//
// /proc sends { id, text, options? } per question. A question is its text, then a text box,
// or, when it offers choices, radio buttons (a select past Slack's 10) and a comment box.
// A closing box takes anything else. `room` is the blocks this message can spare: questions
// that do not fit are named in a line pointing at the closing box, never dropped silently.
// Block ids follow form-fields.mjs, which reads them back. Exported for test.
// ---------------------------------------------------------------------------

// Questions take at most this many of a message's 50 blocks, so the message they follow
// keeps room for its own content in the same post.
const QUESTION_BLOCK_ROOM = 30;
const OPTION_VALUE_LIMIT  = 150;  // an option value is at most 150 characters
const SECTION_TEXT_LIMIT  = 3000; // a section's text is at most 3000 characters

export function noviaQuestionBlocks(questions, room) {
  const blocks   = [];
  const reserved = 2;             // the closing box, and the line naming questions that did not fit
  let shown = 0;
  for (const [i, q] of questions.entries()) {
    const options = (q.options ?? []).slice(0, WIDGET_OPTION_LIMIT.select).map(o => ({
      text:  { type: 'plain_text', text: truncateOption(o) },
      value: String(o).slice(0, OPTION_VALUE_LIMIT),
    }));
    const size = options.length ? 3 : 2;
    if (blocks.length + size + reserved > room) break;
    const text = `*${i + 1}.* ${toSlackMrkdwn(q.text)}`;
    blocks.push({ type: 'section', text: { type: 'mrkdwn', text: text.length > SECTION_TEXT_LIMIT ? `${text.slice(0, SECTION_TEXT_LIMIT - 1)}…` : text } });
    if (options.length) {
      blocks.push({
        type:     'input',
        block_id: `${NOVIA_ANSWER_PREFIX}${q.id}`,
        optional: true,
        label:    { type: 'plain_text', text: 'Your answer' },
        element:  options.length <= WIDGET_OPTION_LIMIT.radio
          ? { type: 'radio_buttons', action_id: 'novia_value', options }
          : { type: 'static_select', action_id: 'novia_value', options, placeholder: { type: 'plain_text', text: 'Choose' } },
      });
      blocks.push({
        type:     'input',
        block_id: `${NOVIA_COMMENT_PREFIX}${q.id}`,
        optional: true,
        label:    { type: 'plain_text', text: 'Comment' },
        element:  { type: 'plain_text_input', action_id: 'novia_value' },
      });
    } else {
      blocks.push({
        type:     'input',
        block_id: `${NOVIA_ANSWER_PREFIX}${q.id}`,
        optional: true,
        label:    { type: 'plain_text', text: 'Your answer' },
        element:  { type: 'plain_text_input', action_id: 'novia_value', multiline: true },
      });
    }
    shown += 1;
  }
  if (shown < questions.length) {
    blocks.push({ type: 'context', elements: [{ type: 'mrkdwn',
      text: `Questions ${shown + 1}–${questions.length} did not fit in this message. They are in Novia's message above; answer them under *Anything else*.` }] });
  }
  blocks.push({
    type:     'input',
    block_id: NOVIA_NOTE_BLOCK,
    optional: true,
    label:    { type: 'plain_text', text: 'Anything else' },
    element:  { type: 'plain_text_input', action_id: 'novia_value', multiline: true },
  });
  return blocks;
}

// ---------------------------------------------------------------------------
// HUMAN_NOTIFICATION — universal informational text message.
// All workflow notifications, CRUD results, errors, and cancellations route here.
// message.message is always the display-ready text — PROC is responsible for
// producing human-readable content before enqueuing.
// ---------------------------------------------------------------------------

/**
 * The blocks under a minds-eye message that invites a reply (`invitesReply`, set by /proc): her
 * questions, each with an answer box, and the buttons that answer or continue. A message from a
 * session that invites none — a progress line — carries its sessionId for the record only, and
 * gets nothing. Her questions sit under the message so they are answered in place: the follow-up
 * modal covers the message it replies to, and a list in it cannot be copied apart from the rest.
 * Pure — exported for test.
 *
 * @param {{ invitesReply?: boolean, sessionId?: number, questions?: Array }} message
 * @returns {{ asked: object[], actions: object } | null}
 */
export function mindsEyeReplyBlocks({ invitesReply, sessionId, questions }) {
  if (!invitesReply || !sessionId) return null;
  const asked = Array.isArray(questions) && questions.length > 0
    ? noviaQuestionBlocks(questions, QUESTION_BLOCK_ROOM)
    : [];
  return {
    asked,
    actions: {
      type:     'actions',
      elements: [
        ...(asked.length ? [{
          type:      'button',
          text:      { type: 'plain_text', text: 'Send answers' },
          style:     'primary',
          action_id: 'minds_eye_answers',
          value:     JSON.stringify({ action: 'minds_eye_answers', sessionId }),
        }] : []),
        {
          type:      'button',
          text:      { type: 'plain_text', text: 'Continue with Novia' },
          action_id: 'minds_eye_followup',
          value:     JSON.stringify({ action: 'minds_eye_followup', sessionId }),
        },
      ],
    },
  };
}

async function postHumanNotification(message) {
  const { callback, traceId, workflowRunId, queryId, format, reveals, breakActions } = message;
  const text = message.message ?? 'No message provided.';
  const contextText = workflowRunId
    ? `runId: ${workflowRunId} | traceId: ${traceId}`
    : `traceId: ${traceId}`;

  // Build content blocks without suffix so chunking can manage them independently.
  // reveals (optional, notify steps only — Sprint 7 Track D2) render the same
  // way human_gate's reveal/reveals fields do, via the shared buildRevealBlock.
  // One budget for the whole message: Slack's 10,000-character table limit is aggregate
  // across every table in it, not per table.
  const tableBudget  = makeTableBudget();
  const revealBlocks = Array.isArray(reveals) ? reveals.map(r => buildRevealBlock(r, tableBudget)) : [];
  const contentBlocks = [
    ...(format === 'markdown' ? markdownToBlocks(text) : textToBlocks(text)),
    ...revealBlocks,
  ];

  // Suffix: context block + optional actions block — always on the last chunk only.
  const suffixBlocks = [
    { type: 'context', elements: [{ type: 'mrkdwn', text: contextText }] },
  ];
  const reply = mindsEyeReplyBlocks(message);
  if (reply) {
    suffixBlocks.unshift(...reply.asked);
    suffixBlocks.push(reply.actions);
  } else if (queryId) {
    suffixBlocks.push({
      type:     'actions',
      elements: [{
        type:      'button',
        text:      { type: 'plain_text', text: 'Ask follow-up' },
        action_id: 'explain_followup',
        value:     JSON.stringify({ action: 'explain_followup', queryId }),
      }],
    });
  }

  // A11 — a replay break's payload-free resolutions, rendered as buttons so a break is
  // resolvable from Slack without a shell. PROC supplies UI-agnostic descriptors; this layer only
  // maps them to Block Kit and never decides which are offered. The click routes via the
  // action.value (llm_break_resolution), not the action_id — indexed only to stay unique. Slack
  // caps an actions block at 5 elements, so overflow spills into further blocks.
  if (Array.isArray(breakActions) && breakActions.length > 0 && workflowRunId) {
    const buttons = breakActions.map((a, i) => ({
      type:      'button',
      text:      { type: 'plain_text', text: a.label },
      action_id: `llm_break_resolution_${i}`,
      ...(a.style ? { style: a.style } : {}),
      value:     JSON.stringify({
        action:        'llm_break_resolution',
        workflowRunId,
        resolution:    a.resolution,
        ...(a.sessionId != null ? { sessionId: a.sessionId } : {}),
      }),
    }));
    for (let i = 0; i < buttons.length; i += 5) {
      suffixBlocks.push({ type: 'actions', elements: buttons.slice(i, i + 5) });
    }
  }

  const chunkSize = SLACK_BLOCK_LIMIT - suffixBlocks.length;
  const groups     = groupBlocksForSlack(contentBlocks, chunkSize);

  for (let i = 0; i < groups.length; i++) {
    const isLast = i === groups.length - 1;
    await routeCallback(callback, text.slice(0, 150), isLast ? [...groups[i], ...suffixBlocks] : groups[i]);
  }

  console.info('callback: HUMAN_NOTIFICATION posted', {
    channel:    callback.channel,
    traceId,
    blockCount: contentBlocks.length + suffixBlocks.length,
  });
}

// ---------------------------------------------------------------------------
// WORKFLOW_ERROR — workflow failure.
// Error summarisation is applied here (EXP responsibility per architecture Section 3.1)
// because PROC emits raw technical error strings that may exceed Slack's block limit.
// Full detail is always in CloudWatch and PGC_Prompt.error_log.
// ---------------------------------------------------------------------------

// A click on a gate the run had already moved past — answered elsewhere, or clicked twice — is
// refused by resumeGate. Only the person who clicked is told, privately, in the run's thread.
export const GATE_MOVED_TEXT = 'Already answered — your click was not applied.';

async function postGateMoved(message) {
  const { callback, slackUserId, workflowRunId, traceId } = message;
  await slack.chat.postEphemeral({
    channel:   callback.channel,
    user:      slackUserId,
    text:      GATE_MOVED_TEXT,
    ...(callback.threadId ? { thread_ts: callback.threadId } : {}),
  });
  console.info('callback: GATE_MOVED posted', { channel: callback.channel, workflowRunId, traceId });
}

// ---------------------------------------------------------------------------
// GATE_ANSWERED — a gate's answer (docs/arch-web-app.md §8). One answered in Slack needs nothing:
// its click already replaced the buttons. One answered elsewhere finds the gate's message in the
// run's thread by the gate_id its buttons carry, and replaces the buttons with the answer, keeping
// the content. Reading the thread needs the bot's history scopes; without them the message is
// left as it is (a click there is still refused and told, GATE_MOVED).
// ---------------------------------------------------------------------------

const THREAD_UNREADABLE = new Set(['missing_scope', 'not_in_channel', 'channel_not_found', 'thread_not_found']);

/** The line that takes a gate's buttons' place. */
export function gateAnsweredText({ label, changes, answeredIn }) {
  const where = answeredIn === 'web' ? 'answered on the web' : 'answered elsewhere';
  return `✅ ${label} — ${where}${changes > 0 ? ` · ${changes} ${changes === 1 ? 'change' : 'changes'}` : ''}`;
}

/** Does this message still offer buttons that answer the gate? */
export function carriesGate(message, gateId) {
  return (message.blocks ?? []).some(b => b.type === 'actions'
    && (b.elements ?? []).some(e => typeof e.value === 'string' && e.value.includes(`"gateId":"${gateId}"`)));
}

async function postGateAnswered(message) {
  const { callback, gateId, workflowRunId, answeredIn, traceId } = message;
  if (answeredIn === 'slack' || !callback?.channel || !callback.threadId) return;

  const found = [];
  try {
    for (let cursor; ;) {
      const page = await slack.conversations.replies({ channel: callback.channel, ts: callback.threadId, limit: 200, ...(cursor ? { cursor } : {}) });
      found.push(...(page.messages ?? []).filter(m => carriesGate(m, gateId)));
      cursor = page.response_metadata?.next_cursor;
      if (!cursor) break;
    }
  } catch (error) {
    if (!THREAD_UNREADABLE.has(error.data?.error)) throw error;
    console.warn('callback: GATE_ANSWERED — the run\'s thread cannot be read; the gate\'s message is left as it is',
      { reason: error.data.error, workflowRunId, gateId, traceId });
    return;
  }

  const answered = { type: 'context', elements: [{ type: 'mrkdwn', text: gateAnsweredText(message) }] };
  for (const m of found) {
    await slack.chat.update({ channel: callback.channel, ts: m.ts, text: m.text ?? '', blocks: [...preservedContentBlocks(m.blocks), answered] });
  }
  console.info('callback: GATE_ANSWERED — buttons replaced', { workflowRunId, gateId, messages: found.length, traceId });
}

/**
 * GATE_PAGE — another page of a gate whose pick-several field this tier pages (§5.4): the gate
 * drawn on the page asked, each field opening on the draft /proc holds, posted in the run's thread;
 * the message clicked is then deleted (chat.update is unreliable on a message holding input blocks).
 */
export function gatePageDialog(dialog, draft = {}) {
  return {
    ...dialog,
    fields: (dialog?.fields ?? []).map(f => (f.type === 'input' && Object.prototype.hasOwnProperty.call(draft ?? {}, f.name) ? { ...f, initial: draft[f.name] } : f)),
  };
}

async function postGatePage(message) {
  const { callback, gate_type: gateType, dialog, draft, pages, replaces_ts: replacesTs, workflowRunId, traceId } = message;
  const blocks = dialogToBlocks(gatePageDialog(dialog, draft), workflowRunId, gateType, pages);
  blocks.push({ type: 'context', elements: [{ type: 'mrkdwn', text: `runId: ${workflowRunId} | traceId: ${traceId}` }] });
  const fallbackText = dialog?.fields?.find(f => f.type === 'typography')?.value ?? 'Workflow gate — please review and respond.';
  if (await refuseOversizedGate({ callback, blocks, gateType, workflowRunId, traceId })) return;
  await routeCallback(callback, fallbackText, blocks);
  if (replacesTs && callback?.channel) {
    try {
      await slack.chat.delete({ channel: callback.channel, ts: replacesTs });
    } catch (error) {
      console.warn('callback: GATE_PAGE — the page clicked could not be deleted', { error: error.message, workflowRunId, traceId });
    }
  }
  console.info('callback: GATE_PAGE posted', { workflowRunId, pages, traceId });
}

async function postWorkflowError(message) {
  const { callback, step, message: errMessage, traceId, workflowRunId } = message;
  const summary = summariseWorkflowError(errMessage);
  const displayText = `\u26a0\ufe0f *Workflow failed*${step ? ` at step ${step}` : ''}\n\n${summary}`;
  const contextText = `runId: ${workflowRunId} | traceId: ${traceId}`;
  const blocks = textToBlocks(displayText, contextText);
  await routeCallback(callback, displayText.slice(0, 150), blocks);
  console.info('callback: WORKFLOW_ERROR posted', { channel: callback.channel, traceId });
}

// ---------------------------------------------------------------------------
// EXPLAIN_STEP_SELECT — /explain <run_id> resolved to one or more llm_call
// steps. Posts one button per step, threaded under the /explain ACK placeholder.
// Buttons carry only queryId — no question yet. Picking a step opens a modal
// to collect the question (interactive.mjs), keeping the two decisions separate.
// ---------------------------------------------------------------------------

async function postExplainStepSelect(message) {
  const { callback, runId, steps, traceId } = message;
  const displayText = `🔍 *Run ${runId} — ${steps.length} LLM step${steps.length === 1 ? '' : 's'}.* Pick one to explain:`;
  const blocks = [
    { type: 'section', text: { type: 'mrkdwn', text: displayText } },
    ...steps.map(s => ({
      type: 'section',
      text: { type: 'mrkdwn', text: `*Step ${s.stepId}* — \`${s.intentCategory}\`` },
      accessory: {
        type:      'button',
        text:      { type: 'plain_text', text: 'Explain this step' },
        action_id: 'explain_step_select',
        value:     JSON.stringify({ action: 'explain_step_select', queryId: s.queryId }),
      },
    })),
  ];
  await routeCallback(callback, displayText.slice(0, 150), blocks);
  console.info('callback: EXPLAIN_STEP_SELECT posted', { channel: callback?.channel, runId, count: steps.length, traceId });
}

// ---------------------------------------------------------------------------
// HUMAN_GATE — renders a human_gate dialog as Slack Block Kit.
// Translates the UI-neutral dialog (from Step Processor or design-domain.mjs)
// to Block Kit blocks via dialogToBlocks(). gate_type is used as a layout hint
// only (e.g. whether to use chat.update for in-place re-renders).
// ---------------------------------------------------------------------------

// refuseOversizedGate — the one place a gate is checked against Slack's block ceiling.
//
// A gate cannot be chunked the way a notification can: interactive.mjs collects
// state.values from the single message carrying the Submit button, so splitting a form
// across messages would lose the user's input. Nor can it be truncated — dropping input
// blocks silently discards the data they exist to collect. So an oversized gate is
// refused, loudly, and the user is told why.
//
// Posting it anyway is the worst available option, and was the behaviour until run 711:
// Slack rejects the entire message with invalid_blocks, the run stays parked at
// awaiting_human_gate forever, and the user sees nothing at all — no gate, no error, no
// hint. (Run 711's edit_budget form asked for 63 input fields: 21 spending categories x
// amount/type/notes, where only the amount had been asked for.)
//
// oversizedGateMessage — the decision, kept pure so it can be tested against the real
// function rather than a copy. Returns null when the gate fits, or the diagnosis when it
// does not. refuseOversizedGate below does the posting.
export function oversizedGateMessage(blocks) {
  if (blocks.length <= SLACK_BLOCK_LIMIT) return null;

  const inputCount = blocks.filter(b => b.type === 'input').length;
  const detail = inputCount
    ? `This step asks for *${inputCount} input fields* in a single message. Slack allows at most ${SLACK_BLOCK_LIMIT} blocks per message, and every field takes one.`
    : `This step needs *${blocks.length} blocks*. Slack allows at most ${SLACK_BLOCK_LIMIT} per message.`;

  return {
    blockCount: blocks.length,
    inputCount,
    text: `⚠️ *This step can't be displayed*\n\n${detail}\n\nThe workflow is paused and cannot continue. It needs to be redesigned to ask for less at once — for example, picking one record at a time instead of showing every record together.`,
  };
}

/**
 * A Novia action gate's buttons: approve, approve-and-test when /proc offers it (testLabel), and
 * cancel. Exported for tests.
 */
export function mindsEyeGateButtons({ sessionId, confirmLabel = 'Approve', confirmStyle, testLabel, atSeq }) {
  // atSeq — the session entry the gate was posted at, handed back on the click so /proc can
  // refuse one the session has moved past.
  const at = atSeq != null ? { atSeq } : {};
  const approve = (label, test, actionId) => ({
    type:      'button',
    text:      { type: 'plain_text', text: label },
    action_id: actionId,
    value:     JSON.stringify({ action: 'minds_eye_action_gate', sessionId, approved: true, ...(test ? { test: true } : {}), ...at }),
    ...(confirmStyle ? { style: confirmStyle } : {}),
  });
  return [
    approve(confirmLabel, false, 'minds_eye_delete_approve'),
    ...(testLabel ? [approve(testLabel, true, 'minds_eye_approve_test')] : []),
    {
      type:      'button',
      text:      { type: 'plain_text', text: 'Cancel' },
      action_id: 'minds_eye_delete_cancel',
      value:     JSON.stringify({ action: 'minds_eye_action_gate', sessionId, approved: false, ...at }),
    },
  ];
}

/**
 * What a minds-eye continue gate says, by the reason /proc gives for posting it. Exported for tests.
 */
export const CONTINUE_GATE_TEXT = {
  action_limit:   "I've reached my action limit. Continue to keep going (resets the limit), ask a Follow-up question, or Cancel to end the session.",
  round_budget:   "I've used up this round's time — nothing has gone wrong, and everything so far is saved. Continue to pick up where I left off, ask a Follow-up question, or Cancel to end the session.",
  turn_limit:     "I've reached my turn limit. Continue to keep reasoning, ask a Follow-up question, or Cancel to end the session.",
  cut_off:        "My last reply was too long and was cut off, so it wasn't kept — everything before it is saved. Continue and I'll carry on in smaller pieces, ask a Follow-up question, or Cancel to end the session.",
  after_followup: 'Continue the earlier task, ask another Follow-up question, or Cancel to end the session.',
};

/**
 * A Novia continue gate's buttons: Continue, Follow-up, Cancel, each carrying atSeq as the
 * action gate's do, and afterTruncation when the next round must open with the cut-off notice.
 * Exported for tests.
 */
export function mindsEyeContinueButtons({ sessionId, resetActionCount = false, atSeq, afterTruncation = false }) {
  const at = {
    ...(atSeq != null ? { atSeq } : {}),
    ...(afterTruncation ? { afterTruncation: true } : {}),
  };
  return [
    {
      type:      'button',
      style:     'primary',
      text:      { type: 'plain_text', text: 'Continue' },
      action_id: 'minds_eye_continue_approve',
      value:     JSON.stringify({ action: 'minds_eye_continue_gate', sessionId, approved: true, resetActionCount, ...at }),
    },
    {
      type:      'button',
      text:      { type: 'plain_text', text: 'Follow-up' },
      action_id: 'minds_eye_continue_followup',
      value:     JSON.stringify({ action: 'minds_eye_continue_followup', sessionId, ...at }),
    },
    {
      type:      'button',
      text:      { type: 'plain_text', text: 'Cancel' },
      action_id: 'minds_eye_continue_cancel',
      value:     JSON.stringify({ action: 'minds_eye_continue_gate', sessionId, approved: false, ...at }),
    },
  ];
}

// Returns true when the gate was refused, in which case the caller must not post.
async function refuseOversizedGate({ callback, blocks, gateType, workflowRunId, traceId }) {
  const oversized = oversizedGateMessage(blocks);
  if (!oversized) return false;

  console.error('callback: HUMAN_GATE too large to render', {
    gateType, workflowRunId, blockCount: oversized.blockCount, inputCount: oversized.inputCount,
    limit: SLACK_BLOCK_LIMIT, traceId,
  });
  await routeCallback(
    callback,
    oversized.text.slice(0, 150),
    textToBlocks(oversized.text, `runId: ${workflowRunId} | traceId: ${traceId}`),
  );
  return true;
}

async function postHumanGate(message) {
  const { callback, gate_type: gateType, dialog, workflowRunId, step: stepKey, message_ts, traceId } = message;
  const gateContextText = workflowRunId
    ? `runId: ${workflowRunId} | traceId: ${traceId}`
    : `traceId: ${traceId}`;
  const gateContextBlock = { type: 'context', elements: [{ type: 'mrkdwn', text: gateContextText }] };

  // text_input gates render an inline input block directly in the message.
  // Slack input blocks work in messages — state.values is populated in the
  // block_actions payload when the user clicks Submit. No modal required.
  // block_id is unique per run so Slack does not carry forward the previous gate's typed value.
  if (gateType === 'text_input') {
    const textboxField = dialog?.fields?.find(f => f.type === 'textbox') ?? {};
    const fallbackText = dialog?.fields?.find(f => f.type === 'typography')?.value
      ?? 'Please enter your response.';
    const isMultiline  = message.multiline ?? textboxField.multiline ?? false;
    const inputBlock   = {
      type:     'input',
      block_id: `text_input_block_${workflowRunId}_${stepKey ?? 'x'}`,
      element:  {
        type:      'plain_text_input',
        action_id: 'text_input_value',
        multiline: isMultiline,
        ...(textboxField.placeholder
          ? { placeholder: { type: 'plain_text', text: textboxField.placeholder } }
          : {}),
      },
      label: { type: 'plain_text', text: textboxField.label ?? 'Your input' },
    };
    // Use buttons from dialog.fields actions — respects Skip/Cancel defined in step.options.
    // Falls back to hardcoded Submit + Cancel if no actions field present.
    const actionsField = dialog?.fields?.find(f => f.type === 'actions');
    const actionElements = actionsField
      ? (actionsField.buttons ?? []).map((btn, i) => ({
          type:      'button',
          ...(btn.style === 'primary' || btn.style === 'danger' ? { style: btn.style } : {}),
          text:      { type: 'plain_text', text: btn.label },
          action_id: `workflow_action_${btn.action || i}_${i}`,
          value:     JSON.stringify({ workflowRunId, action: btn.action, label: btn.label }),
        }))
      : [
          {
            type:      'button',
            style:     'primary',
            text:      { type: 'plain_text', text: 'Submit' },
            action_id: 'workflow_text_submit',
            // gateType included so interactive.mjs can use delete+reply instead of
            // chat.update — Slack silently ignores chat.update on messages with input blocks.
            value:     JSON.stringify({ workflowRunId, action: 'confirm', label: 'Submit', gateType: 'text_input' }),
          },
          {
            type:      'button',
            text:      { type: 'plain_text', text: 'Cancel' },
            action_id: 'workflow_text_cancel',
            value:     JSON.stringify({ workflowRunId, action: 'cancel', label: 'Cancel', gateType: 'text_input' }),
          },
        ];
    // reveal fields (e.g. per-table column reference) — text_input builds its own
    // blocks independently of dialogToBlocks, so they must be rendered here too.
    const tableBudget  = makeTableBudget();
    const revealBlocks = (dialog?.fields ?? [])
      .filter(f => f.type === 'reveal')
      .map(f => buildRevealBlock(f, tableBudget));
    const blocks = [
      ...markdownToBlocks(fallbackText),
      ...revealBlocks,
      inputBlock,
      gateContextBlock,
      { type: 'actions', elements: actionElements },
    ];
    if (await refuseOversizedGate({ callback, blocks, gateType, workflowRunId, traceId })) return;
    await routeCallback(callback, fallbackText.slice(0, 150), blocks);
    console.info('callback: HUMAN_GATE text_input posted', { workflowRunId, multiline: isMultiline, traceId });
    return;
  }

  // followup_prompt \u2014 notification-style message with an "Ask follow-up" modal button.
  // Uses the existing buttonValue.modal \u2192 views.open \u2192 resume_gate path in interactive.mjs.
  if (gateType === 'followup_prompt') {
    const promptText = dialog?.fields?.find(f => f.type === 'typography')?.value ?? 'LLM output recorded.';
    const blocks = [
      ...textToBlocks(promptText),
      gateContextBlock,
      {
        type:     'actions',
        elements: [{
          type:      'button',
          style:     'primary',
          text:      { type: 'plain_text', text: 'Ask follow-up' },
          action_id: 'workflow_followup_modal_0',
          value:     JSON.stringify({
            workflowRunId,
            action: 'confirm',
            modal:  { title: 'Your question', input_label: 'Type your follow-up question', multiline: true },
          }),
        }],
      },
    ];
    await routeCallback(callback, promptText.slice(0, 150), blocks);
    console.info('callback: HUMAN_GATE followup_prompt posted', { workflowRunId, traceId });
    return;
  }

  // minds_eye_continue_gate \u2014 Novia continue gate. Three options: Continue resumes the loop,
  // Follow-up opens a modal for the user to ask a question, Cancel ends the session. What it
  // says is chosen by the reason /proc gives.
  if (gateType === 'minds_eye_continue_gate') {
    const { sessionId, reason, resetActionCount = false, afterTruncation = false, atSeq } = message;
    const gateText = CONTINUE_GATE_TEXT[reason];
    const sessionContextBlock = { type: 'context', elements: [{ type: 'mrkdwn', text: `sessionId: ${sessionId} | traceId: ${traceId}` }] };
    const gateBlocks = [
      ...markdownToBlocks(gateText),
      sessionContextBlock,
      {
        type: 'actions',
        elements: mindsEyeContinueButtons({ sessionId, resetActionCount, atSeq, afterTruncation }),
      },
    ];
    await routeCallback(callback, gateText, gateBlocks);
    console.info('callback: minds_eye_continue_gate posted', { sessionId, reason, afterTruncation, traceId });
    return;
  }

  // minds_eye_gate \u2014 Novia action gate. Renders with sessionId buttons instead of workflowRunId.
  if (gateType === 'minds_eye_gate') {
    const { sessionId, confirmLabel = 'Approve', confirmStyle, testLabel, atSeq } = message;
    const gateText = dialog?.fields?.find(f => f.type === 'typography')?.value ?? 'Confirm action';
    const sessionContextBlock = { type: 'context', elements: [{ type: 'mrkdwn', text: `sessionId: ${sessionId} | traceId: ${traceId}` }] };
    const gateBlocks = [
      ...markdownToBlocks(gateText),
      sessionContextBlock,
      {
        type: 'actions',
        elements: mindsEyeGateButtons({ sessionId, confirmLabel, confirmStyle, testLabel, atSeq }),
      },
    ];
    await routeCallback(callback, gateText.slice(0, 150), gateBlocks);
    console.info('callback: minds_eye_gate posted', { sessionId, traceId });
    return;
  }

  const blocks = dialogToBlocks(dialog, workflowRunId, gateType);
  // Always the last block — a true footer. Previously spliced before a
  // trailing actions block, which put it above the buttons; list_selection
  // now renders two actions blocks in sequence (Select, then Back/Done), so
  // that rule landed the context line between them instead of at the bottom.
  blocks.push(gateContextBlock);
  const fallbackText = dialog?.fields?.find(f => f.type === 'typography')?.value
    ?? 'Workflow gate \u2014 please review and respond.';

  if (await refuseOversizedGate({ callback, blocks, gateType, workflowRunId, traceId })) return;

  if (message_ts) {
    // Re-render of a gate that stayed suspended — update the existing message in-place
    await slack.chat.update({
      channel: callback.channel,
      ts:      message_ts,
      text:    fallbackText,
      blocks,
    });
  } else {
    await routeCallback(callback, fallbackText, blocks);
  }

  console.info('callback: HUMAN_GATE posted', {
    channel:       callback.channel,
    gateType,
    workflowRunId,
    inPlace:       !!message_ts,
    traceId,
  });
}

// ---------------------------------------------------------------------------
// dialogToBlocks — translate a UI-neutral dialog object to Slack Block Kit.
// Each field type maps to one or more Block Kit blocks.
// Called by postHumanGate for all gate types.
//
// @param {object} dialog           Resolved dialog from Step Processor
// @param {number} workflowRunId    Encoded into button values
// @returns {Array}                 Slack Block Kit blocks array
// ---------------------------------------------------------------------------

// buildRevealBlock — collapsible `container` Block Kit element for a
// reveal/reveals field (Sprint 7 Track D4/G3 follow-up — replaces the earlier
// `task_card` implementation, which could never interpret markdown; a
// container's child blocks are ordinary `section`/`mrkdwn`, so reveal content
// finally supports real markdown). content is a string → the block's own
// text; array of strings → one '• ' bullet per line in the same text.
// Shared by dialogToBlocks (all non-text_input gate types) and postHumanGate's
// text_input branch, which builds its blocks independently of dialogToBlocks.
const REVEAL_SECTION_CHAR_LIMIT = 2800;
const REVEAL_MAX_CHILD_BLOCKS   = 10;
const TABLE_MAX_ROWS            = 100;   // Slack `table` block hard limit, including the header row
const TABLE_MAX_COLUMNS         = 20;    // Slack `table` block hard limit
// Slack's wording is per MESSAGE, not per table: "the aggregate character count across all
// table cells for a single message cannot exceed 10,000 characters". A gate carrying three
// reveals shares one budget between them, so it is threaded rather than reset per table.
const TABLE_MAX_CHARS           = 10000;
// Rows per `table` block inside a reveal, header included.
//
// A table inside a reveal container is clipped at 8 rows with no vertical scroll — row 9 onward
// cannot be reached at all. Confirmed by probe: a chunk built with 10 rows still showed 8, so
// the clip is fixed rather than varying with what follows the block. Slack documents no height,
// scroll, or overflow behaviour for either the `table` or the `container` block, so this is
// measured, not published — re-verify it if reveal rendering ever looks wrong again.
//
// One of the 8 goes to the header, which Slack forces on every table block, leaving 7 rows of
// data per chunk. With the container's 10-child-block ceiling that bounds a single reveal at
// roughly 70 rows however it is chunked; past that the remainder is reported, not shown.
const TABLE_ROWS_PER_CHUNK      = 8;

// buildRevealTables — native Slack `table` blocks (rows of { type: 'rich_text' }
// cells, not markdown syntax) shared by buildRevealTable (array-of-records
// content) and the markdown-pipe-table segments found by
// splitMarkdownTableSegments (string content). container.child_blocks
// explicitly excludes the `markdown` block type (verified against Slack's own
// docs — see docs/slack-block-kit.md), so a markdown pipe-table can never
// render inside a reveal; `table` is the only real grid-rendering option
// available there. `raw_text` cells were tried first and render as a
// flattened pipe-joined fallback instead of a grid (confirmed live
// 2026-07-09) — `rich_text` cells are required.
export function makeTableBudget() {
  return { remaining: TABLE_MAX_CHARS };
}

// buildRevealTables — one logical table, chunked into as many `table` blocks as it takes for
// every row to be reachable.
//
// A single tall table is not an option inside a reveal: the container shows TABLE_VISIBLE_ROWS
// rows and clips the rest with no way to scroll to them. Several short tables render in full,
// one after another, inside the same panel.
//
// The header row is carried by the first chunk only. Repeating it would cost one data row in
// every chunk, and the chunks are adjacent inside one container where the first header is still
// on screen. A `table` block ascribes no meaning to its first row — the header reads as a header
// because its cells are bold — so a continuation chunk carrying only data is a valid block.
//
// blockAllowance bounds how many blocks may be produced, since a container takes at most
// REVEAL_MAX_CHILD_BLOCKS of them. budget is the per-message character budget, shared across
// every table in the message and mutated as rows are consumed.
function buildRevealTables(headerLabels, dataRows, budget, blockAllowance) {
  const cols = headerLabels.slice(0, TABLE_MAX_COLUMNS);
  // An empty cell is an ordinary data state (a column the row leaves blank), but Slack
  // rejects a rich_text text element with no text, and with it the whole message (run 871).
  // It renders as an em dash, the conventional mark for an empty table cell.
  const cell = (v, bold) => {
    const text = String(v ?? '').replace(/\r?\n/g, ' ') || '—';
    return {
      type:     'rich_text',
      elements: [{
        type:     'rich_text_section',
        elements: [{ type: 'text', text, ...(bold ? { style: { bold: true } } : {}) }],
      }],
    };
  };
  const cellText = c => c.elements[0].elements[0].text;
  const rowChars = cells => cells.reduce((sum, c) => sum + cellText(c).length, 0);

  // Slack renders the first row of every `table` block as a header — bold, whatever the cells
  // themselves declare. A continuation chunk that opened on data would present a data row as a
  // column heading, which reads as a mistake. So every chunk repeats the real header: it costs
  // one row of the chunk, and it is the only arrangement in which the bold row is telling the
  // truth.
  const headerCells = cols.map(h => cell(h, true));
  const headerChars = rowChars(headerCells);

  // Slack's documented row cap is per block; the container clips well before it, so the
  // effective limit is the smaller of the two.
  const rowsPerChunk = Math.min(TABLE_ROWS_PER_CHUNK, TABLE_MAX_ROWS);

  const blocks    = [];
  let   current   = null;
  let   truncated = 0;

  const flush = () => {
    // A chunk holding nothing but its header is not worth a block.
    if (current && current.length > 1) blocks.push({ type: 'table', rows: current });
    current = null;
  };

  for (const values of dataRows) {
    if (truncated > 0) { truncated++; continue; }

    const cells = values.slice(0, TABLE_MAX_COLUMNS).map(v => cell(v, false));
    const chars = rowChars(cells);

    if (current === null || current.length >= rowsPerChunk) {
      flush();
      // Opening a chunk costs a header row against both budgets, so both are checked here
      // rather than after the row has already been committed to.
      if (blocks.length >= blockAllowance || budget.remaining < headerChars + chars) {
        truncated++;
        continue;
      }
      current = [headerCells];
      budget.remaining -= headerChars;
    }

    if (budget.remaining < chars) { truncated++; continue; }
    current.push(cells);
    budget.remaining -= chars;
  }
  flush();

  return { blocks, truncated };
}


// buildRevealTable — builds chunked `table` blocks from an array of plain record
// objects. Columns are the union of every item's own keys, first-seen order,
// labeled via the same formatColumnHeader() used elsewhere — same
// data-driven, no-domain-knowledge approach as buildListSections/
// buildObjectArrayTable.
function buildRevealTable(items, budget, blockAllowance) {
  const columns = [];
  const seen = new Set();
  for (const item of items) {
    for (const key of Object.keys(item)) {
      if (!seen.has(key)) { seen.add(key); columns.push(key); }
    }
  }
  const headerLabels = columns.map(col => formatColumnHeader(col, items.map(it => it[col])));
  const dataRows = items.map(item => columns.map(col => item[col]));
  return buildRevealTables(headerLabels, dataRows, budget, blockAllowance);
}

// splitMarkdownTableSegments — parses a reveal string into alternating text
// and table segments, so a pipe-table embedded in otherwise-prose markdown
// (e.g. a js_transform building "intro text\n\n| Deck | Cards |\n|---|---|\n| ... |")
// renders the table natively (via buildRevealTables) while surrounding text
// keeps rendering as plain markdown — instead of the whole string collapsing
// into one mrkdwn block where the pipe syntax shows up literally. Standard
// GFM table detection: a `| ... |` row immediately followed by a
// `|---|---|`-style separator row starts a table; consecutive row lines after
// that are its body.
function splitMarkdownTableSegments(text) {
  const lines = text.split('\n');
  const isRow       = l => /^\s*\|.*\|\s*$/.test(l);
  const isSeparator = l => /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)+\|?\s*$/.test(l);
  const splitRow    = l => l.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(c => c.trim());

  const segments = [];
  let textLines = [];
  const flushText = () => {
    if (textLines.length) segments.push({ type: 'text', text: textLines.join('\n') });
    textLines = [];
  };

  let i = 0;
  while (i < lines.length) {
    if (isRow(lines[i]) && isSeparator(lines[i + 1] ?? '')) {
      flushText();
      const header = splitRow(lines[i]);
      i += 2;
      const rows = [];
      while (i < lines.length && isRow(lines[i])) {
        rows.push(splitRow(lines[i]));
        i++;
      }
      segments.push({ type: 'table', header, rows });
    } else {
      textLines.push(lines[i]);
      i++;
    }
  }
  flushText();
  return segments;
}

// chunkTextBlocks — splits reveal prose into REVEAL_SECTION_CHAR_LIMIT-sized
// `section`/`mrkdwn` blocks, capped at REVEAL_MAX_CHILD_BLOCKS with a trailing
// truncation note merged into the last kept chunk.
function chunkTextBlocks(text) {
  // Reveal prose renders as `mrkdwn`, so standard **bold** must be converted to
  // Slack's *bold* here — the reveal path is where a summary with type headers lands.
  const lines = text ? toSlackMrkdwn(text).split('\n') : [];
  const chunks = [];
  let chunk = '';
  for (const line of lines) {
    const candidate = chunk ? `${chunk}\n${line}` : line;
    if (candidate.length > REVEAL_SECTION_CHAR_LIMIT && chunk) {
      chunks.push(chunk);
      chunk = line;
    } else {
      chunk = candidate;
    }
  }
  if (chunk) chunks.push(chunk);

  const truncatedCount = Math.max(0, chunks.length - REVEAL_MAX_CHILD_BLOCKS);
  const kept = chunks.slice(0, REVEAL_MAX_CHILD_BLOCKS);
  if (truncatedCount > 0 && kept.length > 0) {
    kept[kept.length - 1] = `${kept[kept.length - 1]}\n_...and ${truncatedCount} more chunk(s)_`;
  }
  return kept.map(c => ({ type: 'section', text: { type: 'mrkdwn', text: c } }));
}

export function buildRevealBlock(field, budget = makeTableBudget()) {
  // An array of plain records with no recognized single-field shape renders as
  // a real table (see buildRevealTable) — everything else (a string, an array
  // of strings, or an array uniformly shaped with syntax/verb/command) keeps
  // the original bulleted-mrkdwn rendering.
  const isRecordArray = Array.isArray(field.content) && field.content.length > 0
    && field.content.every(v => v !== null && typeof v === 'object')
    && !field.content.every(v => v.syntax || v.verb || v.command);

  const childBlocks = [];

  if (isRecordArray) {
    // One block held back so a truncation note always has somewhere to go.
    const { blocks, truncated } = buildRevealTable(field.content, budget, REVEAL_MAX_CHILD_BLOCKS - 1);
    childBlocks.push(...blocks);
    if (truncated > 0) {
      childBlocks.push({ type: 'section', text: { type: 'mrkdwn', text: `_...and ${truncated} more row(s)_` } });
    }
  } else if (Array.isArray(field.content)) {
    const text = field.content.map(item => `• ${(item !== null && typeof item === 'object') ? (item.syntax ?? item.verb ?? item.command) : String(item)}`).join('\n');
    childBlocks.push(...chunkTextBlocks(text));
  } else {
    // String content may mix prose with an embedded pipe-table — split so the
    // table renders natively and surrounding text is unaffected.
    const segments = splitMarkdownTableSegments(String(field.content ?? ''));
    for (const seg of segments) {
      if (seg.type === 'table') {
        const allowance = Math.max(1, REVEAL_MAX_CHILD_BLOCKS - 1 - childBlocks.length);
        const { blocks, truncated } = buildRevealTables(seg.header, seg.rows, budget, allowance);
        childBlocks.push(...blocks);
        if (truncated > 0) {
          childBlocks.push({ type: 'section', text: { type: 'mrkdwn', text: `_...and ${truncated} more row(s)_` } });
        }
      } else if (seg.text.trim()) {
        childBlocks.push(...chunkTextBlocks(seg.text));
      }
    }
  }

  // A reveal whose collection turned out empty is a legitimate data state, not an
  // error — the workflow declared a panel over a tier that this run happened not to
  // fill. Slack rejects a container carrying zero child blocks ("must provide at
  // least 1 items"), and that rejection fails the entire gate message, leaving the
  // run suspended at a gate the user never saw (run 774: two of three match tiers
  // were empty). Say the panel is empty rather than emit an invalid block.
  if (childBlocks.length === 0) {
    childBlocks.push({ type: 'section', text: { type: 'mrkdwn', text: '_(none)_' } });
  }

  // Slack rejects a container carrying more than REVEAL_MAX_CHILD_BLOCKS, and that rejection
  // fails the whole gate message — the user sees nothing and the run stays suspended at a gate
  // that was never posted. The prose path caps itself per call, but it is called once per text
  // segment and tables accumulate alongside it, so the ceiling is enforced here where every
  // path meets.
  const overflow = childBlocks.length - REVEAL_MAX_CHILD_BLOCKS;
  if (overflow > 0) {
    childBlocks.length = REVEAL_MAX_CHILD_BLOCKS - 1;
    childBlocks.push({
      type: 'section',
      text: { type: 'mrkdwn', text: `_...and ${overflow + 1} more block(s) not shown_` },
    });
  }

  return {
    type:               'container',
    block_id:           `reveal_${randomUUID()}`,
    title:              { type: 'plain_text', text: field.button_label ?? 'Details', emoji: true },
    is_collapsible:     true,
    default_collapsed:  true,
    child_blocks:       childBlocks,
  };
}

// escapeCell — shared markdown-table cell escaping (pipe/newline), used by
// both buildListSections and buildObjectArrayTable.
const escapeCell = v => String(v ?? '').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');

// formatTableName — pure presentation, no domain knowledge: strips the PGD_
// prefix and splits PascalCase into words (PGD_RecipeSteps -> Recipe Steps).
// Used as a list-group heading when no parent-context column applies (see
// buildOneListTable below) — every table gets a stable, deterministic name
// regardless of what data happens to be in its rows.
function formatTableName(tableName) {
  const base = String(tableName ?? '').replace(/^PGD_/i, '');
  return base.replace(/([a-z0-9])([A-Z])/g, '$1 $2').trim() || String(tableName ?? '');
}

// buildTableBody — markdown header/sep/rows for one table's worth of rows,
// no heading line (buildListSections decides headings — see below). Columns are
// entirely data-driven: ID first, then the union of every item's own `fields`
// keys, in first-seen order — no synthesized Name/Detail columns. excludeColumn
// (a def's own link back to this level's parent, tagged onto every item's
// responseData.fkColumn by list_entity) is dropped from the body when present,
// since a parent heading already conveys it — showing it again as a column
// would just repeat the same value on every row.
function buildTableBody(items, excludeColumn, range) {
  const { header, sep, rows } = tableParts(items, excludeColumn);
  return [header, sep, ...(range ? rows.slice(range[0], range[1]) : rows)].join('\n');
}

// A list's table in parts — its columns and header from every row, so a page of it shows the same
// columns as the whole list.
function tableParts(items, excludeColumn) {
  const columns = ['ID'];
  const seen = new Set(columns);
  for (const item of items) {
    for (const key of Object.keys(item.fields ?? {})) {
      if (!seen.has(key)) { seen.add(key); columns.push(key); }
    }
  }
  const tableColumns = columns.filter(col => col !== excludeColumn);

  const headerLabels = tableColumns.map(col => formatColumnHeader(col, items.map(item => item.fields?.[col])));
  const header = `| ${headerLabels.join(' | ')} |`;
  const sep    = `|${tableColumns.map(() => '---').join('|')}|`;
  const rows   = items.map(item => {
    const cells = tableColumns.map(col => (col === 'ID' ? item.id : item.fields?.[col]));
    return `| ${cells.map(escapeCell).join(' | ')} |`;
  });
  return { header, sep, rows };
}

// A single-pick list's table past LIST_PAGE_CHARS is paged by this tier (docs/arch-web-app.md §5.4):
// Slack takes 12,000 characters of markdown a message, and the gate's own message needs room. Rows
// are packed into pages of at most LIST_PAGE_CHARS each, in order, never split. This layer's
// constant; no workflow sets it.
export const LIST_PAGE_CHARS = 8000;

/** The [from, to) row ranges a list's table is drawn in — one range when it fits whole. */
export function listRowPages(items, excludeColumn) {
  const { header, sep, rows } = tableParts(items, excludeColumn);
  const head = header.length + sep.length + 2;
  if (head + rows.reduce((n, r) => n + r.length + 1, 0) <= LIST_PAGE_CHARS) return [[0, rows.length]];
  const ranges = [];
  let from = 0, used = head;
  rows.forEach((r, i) => {
    if (i > from && used + r.length + 1 > LIST_PAGE_CHARS) { ranges.push([from, i]); from = i; used = head; }
    used += r.length + 1;
  });
  ranges.push([from, rows.length]);
  return ranges;
}

/** The key a list's table is paged under: one per table, as each has its own ID box. */
export const listPageKey = table => `list::${table ?? ''}`;

// buildListSections — markdown table(s) for a list_selection field's rows.
// Replaces the former one-section-plus-accessory-button-plus-divider-per-row
// rendering, which cost 2 Block Kit blocks per row and started throwing
// msg_blocks_too_long above ~8 rows (Sprint 7 Track D). A table is one
// markdown block regardless of row count, and — per the user's own
// observation — Slack renders long markdown tables with native scroll, so
// nothing is lost for larger lists.
//
// A single drill-down level can span more than one source table (e.g. a
// recipe's own children are both its ingredients and its steps) — grouping
// by responseData.table (already set per row by list_entity) and rendering
// one table per group, rather than merging every row into one sparse table
// over the union of all columns, keeps differently-shaped record types
// visually separate instead of producing a mostly-blank combined grid.
//
// parentHeading (optional) is computed once by list_entity per drill-down
// level — the clicked row's own title/name, or its table name as fallback —
// never re-derived here from per-row data, so it can't be shown more than
// once even when several child tables share it, and the table-name fallback
// is always correct rather than guessed from a child's own FK column. When
// present, it renders once as the level's own '#' heading and every table
// group gets its own '##' heading instead; when absent (root level — no
// parent), each table group is simply its own '#' heading, matching how a
// single-table level has always rendered.
//
// Returned as one section per table group, in first-seen order, because each
// group carries its own ID box beneath its table (see dialogToBlocks) — the
// parent heading rides on the first section only.
export function buildListSections(items, parentHeading, pages = {}) {
  const groups = new Map();
  for (const item of items) {
    const table = item.responseData?.table;
    if (!groups.has(table)) groups.set(table, []);
    groups.get(table).push(item);
  }
  const entries = [...groups.entries()];

  // A table past LIST_PAGE_CHARS is drawn a page at a time, on the page asked for (§5.4).
  const paging = (table, groupItems, excludeColumn) => {
    const ranges = listRowPages(groupItems, excludeColumn);
    if (ranges.length === 1) return { range: undefined, paged: undefined };
    const key  = listPageKey(table);
    const page = Math.min(Math.max(Number(pages?.[key]) || 0, 0), ranges.length - 1);
    return { range: ranges[page], paged: { key, page, ranges, total: groupItems.length } };
  };

  if (!parentHeading) {
    return entries.map(([table, groupItems]) => {
      const { range, paged } = paging(table, groupItems);
      return {
        table, items: groupItems, ...(paged && { paged }),
        markdown: [`# ${formatTableName(table)}`, buildTableBody(groupItems, undefined, range)].join('\n'),
      };
    });
  }

  return entries.map(([table, groupItems], i) => {
    const excludeColumn = groupItems[0]?.responseData?.fkColumn ?? undefined;
    const { range, paged } = paging(table, groupItems, excludeColumn);
    const body = [`## ${formatTableName(table)}`, buildTableBody(groupItems, excludeColumn, range)].join('\n');
    return { table, items: groupItems, ...(paged && { paged }), markdown: i === 0 ? [`# ${parentHeading}`, body].join('\n\n') : body };
  });
}

// WIDGET_OPTION_LIMIT — Slack's per-element option ceilings, from its block element
// reference. These are not style budgets: past them Slack rejects the whole MESSAGE
// with invalid_blocks, so the gate never posts and the run wedges waiting for a click
// on something that was never rendered. simulation-engine refuses a design that can
// exceed them (check `gate_too_many_options`); this is the runtime net for a set whose
// size is only known once the data is read. A multi_select has no cap here: past its box's
// ceiling this tier pages it (PICK_BOX_LIMIT, dialogToBlocks), so the workflow gives the whole set.
export const WIDGET_OPTION_LIMIT = {
  select:       100,
  radio:        10,
  checkbox:     10,
};

// A pick-several box holds at most PICK_BOX_LIMIT choices (Slack's multi_static_select). Past it
// this tier pages the field itself (docs/arch-web-app.md §5.4): PICK_PAGE_SIZE choices a page,
// ‹ Prev / Next › under the box, the picks from every page named above it and kept by /proc as the
// gate's draft between page clicks. Both are this layer's constants; no workflow sets them.
export const PICK_BOX_LIMIT = 100;
export const PICK_PAGE_SIZE = 50;
// The *Picked* line is one context element (3000 characters); past this it names how many more.
const PICKED_TEXT_LIMIT = 2800;

// buildInputElement — the one place a UI-agnostic form field type becomes a Slack
// element. /proc never names a Slack widget; it says 'date' and this decides that
// means a datepicker. A new widget is a new row here — never a new gate_type.
//
// Every element below works in a *message* (verified against Slack's element table:
// number/email/url/file inputs are modal-only, so they are deliberately absent —
// a workflow needing those should collect text and validate it in a js_transform).
//
// Returns { element, hint }. `hint` is the block's provenance line and is set only
// when this function bounded something the workflow asked for — a caller that drops
// it turns an announced bound back into a silent one.
// toSlackOptionValue — Slack rejects an option whose value is the empty string, so the
// standard "none" option (value '') goes out as EMPTY_OPTION_VALUE and comes back as null.
// Applied to the defaults too, so a field defaulting to '' opens on that option.
function toSlackOptionValue(value) {
  const s = String(value);
  return s === '' ? EMPTY_OPTION_VALUE : s;
}

export function buildInputElement(field) {
  const action_id   = 'form_value';
  const placeholder = field.placeholder
    ? { placeholder: { type: 'plain_text', text: String(field.placeholder) } }
    : {};
  const allOptions = (field.options ?? []).map(o => ({
    text:  { type: 'plain_text', text: truncateOption(String(o.label)) },
    value: toSlackOptionValue(o.value),
  }));

  // Bound the set to what the element accepts, and say so. Truncating in silence is
  // the failure this replaces: a row past the cap is simply unreachable, and nothing
  // downstream can tell a complete list from a cut one. Keeping the widget rather than
  // degrading to a text box keeps the pick deterministic — the values are named nowhere
  // else in the gate, so a free-text box would leave nothing selectable at all.
  const cap     = WIDGET_OPTION_LIMIT[field.input_type];
  const bounded = cap !== undefined && allOptions.length > cap;
  const options = bounded ? allOptions.slice(0, cap) : allOptions;
  const hint    = bounded
    ? `Showing the first ${cap} of ${allOptions.length} choices — this control accepts no more. Narrow the list to reach the rest.`
    : undefined;
  const withHint = element => (hint ? { element, hint } : { element });

  // initial_* — the value the field OPENS WITH, which is what an edit form needs on
  // every field: the user sees current values and changes only what they mean to change.
  // An option-backed element must name its initial by VALUE and that value must be one
  // of the options actually rendered, or Slack rejects the block — so the match runs
  // against the bounded list, never the full one.
  const initialValues = field.initial === undefined || field.initial === null
    ? []
    : (Array.isArray(field.initial) ? field.initial : [field.initial]).map(toSlackOptionValue);
  const chosen = options.filter(o => initialValues.includes(o.value));

  switch (field.input_type) {
    case 'text':
    case 'textarea':
      return withHint({
        type: 'plain_text_input',
        action_id,
        multiline: field.input_type === 'textarea',
        ...placeholder,
        ...(field.initial !== undefined ? { initial_value: String(field.initial) } : {}),
      });

    // Slack's number_input renders only in modals, and a form gate is a message — so a
    // number field is a text box whose action_id carries the field's rule (whole or
    // decimal, min, max). interactive.mjs reads the rule back, converts the typed value to
    // a number, and refuses the click while it is not one. See form-fields.mjs.
    case 'number': {
      const hint = field.decimal === false ? `e.g. ${field.min ?? 3}` : 'e.g. 12.50';
      return withHint({
        type:      'plain_text_input',
        action_id: numberActionId(field),
        placeholder: { type: 'plain_text', text: field.placeholder ? String(field.placeholder) : hint },
        ...(field.initial !== undefined && field.initial !== null && String(field.initial) !== ''
          ? { initial_value: String(field.initial) } : {}),
      });
    }

    case 'select':
      if (options.length === 0) return null;
      return withHint({
        type: 'static_select',
        action_id,
        options,
        ...placeholder,
        ...(chosen.length > 0 ? { initial_option: chosen[0] } : {}),
      });

    case 'multi_select':
      if (options.length === 0) return null;
      return withHint({
        type: 'multi_static_select',
        action_id,
        options,
        ...placeholder,
        ...(chosen.length > 0 ? { initial_options: chosen } : {}),
      });

    case 'radio':
      if (options.length === 0) return null;
      return withHint({
        type: 'radio_buttons',
        action_id,
        options,
        ...(chosen.length > 0 ? { initial_option: chosen[0] } : {}),
      });

    case 'checkbox':
      if (options.length === 0) return null;
      return withHint({
        type: 'checkboxes',
        action_id,
        options,
        ...(chosen.length > 0 ? { initial_options: chosen } : {}),
      });

    case 'date':
      return withHint({
        type: 'datepicker',
        action_id,
        ...placeholder,
        ...(field.initial ? { initial_date: String(field.initial) } : {}),
      });

    case 'time':
      return withHint({
        type: 'timepicker',
        action_id,
        ...placeholder,
        ...(field.initial ? { initial_time: String(field.initial) } : {}),
      });

    // datetimepicker carries no placeholder in Slack's element table, and its initial
    // is a Unix timestamp rather than a formatted string — a non-numeric default is
    // dropped rather than sent, because Slack rejects the block over it.
    case 'datetime': {
      const epoch = Number(field.initial);
      return withHint({
        type: 'datetimepicker',
        action_id,
        ...(Number.isInteger(epoch) ? { initial_date_time: epoch } : {}),
      });
    }

    default:
      return null;
  }
}

// Slack's static_select limits, from its block element reference: at most 100
// options across all option groups, and option text capped at 75 characters.
// A list longer than the option cap falls back to the shared text box (see the
// 'list' case below) — the markdown table itself is uncapped either way, so a
// long list is never truncated, only selected from differently.
const SELECT_OPTION_LIMIT = 100;
const OPTION_TEXT_LIMIT   = 75;

// Above this many real choices, a choice gate's lettered buttons become a dropdown.
// Below it, buttons are the friendlier control — one click, no submit.
//
// Which count applies depends on whether the choice set is static or dynamic, which the
// gate states as `option_source` and this tier reads (it never reads what to draw).
//
// A DYNAMIC set is computed at runtime — the twelve-month trailing window this threshold
// was introduced for. Choosing from one takes thought either way, so the extra click a
// dropdown costs is not what makes it slow, and the dropdown is the control that survives
// the set growing: a window that widens to twenty-four months degrades a wall of buttons
// and leaves a dropdown untouched. Collapse it early.
//
// A STATIC set was written out at design time, and the case that matters is a workflow run
// over and over: grading a card is one click while every value is visible and three
// interactions once they are behind a dropdown. Its length cannot grow behind our backs,
// so it stays inline until Slack's own cap on one actions block forces the issue.
//
// Both bounds are this layer's and the workflow can raise neither — a stated property
// cannot ask for a message Slack rejects.
const CHOICE_DROPDOWN_THRESHOLD = 5;
const ACTIONS_ELEMENT_LIMIT     = 25;

function truncateOption(text) {
  const s = String(text ?? '');
  return s.length <= OPTION_TEXT_LIMIT ? s : `${s.slice(0, OPTION_TEXT_LIMIT - 1)}…`;
}

// buildListIdInput — the ID box beneath one table group of a list_selection
// field: the user reads the row's ID from the table's own ID column and types it.
// Replaces a static_select of the rows, which made the user find the same row twice —
// once in the table, once in the dropdown — and capped the pick at 100 rows.
//
// A text box: Slack's number_input renders only in modals, and a list gate is a
// message. Slack enforces nothing on a message's button, so run-workflow matches the
// typed value against the gate's own rows and re-renders the gate for one that matches
// none.
// When a level shows more than one table, each table gets its own box and the label
// names the table: the same id can appear in two tables, and the box typed in is
// what says which was meant.
function buildListIdInput(group, workflowRunId, labelTable) {
  const example = group.items.find(item => item.secondaryAction)?.id;
  return {
    type:     'input',
    block_id: listIdBlockId(workflowRunId, group.table),
    element:  {
      type:      'plain_text_input',
      action_id: 'list_select_value',
      ...(example !== undefined ? { placeholder: { type: 'plain_text', text: `e.g. ${example}` } } : {}),
    },
    label: { type: 'plain_text', text: labelTable ? `${truncateOption(formatTableName(group.table))} ID` : 'ID' },
  };
}

// buildObjectArrayTable — markdown table for a review_object array-of-records
// value with no recognized single-field shape (e.g. add_entity's parsed child
// rows — flashcard {front, back} pairs, recipe {description, order} steps).
// Replaces an anonymous positional "value — value" join, which is unverifiable
// once a record has more than one field of the same type: a user reviewing a
// {front, back} pair has no way to tell which value landed in which field from
// an unlabeled dash-join alone. Columns are the union of every item's own keys,
// in first-seen order — same data-driven, no-domain-knowledge approach as
// buildListSections.
function buildObjectArrayTable(items) {
  const columns = [];
  const seen = new Set();
  for (const item of items) {
    for (const key of Object.keys(item)) {
      if (!seen.has(key)) { seen.add(key); columns.push(key); }
    }
  }
  const headerLabels = columns.map(col => formatColumnHeader(col, items.map(it => it[col])));
  const header = `| ${headerLabels.join(' | ')} |`;
  const sep    = `|${columns.map(() => '---').join('|')}|`;
  const rows   = items.map(item => `| ${columns.map(col => escapeCell(item[col])).join(' | ')} |`);
  return [header, sep, ...rows].join('\n');
}

/** One page of a paged pick-several field's choices. */
function pageOf(options, page) {
  return options.slice(page * PICK_PAGE_SIZE, (page + 1) * PICK_PAGE_SIZE);
}

/**
 * Above a paged pick-several box (§5.4): every pick, from every page, by its option's label, and
 * which choices this page holds. Labels are the workflow's own; this tier names nothing of them.
 */
export function pickPageHead(field, page) {
  const options = field.options ?? [];
  const picked  = (Array.isArray(field.initial) ? field.initial : field.initial == null || field.initial === '' ? [] : [field.initial]).map(String);
  const labels  = options.filter(o => picked.includes(String(o.value))).map(o => String(o.label));
  let text = labels.join(', ');
  if (text.length > PICKED_TEXT_LIMIT) {
    let shown = 0, used = 0;
    while (shown < labels.length && used + labels[shown].length + 2 <= PICKED_TEXT_LIMIT - 24) used += labels[shown++].length + 2;
    text = `${labels.slice(0, shown).join(', ')} … and ${labels.length - shown} more`;
  }
  const from = page * PICK_PAGE_SIZE;
  const to   = Math.min(from + PICK_PAGE_SIZE, options.length);
  return [
    { type: 'context', elements: [{ type: 'mrkdwn', text: `*Picked (${labels.length}):* ${labels.length ? escapeMrkdwn(text) : 'none yet'}` }] },
    { type: 'context', elements: [{ type: 'mrkdwn', text: `Items ${from + 1}–${to} of ${options.length}` }] },
  ];
}

/**
 * ‹ Prev / Next › for whatever this tier pages, under it: a page click, never an answer — its value
 * carries no action, only the gate, the page asked and every page as it stands (interactive.mjs).
 */
function pagerBlock({ blockId, actionPrefix, key, page, last, workflowRunId, gateRef, current }) {
  const button = (label, to) => ({
    type:      'button',
    text:      { type: 'plain_text', text: label },
    action_id: `${actionPrefix}_${to}_${key}`.slice(0, 255),
    value:     JSON.stringify({ workflowRunId, ...gateRef, page: { field: key, to }, pages: { ...current, [key]: to } }),
  });
  return {
    type:     'actions',
    block_id: blockId,
    elements: [...(page > 0 ? [button('‹ Prev', page - 1)] : []), ...(page < last ? [button('Next ›', page + 1)] : [])],
  };
}

/** ‹ Prev / Next › under a paged pick-several box. */
export function pickPager(field, page, current, workflowRunId, gateRef = {}) {
  return pagerBlock({
    blockId: `${FORM_PAGER_PREFIX}${workflowRunId}::${field.name}`, actionPrefix: 'form_page', key: field.name,
    page, last: Math.ceil((field.options ?? []).length / PICK_PAGE_SIZE) - 1, workflowRunId, gateRef, current,
  });
}

/** Under a paged list's table, above its ID box: which rows this page holds, and ‹ Prev / Next ›. */
export function listPager(section, workflowRunId, gateRef = {}, current = {}) {
  const { key, page, ranges, total } = section.paged;
  const [from, to] = ranges[page];
  return [
    { type: 'context', elements: [{ type: 'mrkdwn', text: `Rows ${from + 1}–${to} of ${total}` }] },
    pagerBlock({
      blockId: `${LIST_PAGER_PREFIX}${workflowRunId}::${section.table ?? ''}`, actionPrefix: 'list_page', key,
      page, last: ranges.length - 1, workflowRunId, gateRef, current,
    }),
  ];
}

/** Text from a workflow, safe inside Slack mrkdwn: & < > escaped as Slack asks. */
function escapeMrkdwn(text) {
  return String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export function dialogToBlocks(dialog, workflowRunId, gateType, pages = {}) {
  // Every button names the gate it answers (docs/arch-web-app.md §2.2), so a click on a gate the
  // run has moved past is refused by resumeGate instead of being applied to the gate after it.
  const gateRef = dialog?.gate_id ? { gateId: dialog.gate_id } : {};
  const blocks = [];

  // Every reveal on this gate shares one table-character budget — Slack applies the 10,000
  // limit across the whole message, and a gate can carry several reveals (process_receipt
  // step 11 posts three).
  const tableBudget = makeTableBudget();

  // Decided once, up front, because two cases below depend on it: a choice gate with
  // more options than buttons can carry renders them as a dropdown, and its per-option
  // descriptions then belong ON the options rather than in a separate list beneath the
  // message. Left in the list they read as a plain-text restatement of whatever the
  // message already shows — a second, worse copy of the table above it.
  const choiceButtons  = gateType === 'choice'
    ? ((dialog?.fields ?? []).find(f => f.type === 'actions')?.buttons ?? []).filter(b => b.action !== 'cancel')
    : [];
  // A gate built by buildDialog always carries option_source. A payload without one is
  // read as static, the reading that leaves a hand-written option list drawn as written.
  const collapseAbove = dialog?.option_source === 'dynamic'
    ? CHOICE_DROPDOWN_THRESHOLD
    : ACTIONS_ELEMENT_LIMIT;
  const choiceAsDropdown =
    choiceButtons.length > collapseAbove && choiceButtons.length <= SELECT_OPTION_LIMIT;

  // Pick-several fields past the box's ceiling, each on the page asked for (§5.4). Every pager
  // button carries every paged field's page, so a click on one keeps the others where they are.
  const paged = Object.fromEntries((dialog?.fields ?? [])
    .filter(f => f.type === 'input' && f.input_type === 'multi_select' && (f.options ?? []).length > PICK_BOX_LIMIT)
    .map(f => {
      const last = Math.ceil(f.options.length / PICK_PAGE_SIZE) - 1;
      return [f.name, Math.min(Math.max(Number(pages?.[f.name]) || 0, 0), last)];
    }));
  // Every pager button carries every page as it stands, so a click on one keeps the others put.
  const current = { ...(pages ?? {}), ...paged };

  let lastGroup;
  for (const field of (dialog?.fields ?? [])) {
    // A form's group hint is drawn as a heading where it changes; row and column are the web's
    // grid and Slack stacks the inputs as it always has (docs/arch-web-app.md §7.1).
    if (field.type === 'input' && field.group && field.group !== lastGroup) {
      blocks.push({ type: 'header', text: { type: 'plain_text', text: String(field.group).slice(0, 150) } });
    }
    if (field.type === 'input') lastGroup = field.group || undefined;
    switch (field.type) {

      case 'typography':
        blocks.push({
          type: 'markdown',
          text: `\ud83e\udde0 ${field.value}`,
        });
        break;

      case 'description_list': {
        // Renders choice gate options as a formatted list above the action buttons.
        // One line per option: **A** — label: description
        //
        // Skipped when the choices render as a dropdown: each description travels on its
        // own option there, so repeating them here produces a plain-text restatement of
        // the same rows underneath the message that already presents them.
        if (choiceAsDropdown) break;
        const lines = (field.items ?? []).map(item =>
          `**${item.label}** \u2014 ${item.description || item.label}`
        );
        if (lines.length > 0) {
          blocks.push({
            type: 'markdown',
            text: lines.join('\n'),
          });
        }
        break;
      }

      case 'list': {
        if (field.label) {
          blocks.push({
            type: 'section',
            text: { type: 'mrkdwn', text: `*${toSlackMrkdwn(field.label)}*` },
          });
        }
        // Each table group renders its table, then — when any of its rows is
        // selectable — its own ID box and Select button. list_selection's item_action
        // is uniform across every row, so one button per group (labeled from that
        // group's first selectable row's own action) covers the group; run-workflow's
        // resumeGate matches the typed id against that group's rows before advancing.
        // Rows with no secondaryAction (item_action condition false, or the item
        // explicitly opts out) stay visible in the table but aren't selectable.
        //
        // The button names its group in responseData.listGroup, and interactive.mjs reads
        // the box with that group's block_id and no other — so an id present in two
        // tables resolves to the table whose box was used, never first-hit.
        const sections = buildListSections(field.items ?? [], field.parentHeading, pages);
        for (const section of sections) {
          blocks.push(...markdownToBlocks(section.markdown));
          if (section.paged) blocks.push(...listPager(section, workflowRunId, gateRef, current));
          const selectable = section.items.find(item => item.secondaryAction);
          if (!selectable) continue;
          const validStyle = selectable.secondaryAction.style === 'danger' || selectable.secondaryAction.style === 'primary';
          blocks.push(buildListIdInput(section, workflowRunId, sections.length > 1));
          blocks.push({
            type:     'actions',
            elements: [{
              type: 'button',
              ...(validStyle ? { style: selectable.secondaryAction.style } : {}),
              text:      { type: 'plain_text', text: selectable.secondaryAction.label },
              action_id: `list_select_${selectable.secondaryAction.action}`,
              value:     JSON.stringify({
                workflowRunId,
                ...gateRef,
                action:       selectable.secondaryAction.action,
                label:        selectable.secondaryAction.label,
                responseData: { listGroup: section.table ?? '' },
              }),
            }],
          });
        }
        break;
      }

      case 'input': {
        // form gate — one Slack input block per field. This is the only place the
        // mapping from a UI-agnostic field type ('date') to a Slack element
        // ('datepicker') lives: /proc says what it needs, /ui/slack decides how to
        // draw it. Adding a widget means adding a row here, never a new gate_type.
        //
        // block_id encodes the field name so interactive.mjs can rebuild the answers
        // as a map. '::' separates the run id from the name — names may contain
        // underscores, so an underscore-delimited id could not be split back reliably.
        const page  = paged[field.name];
        if (page !== undefined) blocks.push(...pickPageHead(field, page));
        const built = buildInputElement(page === undefined ? field : { ...field, options: pageOf(field.options, page) });
        if (!built) break;   // unknown field type — nothing to render
        blocks.push({
          type:     'input',
          block_id: `${FORM_BLOCK_PREFIX}${workflowRunId}::${field.name}`,
          element:  built.element,
          label:    { type: 'plain_text', text: field.label || field.name },
          // A bound this tier applied is stated on the block that carries it — the
          // field says how many choices it withheld and how to reach the rest.
          ...(built.hint ? { hint: { type: 'plain_text', text: built.hint } } : {}),
          // Slack enforces `optional` only on modal submit — a message's Submit
          // button does not validate. run-workflow re-checks required fields on
          // resume and re-renders the gate rather than advancing with a gap.
          optional: field.optional === true,
        });
        if (page !== undefined) blocks.push(pickPager(field, page, current, workflowRunId, gateRef));
        break;
      }

      case 'textbox':
        // text_input gates are handled via Slack modal (views.open in interactive.mjs).
        // No block posted here — the modal is already open.
        break;

      case 'review_object': {
        // Render context as formatted key-value pairs.
        // One section block per field line — each bounded by BLOCK_CHAR_LIMIT
        // to prevent invalid_blocks errors on large data (recipes, steps, etc.).
        const BLOCK_CHAR_LIMIT = 2800;

        for (const item of (field.items ?? [])) {
          let valueText;
          if (Array.isArray(item.value)) {
            if (item.value.length === 0) {
              // Skip empty arrays entirely \u2014 they add no value to the review
              continue;
            } else if (typeof item.value[0] === 'object') {
              // Check if all objects are empty {} \u2014 collapse to a count summary
              const allEmpty = item.value.every(v => Object.keys(v).length === 0);
              if (allEmpty) {
                valueText = `${item.value.length} entries _(metadata auto-assigned by DB)_`;
              } else {
                // Check if all objects are identical \u2014 collapse repeats
                const first = JSON.stringify(item.value[0]);
                const allSame = item.value.every(v => JSON.stringify(v) === first);
                if (allSame && item.value.length > 3) {
                  valueText = `${item.value.length}\u00d7 ${first}`;
                } else if (item.value.every(v => v.syntax || v.verb || v.command)) {
                  valueText = '\n' + item.value
                    .map(v => `    \u2022 ${v.syntax ?? v.verb ?? v.command}`)
                    .join('\n');
                } else {
                  // No recognized single-field shape (e.g. add_entity's parsed
                  // child records) \u2014 render as a labeled table instead of an
                  // anonymous positional value list. See buildObjectArrayTable.
                  blocks.push({ type: 'markdown', text: `*${item.key}:*` });
                  blocks.push(...markdownToBlocks(buildObjectArrayTable(item.value)));
                  continue;
                }
              }
            } else {
              valueText = item.value.join(', ');
            }
          } else if (item.value !== null && typeof item.value === 'object') {
            // Plain object (not array) — render as compact JSON
            valueText = JSON.stringify(item.value, null, 2);
          } else {
            valueText = String(item.value ?? '');
          }

          let line = `*${item.key}:* ${valueText}`;
          if (line.length > BLOCK_CHAR_LIMIT) {
            line = line.slice(0, BLOCK_CHAR_LIMIT - 3) + '...';
          }

          blocks.push({
            type: 'section',
            text: { type: 'mrkdwn', text: line },
          });
        }
        break;
      }

      case 'radio': {
        const options = (field.options ?? []).map(o => ({
          text:  { type: 'plain_text', text: o.label },
          value: o.value,
        }));
        blocks.push({
          type: 'section',
          text: { type: 'mrkdwn', text: toSlackMrkdwn(field.label) ?? 'Select one:' },
          accessory: {
            type:      'radio_buttons',
            action_id: field.name ?? 'radio',
            options,
          },
        });
        break;
      }

      case 'reveal': {
        // Inline collapsible container shown above the gate buttons — no click required.
        blocks.push(buildRevealBlock(field, tableBudget));
        break;
      }

      case 'actions': {
        // A choice gate is "pick one value, and the click routes". Up to a handful of
        // options, lettered buttons read well. Past that they wrap into an unusable wall —
        // a 12-month picker rendered 13 buttons. Slack's static_select is the same
        // interaction drawn better, so past the bound that applies to this gate's declared
        // option_source (see the constants above) the options become a dropdown
        // with a Select button. The gate's BEHAVIOUR is untouched (on_select still routes);
        // only how the options are drawn changes, which is this layer's call. Existing
        // choice gates with a few options are unaffected.
        //
        // Control buttons (Cancel and friends) stay as buttons — they are not choices, and
        // burying Cancel inside a dropdown of months would be absurd.
        const allButtons = field.buttons ?? [];

        if (choiceAsDropdown) {
          const choices = allButtons.filter(b => b.action !== 'cancel');
          blocks.push({
            type:     'input',
            block_id: `choice_select_${workflowRunId}`,
            element:  {
              type:        'static_select',
              action_id:   'choice_value',
              placeholder: { type: 'plain_text', text: 'Choose one' },
              options: choices.map(btn => ({
                text:  { type: 'plain_text', text: truncateOption(btn.label) },
                value: String(btn.action),
                // The option's own description — shown beneath it in the dropdown, which
                // is where it belongs once the choices are no longer buttons.
                ...(btn.description
                  ? { description: { type: 'plain_text', text: truncateOption(btn.description) } }
                  : {}),
              })),
            },
            label: { type: 'plain_text', text: 'Select' },
          });
          blocks.push({
            type:     'actions',
            elements: [
              {
                type:      'button',
                style:     'primary',
                text:      { type: 'plain_text', text: 'Select' },
                action_id: 'workflow_choice_submit',
                // Carries no option value of its own — the chosen option arrives in
                // state.values, and resumeGate resolves it back to the option.
                value:     JSON.stringify({ workflowRunId, ...gateRef, action: 'confirm', label: 'Select' }),
              },
              ...allButtons.filter(b => b.action === 'cancel').map((btn, i) => ({
                type:      'button',
                text:      { type: 'plain_text', text: btn.label },
                action_id: `workflow_action_${btn.action || i}_${i}`,
                value:     JSON.stringify({ workflowRunId, ...gateRef, action: btn.action, label: btn.label }),
              })),
            ],
          });
          break;
        }

        // btn.modal is an optional descriptor for buttons that require a text input modal.
        // action_id must be unique within a message — append button index so that blank
        // or duplicate btn.action values never produce colliding action_ids.
        // Routing is driven by the value JSON payload, not by action_id.
        const elements = (field.buttons ?? []).map((btn, i) => ({
          type:      'button',
          style:     btn.style === 'primary' ? 'primary' : btn.style === 'danger' ? 'danger' : undefined,
          text:      { type: 'plain_text', text: btn.label },
          action_id: `workflow_action_${btn.action || i}_${i}`,
          value:     JSON.stringify({
            workflowRunId,
            ...gateRef,
            action: btn.action,
            label:  btn.label,
            ...(btn.modal ? { modal: btn.modal } : {}),
          }),
        }));
        if (elements.length > 0) {
          blocks.push({ type: 'actions', elements });
        }
        break;
      }

      default:
        console.warn('callback: unknown dialog field type', { type: field.type });
    }
  }

  return blocks;
}
