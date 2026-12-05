// Copyright (c) 2026 Javea Guiri. All rights reserved.
// Licensed under the GNU Affero General Public License v3.0 (AGPL-3.0).
// See LICENSE file in the project root for full license terms.
// src/ui/web/app/panels/WorkflowPanel.jsx
//
// A workflow panel (docs/arch-web-app.md §4.2, §4.3, §9): a Start button per workflow — the one
// it names or every one of its domain — and their runs by name, newest first, `limit` at a time,
// read on as the list's end scrolls into view (Sprint 21 item 7). Start, or a run
// clicked, opens that run in the panel, which widens to the page's width while it shows it; ⤢
// opens it as the run page, × goes back to the list.

import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation }      from 'react-i18next';
import { SignInRequired }      from '../auth/session.mjs';
import { Link }                from '../Link.jsx';
import { RunThread }           from '../runs/RunThread.jsx';
import { panelWorkflows, runName, addRunsPage } from '../runs/runs.mjs';
import { relativeAge }         from '../shell/nav.mjs';
import { PanelFrame }          from './PanelFrame.jsx';
import { MoreRows }            from './MoreRows.jsx';

const DEFAULT_LIMIT = 5;

/** A run's state, when it needs saying — a finished run says nothing. */
function StatusTag({ status }) {
  const { t } = useTranslation();
  if (status === 'awaiting_human_gate') return <span className="pill wait">{t('run.status.needsYou')}</span>;
  if (status === 'pending' || status === 'running' || status === 'awaiting_llm_break') return <span className="pill run">{t('run.status.running')}</span>;
  if (status === 'failed') return <span className="pill bad">{t('run.status.failed')}</span>;
  if (status === 'cancelled') return <span className="pill done">{t('run.status.cancelled')}</span>;
  return null;
}

/**
 * The list half of the panel, drawn from its data — what the panel holds when no run is open,
 * and what the tests draw.
 *
 * @param {object} props
 * @param {{ name: string, label: string }[]} props.workflows
 * @param {object[]|null} props.runs      GET /runs's runs, or null while they are read
 * @param {{ language: string, locale: string, timeZone?: string, now: number }} props.where
 * @param {(name: string) => void} props.onStart
 * @param {(runId: number) => void} props.onOpen
 * @param {string|null} props.problem     A start or read that failed, in words
 * @param {boolean} props.starting
 * @param {boolean} [props.more]          GET /runs said more runs remain
 * @param {() => void} [props.onMore]     Reads the next page
 * @param {{ busy: boolean, failed: boolean }} [props.paging]
 */
export function WorkflowList({ workflows, runs, where, onStart, onOpen, problem, starting, more = false, onMore = null, paging = { busy: false, failed: false } }) {
  const { t } = useTranslation();
  return (
    <>
      <div className="btnrow">
        {workflows.map(w => (
          <button key={w.name} type="button" className={workflows.length === 1 ? 'btn primary' : 'btn'} disabled={starting} onClick={() => onStart(w.name)}>
            {w.label}
          </button>
        ))}
      </div>
      {problem && <p className="muted" role="alert">{problem}</p>}
      {runs === null && <div className="skeleton" aria-busy="true" aria-label={t('shell.loading')}><i /><i /></div>}
      {runs !== null && runs.length === 0 && (
        <p className="muted">{workflows.length === 1 ? t('workflow.emptyOne', { workflow: workflows[0].label }) : t('workflow.empty')}</p>
      )}
      {runs !== null && runs.length > 0 && (
        <div className="pbody">
          <ul className="runs">
            {runs.map(r => (
              <li key={r.runId}>
                <button type="button" onClick={() => onOpen(r.runId)}>
                  <span className="lbl">{runName(r, where)}</span>
                  <StatusTag status={r.status} />
                  <span className="when"><time dateTime={r.startedAt}>{relativeAge(r.startedAt, where.now, where.locale)}</time> · #{r.runId}</span>
                </button>
              </li>
            ))}
          </ul>
          {more && onMore && <MoreRows onMore={onMore} paging={paging} />}
        </div>
      )}
    </>
  );
}

