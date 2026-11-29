// Copyright (c) 2026 Javea Guiri. All rights reserved.
// Licensed under the GNU Affero General Public License v3.0 (AGPL-3.0).
// See LICENSE file in the project root for full license terms.
// src/ui/web/app/records/SortFilter.jsx
//
// A grid's column menu and filter chips (docs/arch-web-app.md §6.2.1). A shown column's heading
// opens its menu — beside the heading, or a sheet from the bottom on a phone (styles.css): the
// sorts its type offers, then its filter, then Apply and Clear. Every filter in force is a chip
// above the grid; a chip's × removes it, Clear filters removes them all. What is chosen goes to
// the panel, which reads its rows again; nothing here sorts or filters a row.

import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { formatValue }    from './format.mjs';
import { sortsFor, filterDraft, readFilter, hasFilters } from './sort-filter.mjs';

/** The catalog's sort labels, by sortsFor's key. */
const SORT_LABEL = t => ({ oldest: t('records.sort.oldest'), newest: t('records.sort.newest'), smallest: t('records.sort.smallest'),
  largest: t('records.sort.largest'), az: t('records.sort.az'), za: t('records.sort.za') });

/** What is wrong with a filter as typed, by readFilter's problem. */
const PROBLEM = t => ({ date: t('records.menu.problem.date'), number: t('records.menu.problem.number'), order: t('records.menu.problem.order') });

/** A filter's value as a person reads it, on its chip. */
export function filterText(t, column, kind, value, where, options = []) {
  const day   = d => (d ? formatValue(d, { type: 'date' }, {}, where) : '…');
  const num   = n => (n === null ? '…' : formatValue(String(n), column.format === 'currency' && column.currency ? column : { type: column.type }, {}, where));
  const label = v => options.find(o => o.value === String(v))?.label ?? String(v);
  switch (kind) {
    case 'date': case 'timestamp': return t('records.chip.range', { column: column.label, from: day(value.from), to: day(value.to) });
    case 'number':  return t('records.chip.range', { column: column.label, from: num(value.min), to: num(value.max) });
    case 'text':    return t('records.chip.contains', { column: column.label, text: value.text });
    case 'values': case 'fk': return t('records.chip.any', { column: column.label, values: value.any.map(label).join(', ') });
    case 'boolean': return t('records.chip.is', { column: column.label, value: value.is ? t('records.yes') : t('records.no') });
    default:        return column.label;
  }
}

/**
 * The filters in force, each a chip.
 *
 * @param {object} props
 * @param {{ filters: Record<string, object> }} props.choice
 * @param {object[]} props.columns  The grid's columns, each with its `kind`
 * @param {Record<string, {value: string, label: string}[]>} props.options  A foreign key's rows, by column
 * @param {(column: string) => void} props.onRemove
 * @param {() => void} props.onClearAll
 * @param {boolean} [props.disabled]   While the grid is edited
 */
export function FilterChips({ choice, columns, options, where, onRemove, onClearAll, disabled = false }) {
  const { t } = useTranslation();
  if (!hasFilters(choice)) return null;
  const byName = new Map(columns.map(c => [c.name, c]));
  return (
    <div className="chips" aria-label={t('records.filters')}>
      {Object.entries(choice.filters).map(([name, value]) => {
        const column = byName.get(name) ?? { name, label: name, type: '' };
        const text   = filterText(t, column, column.kind, value, where, options[name]);
        return (
          <span key={name} className="chip">
            {text}
            <button type="button" disabled={disabled} onClick={() => onRemove(name)} aria-label={t('records.chip.remove', { filter: text })}>×</button>
          </span>
        );
      })}
      <button type="button" className="btn sm link" disabled={disabled} onClick={onClearAll}>{t('records.clearFilters')}</button>
    </div>
  );
}

