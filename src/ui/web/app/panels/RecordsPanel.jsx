// Copyright (c) 2026 Javea Guiri. All rights reserved.
// Licensed under the GNU Affero General Public License v3.0 (AGPL-3.0).
// See LICENSE file in the project root for full license terms.
// src/ui/web/app/panels/RecordsPanel.jsx
//
// A records panel (docs/arch-web-app.md §4.2, §9): a table, view or entity read through
// GET /sources/{source}/rows and shown as a grid. A long read scrolls inside the panel, its header
// in place, and reads on as its end comes into view, a page at a time, until there is no more
// (*Show more* does the same). A table's row opens a read-only record drawer beside the page,
// which follows the next row clicked. A bounded read says so; a source that is gone draws a frame
// naming it, and the rest of the page draws normally.
//
// Edit (§6.1, §6.4): a table whose edit policy opens a column the panel shows, or lets rows be
// added or removed, offers Edit — the source's schema says so (GET /sources/{source}/schema); an
// entity's grid edits its root table the same way. In edit mode the grid re-reads its rows with
// their versions and edits them in place (records/EditGrid.jsx); Save sends every edit at once
// (POST /sources/{table}/rows — an entity's root table, saved as that table's rows). A refusal
// names what was refused; a row that moved since it was read is named, its edits dropped, and
// the rows read again. A foreign key shows the row it names, by its label column, in either mode.
// An entity's panel also offers Document — one record and its child tables, edited and saved
// together (records/DocumentView.jsx) — and its row opens there; Grid and Document are its view
// switch, the viewer's choice remembered per panel in this browser, never changing the page.
//
// Sort and filter (§6.2.1): a heading opens its column's menu (records/SortFilter.jsx); the choice
// is the viewer's, remembered per panel in this browser and checked against the source's columns
// before it is asked. The server sorts and filters: a changed choice reads the rows again from
// the first page, the panel's own filter always beneath it. While the grid is edited its menus
// and chips are closed, and the edit grid edits the rows as sorted and filtered.
//
// A long text and a column's width (§6.2.2): a long text shows two lines at most, its column
// fitted to its text; on desktop a heading's edge widens or narrows its column, in the grid and
// the edit grid alike, for as long as the panel is on screen.

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useTranslation }      from 'react-i18next';
import { SignInRequired }      from '../auth/session.mjs';
import { Drawer }              from '../shell/Drawer.jsx';
import { formatValue, isNumericColumn } from '../records/format.mjs';
import { rowsRequest, addPageTo, mergeColumns, shownReferences, titleColumn, initialView, viewKey, scrollToShow, RECORD_VIEWS, DOCUMENT_VIEW } from '../records/query.mjs';
import { withSchema, canEdit, gridTable, noEdits, hasEdits, setCell, addRow, setAddedCell, dropAdded, toggleRemoved, editProblems,
         writesOf, applySaved, afterConflict, movedRows, cycleNames, readReferences, isLongText, longTextFit } from '../records/edits.mjs';
import { EditGrid }            from '../records/EditGrid.jsx';
import { ShownLongText }       from '../records/LongText.jsx';
import { ColumnGrip }          from '../records/ColumnGrip.jsx';
import { resized, isSized, tableWidth, columnWidth } from '../records/widths.mjs';
import { DocumentView }        from '../records/DocumentView.jsx';
import { ColumnMenu, FilterChips } from '../records/SortFilter.jsx';
import { NO_CHOICE, hasFilters, columnKind, viewerQuery, choiceFor, rowsReady, choiceKey, readChoice, writeChoice,
         withSort, withFilter, clearColumn } from '../records/sort-filter.mjs';
import { PanelFrame }          from './PanelFrame.jsx';
import { MoreRows }            from './MoreRows.jsx';

const NONE = [];

function remembered(key) {
  try { return window.localStorage.getItem(key); } catch { return null; }
}
function remember(key, view) {
  try { window.localStorage.setItem(key, view); } catch { /* the choice lasts this visit only */ }
}
function deviceStore() {
  try { return window.localStorage; } catch { return null; }
}

