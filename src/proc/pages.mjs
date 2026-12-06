// Copyright (c) 2026 Javea Guiri. All rights reserved.
// Licensed under the GNU Affero General Public License v3.0 (AGPL-3.0).
// See LICENSE file in the project root for full license terms.
// src/proc/pages.mjs
//
// The household's pages (docs/arch-web-app.md §2.3, §3.2, §4.2.1). Pages belong to the household,
// so the principal needs the household role.
//
//   GET    /pages            the latest version of each page, ordered by position. Panels are
//                            returned as stored: each was checked against its kind when written
//   PUT    /pages/{pageKey}  the page editor's save — created, or written as the next version
//                            against baseVersion; checked whole by the page contract against the
//                            live registry (page-config.mjs), the check upsert-page.mjs runs too
//   DELETE /pages/{pageKey}  every version of the page removed; never Home
//
// Transport-agnostic — no AWS SDK, no Slack SDK.

import { respond, err }   from '../shared/lambda-utils.mjs';
import { getRows, updateRows, deleteRows, servPostResult } from '../shared/serv-client.mjs';
import { readPrincipal }  from './principal.mjs';
import { resolveLanguageMap } from '../shared/language-map.mjs';
import { placedPageProblems } from './page-config.mjs';

export const HOME_KEY = 'home';
/** The space between pages' positions when they are laid out afresh; Home is 0. */
export const POSITION_GAP = 10;
const MAX_POSITION = 1000;

/** A registry read SERV cut short: a page cannot be checked against part of the registry. */
export class RegistryTruncated extends Error {}

/**
 * The registry a page is checked against (page-config.mjs pageProblems): the PGD tables and
 * views with their columns, the entities, the domain workflows, and the domains they and the
 * tables name. One read for the page editor's save and for dev_scripts/upsert-page.mjs.
 *
 * @throws {RegistryTruncated}
 */
export async function readPageRegistry() {
  const [schemas, entities, workflows] = await Promise.all([
    getRows('PGC_Schema', [{ column: 'target', op: 'eq', value: 'pgd' }], undefined, 1000, undefined, ['table_name', 'type', 'domain', 'columns']),
    getRows('PGC_EntitySchema', [], undefined, 1000, undefined, ['entity_name', 'root_table']),
    getRows('PGC_Workflow', [{ column: 'domain', op: 'not_null' }], undefined, 1000, undefined, ['name', 'domain']),
  ]);
  for (const r of [schemas, entities, workflows]) {
    if (r.truncated) throw new RegistryTruncated('registry read was cut short — refusing to check pages against part of it');
  }
  return {
    sources:   new Map(schemas.rows.map(s => [s.table_name, { type: s.type === 'view' ? 'view' : 'table', columns: new Set((s.columns ?? []).map(c => c.name)) }])),
    entities:  new Map(entities.rows.map(e => [e.entity_name, e.root_table])),
    workflows: new Set(workflows.rows.map(w => w.name)),
    domains:   new Set([...workflows.rows.map(w => w.domain), ...schemas.rows.map(s => s.domain)].filter(Boolean)),
  };
}

/**
 * The latest version of each page, ordered by position then key, with its title resolved.
 *
 * @param {object[]} rows  PGC_Page rows, any order
 */
export function latestPages(rows, language = 'en') {
  return latestRows(rows)
    .map(r => ({ pageKey: r.page_key, version: r.version, title: resolveLanguageMap(r.title, language), position: r.position, panels: r.panels }));
}

/**
 * The latest version row of each page, as stored, ordered by position then key — what
 * dev_scripts/pull-page.mjs writes to household/pages.json.
 *
 * @param {object[]} rows  PGC_Page rows, any order
 */
export function latestRows(rows) {
  const latest = new Map();
  for (const row of rows) {
    const held = latest.get(row.page_key);
    if (!held || row.version > held.version) latest.set(row.page_key, row);
  }
  return [...latest.values()].sort((a, b) => a.position - b.position || a.page_key.localeCompare(b.page_key));
}

// jsonb stores an object's keys in its own order, so a page read back is compared by value, not
// by the text it serialises to — or every write from a file would make a new, identical version.
const canonical = v => (Array.isArray(v) ? v.map(canonical)
  : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map(k => [k, canonical(v[k])]))
  : v);
/** Whether two values are the same by value, whatever order their keys are in. */
export const sameValue = (a, b) => JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));

