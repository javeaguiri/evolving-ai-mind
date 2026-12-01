// Copyright (c) 2026 Javea Guiri. All rights reserved.
// Licensed under the GNU Affero General Public License v3.0 (AGPL-3.0).
// See LICENSE file in the project root for full license terms.
// src/ui/web/app/pages/PageEditor.jsx
//
// The page editor (docs/arch-web-app.md §4.2.1): the page drawn as ever, its panels still showing
// their data, with the controls that arrange it — the title in place, the page's place in the Pages
// menu, each panel's ↑ ↓, width, ✎ and ✕, + Add panel at the end. Every change is held here until
// Save writes one version (PUT /pages/{pageKey}); Discard drops them. A refused save leaves the
// page in edit mode with each problem on the panel it names; a page changed elsewhere offers the
// latest version read again. The decisions are page-edit.mjs's; this draws them.

import { useEffect, useState }  from 'react';
import { useTranslation }       from 'react-i18next';
import { SignInRequired }       from '../auth/session.mjs';
import { Drawer }               from '../shell/Drawer.jsx';
import { ErrorBoundary, Failed } from '../ErrorBoundary.jsx';
import { setLeaveGuard }        from '../router.mjs';
import { PageBody }             from '../panels/PageBody.jsx';
import { NO_CHOICE, choiceKey, readChoice, writeChoice, choiceFor, hasFilters } from '../records/sort-filter.mjs';
import { WIDTHS, ADD_KINDS, HOME_KEY, isNewDraft, isChanged, movePanel, setPanel, removePanel, addPanel, menuPlace, moveInMenu, pageBody,
  newPageKey, placeProblems, hasSettings, addKindOf, defaultWidth, panelFrom, columnRows, moveRow, withColumns, keepViewerChoice,
  clearSortFilter, sortFilterParts } from './page-edit.mjs';

const NO_PROBLEMS = { page: [], panels: {} };
// Each label named whole, so the catalog check sees every key used.
const WIDTH_LABEL = { '1/3': t => t('editor.widths.third'), '1/2': t => t('editor.widths.half'), '2/3': t => t('editor.widths.twoThirds'), full: t => t('editor.widths.full') };
const KIND_LABEL  = { records: t => t('editor.kinds.records'), workflow: t => t('editor.kinds.workflow'), report: t => t('editor.kinds.report'), minds_eye: t => t('editor.kinds.minds_eye') };
const KIND_HINT   = { records: t => t('editor.kindHints.records'), workflow: t => t('editor.kindHints.workflow'), report: t => t('editor.kindHints.report'), minds_eye: t => t('editor.kindHints.minds_eye') };
const SOURCE_KIND = { entity: t => t('editor.sourceKinds.entity'), table: t => t('editor.sourceKinds.table'), view: t => t('editor.sourceKinds.view') };
const SORT_WORDS  = { asc: (t, label) => t('editor.sortWords.asc', { label }), desc: (t, label) => t('editor.sortWords.desc', { label }) };
const VIEW_LABEL  = { grid: t => t('records.grid'), document: t => t('records.document') };
const storage     = () => { try { return globalThis.localStorage ?? null; } catch { return null; } };
const sourceOf    = config => config.entity ?? config.source;

/**
 * @param {object} props
 * @param {object} props.initial       The draft to begin from (page-edit.mjs draftOf / newDraft)
 * @param {object|null} props.page     The page as read — null for one not yet written
 * @param {object[]} props.pages       GET /pages — every page, for a new page's key
 * @param {object} props.context       { api, domains, locale, timeZone, onSignInRequired }
 * @param {(pageKey: string) => Promise<void>} props.onSaved
 * @param {() => void} props.onDiscard
 * @param {() => Promise<void>} props.onReread  The latest version read again, opened for editing
 * @param {() => Promise<void>} props.onDeleted
 */
