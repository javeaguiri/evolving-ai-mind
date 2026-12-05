// Copyright (c) 2026 Javea Guiri. All rights reserved.
// Licensed under the GNU Affero General Public License v3.0 (AGPL-3.0).
// See LICENSE file in the project root for full license terms.
// src/ui/web/app/pages/page-edit.mjs
//
// The page editor (docs/arch-web-app.md §4.2.1), pure: a page being edited is a draft held in the
// browser — its title, its panels, its place in the Pages menu — changed one step at a time and
// written by one Save (PUT /pages/{pageKey}, §3.2). A new page's key and a new panel's id come from
// their first title. What a panel's settings change: a records panel's columns and its own sort and
// filter (decision AK), a workflow, report or Novia panel's subject. PROC checks the page whole; the
// problems it names are placed back on their panels here.

import { viewerQuery } from '../records/sort-filter.mjs';

export const HOME_KEY     = 'home';
/** The address of a page not yet written (`/p/new`), never a page's key. */
export const NEW_KEY      = 'new';
export const WIDTHS       = ['1/3', '1/2', '2/3', 'full'];
/** The kinds + Add panel offers, in its order. */
export const ADD_KINDS    = ['records', 'workflow', 'report', 'minds_eye'];
/** Where a new page sits in the menu while its key is not yet made. */
const DRAFT_SLOT = '\u0000draft';

const clone = v => JSON.parse(JSON.stringify(v));

