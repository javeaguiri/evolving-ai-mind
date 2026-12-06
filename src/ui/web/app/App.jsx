// Copyright (c) 2026 Javea Guiri. All rights reserved.
// Licensed under the GNU Affero General Public License v3.0 (AGPL-3.0).
// See LICENSE file in the project root for full license terms.
// src/ui/web/app/App.jsx
//
// The shell (docs/arch-web-app.md §4.1): the top bar — 🏠, Pages, Domains, 🔔, ⚙ — over her region
// on the left and the page the route names, Settings and the run drawer over that. On a phone her
// region is a tab at the foot that opens over the page. It reads who
// the user is (GET /me), the household's pages (GET /pages) and its domains (GET /workflows) once,
// retrying with the §9 banner while the backend can't be reached. A household page draws its
// panels (§4.2); a domain page its workflow panel (§4.4); a run page and the run drawer the run's
// thread (§4.3). A household page is edited where it is drawn (§4.2.1): the pencil beside its title
// opens the page editor on it, + New page (/p/new) on a page not yet written, and a domain page's
// Copy to a new page on a copy of its panels.

import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { useTranslation }      from 'react-i18next';
import { SignInRequired }      from './auth/session.mjs';
import { useRoute, matchLocation, navigate, replace, back } from './router.mjs';
import { Link }                from './Link.jsx';
import { TopBar, PhoneTabs }   from './shell/TopBar.jsx';
import { MenuList }            from './shell/Menu.jsx';
import { Drawer }              from './shell/Drawer.jsx';
import { ErrorBoundary, Failed } from './ErrorBoundary.jsx';
import { NeedsYou }            from './shell/NeedsYou.jsx';
import { NewBuild }            from './shell/NewBuild.jsx';
import { CopyIcon, GearIcon, PencilIcon } from './shell/icons.jsx';
import { Settings, SETTINGS_ENTRIES } from './pages/Settings.jsx';
import { PageBody }            from './panels/PageBody.jsx';
import { WorkflowPanel }       from './panels/WorkflowPanel.jsx';
import { DomainRecords }       from './panels/DomainRecords.jsx';
import { RunThread }           from './runs/RunThread.jsx';
import { runName }             from './runs/runs.mjs';
import { domainItems, pollDelay, HOME_PAGE_KEY } from './shell/nav.mjs';
import { MindsEyeRegion }      from './minds-eye/Region.jsx';
import { PageEditor }          from './pages/PageEditor.jsx';
import { draftOf, newDraft, domainCopy, NEW_KEY } from './pages/page-edit.mjs';
import { pagePath }            from './shell/nav.mjs';
import { readCollapsed, writeCollapsed, withSession } from './minds-eye/conversation.mjs';
import { RegionHandle, useRegionWidth } from './minds-eye/RegionHandle.jsx';

const PHONE = '(max-width: 640px)';
const storage = () => { try { return globalThis.localStorage ?? null; } catch { return null; } };

/** Whether the screen is a phone's — her region is then a tab, not a column. False off a browser. */
function useIsPhone() {
  return useSyncExternalStore(
    listener => {
      const query = globalThis.matchMedia?.(PHONE);
      query?.addEventListener('change', listener);
      return () => query?.removeEventListener('change', listener);
    },
    () => globalThis.matchMedia?.(PHONE).matches ?? false,
    () => false,
  );
}

/**
 * The three reads the shell needs, with retries. `me` may already be in hand — main.jsx reads it
 * first, for the language.
 */
function useShellData(api, initialMe, onSignInRequired) {
  const { i18n } = useTranslation();
  const [data, setData] = useState({ me: initialMe, pages: null, domains: null, problem: false });

  useEffect(() => {
    let timer = null;
    let alive = true;
    async function load(failures) {
      try {
        const [me, pages, workflows] = await Promise.all([
          initialMe ?? api.get('me'),
          api.get('pages'),
          api.get('workflows'),
        ]);
        if (!alive) return;
        if (!initialMe) {
          await i18n.changeLanguage(me.locale);
          document.documentElement.lang = me.locale;
        }
        setData({ me, pages: pages.pages, domains: workflows.domains, problem: false });
      } catch (e) {
        if (!alive) return;
        if (e instanceof SignInRequired) { onSignInRequired(); return; }
        setData(d => ({ ...d, problem: true }));
        timer = setTimeout(() => load(failures + 1), pollDelay(failures));
      }
    }
    load(0);
    return () => { alive = false; clearTimeout(timer); };
  }, [api, initialMe, onSignInRequired, i18n]);

  // After the page editor writes: the pages read again, returned to the caller as well.
  const reloadPages = useCallback(async () => {
    const { pages } = await api.get('pages');
    setData(d => ({ ...d, pages }));
    return pages;
  }, [api]);

  return { ...data, reloadPages };
}

