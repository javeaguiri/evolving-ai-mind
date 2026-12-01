// Copyright (c) 2026 Javea Guiri. All rights reserved.
// Licensed under the GNU Affero General Public License v3.0 (AGPL-3.0).
// See LICENSE file in the project root for full license terms.
// src/ui/web/api/proc-client.mjs
//
// WebApiFunction's calls upstream — to PROC with the internal key, and to Cognito for /me
// (docs/arch-web-app.md §1, §3). Every PROC call is built afresh: the internal key and
// x-principal-user, set from the token's verified sub, and nothing from the browser's own
// headers. A PROC error with a code becomes a WebError with that code; a call that fails, times
// out, or answers without a code is 502 upstream_unavailable (docs/openapi.yaml WebError).

/** Under API Gateway's 29 s, so a slow upstream is ours to report, not a gateway timeout. */
export const UPSTREAM_TIMEOUT_MS = 25_000;

/** English for each code the web routes return — what the app's catalog falls back on. */
const MESSAGES = {
  route_not_found:      'There is no such page of the home brain.',
  invalid_body:         'The request was not readable.',
  upstream_unavailable: "Can't reach the home brain.",
  principal_required:   'You are not signed in.',
  household_required:   'This is for the household only.',
  invalid_query:        'The request asked for something the home brain cannot read.',
  missing_fields:       'The request left out something it needs.',
  run_not_found:        'That run does not exist.',
  run_forbidden:        'That run is not yours to see.',
  gate_not_waiting:     'Nothing is waiting for an answer there.',
  gate_waiting:         'Answer the question waiting first.',
  invalid_action:       'That is not one of the answers offered.',
  session_not_found:    'That conversation does not exist.',
  session_forbidden:    'That conversation is not yours to see.',
  session_busy:         'Still working on the last message — wait for the reply.',
  gate_moved:           'This was answered elsewhere.',
  invalid_fields:       'Some answers need correcting.',
  workflow_not_found:   'That workflow does not exist.',
  no_output:            'That workflow has not produced anything yet.',
  source_not_found:     'Those records do not exist.',
  record_not_found:     'That record does not exist, or is no longer there.',
  not_a_table:          'That is not a table — it is edited another way.',
  not_an_entity:        'That is not something opened as a document.',
  not_editable:         'Some of these changes are not allowed here.',
  invalid_writes:       'The changes could not be read.',
  version_conflict:     'Someone changed this since you opened it — read it again.',
  ancestor_cycle:       'A record can’t be placed under itself or one of its own.',
  pages_truncated:      'The pages could not all be read.',
  registry_truncated:   'The home brain could not read everything a page is checked against.',
  invalid_page:         'The page was not saved — fix what is marked and save again.',
  page_exists:          'A page with this address already exists.',
  page_moved:           'This page was changed elsewhere while you were editing it.',
  page_not_found:       'That page does not exist.',
  not_deletable:        'Home cannot be deleted.',
  workflows_truncated:  'The workflows could not all be read.',
};

/** What a PROC refusal carries past its code, passed to the browser as it came (docs/openapi.yaml WebError). */
const PASSED = ['fields', 'conflicts', 'cycles', 'problems', 'latestVersion'];

export class WebError extends Error {
  /**
   * @param {number} status
   * @param {string} code
   * @param {string} [message]
   * @param {object} [extras]  Any of PASSED: invalid_fields' fields, version_conflict's conflicts,
   *                           ancestor_cycle's cycles, invalid_page's problems, page_moved's latestVersion
   */
  constructor(status, code, message, extras = {}) {
    super(message ?? MESSAGES[code] ?? code);
    this.status = status;
    this.code   = code;
    this.extras = Object.fromEntries(PASSED.filter(k => extras?.[k] !== undefined).map(k => [k, extras[k]]));
  }

  /** The WebError body. */
  toBody() {
    return { error: { code: this.code, message: this.message, ...this.extras } };
  }
}

export const upstreamUnavailable = () => new WebError(502, 'upstream_unavailable');

/**
 * One upstream HTTP call, bounded. The status and the parsed body (null when not JSON); a call
 * that fails or times out is upstream_unavailable.
 *
 * @returns {Promise<{ ok: boolean, status: number, body: any }>}
 */
export async function fetchUpstream(url, init) {
  try {
    const res  = await fetch(url, { ...init, signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS) });
    const text = await res.text();
    let body = null;
    try { body = JSON.parse(text); } catch { body = null; }
    return { ok: res.ok, status: res.status, body };
  } catch (e) {
    console.error('web-api: upstream call failed', { url: String(url), error: e.message });
    throw upstreamUnavailable();
  }
}

/**
 * Call a PROC route as the principal.
 *
 * @param {object} call
 * @param {string} call.method
 * @param {string} call.procPath       Under /api/v1/proc/
 * @param {Record<string,string>} [call.query]
 * @param {object} [call.body]
 * @param {string} call.sub            The Cognito token's sub, as the authorizer verified it
 * @param {string} call.correlationId
 * @returns {Promise<{ status: number, body: object }>}  PROC's status and body on a 2xx
 */
export async function callProc({ method, procPath, query = {}, body, sub, correlationId }) {
  const url = new URL(`${process.env.PROC_API_URL}/api/v1/proc/${procPath}`);
  for (const [name, value] of Object.entries(query)) url.searchParams.set(name, value);

  const headers = {
    'x-api-key':        process.env.INTERNAL_API_KEY ?? '',
    'x-correlation-id': correlationId,
    ...(sub ? { 'x-principal-user': sub } : {}),
    ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
  };
  const res = await fetchUpstream(url, { method, headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });

  if (res.ok && res.body && typeof res.body === 'object') return { status: res.status, body: res.body };
  if (!res.ok && typeof res.body?.error === 'string') {
    throw new WebError(res.status, res.body.error, res.body.message, res.body);
  }
  console.error('web-api: PROC answered without a code', { procPath, status: res.status });
  throw upstreamUnavailable();
}