/**
 * The read, as it stands: loading, ready, missing (404) or failed; and `more`, which reads the
 * next page onto a ready one — `paging` while it is under way, `pageFailed` when it was refused.
 */
function useRows(api, config, onSignInRequired, withVersion, described, ready, viewer) {
  const [state, setState] = useState({ status: 'loading' });
  const [paging, setPaging] = useState({ busy: false, failed: false });
  const [reads, setReads] = useState(0);   // a reload asked for: the rows read again
  const read = useRef(0);   // which read the page belongs to: a new config starts a new one
  useEffect(() => {
    if (!ready) return undefined;
    const id = ++read.current;
    const { source, query } = rowsRequest(config, 0, withVersion, described, viewer);
    setState({ status: 'loading' });
    setPaging({ busy: false, failed: false });
    api.get(`sources/${encodeURIComponent(source)}/rows`, query).then(
      body => { if (read.current === id) setState({ status: 'ready', body, read: id }); },
      e => {
        if (read.current !== id) return;
        if (e instanceof SignInRequired) onSignInRequired();
        else setState({ status: e.code === 'source_not_found' ? 'missing' : 'failed', source });
      },
    );
    return () => { read.current += 1; };
  }, [api, config, onSignInRequired, withVersion, described, ready, viewer, reads]);

  const busy = useRef(false);
  const more = useCallback(() => {
    if (busy.current || state.status !== 'ready' || !state.body.more) return;
    busy.current = true;
    const id = state.read;   // the read whose rows the page continues — never a newer one
    const { source, query } = rowsRequest(config, state.body.rows.length, withVersion, described, viewer);
    setPaging({ busy: true, failed: false });
    api.get(`sources/${encodeURIComponent(source)}/rows`, query).then(
      page => {
        busy.current = false;
        if (read.current !== id) return;
        setState(s => addPageTo(s, page, id));
        setPaging({ busy: false, failed: false });
      },
      e => {
        busy.current = false;
        if (read.current !== id) return;
        if (e instanceof SignInRequired) onSignInRequired();
        setPaging({ busy: false, failed: true });
      },
    );
  }, [api, config, onSignInRequired, state, withVersion, described, viewer]);

  const replaceRows = useCallback(change => setState(s => (s.status === 'ready' ? { ...s, body: { ...s.body, rows: change(s.body.rows) } } : s)), []);
  const reload      = useCallback(() => setReads(n => n + 1), []);
  return { ...state, more, paging, replaceRows, reload };
}

/**
 * What the source's schema says — the columns' descriptions, edit policy and foreign keys — read
 * once; and, for each foreign key the panel shows, the rows it may name as options and as labels,
 * read with the schema and again at each new `round` — each Edit — so a row added since, here or
 * anywhere, is offered. The options shown stay while they are read again. A schema that cannot be
 * read leaves the panel read-only, its keys shown as read.
 */
function useSchema(api, config, locale, onSignInRequired, round) {
  const [schema, setSchema]   = useState(null);
  const [status, setStatus]   = useState('loading');
  const [byTable, setByTable] = useState({});
  useEffect(() => {
    let live = true;
    const { source } = rowsRequest(config);
    api.get(`sources/${encodeURIComponent(source)}/schema`).then(
      found => { if (live) { setSchema(found); setStatus('ready'); } },
      e => { if (e instanceof SignInRequired) onSignInRequired(); else if (live) setStatus('failed'); },
    );
    return () => { live = false; };
  }, [api, config, onSignInRequired]);

  const keys = useMemo(() => (schema ? shownReferences(config, schema.table.columns, locale) : NONE), [schema, config, locale]);
  useEffect(() => {
    let live = true;
    readReferences(api, keys.map(c => c.references.table), locale,
      (table, found) => { if (live) setByTable(o => ({ ...o, [table]: found })); },
      e => { if (e instanceof SignInRequired) onSignInRequired(); });
    return () => { live = false; };
  }, [api, keys, locale, onSignInRequired, round]);

  const options = useMemo(() => Object.fromEntries(keys.filter(c => byTable[c.references.table])
    .map(c => [c.name, byTable[c.references.table]])), [keys, byTable]);
  return { schema, status, options };
}