/**
 * @param {object} props
 * @param {{ id: string, width: string, config: { workflow?: string, domain?: string, limit?: number } }} props.panel
 * @param {string} props.title
 * @param {{ api: object, domains: object[]|null, locale: string, timeZone?: string, onSignInRequired: () => void }} props.context
 */
export function WorkflowPanel({ panel, title, context }) {
  const { t, i18n }  = useTranslation();
  const { api, onSignInRequired } = context;
  const { config }   = panel;
  const workflows    = panelWorkflows(config, context.domains ?? []);
  const [runs, setRuns]         = useState(null);      // { runs, cursor, more } from GET /runs
  const [paging, setPaging]     = useState({ busy: false, failed: false });
  const [open, setOpen]         = useState(null);      // runId shown in the panel
  const [openRun, setOpenRun]   = useState(null);
  const [problem, setProblem]   = useState(null);
  const [starting, setStarting] = useState(false);
  const where = { language: i18n.language, locale: context.locale, timeZone: context.timeZone, now: Date.now() };

  const failed = useCallback(e => {
    if (e instanceof SignInRequired) onSignInRequired();
    else setProblem(t('workflow.failed'));
  }, [onSignInRequired, t]);

  const read  = useRef(0);   // which read a page belongs to: a new list starts a new one
  const busy  = useRef(false);
  const query = useCallback(() => ({ ...(config.domain ? { domain: config.domain } : { workflow: config.workflow }), limit: config.limit ?? DEFAULT_LIMIT }), [config]);
  useEffect(() => {
    if (open !== null) return undefined;
    const id = ++read.current;
    setPaging({ busy: false, failed: false });
    api.get('runs', query()).then(body => { if (read.current === id) setRuns(body); }, e => { if (read.current === id) failed(e); });
    return () => { read.current += 1; };
  }, [api, query, open, failed]);

  const readMore = useCallback(() => {
    if (busy.current || !runs?.more) return;
    busy.current = true;
    const id = read.current;
    setPaging({ busy: true, failed: false });
    api.get('runs', { ...query(), before: runs.cursor }).then(
      page => { busy.current = false; if (read.current !== id) return; setRuns(held => addRunsPage(held, page)); setPaging({ busy: false, failed: false }); },
      e => { busy.current = false; if (read.current !== id) return; if (e instanceof SignInRequired) onSignInRequired(); setPaging({ busy: false, failed: true }); },
    );
  }, [api, query, runs, onSignInRequired]);

  async function start(name) {
    setStarting(true);
    setProblem(null);
    try {
      const { runId } = await api.post('runs', { workflow: name });
      setOpenRun(null);
      setOpen(runId);
    } catch (e) {
      failed(e);
    } finally {
      setStarting(false);
    }
  }

  if (open !== null) {
    const tools = (
      <span className="ptools">
        <Link to={`/runs/${open}`} className="iconbtn" aria-label={t('run.openPage')} title={t('run.openPage')}>⤢</Link>
        <button type="button" className="iconbtn" aria-label={t('shell.close')} title={t('shell.close')} onClick={() => { setOpen(null); setRuns(null); }}>×</button>
      </span>
    );
    return (
      <PanelFrame title={openRun ? runName(openRun, where) : title} width="full" tools={tools}>
        <RunThread runId={open} context={context} onRun={setOpenRun} />
      </PanelFrame>
    );
  }
  return (
    <PanelFrame title={title} width={panel.width}>
      <WorkflowList workflows={workflows} runs={runs?.runs ?? null} where={where} onStart={start} onOpen={id => { setOpenRun(null); setOpen(id); }} problem={problem} starting={starting}
        more={Boolean(runs?.more)} onMore={readMore} paging={paging} />
    </PanelFrame>
  );
}