/** A filter's inputs, by the column's kind. */
function FilterFields({ column, kind, draft, setDraft, options }) {
  const { t } = useTranslation();
  const set   = key => e => setDraft(d => ({ ...d, [key]: e.target.value }));
  const id    = part => `cm-${column.name}-${part}`;
  switch (kind) {
    case 'date': case 'timestamp':
      return (
        <div className="pair">
          <label htmlFor={id('from')}>{t('records.menu.from')}<input id={id('from')} type="date" value={draft.from} onChange={set('from')} /></label>
          <label htmlFor={id('to')}>{t('records.menu.to')}<input id={id('to')} type="date" value={draft.to} onChange={set('to')} /></label>
        </div>
      );
    case 'number':
      return (
        <div className="pair">
          <label htmlFor={id('min')}>{t('records.menu.atLeast')}<input id={id('min')} type="text" inputMode="decimal" value={draft.min} onChange={set('min')} /></label>
          <label htmlFor={id('max')}>{t('records.menu.atMost')}<input id={id('max')} type="text" inputMode="decimal" value={draft.max} onChange={set('max')} /></label>
        </div>
      );
    case 'text':
      return <label htmlFor={id('text')}>{t('records.menu.contains')}<input id={id('text')} type="text" value={draft.text} onChange={set('text')} /></label>;
    case 'values': case 'fk': {
      const choices = kind === 'fk' ? options : column.values.map(v => ({ value: v, label: v }));
      const toggle  = v => setDraft(d => ({ any: d.any.includes(v) ? d.any.filter(x => x !== v) : [...d.any, v] }));
      return (
        <div className="ticks" role="group" aria-label={column.label}>
          {choices.map(o => (
            <label key={o.value}><input type="checkbox" checked={draft.any.includes(o.value)} onChange={() => toggle(o.value)} /> {o.label}</label>
          ))}
        </div>
      );
    }
    case 'boolean':
      return (
        <div className="ticks" role="radiogroup" aria-label={column.label}>
          {[['', t('records.menu.any')], ['true', t('records.yes')], ['false', t('records.no')]].map(([v, label]) => (
            <label key={v}><input type="radio" name={id('is')} checked={draft.is === v} onChange={() => setDraft({ is: v })} /> {label}</label>
          ))}
        </div>
      );
    default:
      return null;
  }
}

/**
 * One column's menu.
 *
 * @param {object} props
 * @param {object} props.column      The column, with its `kind`
 * @param {{ sort: object|null, filters: object }} props.choice
 * @param {{ top: number, left: number }} props.at  Below its heading, in the viewport
 * @param {{value: string, label: string}[]} [props.options]  A foreign key's rows
 * @param {(dir: 'asc'|'desc') => void} props.onSort
 * @param {(value: object|null) => void} props.onApply
 * @param {() => void} props.onClear
 * @param {() => void} props.onClose
 */
export function ColumnMenu({ column, choice, at, options = [], onSort, onApply, onClear, onClose }) {
  const { t } = useTranslation();
  const kind  = column.kind;
  const sorts = sortsFor(kind);
  const [draft, setDraft]     = useState(() => filterDraft(kind, choice.filters[column.name]));
  const [problem, setProblem] = useState(null);
  const box = useRef(null);

  useEffect(() => { (box.current?.querySelector('input, button'))?.focus(); }, []);

  const apply = () => {
    const read = readFilter(kind, draft);
    if (read.problem) { setProblem(read.problem); return; }
    onApply(read.value);
  };
  const onKeyDown = e => {
    if (e.key === 'Escape') { e.stopPropagation(); onClose(); }
    if (e.key === 'Enter' && e.target.tagName === 'INPUT' && e.target.type === 'text') { e.preventDefault(); apply(); }
  };

  return (
    <>
      <div className="colscrim" onClick={onClose} />
      <div ref={box} className="colmenu" role="dialog" aria-label={t('records.menu.label', { column: column.label })}
        style={{ insetBlockStart: `${at.top}px`, insetInlineStart: `${at.left}px` }} onKeyDown={onKeyDown}>
        <h3>{t('records.menu.sort')}</h3>
        {sorts
          ? (
            <div className="sorts">
              {sorts.map((key, i) => {
                const dir = i ? 'desc' : 'asc';
                const on  = choice.sort?.column === column.name && choice.sort.dir === dir;
                return (
                  <button key={key} type="button" aria-pressed={on} onClick={() => onSort(dir)}>
                    {SORT_LABEL(t)[key]}<span aria-hidden="true">{i ? '▼' : '▲'}</span>
                  </button>
                );
              })}
            </div>
          )
          : <p className="muted">{kind === 'fk' ? t('records.menu.noSortKey', { column: column.label }) : t('records.menu.noSort', { column: column.label })}</p>}
        <h3>{t('records.menu.filter')}</h3>
        <div className="mfields">
          <FilterFields column={column} kind={kind} draft={draft} setDraft={d => { setProblem(null); setDraft(d); }} options={options} />
          {problem && <p className="problem" role="alert">{PROBLEM(t)[problem]}</p>}
        </div>
        <div className="mfoot">
          <button type="button" className="btn sm" onClick={onClear}>{t('records.menu.clear')}</button>
          <button type="button" className="btn sm primary" onClick={apply}>{t('records.menu.apply')}</button>
        </div>
      </div>
    </>
  );
}
