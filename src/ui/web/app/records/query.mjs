// Copyright (c) 2026 Javea Guiri. All rights reserved.
// Licensed under the GNU Affero General Public License v3.0 (AGPL-3.0).
// See LICENSE file in the project root for full license terms.
// src/ui/web/app/records/query.mjs
//
// A records panel's decisions (docs/arch-web-app.md §4.2), pure: what to ask GET /sources for,
// which columns the grid shows and how they are labelled, and which view the panel opens on.
// One config serves every view, and no view needs an option: each falls back to the registry —
// the columns read, the table's label column (pickLabelColumn, the rule PROC uses).

import { pickLabelColumn }    from '../../../../shared/schema-utils.mjs';
import { resolveLanguageMap }                 from '../../../../shared/language-map.mjs';

/** The view every records panel offers. */
export const RECORD_VIEWS = ['grid'];

/** An entity's records also open as a document: its root and child tables together (§6.2). */
export const DOCUMENT_VIEW = 'document';

/** A panel's `columns`, each as { name, label?, format?, … }, or null when it names none. */
function columnSpecs(config) {
  return Array.isArray(config.columns) ? config.columns.map(c => (typeof c === 'string' ? { name: c } : c)) : null;
}

/**
 * The query for GET /sources/{source}/rows. With `columns` named, only those are read — and any a
 * currency or a record's title needs besides, the currency column from the panel's own format or
 * the column's description (§6.3.1), hidden or not: the view formats with it, so the view asks for
 * it. With none, the read's own default (every readable column). An entity's row carries its `id`:
 * it opens as its document by it, and is marked by it on coming back (§6.2.3). Read for editing,
 * each row also carries its `id` and version: an edit addresses a row by both.
 *
 * @param {object} config  A records panel's config
 * @param {number} [offset] Rows already read — the next page starts after them
 * @param {boolean} [withVersion] Each row with its version — the grid is being edited
 * @param {object[]} [described] The source's columns as its schema describes them
 * @param {{ order_by?: string, filter?: object[] }|null} [viewer]  The viewer's sort and filters
 *   over the panel's own (sort-filter.mjs viewerQuery) — in place of the panel's order and filter
 * @returns {{ source: string, query: Record<string, string|number|undefined> }}
 */
export function rowsRequest(config, offset = 0, withVersion = false, described = [], viewer = null) {
  const order  = viewer ? viewer.order_by : config.order_by;
  const filter = viewer ? viewer.filter : config.filter;
  const specs  = columnSpecs(config);
  const byName = new Map(described.map(c => [c.name, c]));
  const names  = specs && [...new Set([
    ...(withVersion || config.entity ? ['id'] : []),
    ...specs.map(s => s.name),
    ...specs.map(s => s.currency_column ?? (s.currency === undefined ? byName.get(s.name)?.currency_column : undefined)).filter(Boolean),
    ...[config.title_column].filter(Boolean),
  ])];
  return {
    source: config.source ?? config.entity,
    query:  {
      columns:  names ? names.join(',') : undefined,
      filter:   filter?.length ? JSON.stringify(filter) : undefined,
      order_by: order,
      limit:    config.limit,
      offset:   offset || undefined,
      ...(withVersion ? { with_version: 'true' } : {}),
    },
  };
}

/**
 * A read with its next page added: the rows run on, `more` is the new page's, and the total is
 * the first page's (a short last page is not counted).
 *
 * @param {{ rows: object[], more: boolean, totalMatching?: number }} body
 * @param {{ rows: object[], more: boolean, totalMatching?: number }} page
 */
export function appendPage(body, page) {
  const totalMatching = body.totalMatching ?? page.totalMatching;
  return { ...body, rows: [...body.rows, ...page.rows], more: page.more, ...(totalMatching !== undefined ? { totalMatching } : {}) };
}

/** Columns the system keeps, never shown unless a panel names them (§6.1). */
const SYSTEM_COLUMNS = new Set(['id', 'created_at', 'updated_at']);