/**
 * Why a file's pages may not be written over the live ones (§2.3, decision AH): the database is
 * where pages live and the file their record, so a page that exists must be in the file at the
 * version it was pulled at — a page edited on the web since is never overwritten from an older
 * file — and a page the file holds at a version but the database no longer holds was deleted
 * since, so it is not brought back. A page with no version that the database does not hold is a
 * new one, and may be created. Pure.
 *
 * @param {{ page_key: string, version?: number }[]} filePages
 * @param {{ page_key: string, version: number }[]} live  The latest version of each page
 * @returns {string[]}  One per page refused; empty when every page may be written
 */
export function staleFilePages(filePages, live) {
  const byKey = new Map(live.map(r => [r.page_key, r.version]));
  return filePages.flatMap(page => {
    const current = byKey.get(page.page_key);
    if (current === undefined) {
      return page.version === undefined ? [] : [`${page.page_key}: the file was pulled at v${page.version}, and the page has been deleted since — pull the pages first`];
    }
    if (page.version === undefined) return [`${page.page_key}: the file holds no version, live is v${current} — pull the pages first (dev_scripts/pull-page.mjs)`];
    if (page.version !== current) return [`${page.page_key}: the file was pulled at v${page.version}, live is v${current} — pull the pages first, or the newer version is lost`];
    return [];
  });
}

/**
 * Where a page goes in the Pages menu (§3.2): `after` names the page it follows — `home` for
 * first after Home; absent, an existing page keeps its place and a new one goes last. The
 * position lies between the page named and the next; when no whole number does, every page but
 * Home is laid out afresh, POSITION_GAP apart in their present order, and those that moved are
 * returned to be written in place. Pure.
 *
 * @param {{ pageKey: string, position: number }[]} pages  The latest version of every page, the
 *        one being saved included when it exists
 * @param {string} pageKey
 * @param {string} [after]
 * @returns {{ position: number, respace: { pageKey: string, position: number }[] } | { error: string }}
 */
export function placePage(pages, pageKey, after) {
  if (pageKey === HOME_KEY) return after === undefined ? { position: 0, respace: [] } : { error: 'Home is always first; it takes no after' };
  const own = pages.find(p => p.pageKey === pageKey);
  if (after === undefined && own) return { position: own.position, respace: [] };
  if (after !== undefined && (after === pageKey || !pages.some(p => p.pageKey === after))) return { error: `after names no other page: ${after}` };

  const byPlace = (a, b) => a.position - b.position || a.pageKey.localeCompare(b.pageKey);
  const others = pages.filter(p => p.pageKey !== pageKey && p.pageKey !== HOME_KEY).sort(byPlace);
  const slot = list => {
    const i = after === undefined ? list.length : (after === HOME_KEY ? 0 : list.findIndex(p => p.pageKey === after) + 1);
    const prev = i === 0 ? 0 : list[i - 1].position;
    const next = i < list.length ? list[i].position : prev + 2 * POSITION_GAP;
    const position = Math.floor((prev + next) / 2);
    return position > prev && position < next && position <= MAX_POSITION ? position : null;
  };
  const position = slot(others);
  if (position !== null) return { position, respace: [] };

  const laidOut = others.map((p, i) => ({ pageKey: p.pageKey, position: (i + 1) * POSITION_GAP }));
  return { position: slot(laidOut), respace: laidOut.filter(p => p.position !== others.find(o => o.pageKey === p.pageKey).position) };
}

/**
 * What a page change does, one line per panel, for Novia's gate (decision AP — text, the same on
 * every provider): panels compared by `id` — added, removed, retitled, resized, moved, or with a
 * changed kind or config. Pure.
 *
 * @param {{ version: number, title: *, panels: object[] } | undefined} current  The latest version, or undefined for a new page
 * @param {{ pageKey: string, title: *, panels: object[], after?: string }} proposed
 * @returns {string[]}
 */