/** Lower case, letters and digits joined by hyphens, accents dropped — `Gastos del hogar` → `gastos-del-hogar`. */
export function slugOf(text) {
  return String(text ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/['‘’ʼ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60).replace(/-+$/, '');
}

/** `base`, else `base-2`, `base-3`… — the first not taken. */
export function uniqueKey(base, taken) {
  const used = new Set(taken);
  if (!used.has(base)) return base;
  for (let n = 2; ; n++) if (!used.has(`${base}-${n}`)) return `${base}-${n}`;
}

/** A new page's key, from its first title (§4.2.1): never `new`, never a page's that exists. */
export const newPageKey = (title, pages) => uniqueKey(slugOf(title) || 'page', [...pages.map(p => p.pageKey), NEW_KEY]);

/** A new panel's id, from its first title, unique on the page. */
export const newPanelId = (title, panels) => uniqueKey(slugOf(title) || 'panel', panels.map(p => p.id));

/** The Pages menu's order, Home left out — it is always first. */
const menuKeys = pages => [...pages].sort((a, b) => a.position - b.position || a.pageKey.localeCompare(b.pageKey))
  .map(p => p.pageKey).filter(k => k !== HOME_KEY);

/**
 * A page opened for editing.
 *
 * @param {{ pageKey: string, version: number, title: string, panels: object[] }} page  As GET /pages sends it
 * @param {object[]} pages  Every page, for the menu
 */
export function draftOf(page, pages) {
  const menu = menuKeys(pages);
  return { pageKey: page.pageKey, baseVersion: page.version, title: page.title, panels: clone(page.panels), menu, startMenu: menu, keptChoices: [] };
}

/** A page not yet written, empty or holding the panels given, last in the menu. */
export function newDraft(pages, { title = '', panels = [] } = {}) {
  const start = menuKeys(pages);
  return { pageKey: null, baseVersion: null, title, panels: clone(panels), menu: [...start, DRAFT_SLOT], startMenu: [...start, DRAFT_SLOT], keptChoices: [] };
}

export const isNewDraft = draft => draft.pageKey === null;

const slotOf = draft => (isNewDraft(draft) ? DRAFT_SLOT : draft.pageKey);
const withPanels = (draft, panels) => ({ ...draft, panels });

/** A panel moved earlier (−1) or later (+1) on the page; at an end, unchanged. */
export function movePanel(draft, index, delta) {
  const to = index + delta;
  if (to < 0 || to >= draft.panels.length) return draft;
  const panels = [...draft.panels];
  [panels[index], panels[to]] = [panels[to], panels[index]];
  return withPanels(draft, panels);
}

export const setPanel    = (draft, index, panel) => withPanels(draft, draft.panels.map((p, i) => (i === index ? panel : p)));
export const removePanel = (draft, index) => withPanels(draft, draft.panels.filter((_, i) => i !== index));
export const addPanel    = (draft, panel) => withPanels(draft, [...draft.panels, panel]);

/** Where the page sits in the Pages menu, Home not counted: { index, count }. Home has none. */
export function menuPlace(draft) {
  if (draft.pageKey === HOME_KEY) return null;
  return { index: draft.menu.indexOf(slotOf(draft)), count: draft.menu.length };
}

/** The page moved earlier (−1) or later (+1) in the Pages menu. */
export function moveInMenu(draft, delta) {
  const place = menuPlace(draft);
  const to = place ? place.index + delta : -1;
  if (!place || to < 0 || to >= place.count) return draft;
  const menu = [...draft.menu];
  [menu[place.index], menu[to]] = [menu[to], menu[place.index]];
  return { ...draft, menu };
}

/** What Save sends (PUT /pages/{pageKey}): `after` only when the page moved in the menu. */
export function pageBody(draft) {
  const body = { title: draft.title.trim(), panels: draft.panels };
  if (!isNewDraft(draft)) body.baseVersion = draft.baseVersion;
  const place = menuPlace(draft);
  if (place && draft.menu.join('\n') !== draft.startMenu.join('\n')) body.after = place.index === 0 ? HOME_KEY : draft.menu[place.index - 1];
  return body;
}

/** Whether anything would be written. */
export function isChanged(draft, page) {
  if (isNewDraft(draft)) return true;
  return draft.title !== page.title || JSON.stringify(draft.panels) !== JSON.stringify(page.panels)
    || draft.menu.join('\n') !== draft.startMenu.join('\n');
}

/**
 * A refusal's problems (`422 invalid_page`), placed: those on a panel by its id, the rest the page's.
 *
 * @param {{ panel?: string, message: string }[]} problems
 * @returns {{ page: string[], panels: Record<string, string[]> }}
 */
export function placeProblems(problems) {
  const placed = { page: [], panels: {} };
  for (const p of problems ?? []) {
    if (p.panel !== undefined) (placed.panels[p.panel] ??= []).push(p.message);
    else placed.page.push(p.message);
  }
  return placed;
}

/** Whether the editor draws a panel's settings: the kinds and widgets the web draws today. */
export const hasSettings = panel => ['records', 'workflow', 'minds_eye'].includes(panel.kind)
  || (panel.kind === 'summary' && panel.config?.widget === 'report');

/** A panel's kind as + Add panel names it — a summary's report is its own choice there. */
export const addKindOf = panel => (panel.kind === 'summary' ? 'report' : panel.kind);

export const defaultWidth = kind => (kind === 'records' ? 'full' : '1/2');

/**
 * A records panel's config for a domain's source — an entity named as an entity, a table or view as
 * a source, as the page contract reads them.
 *
 * @param {{ source: string, kind: 'entity'|'table'|'view' }} source  GET /domains/{domain}'s
 */
export const recordsConfig = source => (source.kind === 'entity' ? { entity: source.source } : { source: source.source });

/**
 * The panel + Add panel's choices make.
 *
 * @param {object} choice  { kind, domain?, source?: DomainSources item, workflow?: name | null (all of the domain), topic?, title, width }
 * @param {object[]} panels  The page's panels, for a unique id
 */
export function panelFrom(choice, panels) {
  const { kind, title, width } = choice;
  const config = kind === 'records' ? recordsConfig(choice.source)
    : kind === 'workflow' ? (choice.workflow ? { workflow: choice.workflow } : { domain: choice.domain })
    : kind === 'report' ? { widget: 'report', workflow: choice.workflow }
    : (choice.topic ? { topic: choice.topic } : { domain: choice.domain });
  return { id: newPanelId(title, panels), kind: kind === 'report' ? 'summary' : kind, width, title: title.trim(), config };
}

/**
 * A domain page as a new page (§4.4, decision AM): its workflow panel, then a records panel for each
 * of its sources, titled and sized as the domain page draws them.
 *
 * @param {{ domain: string, label: string }} domain
 * @param {{ source: string, kind: string, label: string }[]} sources  GET /domains/{domain}'s
 * @param {string} workflowsTitle  The workflow panel's title, in the user's language
 * @param {object[]} pages
 */
export function domainCopy(domain, sources, workflowsTitle, pages) {
  const panels = [{ id: 'workflows', kind: 'workflow', width: 'full', title: workflowsTitle, config: { domain: domain.domain } }];
  for (const s of sources) panels.push({ id: newPanelId(s.label, panels), kind: 'records', width: 'full', title: s.label, config: recordsConfig(s) });
  return newDraft(pages, { title: domain.label, panels });
}

// --- a records panel's settings (decision AK) ---

const nameOf = entry => (typeof entry === 'string' ? entry : entry?.name);

/**
 * The columns a records panel's settings list: those it names, in its order and ticked, then the
 * rest of the source's in the schema's, each with its label and whether the registry hides it.
 *
 * @param {object} config
 * @param {{ name: string, label?: string, hidden?: boolean }[]} described  GET /sources/{source}/schema's table columns
 * @returns {{ name: string, label: string, hidden: boolean, ticked: boolean, entry: string|object }[]}
 */
export function columnRows(config, described) {
  const byName = new Map(described.map(c => [c.name, c]));
  const named  = (Array.isArray(config.columns) ? config.columns : []).filter(e => byName.has(nameOf(e)));
  const row = (c, entry, ticked) => ({ name: c.name, label: c.label ?? c.name, hidden: Boolean(c.hidden), ticked, entry });
  const seen = new Set(named.map(nameOf));
  return [
    ...named.map(e => row(byName.get(nameOf(e)), e, true)),
    ...described.filter(c => !seen.has(c.name)).map(c => row(c, c.name, false)),
  ];
}

/** A column row moved up (−1) or down (+1) the list. */
export function moveRow(rows, index, delta) {
  const to = index + delta;
  if (to < 0 || to >= rows.length) return rows;
  const next = [...rows];
  [next[index], next[to]] = [next[to], next[index]];
  return next;
}

/**
 * The config with the ticked columns, in the list's order — each as the panel named it, so its own
 * label or format stays. None ticked: no `columns`, the source's own.
 */
export function withColumns(config, rows) {
  const { columns: _, ...rest } = config;
  const ticked = rows.filter(r => r.ticked).map(r => r.entry);
  return ticked.length ? { ...rest, columns: ticked } : rest;
}

/**
 * *Keep the grid's sort and filter*: the viewer's choice of the moment (§6.2.1) made the panel's
 * own — the read the grid sends, its own filter beneath the viewer's.
 */
export function keepViewerChoice(config, choice, described, timeZone) {
  const { order_by: _o, filter: _f, ...rest } = config;
  return { ...rest, ...viewerQuery(config, choice, described, timeZone) };
}

/** *Clear*: the panel's own sort and filter removed. */
export function clearSortFilter(config) {
  const { order_by: _o, filter: _f, ...rest } = config;
  return rest;
}

/**
 * The panel's own sort and filter as parts to put in words: a sort term per column, a filter per
 * condition, each with the column's label.
 *
 * @returns {{ sort: { label: string, dir: 'asc'|'desc' }[], filter: { label: string, op: string, value: unknown }[] }}
 */
export function sortFilterParts(config, described) {
  const labelOf = name => described.find(c => c.name === name)?.label ?? name;
  const sort = String(config.order_by ?? '').split(',').map(t => t.trim()).filter(Boolean).map(term => {
    const [name, dir] = term.split(/\s+/);
    return { label: labelOf(name), dir: /^desc$/i.test(dir ?? '') ? 'desc' : 'asc' };
  });
  // A pattern is shown as the text it looks for: ilike's escaped % and _ back to themselves, its outer % dropped.
  const shown = (op, value) => (/like$/.test(op) && typeof value === 'string' ? value.replace(/^%|%$/g, '').replace(/\\([\\%_])/g, '$1') : value);
  const filter = (Array.isArray(config.filter) ? config.filter : []).map(f => ({ label: labelOf(f.column), op: f.op, value: shown(f.op, f.value) }));
  return { sort, filter };
}