/**
 * The panel's body, drawn from a read — what the panel holds once its rows are in, and what the
 * tests draw.
 *
 * @param {object} props
 * @param {object} props.config
 * @param {{ columns: object[], rows: object[], more: boolean, totalMatching?: number }} props.body
 * @param {{ locale: string, timeZone: string }} props.where
 * @param {(row: object) => void} props.onOpen
 * @param {object|null} [props.selected]  The row the record drawer shows
 * @param {number|string|null} [props.marked]  The id of the row whose document was last open here (§6.2.3)
 * @param {object} [props.scrollRef]  Set to the grid's scrolling element
 * @param {() => void} [props.onMore]       Reads the next page, when the read has more
 * @param {{ busy: boolean, failed: boolean }} [props.paging]
 * @param {Record<string, {value: string, label: string}[]>} [props.options]  A foreign key's rows, by column: shown by label
 * @param {{ choice: object, kinds: Record<string, string|null>, menuFor: string|null, onMenu: (column: string, at: object) => void }} [props.headings]
 *   The column menus (§6.2.1): each heading a column sorts or filters by opens its menu
 * @param {object} [props.table]  The source's schema table (GET /sources/{source}/schema): which columns are long texts
 * @param {Record<string, number>} [props.widths]  The columns' widths the viewer set (§6.2.2)
 * @param {(column: string, width: number, drawn: Record<string, number>) => void} [props.onResize]  A heading's edge dragged
 */