/**
 * A panel's read with a page added — only to the read the page continues. A page asked for
 * while the rows were current can arrive after a new read has started (Edit reads the rows
 * again, with their versions): it belongs to rows that are gone, and is dropped.
 *
 * @param {{ status: string, read?: number, body?: object }} state  The panel's read as it stands
 * @param {object} page   The page that arrived
 * @param {number} read   The read it continues — the one whose rows asked for it
 */
export function addPageTo(state, page, read) {
  if (state.status !== 'ready' || state.read !== read) return state;
  return { ...state, body: appendPage(state.body, page) };
}

/**
 * Every column read, as its description gives it (§6.3.1) with the panel's own keys over it, in
 * the panel's order, then the rest. `shown`: the grid draws it — those the panel names, a hidden
 * one too, or, when it names none, every one but the system's (§6.1: a key and timestamps are not
 * shown) and those hidden.
 *
 * @param {object} config
 * @param {{ name: string, type: string, label: string }[]} read  The read's `columns`
 * @param {string} language
 */
export function mergeColumns(config, read, language) {
  const specs  = columnSpecs(config);
  const byName = new Map(read.map(c => [c.name, c]));
  const named  = (specs ?? []).filter(s => byName.has(s.name)).map(s => ({
    ...byName.get(s.name),
    hidden: false,
    ...s,
    label: s.label !== undefined ? resolveLanguageMap(s.label, language) : byName.get(s.name).label,
    shown: true,
  }));
  const rest = read.filter(c => !named.some(n => n.name === c.name)).map(c => ({ ...c, shown: !specs && !SYSTEM_COLUMNS.has(c.name) && !c.hidden }));
  return [...named, ...rest];
}

/**
 * The column that titles a record shown alone — the record drawer's heading: the panel's
 * `title_column`, else the table's label column.
 *
 * @param {object} config
 * @param {object[]} columns  mergeColumns' result
 * @returns {string|null}
 */
export function titleColumn(config, columns) {
  return config.title_column ?? pickLabelColumn(columns);
}

/**
 * The view a panel opens on: the viewer's last choice, else the panel's `view`, else `grid` —
 * whichever of them is a view. `document` draws only for an entity, which the panel learns from
 * its schema; a table falls back to the grid.
 *
 * @param {object} config
 * @param {string|null} remembered
 */
export function initialView(config, remembered) {
  return [remembered, config.view, 'grid'].find(v => [...RECORD_VIEWS, DOCUMENT_VIEW].includes(v));
}

/**
 * A domain page's records panels (§4.4), one per source GET /domains/{domain} lists, in its order,
 * each full width, titled by its label, naming its source and nothing else — every view falls
 * back to the registry.
 *
 * @param {{ source: string, label: string }[]} sources
 */
export function domainPanels(sources) {
  return sources.map(s => ({ id: s.source, kind: 'records', width: 'full', title: s.label, config: { source: s.source } }));
}

/**
 * Where a scrolled list stands so that a row in it is in view (§6.2.3): unchanged when the row is
 * already in view below the list's sticky heading, else the row centred. Pure: every measure is in
 * pixels, `rowTop` from the list's own top edge as drawn now.
 *
 * @param {{ scrollTop: number, height: number, head: number, rowTop: number, rowHeight: number }} at
 * @returns {number} The list's scrollTop
 */
export function scrollToShow({ scrollTop, height, head, rowTop, rowHeight }) {
  if (rowTop >= head && rowTop + rowHeight <= height) return scrollTop;
  return Math.max(0, scrollTop + rowTop - head - (height - head - rowHeight) / 2);
}

/** Where the viewer's choice is kept, per panel, in this browser (§4.2). */
export const viewKey = (pageKey, panelId) => `evomind.view.${pageKey}.${panelId}`;

/**
 * The foreign keys a panel shows — the columns whose choices its grid offers, each naming the
 * table its rows come from.
 *
 * @param {object}   config   The records panel's config
 * @param {object[]} columns  The source schema's table columns
 * @returns {object[]}
 */
export function shownReferences(config, columns, locale) {
  const shown = new Set(mergeColumns(config, columns, locale).filter(c => c.shown).map(c => c.name));
  return columns.filter(c => c.references && shown.has(c.name));
}