export function PageEditor({ initial, page, pages, context, onSaved, onDiscard, onReread, onDeleted }) {
  const { t } = useTranslation();
  const { api, onSignInRequired } = context;
  const [draft, setDraft]       = useState(initial);
  const [problems, setProblems] = useState(NO_PROBLEMS);
  const [notice, setNotice]     = useState(null);   // { kind: 'refused'|'moved'|'failed', message? }
  const [saving, setSaving]     = useState(false);
  const [sheet, setSheet]       = useState(null);   // { kind: 'add' } | { kind: 'settings', index } | { kind: 'delete' }
  const isNew = isNewDraft(draft);
  const place = menuPlace(draft);

  useEffect(() => { setDraft(initial); setProblems(NO_PROBLEMS); setNotice(null); }, [initial]);

  // Leaving with changes not yet saved asks first — another page in the app, or the tab closed.
  const changed = isChanged(draft, page);
  useEffect(() => {
    if (!changed) return undefined;
    setLeaveGuard(() => globalThis.confirm?.(t('editor.leave')) ?? true);
    const onUnload = e => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', onUnload);
    return () => { setLeaveGuard(null); window.removeEventListener('beforeunload', onUnload); };
  }, [changed, t]);
  const leaving = then => (...args) => { setLeaveGuard(null); return then(...args); };

  const failed = e => {
    if (e instanceof SignInRequired) { onSignInRequired(); return; }
    if (e.code === 'invalid_page') { setProblems(placeProblems(e.problems)); setNotice({ kind: 'refused' }); }
    else if (e.code === 'page_moved' || e.code === 'page_exists') setNotice({ kind: 'moved' });
    else setNotice({ kind: 'failed', message: e.message });
  };

  async function save() {
    const pageKey = isNew ? newPageKey(draft.title, pages) : draft.pageKey;
    setSaving(true); setNotice(null); setProblems(NO_PROBLEMS);
    try {
      await api.put(`pages/${encodeURIComponent(pageKey)}`, pageBody(draft));
      for (const id of draft.keptChoices) writeChoice(storage(), choiceKey(pageKey, id), NO_CHOICE);
      await leaving(onSaved)(pageKey);
    } catch (e) { failed(e); }
    finally { setSaving(false); }
  }

  async function remove() {
    setSheet(null); setSaving(true); setNotice(null);
    try {
      await api.delete(`pages/${encodeURIComponent(draft.pageKey)}`, { baseVersion: draft.baseVersion });
      await leaving(onDeleted)();
    } catch (e) { failed(e); setSaving(false); }
  }

  const edit = (panel, index) => ({
    problems: problems.panels[panel.id] ?? [],
    controls: (
      <span className="pctl">
        <button type="button" className="ib sm" disabled={index === 0} onClick={() => setDraft(d => movePanel(d, index, -1))}
          aria-label={t('editor.panelEarlier')} title={t('editor.panelEarlier')}>↑</button>
        <button type="button" className="ib sm" disabled={index === draft.panels.length - 1} onClick={() => setDraft(d => movePanel(d, index, 1))}
          aria-label={t('editor.panelLater')} title={t('editor.panelLater')}>↓</button>
        <select value={panel.width} aria-label={t('editor.width')} onChange={e => setDraft(d => setPanel(d, index, { ...panel, width: e.target.value }))}>
          {WIDTHS.map(w => <option key={w} value={w}>{WIDTH_LABEL[w](t)}</option>)}
        </select>
        {hasSettings(panel) && (
          <button type="button" className="ib sm" onClick={() => setSheet({ kind: 'settings', index })}
            aria-label={t('editor.settings')} title={t('editor.settings')}>✎</button>
        )}
        <button type="button" className="ib sm" onClick={() => setDraft(d => removePanel(d, index))}
          aria-label={t('editor.remove')} title={t('editor.remove')}>✕</button>
      </span>
    ),
  });

  return (
    <>
      <div className="pagehead editing">
        <input className="ptitle" value={draft.title} autoFocus={isNew} placeholder={t('editor.titlePlaceholder')} aria-label={t('editor.title')}
          onChange={e => { const title = e.target.value; setDraft(d => ({ ...d, title })); }} />
        <div className="ptools">
          {place && (
            <span className="menumove">
              <span className="muted">{t('editor.menu')}</span>
              <button type="button" className="ib sm" disabled={place.index === 0} onClick={() => setDraft(d => moveInMenu(d, -1))}
                aria-label={t('editor.menuEarlier')} title={t('editor.menuEarlier')}>↑</button>
              <button type="button" className="ib sm" disabled={place.index === place.count - 1} onClick={() => setDraft(d => moveInMenu(d, 1))}
                aria-label={t('editor.menuLater')} title={t('editor.menuLater')}>↓</button>
            </span>
          )}
          {!isNew && draft.pageKey !== HOME_KEY && (
            <button type="button" className="btn sm danger" disabled={saving} onClick={() => setSheet({ kind: 'delete' })}>{t('editor.delete')}</button>
          )}
          <button type="button" className="btn sm" disabled={saving} onClick={leaving(onDiscard)}>{t('editor.discard')}</button>
          <button type="button" className="btn sm primary" disabled={saving || !draft.title.trim()} onClick={save}>
            {saving ? t('editor.saving') : t('editor.save')}
          </button>
        </div>
      </div>
      {notice?.kind === 'refused' && <p className="msg error" role="alert">{t('editor.refused')}</p>}
      {notice?.kind === 'moved' && (
        <p className="msg notice" role="alert">
          {t('editor.moved', { title: draft.title || t('editor.thisPage') })}{' '}
          <button type="button" className="btn sm" onClick={leaving(onReread)}>{t('editor.reread')}</button>
        </p>
      )}
      {notice?.kind === 'failed' && <p className="msg error" role="alert">{notice.message}</p>}
      {problems.page.length > 0 && <ul className="msg error problems">{problems.page.map(m => <li key={m}>{m}</li>)}</ul>}
      {draft.panels.length > 0
        ? <PageBody pageKey={draft.pageKey ?? 'new'} panels={draft.panels} context={context} edit={edit} />
        : <p className="muted empty">{t('editor.noPanels')}</p>}
      <p className="addpanel">
        <button type="button" className={draft.panels.length ? 'btn' : 'btn primary'} onClick={() => setSheet({ kind: 'add' })}>{t('editor.addPanel')}</button>
      </p>
      {(sheet?.kind === 'add' || sheet?.kind === 'settings') && (
        // A sheet that fails closes on its error; the draft, held here, is kept.
        <ErrorBoundary key={`${sheet.kind}\n${sheet.index}`} name={`editor ${sheet.kind} sheet`}
          fallback={message => <SheetFailed message={message} onClose={() => setSheet(null)} />}>
          {sheet.kind === 'add' && (
            <AddPanel context={context} onClose={() => setSheet(null)}
              onAdd={choice => { setDraft(d => addPanel(d, panelFrom(choice, d.panels))); setSheet(null); }} />
          )}
          {sheet.kind === 'settings' && (
            <PanelSettings panel={draft.panels[sheet.index]} pageKey={draft.pageKey} context={context} onClose={() => setSheet(null)}
              onDone={(panel, keptChoice) => {
                setDraft(d => ({ ...setPanel(d, sheet.index, panel), keptChoices: keptChoice ? [...new Set([...d.keptChoices, panel.id])] : d.keptChoices }));
                setSheet(null);
              }} />
          )}
        </ErrorBoundary>
      )}
      {sheet?.kind === 'delete' && (
        <Drawer centered title={t('editor.deleteTitle', { title: draft.title })} onClose={() => setSheet(null)}>
          <p>{t('editor.deleteWarning')}</p>
          <p className="btnrow">
            <button type="button" className="btn" onClick={() => setSheet(null)}>{t('editor.cancel')}</button>
            <button type="button" className="btn danger" onClick={remove}>{t('editor.delete')}</button>
          </p>
        </Drawer>
      )}
    </>
  );
}