/**
 * @param {object} props
 * @param {{ get: (path: string, query?: object) => Promise<any> }} props.api
 * @param {object|null} props.me              GET /me, when main.jsx could read it
 * @param {() => void} props.onSignInRequired
 * @param {() => void} props.onSignOut
 */
export function App({ api, me, onSignInRequired, onSignOut }) {
  const route = useRoute();
  const data  = useShellData(api, me, onSignInRequired);
  return <Shell route={route} {...data} api={api} onSignInRequired={onSignInRequired} onSignOut={onSignOut} />;
}

/**
 * The page's title: the household's name for it, the domain's label, or the app's own word.
 * Null while the reads it comes from are outstanding.
 */
function usePageTitle(route, pages, domains) {
  const { t } = useTranslation();
  switch (route.page) {
    case 'householdPage':
      if (route.params.pageKey === NEW_KEY) return t('editor.newPage');
    // falls through
    case 'home': {
      const pageKey = route.page === 'home' ? HOME_PAGE_KEY : route.params.pageKey;
      return pages && (pages.find(p => p.pageKey === pageKey)?.title ?? t('pages.notFound'));
    }
    case 'domain':        return domains && (domains.find(d => d.domain === route.params.domain)?.label ?? t('pages.notFound'));
    case 'domains':       return t('pages.domains');
    case 'run':           return t('pages.run', { runId: route.params.runId });
    default:              return t('pages.notFound');
  }
}

/**
 * The shell drawn from its data — what App draws once the reads are in, and what the tests draw.
 * Settings is a dialog over the page it was opened from (or Home, from a deep link); the run
 * drawer (`?run=`) opens over any page.
 *
 * @param {object} props
 * @param {{ page: string, params: object, run: number|null, location: string, from: string|null }} props.route
 * @param {object|null} props.me
 * @param {object[]|null} props.pages
 * @param {object[]|null} props.domains
 * @param {boolean} props.problem
 * @param {{ get: (path: string) => Promise<any> }} props.api
 * @param {() => void} props.onSignInRequired
 * @param {() => void} props.onSignOut
 */
