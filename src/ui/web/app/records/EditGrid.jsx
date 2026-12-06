// Copyright (c) 2026 Javea Guiri. All rights reserved.
// Licensed under the GNU Affero General Public License v3.0 (AGPL-3.0).
// See LICENSE file in the project root for full license terms.
// src/ui/web/app/records/EditGrid.jsx
//
// A records panel's grid in edit mode (docs/arch-web-app.md §6.1): the panel's columns, each
// cell the policy opens an input (gates/Input.jsx) — a foreign key a select of the rows it may
// name — the rest shown as read. A changed cell is marked; new rows come first; a removed row is
// struck through and can be put back. Enter and the up and down arrows move between rows, left
// and right between cells at the text's edge, as in a gate's grid (moveCell). A free text is one
// line that opens larger when it needs the room (LongText.jsx); reached by the keys, its text is not
// selected, so a key pressed cannot replace it whole. A long text shown and not edited is two
// lines at most, and on desktop a heading's edge widens or narrows its column (§6.2.2). Nothing is
// saved here: the panel saves every edit at once.

import { useRef }         from 'react';
import { useTranslation } from 'react-i18next';
import { Input }          from '../gates/Input.jsx';
import { moveCell }       from '../gates/gate.mjs';
import { formatValue, isNumericColumn } from './format.mjs';
import { editorFor, editsInGrid, cellText, isLongText, longTextFit } from './edits.mjs';
import { LongText, ShownLongText } from './LongText.jsx';
import { ColumnGrip }     from './ColumnGrip.jsx';
import { isSized, tableWidth, columnWidth } from './widths.mjs';

const REMOVE_COLUMN = ':remove';   // the remove buttons' column, sized with the rest

/**
 * @param {object} props
 * @param {object[]} props.columns     The panel's shown columns, withSchema's
 * @param {object[]} props.rows        The rows read, each with `_version`
 * @param {object}   props.edits       { changes, added, removed }
 * @param {Record<string, string>} props.problems  By `<row id or new key>:<column>`
 * @param {Record<string, {value: string, label: string}[]>} props.options  A foreign key's choices, by column
 * @param {{ addRows: boolean, deleteRows: boolean }} props.allow
 * @param {{ locale: string, timeZone: string }} props.where
 * @param {(row: object, column: object, text: string) => void} props.onCell
 * @param {(key: string, column: object, text: string) => void} props.onAddedCell
 * @param {(id: number) => void} props.onRemove
 * @param {(key: string) => void} props.onDropAdded
 * @param {boolean} [props.disabled]
 * @param {Record<string, number>} [props.widths]  The columns' widths the viewer set (§6.2.2)
 * @param {(column: string, width: number, drawn: Record<string, number>) => void} [props.onResize]  A heading's edge dragged
 */