/** An editor's sheet that failed while it drew: its error, and the way back to the page being edited. */
export function SheetFailed({ message, onClose }) {
  const { t } = useTranslation();
  return (
    <Drawer title={t('failed.title')} onClose={onClose}>
      <Failed lead={t('failed.sheet')} message={message}>
        <p className="btnrow end"><button type="button" className="btn" onClick={onClose}>{t('shell.close')}</button></p>
      </Failed>
    </Drawer>
  );
}

/** A choice among several, as pressed buttons. */
function Choices({ items, value, onPick, label }) {
  return (
    <div className="choices" role="group" aria-label={label}>
      {items.map(item => (
        <button key={item.key} type="button" className="choice" aria-pressed={item.key === value} onClick={() => onPick(item.key)}>
          {item.label}{item.hint && <small>{item.hint}</small>}
        </button>
      ))}
    </div>
  );
}

/** A domain's sources (GET /domains/{domain}), read when a domain is chosen. */
function useSources(api, domain, onSignInRequired) {
  const [sources, setSources] = useState(null);
  useEffect(() => {
    if (!domain) { setSources(null); return undefined; }
    let live = true;
    setSources('loading');
    api.get(`domains/${encodeURIComponent(domain)}`).then(
      body => { if (live) setSources(body.sources ?? []); },
      e => { if (e instanceof SignInRequired) onSignInRequired(); else if (live) setSources('failed'); },
    );
    return () => { live = false; };
  }, [api, domain, onSignInRequired]);
  return sources;
}