export function Shell({ route, me, pages, domains, problem, api, onSignInRequired, onSignOut, reloadPages }) {
  const { t, i18n } = useTranslation();
  const settings = route.page === 'settings' && SETTINGS_ENTRIES.includes(route.params.entry);
  const under    = settings ? route.from ?? '/' : route.location;
  const page     = settings ? { ...matchLocation(under), location: under } : route;
  const path     = page.location.split('?')[0];
  const title    = usePageTitle(page, pages, domains);
  const pageKey  = page.page === 'home' ? HOME_PAGE_KEY : page.page === 'householdPage' ? page.params.pageKey : null;
  const shown    = pageKey && pages?.find(p => p.pageKey === pageKey);
  const context  = useMemo(() => ({ api, domains, locale: me?.locale ?? i18n.language, timeZone: me?.timezone, onSignInRequired, reloadPages }),
    [api, domains, me, i18n.language, onSignInRequired, reloadPages]);
  const [run, setRun] = useState(null);     // the run the run page or the run drawer shows
  const where    = { language: i18n.language, locale: context.locale, timeZone: context.timeZone };
  const runId    = page.page === 'run' ? Number(page.params.runId) : null;
  const phone    = useIsPhone();
  const session  = route.mindsEye ?? page.mindsEye ?? null;   // the session her region is open on
  const [collapsed, setCollapsed] = useState(() => readCollapsed(storage()));
  const [phoneOpen, setPhoneOpen] = useState(false);
  const width = useRegionWidth(storage);
  const openSession = sessionId => replace(withSession(route.location, sessionId));
  const collapse    = value => { setCollapsed(value); writeCollapsed(storage(), value); };

  useEffect(() => { if (session) setCollapsed(false); }, [session]);

  // The page editor (§4.2.1): the draft it opened on, for the page it belongs to. /p/new opens on a
  // page not yet written — a copy of a domain page with ?from=<domain>.
  const isNew   = page.page === 'householdPage' && page.params.pageKey === NEW_KEY;
  const from    = isNew ? new URLSearchParams(page.location.split('?')[1] ?? '').get('from') : null;
  const [editor, setEditor] = useState(null);   // { for: pageKey | location of /p/new, initial }
  const editKey = isNew ? page.location : pageKey;
  const editing = editor && editor.for === editKey ? editor : null;
  // Left for another page (the person chose to drop the changes): the draft goes with it.
  useEffect(() => { if (editor && editor.for !== editKey) setEditor(null); }, [editor, editKey]);
  useEffect(() => {
    if (!isNew || !pages || editor?.for === editKey) return undefined;
    if (!from) { setEditor({ for: editKey, initial: newDraft(pages) }); return undefined; }
    let live = true;
    const domain = domains?.find(d => d.domain === from);
    if (!domain) return undefined;
    api.get(`domains/${encodeURIComponent(from)}`).then(
      body => { if (live) setEditor({ for: editKey, initial: domainCopy(domain, body.sources ?? [], t('workflow.domainPanel'), pages) }); },
      e => { if (e instanceof SignInRequired) onSignInRequired(); else if (live) setEditor({ for: editKey, initial: newDraft(pages, { title: domain.label }) }); },
    );
    return () => { live = false; };
  }, [isNew, from, pages, domains, editKey, editor, api, onSignInRequired, t]);
  const editPage = async fresh => {
    const latest = (fresh ?? pages).find(p => p.pageKey === pageKey);
    if (latest) setEditor({ for: pageKey, initial: draftOf(latest, fresh ?? pages) });
  };
  const editorProps = editing && {
    initial: editing.initial, page: isNew ? null : shown, pages, context,
    onSaved: async key => { await reloadPages(); setEditor(null); if (isNew) replace(pagePath(key)); },
    onDiscard: () => { setEditor(null); if (isNew) back(); },
    onReread: async () => editPage(await reloadPages()),
    onDeleted: async () => { await reloadPages(); setEditor(null); navigate('/'); },
  };

  useEffect(() => {
    document.title = title ? `${title} · ${t('app.name')}` : t('app.name');
  }, [title, t]);

  return (
    <div className="app">
      <TopBar route={page} title={title} pages={pages} domains={domains}>
        <NeedsYou api={api} path={path} onSignInRequired={onSignInRequired} />
        <Link to="/settings/profile" state={{ from: under }} className="ib" aria-label={t('settings.title')} title={t('settings.title')}>
          <GearIcon />
        </Link>
      </TopBar>
      {problem && <div className="banner" role="alert">{t('errors.retrying')}</div>}
      <NewBuild />
      <div className="body">
      {!phone && (collapsed ? (
        <aside className="region collapsed">
          <button type="button" className="strip" onClick={() => collapse(false)} aria-label={t('mindsEye.expand')} title={t('mindsEye.expand')}>
            <span aria-hidden="true">»</span><span className="name" aria-hidden="true">{t('mindsEye.name')}</span>
          </button>
        </aside>
      ) : (
        <aside className="region" aria-label={t('mindsEye.name')} style={{ flexBasis: width.value }}>
          <div className="region-head">
            <h2>{t('mindsEye.name')}</h2>
            <button type="button" className="ib" onClick={() => collapse(true)} aria-label={t('mindsEye.collapse')} title={t('mindsEye.collapse')}>«</button>
          </div>
          <MindsEyeRegion context={context} sessionId={session} onOpen={openSession} />
          <RegionHandle width={width} />
        </aside>
      ))}
      <main className="main">
        <ErrorBoundary key={page.location} name={`page ${page.location}`}
          fallback={(message, retry) => (
            <Failed lead={t('failed.page')} message={message}>
              <p><button type="button" className="btn sm" onClick={retry}>{t('panel.retry')}</button></p>
            </Failed>
          )}>
        {title === null && <p className="muted">{t('shell.loading')}</p>}
        {title !== null && !editing && (
          <div className="pagehead">
            <h1>{runId && run?.runId === runId ? runName(run, where) : title}</h1>
            {shown && (
              <button type="button" className="ib" onClick={() => editPage()} aria-label={t('editor.editPage')} title={t('editor.editPage')}>
                <PencilIcon />
              </button>
            )}
            {page.page === 'domain' && domains?.some(d => d.domain === page.params.domain) && (
              <button type="button" className="ib" onClick={() => navigate(`/p/new?from=${encodeURIComponent(page.params.domain)}`)}
                aria-label={t('editor.copyDomain')} title={t('editor.copyDomain')}>
                <CopyIcon />
              </button>
            )}
          </div>
        )}
        {editing && <PageEditor {...editorProps} />}
        {isNew && !editing && <p className="muted">{t('shell.loading')}</p>}
        {runId && (
          <div className="panel w-full">
            <RunThread key={runId} runId={runId} context={context} onRun={setRun} />
          </div>
        )}
        {page.page === 'domain' && domains?.some(d => d.domain === page.params.domain) && (
          <div className="panels">
            <WorkflowPanel key={page.params.domain} panel={{ id: 'workflows', width: 'full', config: { domain: page.params.domain } }}
              title={t('workflow.domainPanel')} context={context} />
          </div>
        )}
        {page.page === 'domain' && domains?.some(d => d.domain === page.params.domain) && (
          <DomainRecords key={page.params.domain} domain={page.params.domain} context={context} />
        )}
        {!editing && shown && shown.panels.length > 0 && <PageBody pageKey={shown.pageKey} panels={shown.panels} context={context} />}
        {!editing && shown && shown.panels.length === 0 && <p className="muted">{page.page === 'home' ? t('pages.homeEmpty') : t('editor.noPanels')}</p>}
        {page.page === 'domains' && domains && (
          <div className="panel">
            <MenuList items={domainItems(domains)} currentKey={null} onPick={() => {}} />
          </div>
        )}
        {page.page === 'notFound' && <p><Link to="/">{t('pages.goHome')}</Link></p>}
        </ErrorBoundary>
      </main>
      </div>
      <PhoneTabs route={page} pages={pages} domains={domains}>
        <button type="button" aria-current={phone && (phoneOpen || session) ? 'true' : undefined} onClick={() => setPhoneOpen(true)}>{t('mindsEye.name')}</button>
      </PhoneTabs>
      {phone && (phoneOpen || session) && (
        <Drawer title={t('mindsEye.name')} onClose={() => { setPhoneOpen(false); if (session) openSession(null); }}>
          <MindsEyeRegion context={context} sessionId={session} onOpen={openSession} />
        </Drawer>
      )}
      {page.run && (
        <Drawer title={run?.runId === page.run ? runName(run, where) : t('pages.run', { runId: page.run })} onClose={() => navigate(path)}>
          <p className="ptools"><Link to={`/runs/${page.run}`}>{t('run.openPage')}</Link></p>
          <RunThread key={page.run} runId={page.run} context={context} onRun={setRun} />
        </Drawer>
      )}
      {settings && (
        <Settings entry={route.params.entry} me={me} from={route.from} onSignOut={onSignOut}
          onClose={() => (route.from ? back() : replace('/'))} />
      )}
    </div>
  );
}

/** The site itself failed while it drew (§9): its error, and a reload — what is saved is kept. */
export function AppFailed({ message }) {
  const { t } = useTranslation();
  return (
    <main className="signin">
      <h1>{t('app.name')}</h1>
      <Failed lead={t('failed.app')} message={message}>
        <button type="button" onClick={() => window.location.reload()}>{t('shell.reload')}</button>
      </Failed>
    </main>
  );
}

/** A sign-in that came back refused or unmatched (§9). */
export function SignInProblem({ onSignIn }) {
  const { t } = useTranslation();
  return (
    <main className="signin">
      <h1>{t('app.name')}</h1>
      <p role="alert">{t('signIn.problem')}</p>
      <button type="button" onClick={onSignIn}>{t('signIn.again')}</button>
    </main>
  );
}