export function RecordsBody({ config, body, where, onOpen, selected = null, marked = null, scrollRef = null, onMore = null, paging = { busy: false, failed: false }, options = {}, headings = null,
  table = null, widths = {}, onResize = null }) {
  const { t, i18n } = useTranslation();
  const columns = withSchema(mergeColumns(config, body.columns, i18n.language), table);
  const shown   = columns.filter(c => c.shown);
  const cell    = (row, column) => labelOf(options[column.name], row[column.name]) ?? formatValue(row[column.name], column, row, where);
  const numeric = column => isNumericColumn(column) && !options[column.name];   // a key shown by its row's label is text
  // A long text: two lines, its column drawn to fit its longest text, up to a limit (§6.2.2).
  const long    = column => table !== null && isLongText(column) && !options[column.name];
  const fits    = Object.fromEntries(shown.filter(long).map(c => [c.name, longTextFit(body.rows.map(row => cell(row, c)))]));
  const sized   = isSized(widths);
  const shownCell = (row, column) => {
    const text = cell(row, column);
    if (long(column)) return <ShownLongText text={text} fit={fits[column.name]} />;
    return sized && !numeric(column) ? <div className="clip">{text}</div> : text;
  };

  if (body.rows.length === 0) return <p className="muted">{hasFilters(headings?.choice) ? t('records.noMatch') : t('records.empty')}</p>;

  const footer = body.more && (
    <p className="pfoot">{t('records.showing', { shown: body.rows.length, total: body.totalMatching ?? body.rows.length })}</p>
  );

  const onKey = row => e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onOpen(row); } };

  return (
    <>
      <div className="tablewrap pbody" ref={scrollRef}>
        <table className={sized ? 'grid sized' : 'grid'} style={sized ? { inlineSize: `${tableWidth(widths, shown.map(c => c.name))}px` } : undefined}>
          {sized && <colgroup>{shown.map(c => <col key={c.name} style={{ inlineSize: `${columnWidth(widths, c.name)}px` }} />)}</colgroup>}
          <thead>
            <tr>{shown.map(c => (
              <th key={c.name} scope="col" data-col={c.name} className={numeric(c) ? 'num' : undefined}>
                <Heading column={c} headings={headings} />
                {onResize && <ColumnGrip column={c.name} label={c.label} onResize={onResize} />}
              </th>
            ))}</tr>
          </thead>
          <tbody>
            {body.rows.map((row, i) => (
              <tr key={row.id ?? i} tabIndex={0} onClick={() => onOpen(row)} onKeyDown={onKey(row)} aria-selected={row === selected || (marked !== null && row.id === marked) ? 'true' : undefined}>
                {shown.map(c => <td key={c.name} className={numeric(c) ? 'num' : undefined}>{shownCell(row, c)}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
        {body.more && onMore && <MoreRows onMore={onMore} paging={paging} />}
      </div>
      {footer}
    </>
  );
}

/**
 * A column's heading: its label, or — where the grid offers its menus and the column sorts or
 * filters — a button opening its menu, marked ▲ or ▼ when sorted and ● when filtered.
 */
function Heading({ column, headings }) {
  const { t } = useTranslation();
  const kind  = headings?.kinds[column.name];
  if (!kind) return column.label;
  const sort  = headings.choice.sort?.column === column.name ? headings.choice.sort.dir : null;
  const filtered = Boolean(headings.choice.filters[column.name]);
  const open = e => {
    const r = e.currentTarget.getBoundingClientRect();
    headings.onMenu(column.name, { top: r.bottom + 4, left: Math.max(8, Math.min(r.left, window.innerWidth - 296)) });
  };
  return (
    <button type="button" className={sort || filtered ? 'th active' : 'th'} aria-haspopup="dialog" aria-expanded={headings.menuFor === column.name}
      onClick={open}>
      {column.label}
      {sort && <span className="mark" aria-label={sort === 'asc' ? t('records.sorted.asc') : t('records.sorted.desc')}>{sort === 'asc' ? '▲' : '▼'}</span>}
      {filtered && <span className="mark" aria-label={t('records.filtered')}>●</span>}
      <span className="caret" aria-hidden="true">▾</span>
    </button>
  );
}

/** The label of the row a foreign key names, or undefined when it is not among the options read. */
function labelOf(choices, value) {
  if (!choices || value === null || value === undefined) return undefined;
  return choices.find(o => o.value === String(value))?.label;
}

/** One row, every column read but those hidden (§6.3.1), as label and value. */
export function RecordDetail({ columns, row, where }) {
  return (
    <dl className="fields">
      {columns.filter(c => !c.hidden).map(c => (
        <div key={c.name} className="field">
          <dt>{c.label}</dt>
          <dd>{formatValue(row[c.name], c, row, where)}</dd>
        </div>
      ))}
    </dl>
  );
}

/**
 * @param {object} props
 * @param {string} props.pageKey
 * @param {{ id: string, width: string, config: object }} props.panel
 * @param {string} props.title
 * @param {{ api: object, locale: string, timeZone: string, onSignInRequired: () => void }} props.context
 */
export function RecordsPanel({ pageKey, panel, title, context }) {
  const { t, i18n }       = useTranslation();
  const { api, locale, timeZone, onSignInRequired } = context;
  const key               = viewKey(pageKey, panel.id);
  const [view, setView]   = useState(() => initialView(panel.config, remembered(key)));
  const [open, setOpen]   = useState(null);
  const [editing, setEditing] = useState(false);
  const [edits, setEdits]     = useState(noEdits);
  const [tried, setTried]     = useState(false);   // Save was pressed: every problem is shown
  const [saving, setSaving]   = useState(false);
  const [notice, setNotice]   = useState(null);
  const [opened, setOpened]   = useState(null);   // the record a row click opened as a document
  const [marked, setMarked]   = useState(null);   // the row whose document was open: marked on coming back (§6.2.3)
  const gridScroll        = useRef(null);         // the grid's scrolling element
  const returnTo          = useRef(null);         // where the grid stood when a row opened: { scrollTop }
  const added             = useRef(0);
  const gridKey           = choiceKey(pageKey, panel.id);
  const [stored, setStored] = useState(() => readChoice(deviceStore(), gridKey));   // the viewer's sort and filters
  const [menu, setMenu]     = useState(null);   // the column menu open: { column, at }
  const [round, setRound]   = useState(0);      // each Edit: the foreign keys' choices read again
  const [widths, setWidths] = useState({});     // the columns' widths the viewer set, while on screen (§6.2.2)
  const onResize = useCallback((column, width, drawn) => setWidths(w => resized(w, drawn, column, width)), []);
  const { schema, status, options } = useSchema(api, panel.config, i18n.language, onSignInRequired, round);
  const described         = schema?.table?.columns ?? NONE;
  // A remembered choice is checked against the columns before it is asked; without a schema, dropped.
  const choice            = useMemo(() => (status === 'ready' ? choiceFor(stored, described) : status === 'failed' ? NO_CHOICE : stored),
    [stored, status, described]);
  const viewer            = useMemo(() => (status === 'ready' && choice !== NO_CHOICE ? viewerQuery(panel.config, choice, described, timeZone) : null),
    [status, choice, panel.config, described, timeZone]);
  const state             = useRows(api, panel.config, onSignInRequired, editing, described, rowsReady(panel.config, status, stored), viewer);
  const where             = { locale, timeZone };
  const menuColumns       = withSchema(mergeColumns(panel.config, described, i18n.language), schema?.table)
    .filter(c => c.shown).map(c => ({ ...c, kind: columnKind(c) }));
  const setChoice = next => { setStored(next); writeChoice(deviceStore(), gridKey, next); setMenu(null); setMarked(null); };
  const menuColumn = menu && menuColumns.find(c => c.name === menu.column);

  const columns = state.status === 'ready' ? withSchema(mergeColumns(panel.config, state.body.columns, i18n.language), schema?.table) : [];
  const shown   = columns.filter(c => c.shown);
  const editable = state.status === 'ready' && canEdit(schema, shown);
  const allow    = { addRows: Boolean(schema?.table?.addRows), deleteRows: Boolean(schema?.table?.deleteRows) };
  const source   = rowsRequest(panel.config).source;
  const isEntity = schema?.kind === 'entity';
  const views    = isEntity ? [...RECORD_VIEWS, DOCUMENT_VIEW] : RECORD_VIEWS;
  const shownView = view === DOCUMENT_VIEW && schema && !isEntity ? 'grid' : view;

  const choose = v => { setView(v); remember(key, v); };
  // An entity's row opens as a document — the record with its child tables; a table's in the drawer.
  const openRow = row => {
    if (isEntity && row.id !== undefined) {
      returnTo.current = { scrollTop: gridScroll.current?.scrollTop ?? 0 };
      setOpened(row.id); setMarked(row.id); setView(DOCUMENT_VIEW);
    }
    else setOpen(row);
  };
  // Back from a document (§6.2.3): the grid's scroll as it was, the row opened brought into view.
  useLayoutEffect(() => {
    const list = gridScroll.current;
    if (shownView === DOCUMENT_VIEW || !returnTo.current || !list) return;
    list.scrollTop = returnTo.current.scrollTop;
    returnTo.current = null;
    const row = list.querySelector('tbody tr[aria-selected="true"]');
    if (!row) return;
    const box = list.getBoundingClientRect(), at = row.getBoundingClientRect();
    list.scrollTop = scrollToShow({ scrollTop: list.scrollTop, height: list.clientHeight, head: list.querySelector('thead')?.offsetHeight ?? 0,
      rowTop: at.top - box.top, rowHeight: at.height });
  });
  const startEditing = () => { setEditing(true); setOpen(null); setNotice(null); setTried(false); setRound(r => r + 1); };
  const stopEditing  = () => {
    if (hasEdits(edits) && !window.confirm(t('records.discard'))) return;
    setEditing(false); setEdits(noEdits()); setTried(false);
  };

  function save() {
    if (Object.keys(editProblems(edits, shown)).length) { setTried(true); return; }
    const rows = state.body.rows;
    setSaving(true);
    setNotice(null);
    api.post(`sources/${encodeURIComponent(gridTable(schema))}/rows`, writesOf(edits, rows, shown)).then(
      result => {
        state.replaceRows(read => applySaved(read, result));
        setEdits(noEdits()); setEditing(false); setTried(false);
        setNotice({ kind: 'saved' });
      },
      e => {
        if (e instanceof SignInRequired) { onSignInRequired(); return; }
        if (e.code === 'version_conflict') {
          const conflicts = e.conflicts ?? [];
          setNotice({ kind: 'moved', rows: movedRows(conflicts, rows, columns, options) });
          setEdits(current => afterConflict(current, conflicts));
          state.reload();
        } else if (e.code === 'ancestor_cycle') setNotice({ kind: 'cycle', names: cycleNames(e.cycles ?? [], rows, columns, options) });
        else if (e.code === 'not_editable') setNotice({ kind: 'refused', fields: e.fields ?? [] });
        else if (e.code === 'invalid_writes') setNotice({ kind: 'invalid', message: e.message });
        else setNotice({ kind: 'failed' });
      },
    ).finally(() => setSaving(false));
  }

  const viewSwitch = (
    <span className="vsw" role="group" aria-label={t('records.view')}>
      {views.map(v => (
        <button key={v} type="button" aria-pressed={v === shownView} onClick={() => choose(v)}>
          {v === 'grid' ? t('records.grid') : t('records.document')}
        </button>
      ))}
    </span>
  );
  const tools = editing
    ? (
      <span className="etools">
        {allow.addRows && <button type="button" className="btn sm" disabled={saving} onClick={() => setEdits(e => addRow(e, `new-${++added.current}`, shown))}>{t('records.addRow')}</button>}
        <button type="button" className="btn sm" disabled={saving} onClick={stopEditing}>{t('records.cancel')}</button>
        <button type="button" className="btn sm primary" disabled={saving || !hasEdits(edits)} onClick={save}>{saving ? t('records.saving') : t('records.save')}</button>
      </span>
    )
    : (
      <>
        {views.length > 1 && viewSwitch}
        {editable && shownView !== DOCUMENT_VIEW && <button type="button" className="btn sm" onClick={startEditing}>{t('records.edit')}</button>}
      </>
    );

  let body;
  if (shownView === DOCUMENT_VIEW && !schema) {
    body = <div className="skeleton" aria-busy="true" aria-label={t('shell.loading')}><i /><i /><i /></div>;
  } else if (shownView === DOCUMENT_VIEW) {
    body = <DocumentView key={opened ?? 'pick'} api={api} source={source} schema={schema} where={where} initialId={opened}
      title={title} onBack={() => { setOpened(null); setView('grid'); }} onSignInRequired={onSignInRequired} onNotice={setNotice} />;
  } else if (editing && state.status === 'ready') {
    const problems = editProblems(edits, shown);
    const touched  = key2 => {
      const [row, column] = key2.split(/:(?=[^:]*$)/);
      return edits.changes[row]?.[column] !== undefined || (edits.added.find(a => a.key === row)?.cells[column] ?? '') !== '';
    };
    const visible = Object.fromEntries(Object.entries(problems).filter(([k]) => tried || touched(k)));
    body = (
      <>
        <EditGrid columns={shown} rows={state.body.rows} edits={edits} problems={visible} options={options} allow={allow} where={where}
          disabled={saving} widths={widths} onResize={onResize}
          onCell={(row, column, text) => setEdits(e => setCell(e, row, column, text))}
          onAddedCell={(k, column, text) => setEdits(e => setAddedCell(e, k, column, text))}
          onRemove={id => setEdits(e => toggleRemoved(e, id))}
          onDropAdded={k => setEdits(e => dropAdded(e, k))} />
        {state.body.more && <MoreRows onMore={state.more} paging={state.paging} />}
      </>
    );
  } else if (state.status === 'loading') {
    body = <div className="skeleton" aria-busy="true" aria-label={t('shell.loading')}><i /><i /><i /></div>;
  } else if (state.status === 'missing') {
    body = <p className="muted">{t('records.missing', { source: state.source })}</p>;
  } else if (state.status === 'failed') {
    body = <p className="muted">{t('records.failed')}</p>;
  } else {
    const headings = {
      choice, menuFor: menu?.column ?? null, onMenu: (column, at) => setMenu({ column, at }),
      kinds: Object.fromEntries(menuColumns.filter(c => c.kind).map(c => [c.name, c.kind])),
    };
    body = <RecordsBody config={panel.config} body={state.body} where={where} onOpen={openRow} selected={open} marked={marked} scrollRef={gridScroll}
      onMore={state.more} paging={state.paging} options={options} headings={headings}
      table={schema?.table ?? null} widths={widths} onResize={onResize} />;
  }

  const titleOf = row => {
    const name = titleColumn(panel.config, columns);
    const column = columns.find(c => c.name === name);
    return (column && formatValue(row[name], column, row, where)) || title;
  };

  return (
    <PanelFrame title={title} width={panel.width} tools={state.status === 'ready' || shownView === DOCUMENT_VIEW ? tools : null}>
      {notice && <EditNotice notice={notice} onClose={() => setNotice(null)} />}
      {shownView !== DOCUMENT_VIEW && (
        <FilterChips choice={choice} columns={menuColumns} options={options} where={where} disabled={editing || saving}
          onRemove={column => setChoice(withFilter(choice, column, null))} onClearAll={() => setChoice({ ...choice, filters: {} })} />
      )}
      {body}
      {menuColumn && !editing && shownView !== DOCUMENT_VIEW && (
        <ColumnMenu key={menuColumn.name} column={menuColumn} choice={choice} at={menu.at} options={options[menuColumn.name]}
          onSort={dir => setChoice(withSort(choice, menuColumn.name, dir))}
          onApply={value => setChoice(withFilter(choice, menuColumn.name, value))}
          onClear={() => setChoice(clearColumn(choice, menuColumn.name))}
          onClose={() => setMenu(null)} />
      )}
      {open && (
        <Drawer title={titleOf(open)} onClose={() => setOpen(null)} beside>
          <RecordDetail columns={columns} row={open} where={where} />
        </Drawer>
      )}
    </PanelFrame>
  );
}

/** One part the edit policy refused, as a person reads it. */
function refusedPart(t, { name, problem }) {
  switch (problem) {
    case 'column_not_editable': return t('records.problem.column_not_editable', { name });
    case 'table_not_editable':  return t('records.problem.table_not_editable', { name });
    case 'add_rows':            return t('records.problem.add_rows', { name });
    case 'delete_rows':         return t('records.problem.delete_rows', { name });
    default:                    return name;
  }
}

/**
 * What became of a save: saved; refused, naming each part the policy does not open; refused by
 * the server for another reason; rows that moved since they were read, named, their edits
 * dropped and the rows read again; or rows the save would have made their own ancestors, named,
 * the edits kept.
 */
export function EditNotice({ notice, onClose }) {
  const { t } = useTranslation();
  let text;
  if (notice.kind === 'saved') text = t('records.saved');
  else if (notice.kind === 'moved') {
    text = t('records.moved', { rows: notice.rows.map(r => (r.reason === 'deleted'
      ? t('records.movedDeleted', { name: r.name }) : t('records.movedChanged', { name: r.name }))).join('; ') });
  } else if (notice.kind === 'refused') {
    text = t('records.refused', { parts: notice.fields.map(f => refusedPart(t, f)).join('; ') });
  } else if (notice.kind === 'cycle') text = t('records.cycle', { rows: notice.names.join(', ') });
  else if (notice.kind === 'invalid') text = t('records.invalid', { message: notice.message });
  else if (notice.kind === 'gone') text = t('records.recordGone');
  else text = t('records.saveFailed');
  return (
    <p className={notice.kind === 'saved' ? 'msg' : 'msg error'} role={notice.kind === 'saved' ? 'status' : 'alert'}>
      {text} <button type="button" className="btn sm" onClick={onClose} aria-label={t('records.dismiss')}>×</button>
    </p>
  );
}