/**
 * A records panel's source among its domain's. The draw that follows a domain's choice comes before
 * its read begins, so `null` — not read yet — is drawn as loading, as the read itself is.
 *
 * @param {object} props
 * @param {null|'loading'|'failed'|object[]} props.sources  useSources's state
 */
export function SourceChoices({ sources, which, onPick }) {
  const { t } = useTranslation();
  if (sources === null || sources === 'loading') return <p className="muted">{t('shell.loading')}</p>;
  if (sources === 'failed') return <p className="msg error">{t('editor.sourcesFailed')}</p>;
  if (sources.length === 0) return <p className="muted">{t('editor.noSources')}</p>;
  return <Choices label={t('editor.which')} value={which} onPick={onPick}
    items={sources.map(s => ({ key: s.source, label: s.label, hint: SOURCE_KIND[s.kind]?.(t) }))} />;
}

/**
 * + Add panel (§4.2.1): what it is about, which domain — or, for Novia, a topic of the person's own —
 * which one, then its title and width. Every choice is offered from the registry's reads.
 */
function AddPanel({ context, onAdd, onClose }) {
  const { t } = useTranslation();
  const domains = context.domains ?? [];
  const [kind, setKind]       = useState(null);
  const [domain, setDomain]   = useState(null);
  const [which, setWhich]     = useState(null);   // a source's name; a workflow's name, or '' for all of the domain's
  const [topic, setTopic]     = useState('');
  const [title, setTitle]     = useState(null);   // null: the suggestion
  const [width, setWidth]     = useState('1/2');
  const sources = useSources(context.api, kind === 'records' ? domain : null, context.onSignInRequired);
  const d = domains.find(x => x.domain === domain);
  const source = Array.isArray(sources) ? sources.find(s => s.source === which) : null;

  const pickKind   = k => { setKind(k); setDomain(null); setWhich(null); setTopic(''); setTitle(null); setWidth(defaultWidth(k)); };
  const pickDomain = k => { setDomain(k); setWhich(null); setTopic(''); setTitle(null); };
  const ready = kind === 'minds_eye' ? Boolean(domain || topic.trim())
    : kind === 'records' ? Boolean(source) : kind && which !== null;
  const suggestion = kind === 'records' ? source?.label
    : kind === 'minds_eye' ? (topic.trim() || (d && t('editor.askAbout', { label: d.label })))
    : which === '' ? t('workflow.domainPanel')
    : d?.workflows.find(w => w.name === which)?.label;
  const shownTitle = title ?? suggestion ?? '';

  let step3 = null;
  if (kind === 'records' && domain) {
    step3 = <SourceChoices sources={sources} which={which} onPick={k => { setWhich(k); setTitle(null); }} />;
  } else if ((kind === 'workflow' || kind === 'report') && d) {
    const items = d.workflows.map(w => ({ key: w.name, label: w.label }));
    step3 = <Choices label={t('editor.which')} value={which} onPick={k => { setWhich(k); setTitle(null); }}
      items={kind === 'workflow' ? [{ key: '', label: t('editor.allWorkflows', { label: d.label }) }, ...items] : items} />;
  }

  return (
    <Drawer title={t('editor.addTitle')} onClose={onClose}>
      <div className="sheet">
        <section className="step">
          <h3>{t('editor.step1')}</h3>
          <Choices label={t('editor.step1')} value={kind} onPick={pickKind}
            items={ADD_KINDS.map(k => ({ key: k, label: KIND_LABEL[k](t), hint: KIND_HINT[k](t) }))} />
        </section>
        {kind && (
          <section className="step">
            <h3>{kind === 'minds_eye' ? t('editor.step2Topic') : t('editor.step2')}</h3>
            <Choices label={t('editor.step2')} value={domain} onPick={pickDomain} items={domains.map(x => ({ key: x.domain, label: x.label }))} />
            {kind === 'minds_eye' && (
              <input className="text" value={topic} placeholder={t('editor.topicPlaceholder')} aria-label={t('editor.topic')}
                onChange={e => { setTopic(e.target.value); setDomain(null); setTitle(null); }} />
            )}
          </section>
        )}
        {step3 && <section className="step"><h3>{t('editor.step3')}</h3>{step3}</section>}
        {ready && (
          <section className="step">
            <h3>{t('editor.step4')}</h3>
            <div className="row">
              <input className="text grow" value={shownTitle} aria-label={t('editor.panelTitle')} onChange={e => setTitle(e.target.value)} />
              <WidthSelect value={width} onChange={setWidth} />
            </div>
          </section>
        )}
        <p className="btnrow end">
          <button type="button" className="btn" onClick={onClose}>{t('editor.cancel')}</button>
          <button type="button" className="btn primary" disabled={!ready || !shownTitle.trim()}
            onClick={() => onAdd({ kind, domain, source, workflow: which || null, topic: topic.trim() || null, title: shownTitle, width })}>
            {t('editor.add')}
          </button>
        </p>
      </div>
    </Drawer>
  );
}