export function pageChangeLines(current, proposed) {
  const text = v => resolveLanguageMap(v, 'en');
  const name = p => `*${text(p.title) || p.id}*`;
  const about = p => {
    const c = p.config ?? {};
    const what = c.entity ? `entity \`${c.entity}\`` : c.source ? `\`${c.source}\``
      : c.workflow ? `workflow \`${c.workflow}\`` : c.domain ? `domain \`${c.domain}\`` : c.topic ? `topic "${c.topic}"` : null;
    return [p.kind === 'summary' ? `${c.widget ?? 'summary'}` : p.kind, what, `${p.width} width`].filter(Boolean).join(', ');
  };
  const lines = [current
    ? `**Change page: ${text(proposed.title) || proposed.pageKey}** — v${current.version} → v${current.version + 1}`
    : `**New page: ${text(proposed.title) || proposed.pageKey}** (\`${proposed.pageKey}\`), v1`];
  if (current && text(current.title) !== text(proposed.title)) lines.push(`Renames the page *${text(current.title)}* → *${text(proposed.title)}*`);
  if (proposed.after !== undefined) lines.push(`In the Pages menu after \`${proposed.after}\``);

  const before = new Map((current?.panels ?? []).map(p => [p.id, p]));
  const after = new Map((proposed.panels ?? []).map(p => [p.id, p]));
  const kept = ids => ids.filter(id => before.has(id) && after.has(id));
  const order = { was: kept([...before.keys()]), now: kept([...after.keys()]) };
  (proposed.panels ?? []).forEach((p, i) => {
    const was = before.get(p.id);
    if (!was) {
      const prev = proposed.panels[i - 1];
      lines.push(`Adds ${name(p)} — ${about(p)}${prev ? `, after ${name(prev)}` : ', first'}`);
      return;
    }
    if (text(was.title) !== text(p.title)) lines.push(`Renames ${name(was)} → ${name(p)}`);
    if (was.width !== p.width) lines.push(`Resizes ${name(p)} ${was.width} → ${p.width}`);
    if (was.kind !== p.kind || !sameValue(was.config ?? {}, p.config ?? {})) {
      const keys = [...new Set([...Object.keys(was.config ?? {}), ...Object.keys(p.config ?? {})])]
        .filter(k => !sameValue(was.config?.[k] ?? null, p.config?.[k] ?? null));
      lines.push(was.kind !== p.kind ? `Changes ${name(p)} from ${was.kind} to ${about(p)}` : `Changes ${name(p)}'s ${keys.join(', ')}`);
    }
    if (order.was.indexOf(p.id) !== order.now.indexOf(p.id)) lines.push(`Moves ${name(p)} to place ${i + 1}`);
  });
  for (const [id, p] of before) if (!after.has(id)) lines.push(`Removes ${name(p)}`);
  if (lines.length === 1 + (proposed.after !== undefined ? 1 : 0) && current) lines.push('_No panel changes._');
  return lines;
}

/** Every page's version rows, or { truncated } when SERV cut the read short. */
async function readPageRows() {
  // Every version row: SERV cannot ask for the latest per key, and a household holds a few dozen.
  // A read SERV cut short could drop a page whose versions are all older, so it is refused, not served.
  const resp = await getRows('PGC_Page', [], 'id DESC', undefined, undefined,
    ['page_key', 'version', 'title', 'position', 'panels']);
  if (resp.truncated) {
    console.error('proc/pages: PGC_Page read was cut short — pages withheld', { totalMatching: resp.total_matching, limit: resp.limit });
    return { truncated: true, totalMatching: resp.total_matching };
  }
  return { rows: resp.rows ?? [] };
}

const isObject = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const isVersion = v => Number.isInteger(v) && v >= 1;
const refuse = (status, error, extra = {}) => ({ status, body: { error, ...extra } });

/**
 * A page save checked whole, nothing written: the body read, the page placed in the menu, and its
 * contract checked against the live registry — what the page editor's save does before it writes,
 * and what Novia's propose_page_change runs before its gate (docs/arch-minds-eye.md §4.2), so the
 * two can never disagree. `current` is the latest version of the page, or undefined for a new one.
 *
 * @returns {Promise<{ refusal: { status: number, body: object } } |
 *   { page: object, version: number, respace: object[], latest: object[], current?: object }>}
 */
export async function preparePage(pageKey, body) {
  if (!isObject(body)) return { refusal: refuse(400, 'invalid_body', { message: 'the page is a JSON object' }) };
  const { baseVersion, title, panels, after } = body;
  if (baseVersion !== undefined && !isVersion(baseVersion)) return { refusal: refuse(400, 'invalid_body', { message: 'baseVersion is a whole number from 1' }) };
  if (after !== undefined && typeof after !== 'string') return { refusal: refuse(400, 'invalid_body', { message: 'after is a page key' }) };

  const read = await readPageRows();
  if (read.truncated) return { refusal: refuse(500, 'pages_truncated', { totalMatching: read.totalMatching }) };
  const latest = latestPages(read.rows);
  const current = latest.find(p => p.pageKey === pageKey);
  if (baseVersion === undefined && current) return { refusal: refuse(409, 'page_exists', { latestVersion: current.version }) };
  if (baseVersion !== undefined && current?.version !== baseVersion) {
    return { refusal: refuse(409, 'page_moved', current ? { latestVersion: current.version } : {}) };
  }

  const place = placePage(latest, pageKey, after);
  if (place.error) return { refusal: refuse(400, 'invalid_body', { message: place.error }) };

  let registry;
  try { registry = await readPageRegistry(); }
  catch (e) {
    if (e instanceof RegistryTruncated) return { refusal: refuse(500, 'registry_truncated') };
    throw e;
  }
  const page = { page_key: pageKey, title, position: place.position, panels };
  const problems = placedPageProblems(page, registry);
  if (problems.length) return { refusal: refuse(422, 'invalid_page', { problems }) };
  return { page, version: (current?.version ?? 0) + 1, respace: place.respace, latest, current };
}