export function EditGrid({ columns, rows, edits, problems, options, allow, where, onCell, onAddedCell, onRemove, onDropAdded, disabled,
  widths = {}, onResize = null }) {
  const { t } = useTranslation();
  const holder = useRef(null);
  const lines  = [
    ...edits.added.map(a => ({ key: a.key, added: a })),
    ...rows.map(row => ({ key: String(row.id), row })),
  ];
  const editable = columns.filter(editsInGrid);
  const size     = { rows: lines.length, columns: editable.length };
  const textOf   = (line, column) => {
    const cells = line.added ? line.added.cells : edits.changes[line.row.id] ?? {};
    return column.name in cells ? cells[column.name] : line.row ? cellText(line.row[column.name], column) : '';
  };

  function onKeyDown(r, c) {
    return e => {
      const target  = e.currentTarget;
      const atStart = target.selectionStart === 0 && target.selectionEnd === 0;
      const atEnd   = target.value === undefined || target.selectionStart === target.value.length;
      if ((e.key === 'ArrowLeft' && !atStart) || (e.key === 'ArrowRight' && !atEnd)) return;
      if (!['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Enter'].includes(e.key)) return;
      if (target.tagName === 'SELECT' && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) return;
      const to   = moveCell({ r, c }, e.key, size);
      const next = holder.current?.querySelector(`[data-cell="${to.r}:${to.c}"]`);
      if (next) { e.preventDefault(); next.focus(); if (next.tagName !== 'TEXTAREA') next.select?.(); }
    };
  }

  const fieldOf = (column, key, label) => ({
    name: `${key}-${column.name}`, label, optional: column.nullable !== false,
    ...editorFor(column),
    ...(column.references ? { options: options[column.name] ?? [] } : {}),
    ...(column.values ? { options: column.values.map(v => ({ value: v, label: v })) } : {}),
    ...(String(column.type).toLowerCase() === 'boolean' ? { options: [{ value: 'true', label: t('records.yes') }, { value: 'false', label: t('records.no') }] } : {}),
  });

  const lineLabel = line => (line.added ? t('records.newRow') : `#${line.row.id}`);
  // A foreign key is shown by the label of the row it names, and reads as text.
  const numeric    = column => isNumericColumn(column) && !column.references;
  const shownValue = (row, column) => {
    const value = row[column.name];
    const label = value !== null && value !== undefined && (options[column.name] ?? []).find(o => o.value === String(value))?.label;
    return label || formatValue(value, column, row, where);
  };
  // A long text's column drawn to fit its longest text, up to a limit, edited or shown (§6.2.2).
  const fits = Object.fromEntries(columns.filter(isLongText).map(column => [column.name,
    longTextFit(lines.map(line => (editable.includes(column) ? textOf(line, column) : line.row ? shownValue(line.row, column) : '')))]));
  const removes = allow.deleteRows || edits.added.length > 0;
  const sized   = isSized(widths);
  const names   = [...columns.map(c => c.name), ...(removes ? [REMOVE_COLUMN] : [])];

  return (
    <div className="tablewrap pbody" ref={holder}>
      <table className={sized ? 'grid edit records sized' : 'grid edit records'} style={sized ? { inlineSize: `${tableWidth(widths, names)}px` } : undefined}>
        {sized && <colgroup>{names.map(name => <col key={name} style={{ inlineSize: `${columnWidth(widths, name)}px` }} />)}</colgroup>}
        <thead>
          <tr>
            {columns.map(c => (
              <th key={c.name} scope="col" data-col={c.name} className={numeric(c) ? 'num' : undefined}>
                {c.label}
                {onResize && <ColumnGrip column={c.name} label={c.label} onResize={onResize} />}
              </th>
            ))}
            {removes && <th scope="col" data-col={REMOVE_COLUMN} aria-label={t('records.remove')} />}
          </tr>
        </thead>
        <tbody>
          {lines.map((line, r) => {
            const removed = line.row && edits.removed.includes(line.row.id);
            const cells   = line.added ? line.added.cells : edits.changes[line.row.id] ?? {};
            return (
              <tr key={line.key} className={[line.added && 'new', removed && 'removed'].filter(Boolean).join(' ') || undefined}>
                {columns.map(column => {
                  const c = editable.indexOf(column);
                  if (c === -1) {
                    const value = line.row ? shownValue(line.row, column) : '';
                    const shown = isLongText(column) ? <ShownLongText text={value} fit={fits[column.name]} />
                      : sized && !numeric(column) ? <div className="clip">{value}</div> : value;
                    return <td key={column.name} className={numeric(column) ? 'num' : undefined}>{shown}</td>;
                  }
                  const changed = column.name in cells;
                  const text    = textOf(line, column);
                  const problem = problems[`${line.key}:${column.name}`];
                  const field    = fieldOf(column, line.key, `${lineLabel(line)} — ${column.label}`);
                  const onChange = v => (line.added ? onAddedCell(line.key, column, v) : onCell(line.row, column, v));
                  const keys     = { 'data-cell': `${r}:${c}`, onKeyDown: onKeyDown(r, c) };
                  return (
                    <td key={column.name} className={[changed && line.row && 'changed', problem && 'bad'].filter(Boolean).join(' ') || undefined}>
                      {isLongText(column)
                        ? <LongText field={field} value={text} fit={fits[column.name]} problem={problem} disabled={disabled || removed} onChange={onChange} inputProps={keys} />
                        : <Input bare field={field} value={text} problem={problem} disabled={disabled || removed} onChange={onChange}
                            inputProps={{ ...keys, className: 'cell' }} />}
                    </td>
                  );
                })}
                {removes && (
                  <td className="act">
                    {line.added
                      ? <button type="button" className="btn sm" disabled={disabled} onClick={() => onDropAdded(line.key)}
                          aria-label={t('records.dropNew')}>×</button>
                      : allow.deleteRows && (
                        <button type="button" className="btn sm" disabled={disabled} onClick={() => onRemove(line.row.id)} aria-pressed={removed}
                          aria-label={removed ? t('records.keep', { row: lineLabel(line) }) : t('records.removeRow', { row: lineLabel(line) })}>
                          {removed ? '↺' : '×'}
                        </button>
                      )}
                  </td>
                )}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