function WidthSelect({ value, onChange }) {
  const { t } = useTranslation();
  return (
    <select value={value} aria-label={t('editor.width')} onChange={e => onChange(e.target.value)}>
      {WIDTHS.map(w => <option key={w} value={w}>{WIDTH_LABEL[w](t)}</option>)}
    </select>
  );
}

/** A source's schema (GET /sources/{source}/schema), for a records panel's settings. */
function useSchema(api, source, onSignInRequired) {
  const [schema, setSchema] = useState('loading');
  useEffect(() => {
    let live = true;
    api.get(`sources/${encodeURIComponent(source)}/schema`).then(
      body => { if (live) setSchema(body); },
      e => { if (e instanceof SignInRequired) onSignInRequired(); else if (live) setSchema('failed'); },
    );
    return () => { live = false; };
  }, [api, source, onSignInRequired]);
  return schema;
}

/** A panel's settings (✎), by its kind (§4.2.1). Done hands back the panel, and whether the viewer's choice was kept. */
function PanelSettings({ panel, pageKey, context, onDone, onClose }) {
  const { t, i18n } = useTranslation();
  const [title, setTitle]   = useState(typeof panel.title === 'string' ? panel.title : (panel.title?.[i18n.language] ?? ''));
  const [width, setWidth]   = useState(panel.width);
  const [config, setConfig] = useState(panel.config);
  const [kept, setKept]     = useState(false);
  const titled = typeof panel.title === 'object' && panel.title !== null ? { ...panel.title, [i18n.language]: title } : title;
  return (
    <Drawer title={t('editor.settingsTitle', { title: title || t('editor.thisPanel') })} onClose={onClose}>
      <div className="sheet">
        <section className="step">
          <h3>{t('editor.panelTitle')}</h3>
          <div className="row">
            <input className="text grow" value={title} aria-label={t('editor.panelTitle')} onChange={e => setTitle(e.target.value)} />
            <WidthSelect value={width} onChange={setWidth} />
          </div>
        </section>
        {panel.kind === 'records' && (
          <RecordsSettings config={config} pageKey={pageKey} panelId={panel.id} context={context}
            onChange={setConfig} onKeep={next => { setConfig(next); setKept(true); }} />
        )}
        {(panel.kind === 'workflow' || addKindOf(panel) === 'report') && (
          <WorkflowSettings kind={addKindOf(panel)} config={config} domains={context.domains ?? []} onChange={setConfig} />
        )}
        {panel.kind === 'minds_eye' && <NoviaSettings config={config} domains={context.domains ?? []} onChange={setConfig} />}
        <p className="btnrow end">
          <button type="button" className="btn" onClick={onClose}>{t('editor.cancel')}</button>
          <button type="button" className="btn primary" disabled={!title.trim()}
            onClick={() => onDone({ ...panel, title: titled, width, config }, kept)}>{t('editor.done')}</button>
        </p>
      </div>
    </Drawer>
  );
}