/**
 * The page editor's save (PUT /pages/{pageKey}), and Novia's propose_page_change at its write
 * (`createdBy: 'novia'`).
 *
 * @returns {Promise<{ status: number, body: object }>}
 */
export async function savePage(pageKey, body, { createdBy = 'user' } = {}) {
  const prepared = await preparePage(pageKey, body);
  if (prepared.refusal) return prepared.refusal;
  const { page, version, respace, latest, current } = prepared;

  // A page's place is not its content: the pages it passes are moved on their latest rows, in place.
  for (const moved of respace) {
    const movedVersion = latest.find(p => p.pageKey === moved.pageKey).version;
    await updateRows('PGC_Page', [{ column: 'page_key', op: 'eq', value: moved.pageKey }, { column: 'version', op: 'eq', value: movedVersion }], { position: moved.position });
  }
  const written = await servPostResult('/api/v1/serv/table/insertRow', {
    tableName: 'PGC_Page', row: { ...page, version, created_by: createdBy },
  });
  // UNIQUE (page_key, version): another save of the same page landed first.
  if (written.statusCode === 409) return refuse(409, current ? 'page_moved' : 'page_exists');
  if (written.statusCode < 200 || written.statusCode > 299) throw new Error(written.error ?? `SERV HTTP ${written.statusCode}`);
  return { status: 200, body: { pageKey, version } };
}

/**
 * DELETE /pages/{pageKey} — every version removed, only while baseVersion is the latest.
 *
 * @returns {Promise<{ status: number, body: object }>}
 */
export async function deletePage(pageKey, query) {
  const baseVersion = /^[1-9][0-9]*$/.test(query?.baseVersion ?? '') ? Number(query.baseVersion) : null;
  if (baseVersion === null) return refuse(400, 'invalid_body', { message: 'baseVersion is a whole number from 1' });
  if (pageKey === HOME_KEY) return refuse(403, 'not_deletable');

  const resp = await getRows('PGC_Page', [{ column: 'page_key', op: 'eq', value: pageKey }], 'version DESC', undefined, undefined, ['version']);
  const versions = resp.rows ?? [];
  if (!versions.length) return refuse(404, 'page_not_found');
  if (versions[0].version !== baseVersion) return refuse(409, 'page_moved', { latestVersion: versions[0].version });

  await deleteRows('PGC_Page', [{ column: 'page_key', op: 'eq', value: pageKey }]);
  return { status: 200, body: { pageKey, versions: versions.length } };
}

export async function handle(req) {
  const segments = (req.proxy || '').split('/').filter(Boolean);
  const method = req.method ?? 'GET';
  const op = segments.length === 1 && method === 'GET' ? 'list'
    : segments.length === 2 && method === 'PUT' ? 'save'
    : segments.length === 2 && method === 'DELETE' ? 'delete'
    : null;
  if (!op) return err(404, `pages route not found: ${method} /${req.proxy}`, req.correlationId);

  const principal = readPrincipal(req.headers);
  if (!principal) return respond(401, { success: false, error: 'principal_required' }, req.correlationId);
  if (!principal.roles.includes('household')) return respond(403, { success: false, error: 'household_required' }, req.correlationId);

  if (op === 'list') {
    const read = await readPageRows();
    if (read.truncated) return respond(500, { success: false, error: 'pages_truncated', totalMatching: read.totalMatching }, req.correlationId);
    return respond(200, { success: true, pages: latestPages(read.rows) }, req.correlationId);
  }
  const outcome = op === 'save' ? await savePage(segments[1], req.body) : await deletePage(segments[1], req.query);
  return respond(outcome.status, { success: outcome.status === 200, ...outcome.body }, req.correlationId);
}
