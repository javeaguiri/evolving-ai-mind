// Copyright (c) 2026 Javea Guiri. All rights reserved.
// Licensed under the GNU Affero General Public License v3.0 (AGPL-3.0).
// See LICENSE file in the project root for full license terms.
// src/ui/web/app/records/widths.mjs
//
// A grid's column widths set by the viewer (docs/arch-web-app.md §6.2.2), pure: a heading's end
// edge dragged on desktop widens or narrows its column, at least MIN_COLUMN_WIDTH. The first drag
// holds every column at the width it was drawn, so only the dragged one moves. The widths last
// while the panel is on screen, across its grid and edit grid; nothing is stored.

/** The narrowest a column is dragged to, in pixels (4rem). */
export const MIN_COLUMN_WIDTH = 64;

/** The width a column given none is drawn at in a sized table, in pixels — the edit grid's remove column. */
export const UNSIZED_COLUMN_WIDTH = 48;

/** The step the arrow keys move a column's edge by, in pixels. */
export const KEY_STEP = 16;

/**
 * A column's width after its edge moved: the width it was drawn at, moved by the pointer — toward
 * the line's end in either writing direction — and never under MIN_COLUMN_WIDTH. Pure.
 *
 * @param {number} from    The column's width when the drag began
 * @param {number} moved   The pointer's horizontal travel since then (clientX)
 * @param {boolean} [rtl]  A right-to-left grid: travel to the left widens
 * @returns {number}
 */
export function dragWidth(from, moved, rtl = false) {
  return Math.max(MIN_COLUMN_WIDTH, Math.round(from + (rtl ? -moved : moved)));
}

/**
 * The widths after one column was set: on the first drag every column held at its drawn width,
 * after that the widths already set kept. Pure.
 *
 * @param {Record<string, number>} widths  The widths set so far; {} before any drag
 * @param {Record<string, number>} drawn   Every column's drawn width when the drag began, by name
 * @param {string} column
 * @param {number} width
 * @returns {Record<string, number>}
 */
export function resized(widths, drawn, column, width) {
  const held = Object.keys(widths).length ? widths : Object.fromEntries(Object.entries(drawn).map(([name, w]) => [name, Math.round(w)]));
  return { ...held, [column]: width };
}

/** Whether the viewer has sized the grid's columns. Pure. */
export const isSized = widths => Object.keys(widths ?? {}).length > 0;

/**
 * How wide a sized table is drawn: the sum of its columns' widths, a column given none at
 * UNSIZED_COLUMN_WIDTH. A fixed table needs its own width; without it the browser lays it out
 * by its content again. Pure.
 *
 * @param {Record<string, number>} widths
 * @param {string[]} names  The table's columns, in order
 * @returns {number}
 */
export function tableWidth(widths, names) {
  return names.reduce((sum, name) => sum + columnWidth(widths, name), 0);
}

/** A column's width in a sized table: the one set, else UNSIZED_COLUMN_WIDTH. Pure. */
export const columnWidth = (widths, name) => widths[name] ?? UNSIZED_COLUMN_WIDTH;