/** A records panel's view, columns, and its own sort and filter (decision AK). */
function RecordsSettings({ config, pageKey, panelId, context, onChange, onKeep }) {
  const { t } = useTranslation();
  const schema = useSchema(context.api, sourceOf(config), context.onSignInRequired);
  const described = schema?.table?.columns ?? [];
  const [rows, setRows] = useState(null);
  useEffect(() => { if (schema?.table) setRows(columnRows(config, described)); }, [schema]);   // eslint-disable-line react-hooks/exhaustive-deps

  if (schema === 'loading') return <p className="muted">{t('shell.loading')}</p>;
  if (schema === 'failed' || !rows) return <p className="msg error">{t('editor.schemaFailed')}</p>;
  const views = schema.kind === 'entity' ? ['grid', 'document'] : ['grid'];
  const setRowsAnd = next => { setRows(next); onChange(withColumns(config, next)); };
  const choice = pageKey ? choiceFor(readChoice(storage(), choiceKey(pageKey, panelId)), described) : NO_CHOICE;
  const parts = sortFilterParts(config, described);
  const words = [
    ...parts.sort.map(s => SORT_WORDS[s.dir](t, s.label)),
    ...parts.filter.map(f => t('editor.filterWords', { label: f.label, op: f.op, value: Array.isArray(f.value) ? f.value.join(', ') : String(f.value ?? '') })),
  ];
  return (
    <>
      {views.length > 1 && (
        <section className="step">
          <h3>{t('editor.opensOn')}</h3>
          <select value={config.view ?? 'grid'} aria-label={t('editor.opensOn')} onChange={e => onChange({ ...config, view: e.target.value })}>
            {views.map(v => <option key={v} value={v}>{VIEW_LABEL[v](t)}</option>)}
          </select>
        </section>
      )}
      <section className="step">
        <h3>{t('editor.columns')}</h3>
        <p className="muted">{t('editor.columnsHint')}</p>
        <ul className="cols">
          {rows.map((r, i) => (
            <li key={r.name}>
              <label>
                <input type="checkbox" checked={r.ticked} onChange={e => setRowsAnd(rows.map((x, j) => (j === i ? { ...x, ticked: e.target.checked } : x)))} />
                {' '}{r.label}{r.hidden && <small className="muted"> · {t('editor.hiddenColumn')}</small>}
              </label>
              <button type="button" className="ib sm" disabled={i === 0} onClick={() => setRowsAnd(moveRow(rows, i, -1))} aria-label={t('editor.columnEarlier', { label: r.label })}>↑</button>
              <button type="button" className="ib sm" disabled={i === rows.length - 1} onClick={() => setRowsAnd(moveRow(rows, i, 1))} aria-label={t('editor.columnLater', { label: r.label })}>↓</button>
            </li>
          ))}
        </ul>
      </section>
      <section className="step">
        <h3>{t('editor.sortFilter')}</h3>
        <p>{words.length ? words.join(' · ') : <span className="muted">{t('editor.noSortFilter')}</span>}</p>
        <p className="btnrow">
          <button type="button" className="btn sm" disabled={choice === NO_CHOICE}
            onClick={() => onKeep(keepViewerChoice(config, choice, described, context.timeZone))}>{t('editor.keepSortFilter')}</button>
          <button type="button" className="btn sm" disabled={!words.length} onClick={() => onChange(clearSortFilter(config))}>{t('editor.clear')}</button>
        </p>
        {choice === NO_CHOICE
          ? <p className="muted">{t('editor.noViewerChoice')}</p>
          : <p className="muted">{t('editor.viewerChoice', { count: (choice.sort ? 1 : 0) + (hasFilters(choice) ? Object.keys(choice.filters).length : 0) })}</p>}
      </section>
    </>
  );
}

/** A workflow panel's subject — one workflow or all its domain's, its report, its runs; a report panel's workflow. */
function WorkflowSettings({ kind, config, domains, onChange }) {
  const { t } = useTranslation();
  const domainOf = name => domains.find(d => d.workflows.some(w => w.name === name))?.domain;
  const all = kind === 'workflow' && config.domain !== undefined;
  const value = all ? `all:${config.domain}` : config.workflow ?? '';
  const pick = v => {
    const { workflow: _w, domain: _d, ...rest } = config;
    onChange(v.startsWith('all:') ? { ...rest, domain: v.slice(4) } : { ...rest, workflow: v });
  };
  return (
    <>
      <section className="step">
        <h3>{t('editor.workflow')}</h3>
        <select value={value} aria-label={t('editor.workflow')} onChange={e => pick(e.target.value)}>
          {domains.map(d => (
            <optgroup key={d.domain} label={d.label}>
              {kind === 'workflow' && <option value={`all:${d.domain}`}>{t('editor.allWorkflows', { label: d.label })}</option>}
              {d.workflows.map(w => <option key={w.name} value={w.name}>{w.label}</option>)}
            </optgroup>
          ))}
          {!all && config.workflow && !domainOf(config.workflow) && <option value={config.workflow}>{config.workflow}</option>}
        </select>
      </section>
      {kind === 'workflow' && (
        <section className="step row">
          <label><input type="checkbox" checked={Boolean(config.show_output)}
            onChange={e => { const { show_output: _s, ...rest } = config; onChange(e.target.checked ? { ...rest, show_output: true } : rest); }} />
            {' '}{t('editor.showOutput')}</label>
          <label>{t('editor.runsListed')}{' '}
            <input type="number" className="text short" min="1" max="50" value={config.limit ?? ''} placeholder="—"
              onChange={e => { const { limit: _l, ...rest } = config; const n = Number(e.target.value); onChange(e.target.value && Number.isInteger(n) ? { ...rest, limit: n } : rest); }} />
          </label>
        </section>
      )}
    </>
  );
}

/** A Novia panel's topic — a domain, or the person's own words. */
function NoviaSettings({ config, domains, onChange }) {
  const { t } = useTranslation();
  const own = config.topic !== undefined;
  return (
    <section className="step">
      <h3>{t('editor.step2Topic')}</h3>
      <select value={own ? '' : config.domain} aria-label={t('editor.topic')}
        onChange={e => onChange(e.target.value ? { domain: e.target.value } : { topic: config.topic ?? '' })}>
        {domains.map(d => <option key={d.domain} value={d.domain}>{d.label}</option>)}
        <option value="">{t('editor.ownTopic')}</option>
      </select>
      {own && <input className="text" value={config.topic} placeholder={t('editor.topicPlaceholder')} aria-label={t('editor.topic')}
        onChange={e => onChange({ topic: e.target.value })} />}
    </section>
  );
}
