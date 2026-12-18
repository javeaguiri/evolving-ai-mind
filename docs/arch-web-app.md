# evolving-mind-ai — Web App Design
<!-- Copyright (c) 2026 Javea Guiri. All rights reserved. -->
<!-- Licensed under the GNU Affero General Public License v3.0 (AGPL-3.0). -->
<!-- See LICENSE file in the project root for full license terms. -->

Version: 0.17
Status: **Approved — Sprint 14 AC0 (Javear, 2026-10-31); v0.13 the page editor (Javear, 2026-12-01); v0.6 on Javear's direction, 2026-11-15; v0.7 token storage decided at Sprint 17 scoping, v0.8 `GET /me` and domain labels in Phase 0, v0.9 the infrastructure plan — `WebApiFunction` HTTP only, access token by scope, TOTP first (Javear, 2026-11-15).**
The four platform choices in §1 were accepted tentatively (Javear, 2026-10-22: "go tentatively with
the suggestions").
Last updated: 2026-12-13 (v0.17, Sprint 23 — a long list is the surfaces' to page: a long pick-several field paged by Slack with its picks kept as the gate's draft and listed whole on the web with its picks above, a long single-pick list paged by Slack, each page click on the workflow queue (§5.4); back from a document to the same place in the grid (§6.2.3))
Previously: 2026-12-06 (v0.16, Sprint 22 — a long text two lines in a grid, its column fitted to its text; a column widened by its heading's edge on desktop (§6.2.2))
Previously: 2026-12-05 (v0.15, Sprint 22 design — Novia's `propose_page_change` writes a page whole through the editor's save, and her region draws a page she changed again (§2.3, §4.5))
Previously: 2026-12-05 (v0.14, Sprint 21 close — a workflow panel's runs read on as scrolled (§4.3); *Copy to a new page* a copy icon beside a domain page's title (§4.4); a long text opened by its length, not its type (§6.1))
Previously: 2026-12-01 (v0.13, proposed for Sprint 21 — the page editor: a page edited live where it is drawn, saved as one version (§4.2.1); `PUT`/`DELETE /pages/{pageKey}` and a page's place in the menu (§3.2); the database where pages live, `household/pages.json` pulled from it (§2.3); *Copy to a new page* (§4.4))
Previously: 2026-11-29 (v0.12, Sprint 20 — a grid sorted and filtered by the viewer, on the server (§6.2.1))
Previously: 2026-11-28 (v0.11, Sprint 20 — a column's display in the registry: `label`, `hidden` and the formats, from `household/display.json` (§6.3.1–§6.3.3); a new row's values from the edit policy's `defaults` (§6.4.1))
Previously: 2026-11-17 (v0.10 — Phase 0 built, Sprint 17: a grid split at each `group`, a subheading over its own table (§5.2, decision K); `followup_prompt` drawn as Slack draws it (§5.2); a records column's `label` and `format` (§4.2); menus from data (§13); §7.2's code layout as built)
Previously: 2026-11-15 (v0.6 — a records panel names its source, not a widget: grid, list and document are views the viewer switches between without changing the panel's config; chart, metric and report stay widgets, on a summary panel. §2.3, §4.2, §4.4, §6.2, §6.3, §10)
Previously: 2026-10-31 (v0.5, on Javear's review of v0.4 — the navigator becomes Pages, Domains and Activity menus across the top bar; Novia moves to the left; 🏠 always goes Home; Phase 0 draws the household's own pages read-only, with every widget but `form`; a session's topic is set only from its panel)
Previously: 2026-10-31 (v0.4 — console layout, pages of panels, widgets as data views, renderer-owned ceilings)
Previously: 2026-10-30 (v0.3 — ☰ menu, labelled runs, Novia separate; §2.4 run labels)
Previously: 2026-10-25 (v0.2 — pages of widgets, one Ask, ⚙ for the machinery; §2.3 `PGC_Page`)

**Page editor mock-up (v0.13):** <https://claude.ai/artifact/Nw4s5J6YTqmhKwRekiY1wW> — §4.2.1 clickable, desktop and
phone; source `docs/web-app-mockup/page-editor-v0.13.html`.

**Working mock-up (v0.6):** <https://claude.ai/artifact/V13D3yERqnvQDkm8Xsuu8z> — the wireframes for
this document, clickable, with a P0/P1 and a desktop/phone switch; source
`docs/web-app-mockup/console-v0.6.html`. Private until shared from its Share menu. The v0.2 mock-up
(<https://claude.ai/artifact/CiBwcLPCVTH3YfKt85L1ro>) is kept as a record.

This document takes `docs/arch-home-brain.md` §4 (product direction, v0.1) to buildable depth for
**Phase 0** and **Phase 1**. The Home Brain document keeps the product direction, the edit policy
(§4.8) and the tenancy model (§5); this one owns how the web app is built.

---

## 1. Platform

| Concern | Design (tentative) |
|---|---|
| **Hosting** | Static single-page app in a private S3 bucket behind **CloudFront** (origin access control). CloudFront has a second origin, the existing REST API, for the path `/api/v1/ui/web/*` — the site and its API share one origin, so the browser makes no cross-origin call and needs no CORS. All of it is declared in `template.yaml` |
| **Reaching PROC** | A new Lambda, **`WebApiFunction`** (EXP), behind `/api/v1/ui/web/{proxy+}`. It is to the web what `SlackbotFunction` is to Slack, and HTTP only: every route calls its PROC route with the internal API key and `x-principal-user` set to the token's `sub`. Starting a run and answering a gate enqueue their SQS messages inside PROC (`POST /proc/runs`, `POST /proc/gates/{runId}/responses`), so the function holds no queue. **The browser never holds the internal key** |
| **Sign-in** | An **Amazon Cognito user pool** with managed login: authorization code flow with PKCE, a public app client (no secret), self-sign-up off, users created by the administrator, on the Essentials tier that managed login needs. TOTP is the second factor in Phase 0; passkeys join with Settings › Security (Phase 1). The web routes carry `ApiKeyRequired: false` and a **Cognito authorizer** on API Gateway that requires the scope `aws.cognito.signin.user.admin` — so only an access token passes, never an ID token — the same scope `GetUser` needs for `/me`'s name and email; the user's identity is the token's `sub`, never a request field. Refresh tokens rotate. The access token is held in memory and the refresh token in `localStorage`, behind the CloudFront Content Security Policy (§11) |
| **Framework** | **React**, written as `.jsx` and bundled by **esbuild** — the bundler the Lambdas already use. Markdown from `/proc` is rendered by `react-markdown` with `remark-gfm` (tables). Every user-visible string goes through `react-i18next` message catalogs (ICU MessageFormat) from the first component (§13). No component library; the editable grid is built from native inputs |
| **Result delivery** | **Polling** `GET /inbox?after=<cursor>`: a short interval while a run the user started or answered is in flight, a long one when idle, paused while the tab is hidden. A question that arrives while its run still reads as working is read from `GET /gates/{runId}` at once, not at the next interval. A WebSocket is a Phase 1 option taken only if the delay is felt in use |

Final decisions hold: ESM `.mjs` for every Lambda, esbuild, the shared `LambdaExecutionRole`,
Lambdas outside the VPC, SSM `String` parameters. The Cognito pool and client ids reach the app as
build-time configuration; they are not secrets.

### 1.1 Components

```
 Browser — React SPA (static, from CloudFront)
   │  same origin: /api/v1/ui/web/*  (Authorization: Bearer <Cognito access token>)
   ▼
 CloudFront ──► S3 (index.html, app bundle)
   │
   └──► API Gateway  /api/v1/ui/web/{proxy+}   Cognito authorizer, no API key
          │
          ▼
        WebApiFunction  EXP ─── HTTP + internal key ──► ProcFunction  PROC ──► ServFunction ──► PostgreSQL
                                                             │
                                                             ├── SQS WorkflowQueue (execute_top, resume_gate)
                                                             └── every message to a person:
                                                                 PGC_UiMessage row (all providers)
                                                                 + SlackResultsQueue (provider 'slack' only)
```

| Code | Location |
|---|---|
| SPA source | `src/ui/web/app/` (`.jsx`), built to `dist/web/` by an esbuild script |
| `WebApiFunction` | `src/ui/web/api/` — `handler.mjs`; `routes.mjs`, the allow-list of §3.1's operations; `proc-client.mjs`, every call upstream; `me.mjs`, PROC joined with Cognito; `inbox.mjs`, the `WORKFLOW_ERROR` summary |
| Shared experience-layer rules | The `number` field rule in `src/shared/number-rule.mjs`, which PROC applies too; the `WORKFLOW_ERROR` summary in `src/ui/shared/workflow-error.mjs`; the `EMPTY_OPTION_VALUE` convention moves to `src/ui/shared/` from `src/ui/slackbot/form-fields.mjs` with the web's first `select`. Slack and the web validate a form and summarise a failure identically |
| PROC read endpoints | `src/proc/gates.mjs`, `src/proc/inbox.mjs` |
| Site deploy | `dev_scripts/deploy-web.mjs` — build, `aws s3 sync`, CloudFront invalidation. `sam deploy` does not ship the site |

---

## 2. Data

### 2.1 `PGC_UiMessage` — the inbox

Every message PROC sends a person is written here, for **every** provider. For Slack it is also
enqueued to the results queue as today; for the web the row **is** the delivery.

| Column | Type | Notes |
|---|---|---|
| id | bigserial PK | The inbox cursor |
| provider | text | `slack`, `web` |
| channel | text | Slack channel, or the web user's `sub` |
| thread_id | text | Slack thread ts. Null for a web run's message: the run is its own thread, named by `workflow_run_id` |
| workflow_run_id | integer | Nullable, no FK — runs are purged independently |
| message_type | text | `HUMAN_GATE`, `HUMAN_NOTIFICATION`, `WORKFLOW_ERROR`, `GATE_ANSWERED` |
| payload | jsonb | The message exactly as enqueued — markdown text, or `gate_type` + `dialog` |
| created_at | timestamptz | |

`enqueueCallback` (`sqs-callback.mjs`) becomes the single delivery point: write the row through
SERV, then enqueue to `SYSSQSSlackResults` when `callback.provider` is `slack`. A run with no
callback (a scheduled run) writes nothing; its gates still appear in 🔔 Needs you (§3.1), which reads
runs, not the inbox.

### 2.2 Gate identity — `gate_id`

A gate is answered by **run and gate**, never by run alone. Today `resumeGate` accepts any answer
while the run is `awaiting_human_gate`, so a stale answer to gate A is applied to gate B once the
run has moved on. With two providers this stops being rare: a gate answered on the web leaves the
Slack message's buttons live.

- When a `human_gate` frame is pushed, it gets a `gate_id` (a UUID).
- `buildDialog` returns it on the `dialog`; Slack's buttons carry it in their value; the web's
  response carries it in the body.
- `resumeGate` refuses an answer whose `gate_id` differs from the top frame's, as it refuses one
  for a run no longer awaiting. A Slack button posted before this change carries no `gate_id` and
  is accepted as today.

This is an Execution change in `run-workflow.mjs`, `step-executor.mjs`, `callback.mjs` and
`interactive.mjs`.

### 2.3 `PGC_Page` — the household's pages

One row per page version, as `PGC_Workflow` keeps its versions. An evolving artifact (§4.2): written
by the user from the page editor (§4.2.1, `PUT /pages/{pageKey}`) or by Novia's gated
`propose_page_change` — the page whole, through the editor's own save, written `created_by
'novia'`; her data tools refuse `PGC_Page` (`arch-minds-eye.md` §4.2). Deleting a page removes every version of it. The system seed holds only a
generic, empty Home.

**The database is where pages live.** `household/pages.json` (committed, outside the system seeds)
is their record, written from the database by `dev_scripts/pull-page.mjs`, each page with the
`version` it was pulled at — so a page naming the household's domains never enters system code or
seed data. `dev_scripts/upsert-page.mjs` still writes from it, and refuses a page whose live
version is newer than the file's: a page edited on the web is never overwritten from an older file.

| Column | Type | Notes |
|---|---|---|
| id | serial PK | |
| page_key | text | Stable identity across versions; the `{pageId}` in `/p/{pageId}` |
| version | integer | Unique with `page_key`; the latest is drawn |
| title | jsonb | A string or a language map (§13) |
| position | integer | Position in the *Pages* menu; Home is `0` |
| panels | jsonb | Ordered `[{ id, kind, width, title?, config }]`; `kind` is `workflow`, `records`, `summary` or `minds_eye` (§4.2). A records panel's `config` names its `source` (a table or view) or its `entity`, optionally the `view` it opens on, and the views' options; a summary panel's names its `source` (or `workflow`), its `widget` and that widget's options |
| created_by | text | `seed`, `user` (the editor or `upsert-page.mjs`), `novia` |
| created_at | timestamptz | |

A panel's `config` is validated on write against its kind's schema — for a records panel, the union
of its source's fitting view types' options; for a summary panel, its widget type's — as L0
validates a step against its `PGC_StepType` contract; an unknown kind, view, widget or key is
refused, not stored.

### 2.4 Run labels

A run is listed by what it was about — *Mercadona · 17 Oct* — not by its id or start time (§4.3).

- **Declared by the workflow**, as `display.run_label` (§6.3): a template in the engine's `{{…}}`
  syntax over the run's `local_state`. An evolving artifact — Novia writes it when she builds or
  fixes a workflow; a system workflow declares none.
- **Resolved by the engine.** After each step, `run-workflow.mjs` resolves the template with
  `template-resolver.mjs`; once every token resolves, the result is written to
  `PGC_WorkflowRun.label` and not resolved again. The engine substitutes and never formats: a value
  meant for people (a date, an amount) is prepared by the workflow, in a `js_transform`, as all
  formatted content is.
- **Fallback.** A run with no label yet, or whose workflow declares none, is shown as the workflow's
  `display.label` and its start date, formatted by the app in the user's locale.

This is an Execution change in `run-workflow.mjs` and a column on `PGC_WorkflowRun`
(`arch-data.md` §4.3.7).

### 2.5 Session topics

A Novia panel (§4.2) lists the sessions on one topic, so a session carries one:
`PGC_Session.topic`, text, nullable.

- **Named by the panel.** A Novia panel's config names its topic as a `domain` of the registry or as
  free text (`topic`), one of the two. A domain is preferred: it stays the same when the panel or
  page is renamed, and two panels naming it share its sessions. The session's `topic` holds the
  domain's name or the text.
- **Set only from the panel.** *New* in a Novia panel starts a session on the panel's topic, and
  the user keeps that conversation on the topic. Nothing else writes the column.
- **A session begun elsewhere** — her region, Slack — has no topic. It is listed in her region by
  its first message, and in no Novia panel.

Phase 1; a column on `PGC_Session` (`arch-data.md` §4.3.7).

### 2.6 A workflow's latest output

A `report` widget (§4.2) shows the output of a workflow's latest **completed** run: the payload of
that run's last `HUMAN_NOTIFICATION` in `PGC_UiMessage`, whichever provider ran it, with the run's
label and completion time. Nothing new is stored — the inbox already holds every message — so the
report outlives the run, and ↻ Refresh is an ordinary new run (§4.3). Inbox retention (§12) must keep
the latest completed run's messages for every workflow a report names.

---

## 3. API surface

All under `/api/v1/ui/web/`, JSON, `Authorization: Bearer`. Spec-first in `docs/openapi.yaml` before
implementation. Errors are `{ error: { code, message, fields? } }`. A call to PROC, or to Cognito
for `/me`, that fails without an error code — a timeout, a Lambda error, a bare 5xx — is `502
upstream_unavailable`, the error behind §9's *Offline / API failure* banner; a 5xx PROC names, such
as `pages_truncated`, keeps its own code.

### 3.1 Phase 0

| Method and path | Request | Response | Behind it |
|---|---|---|---|
| `GET /gates` | — | `200 { gates: [{ runId, gateId, workflowName, gate_type, dialog, provider, waitingSince }] }`, oldest first | `GET /proc/gates`: runs at `awaiting_human_gate` (explicit `columns`), each top frame rebuilt with `buildDialog`. Every provider, scheduled runs included |
| `GET /gates/{runId}` | — | `200` one gate as above, or `404 gate_not_waiting` | Same read, one run |
| `POST /gates/{runId}/responses` | `{ gateId, action, formValues?, inputValue?, listGroup?, selectedValue? }` | `202 { runId }`; `409 gate_moved` when `gateId` is not the waiting gate; `422 invalid_fields` with `fields` when a `number` field fails the shared rule — the run is not resumed | Validates, then enqueues `WORKFLOW_STEP resume_gate` with the run's own callback — the answer never re-points a run at another provider |
| `GET /inbox` | `?after=<id>&run=<id>&limit=` | `200 { messages: [...], cursor }` | `GET /proc/inbox`: the user's web messages, plus every message of runs the user answered from the web |
| `POST /runs` | `{ workflow }` | `202 { runId }`; `403 household_required`; `404 workflow_not_found` | `POST /proc/runs`: starts the latest version of the named domain workflow — no intent classification; a system workflow (`domain` null) is not startable by name — with `triggered_by: 'web'` and `callback: { provider: 'web', channel: <sub> }`, `locale` joining it with the profile (§13). The run (§4.3) is its thread, so the callback carries no `threadId` |
| `GET /runs` | `?workflow=&domain=&status=&limit=&before=` | `200 { runs: [{ runId, workflowName, label, status, startedAt }], cursor }`, newest first | `GET /proc/runs`: `PGC_WorkflowRun` with explicit `columns`; `label` per §2.4. Feeds workflow panels and the run list in 🔔 |
| `GET /pages` | — | `200 { pages: [{ pageKey, version, title, position, panels }] }`, latest version of each, `title` resolved to the caller's locale | `GET /proc/pages`. Feeds the *Pages* menu and every household page |
| `GET /sources/{source}/rows` | `?filter=&order_by=&columns=&limit=` | `200 { columns: [{ name, type }], rows }` | A records or summary panel's read (§4.2): the PROC `records` read of a registered table or view, read-only in Phase 0 |
| `GET /outputs/{workflow}` | — | `200 { runId, label, completedAt, payload }`; `404 no_output` before the first completed run | A `report` widget's read (§2.6): `GET /proc/outputs/{workflow}` |
| `GET /workflows` | — | `200 { domains: [{ domain, label, labelFallback?, workflows: [{ name, label, labelFallback?, description }] }] }` | `GET /proc/workflows`: the *Domains* menu and each domain page's workflow panel in Phase 0 — the `workflows` part of §3.2's `GET /domains`. Labels from `display.label` of `PGC_DomainHelp` and `PGC_Workflow`, resolved as §13 says |
| `GET /me` | — | `200 { name, email, roles, locale, timezone }` | `GET /proc/me` — the principal's `roles`, and `locale` and `timezone` from the user's profile, defaulting to the household's (SSM `household-locale`, `household-timezone`; §13) — joined with `name` and `email` from Cognito (`GetUser` with the request's token). No profile is stored in Phase 0, so the household's apply |

`WORKFLOW_ERROR` reaches the browser summarised by `WebApiFunction`, as `callback.mjs` summarises it
for Slack; the summary function is shared, not copied.

### 3.2 Phase 1

**Navigation is data.** `GET /domains` returns what the *Domains* menu and a domain page draw, already resolved to the caller's locale (as a `dialog` is):

```json
{ "domains": [
  { "domain": "budgets_expenses", "label": "Budgets and expenses", "icon": "wallet", "order": 20,
    "workflows": [
      { "name": "manage_budget", "label": "Edit the budget", "description": "One month's amounts in a grid" }
    ] } ] }
```

`label`, `description`, `icon`, `order` and visibility come from the `display` metadata of
`PGC_DomainHelp` and `PGC_Workflow` (§6.3). Listed: the domain's workflows with `display.menu` not
`false`; system workflows (`domain: null`) never. Sorted by `order`, then by `label` with
`Intl.Collator` in the user's locale. `?labels=all` returns the full language maps instead — for an
editor of labels, never for drawing.

**Pages and panel data.** The page editor's writes (§4.2.1), each checked by `pageProblems` against
the live registry — the same check `upsert-page.mjs` runs, one registry read in PROC shared by both.

| Route | Body / query | Answers | Notes |
|---|---|---|---|
| `PUT /pages/{pageKey}` | `{ baseVersion?, title, panels, after? }` | `200 { pageKey, version }` | Without `baseVersion`, creates the page (`409 page_exists` if the key is taken); with it, writes the next version (`409 page_moved` naming the latest when `baseVersion` is not). `422 invalid_page` with `problems: [{ panel?, message }]` — `panel` the `id` of the panel it is on, absent for the page's own title or key — every problem, nothing written. `created_by` `user`. `after`: the `pageKey` the page follows in the *Pages* menu — `home` for first after Home; absent keeps its place, and a new page goes last. Home's place is always `0` and it takes no `after` |
| `DELETE /pages/{pageKey}` | `?baseVersion=` | `200 { pageKey, versions }` | Removes **every version** of the page. `403 not_deletable` for Home; `409 page_moved` when the page moved past `baseVersion`; `404` when there is no such page |

**A page's place.** `position` is a whole number, Home `0`, every other page spaced from it. PROC
turns `after` into a position between the page named and the next; when no whole number lies
between them it first spaces the other pages' positions out again, on their latest rows, in place —
a page's place in the menu is not its content, so a move writes no version of the pages it passes. `GET /sources/{source}/rows` (§3.1) gains the registry's
edit policy and `display` metadata — the same read as a domain page, so a panel sees nothing a
domain page could not — and a grid's edits save through §6.4. A Novia panel reads
`GET /minds-eye/sessions?topic=`.

Adds `arch-home-brain.md` §4.7's remaining resources — `GET /domains`, `/domains/{domain}/schema`,
`/domains/{domain}/records[/{id}]`, `GET /runs/{runId}` (one run's steps, for Activity), the Novia
session resources, and the edit resources under the §4.8 edit policy — with the grid's batch save and the
document's entity save (§6.4).

---

## 4. Pages and navigation

**Two modes, as `arch-home-brain.md` §4.1 sets them.** In **Navigate** the app looks into the data
layers and lets the user change data more directly than Slack can — laid out by the app from REST
JSON and the registry. In **Execute** a workflow or a Novia conversation is stepped through as it is
in Slack: the backend pushes markdown and gates, and the app displays them. A page holds both, in
separate panels — never a workflow's questions spread across a page.

### 4.1 The shell

```
Desktop
┌──────────────────────────────────────────────────────────────────────────────────────────┐
│ 🏠  Pages ▾   Domains ▾   Activity ▾        [ Run a workflow…           ]   🔔 1   🧠   ⚙ │
├────────────────┬─────────────────────────────────────────────────────────────────────────┤
│ NOVIA        « │  Money                                                     Edit page    │
│ Shopping list  │  ┌ Spending by category ───────── ⓘ ┐ ┌ Budget ────────────────── ⓘ ┐ │
│ Stock alerts   │  │ ▇▇▇▇▇▇ Groceries                 │ │ [ Edit the budget ]         │ │
│ + New          │  │ ▇▇▇▇ Transport                   │ │ ▸ October · 4 edits         │ │
│ ────────────── │  │ ▇▇ Eating out    (click a bar)   │ │ ▸ September                 │ │
│ You: why is …  │  └──────────────────────────────────┘ └─────────────────────────────┘ │
│ Novia: …       │  ┌ Grocery list ───────────────────────────── ↻ Refresh ─ ⓘ ┐         │
│                │  │ Milk ×2 · Bread · Olive oil                               │         │
│ [ message… ]   │  │ Updated 17 Oct, from Manage inventory                     │         │
│                │  └───────────────────────────────────────────────────────────┘         │
└────────────────┴─────────────────────────────────────────────────────────────────────────┘

  Pages ▾ open             Domains ▾ open
  ┌──────────────┐         ┌──────────────────┐
  │ ● Home       │         │ Budgets and exp… │
  │   Money      │         │ Inventory        │
  │   Inventory  │         │ Recipes          │
  │ ──────────── │         │ ──────────────── │
  │ + New page   │         │ See all…         │
  └──────────────┘         └──────────────────┘

Phone
┌────────────────────────┐
│ 🏠 Money    🔔 1  🧠  ⚙ │
├────────────────────────┤
│ Spending by category   │
│ ▇▇▇▇▇▇ ▇▇▇▇ ▇▇         │
│ Budget                 │
│ [ Edit the budget ]    │
│ ▸ October · 4 edits    │
│ Grocery list        ↻  │
├────────────────────────┤
│ Pages Domains Activity │
│         Novia          │
└────────────────────────┘
```

Page, domain and panel names above are illustrative; all of them are data.

| Control | Contents |
|---|---|
| **🏠** | Always goes to Home; it does nothing else |
| **Pages ▾** | Home, then the household's own pages in their `order`, then *+ New page* (Phase 1) |
| **Domains ▾** | Every domain from the registry, each opening its domain page (§4.4) |
| **Activity ▾** | Runs, Schedules, Memory (Phase 1) |
| **The three menus** | Open on hover **and** on click — a tablet has no hover; Escape or a click outside closes them. The menu of the section the user is in stays highlighted. A long list scrolls and ends with *See all…*, which opens the full list as a page. On a phone they are the *Pages*, *Domains* and *Activity* tabs, each opening a sheet |
| **Command bar** | Phase 1. Free text that starts a workflow — the web's `/mind`, sent as `CLASSIFY_INTENT`; the run opens in the run drawer (§4.3). It never reaches Novia, who has her own region |
| **🔔 Needs you** | The count of questions waiting on a person, across every run and provider, shown only when there are some. Opens the list; each item opens the question **inside its run** (§4.3) |
| **🧠 Help** | What the brain can do and how pages are built (§4.6) |
| **⚙ Settings** | The user's own settings (§4.7) |
| **Page body** | The page's title at its head — where the user is, with no side menu to say so — and *Edit page*, a pencil beside it (Phase 1, §4.2.1); then its panels in a responsive grid; each panel declares a width (`1/3`, `1/2`, `2/3`, `full`). The grid follows the page's own width, not the window's, so widening Novia narrows it: a narrow page draws thirds as halves and stacks halves; a phone stacks them all in order, full width |
| **Novia** (left) | Her sessions and the open conversation (§4.5). **«** collapses her to a strip and the page widens into the space; her edge is dragged to widen or narrow her, between 280 px and 60% of the window (double-click for the usual width); she collapses on her own while a run needs the full width, and reopens when it ends. Open or collapsed, and her width, are remembered on the device. The *Novia* tab on a phone. Phase 1 — in Phase 0 the page has the full width |

### 4.2 Pages, panels and widgets

Two levels. **A page holds panels; a panel holds what its kind allows.** The user never assembles
widgets into panels: adding a panel is one choice — what it is about — and then, for a summary,
which one.

| Term | What it is | Code or data |
|---|---|---|
| **Page** | A title and an ordered list of panels | Data — a `PGC_Page` row (§2.3), an evolving artifact |
| **Panel** | The frame on a page: title, width, ⓘ, *Ask Novia about this*, and one **kind** | The kinds are system code; which panels a page has, configured how, is data |
| **View** | One way of showing a records source's rows — grid or document. A records panel offers every view that fits its source, and the viewer switches between them | A view type is system code — a React component and its options schema — the rule `step-executor.mjs` follows for step types |
| **Widget** | A summary of a source — a chart, a metric or a report. A summary panel shows exactly one | System code, as a view type is |

**Panel kinds.**

| Kind | About | Shows | Config | Phase |
|---|---|---|---|---|
| **Workflow** | One workflow, or every workflow of a domain | A *Start* button per workflow (its `display.label`); its runs by **run label** (§2.4), newest first; the active run stepped through in place (§4.3). With `show_output`, the latest output as a `report` widget above the runs | `workflow` or `domain`, `limit`, `show_output` | 0 |
| **Records** | A table, view or entity of a domain | Its rows in one view at a time, with the **view switch** in the panel's header | `source` (a table or view) or `entity`, `view` (the one it opens on), the views' options | 0, read-only |
| **Summary** | A table or view, or a workflow's latest output | Exactly one widget | `source` (or `workflow` for a report), `widget`, the widget's options | 0 |
| **Novia** | A topic — a domain, or free text | Her sessions on that topic (§2.5), most recently active first; opening one continues it in the panel; *New* starts a session on the topic | `domain` or `topic` | 1 |

**The view switch.** The views are renderings of the same rows, so choosing one is the viewer's
choice, not the page's: the switch never writes a new page version, and the panel's config is the
same whichever view is showing. The switch offers only the views that fit the source, and a panel
opens on its config's `view`, else the source's `display.view` (§6.3), else `grid`. The viewer's
last choice is remembered per panel, per viewer — in the browser in Phase 0 — and never stored on
the page.

**Reading on.** A records panel reads a page of rows (its `limit`, else 100) and scrolls inside
itself. As the end of what it holds comes into view it reads the next page and adds it, until
the source has no more; *Show more* at the end does the same from the keyboard, and tries again
when a page was refused. Pages are read by `offset`, in the panel's order ended on `id` where the
source has one, so no row is repeated or skipped.

**View types.**

| View | Fits | Shows | Options | Phase |
|---|---|---|---|---|
| `grid` | Table, view or entity (its root rows) | A spreadsheet, editable where the edit policy allows; an optional totals row (§6) | `columns`, `filter`, `order_by`, `limit` | 0 read-only, 1 editable |
| `document` | Table or entity — one record at a time | One record as a form, child collections inline beneath it (§6.2); a record picker above | `picker_column` | 1 |

**One config serves every view.** `filter`, `order_by` and `limit` are shared; a key only one view
reads (`picker_column`) is ignored by the others; `title_column` names the column that titles a
record wherever one is shown alone. **No view requires an option:** each falls back to the
registry — `columns` to the table's own, `title_column` and `picker_column` to its label column
(`pickLabelColumn`) — so switching never lands on a view that cannot draw. A grid naming two or
three `columns` gives the compact rows a phone needs. What
belongs to the data rather than to a view — column labels, `format`, `total`, `order_by`,
`default_filter` — lives in the registry's `display` (§6.3), so every view of the source agrees.

**Widget types.**

| Widget | Source | Shows | Options | Phase |
|---|---|---|---|---|
| `chart` | Table or view | Bars, a line or a pie; click-through (below) | `kind`, `category_column`, `value_columns`, `filter` | 0 |
| `metric` | Table or view | One number, optionally against a second — *€312 of €400* | `value_column`, `compare_column` | 0 |
| `report` | A workflow's latest output (§2.6) | The markdown that workflow produced, with when and from which run; **↻ Refresh** runs the workflow again (§4.3) | `workflow` | 0 |

A column named in a view's or widget's options is a name, or `{ name, label, format }` with
`format` as §6.3 defines it — `currency` with the row's own `currency_column` or a fixed ISO 4217
`currency`, one of the two; `percent`; `date`. In Phase 0 that is where labels and formats come from; once the
registry carries `display` metadata (§6.3, Phase 1) it supplies them, and a panel names only what
it changes.

```
┌ Expenses ─────────────────────────────── [▦ Grid] [▤ Document] ┐
│ Date     Store        Amount                                       │
│ 14 Nov   Shop A       62,40 €                                      │
│ 12 Nov   Shop B       18,90 €                                      │
│                       Total 81,30 €                                │
└────────────────────────────────────────────────────────────────────┘
  config: { source: "<table>", view: "grid", filter: … }  — unchanged by the switch
```

**A view or widget reads data, never computes it.** A table, view or entity source is read through the
registry; *running low* is a view over inventory with its reorder rule, *budget vs spent* a view
joining budgets to the month's expenses (§6.2). The view or widget filters, sorts, limits and formats
through the registry's `display` metadata (§6.3) and holds no domain arithmetic and no domain words
of its own: every label is the registry's, the workflow's, or the page author's. **A report's source
is always a workflow**, because formatted content is composed in `/proc` — the app never writes a
report. A panel whose source no longer exists draws a *source missing* frame naming it, rather than
disappearing.

**Click-through.** A chart's bar, slice or point opens a drawer with a records panel over the same
source, filtered to the clicked category (and series, when there are several value columns): the
rows behind the mark. A row in a `grid` opens that record in the `document` view where the source
is an entity, and in a read-only record drawer elsewhere. Both come from the panel's own config, with no domain
knowledge; a specialised drill (a year into its months) is a widget option, added as system code
when a page needs it.

**Adding a panel** (Phase 1). *Edit page* → **+ Add panel** → what it is about: a domain's table,
view or entity as records, a summary of one, a workflow, a domain's workflows, or a Novia topic.
Records need no further choice — the view to open on is optional. A summary needs its widget next —
only the widgets that fit the source are offered (a `chart` needs a numeric column) — then its
options, a preview, and *Add*. Panels are reordered with up and down controls and sized by
width; drag-and-drop layout comes later. Or **Novia**: *"put the supplies running low on my home
page"* becomes a gated `propose_page_change`, shown as a preview of the page before it is written.
Either way the page row is versioned like a workflow.

**Seeded, then the household's.** Home ships as a seed with no panels; nothing domain-specific is
seeded (`MISTRAL.md`, system artifacts stay generic). An empty Home says *"Your home page is empty —
open a domain from the menu, or add a panel."* (Phase 0: *open a domain from the menu*.) In Phase 0
the household's own pages — a Home with panels, and a page per area of life — are written by
`upsert-page.mjs` (§2.3) and drawn read-only; the page editor that adds, edits and deletes them is
Phase 1 (§4.2.1).

### 4.2.1 The page editor

A page is edited **where it is drawn**. *Edit page* — a pencil beside the page's title — turns the
page into its own editor: every panel
goes on drawing its data, and gains the controls that arrange it. Nothing is written while the
person edits; the changes are held in the browser until **Save**, which writes one new version of
the page (§3.2), or **Discard**, which drops them all.

```
┌──────────────────────────────────────────────────────────────────┐
│ [ Money                    ]   Menu ↑ ↓   Delete  [Discard] [Save] │
│ ┌ Expenses ──────────────────────── ↑ ↓  [full ▾]  ✎  ✕ ┐          │
│ │ Date     Title          Amount        (the rows, live) │          │
│ └────────────────────────────────────────────────────────┘          │
│ ┌ Budget ────── ↑ ↓ [½ ▾] ✎ ✕ ┐ ┌ Ask Novia ── ↑ ↓ [½ ▾] ✎ ✕ ┐       │
│ │ [ Edit the budget ] …       │ │ her sessions …             │       │
│ └─────────────────────────────┘ └────────────────────────────┘       │
│                        [ + Add panel ]                              │
└──────────────────────────────────────────────────────────────────┘
```

| Control | Does |
|---|---|
| **Title** | The page's title, edited in place at its head |
| **Menu ↑ ↓** | Moves the page earlier or later in the *Pages* menu; Home is always first and has none |
| **Panel ↑ ↓** | Moves a panel earlier or later on the page; the grid lays them out by width as ever (§4.1) |
| **Width** | `1/3`, `1/2`, `2/3`, `full` |
| **✎** | The panel's settings, in the sheet *+ Add panel* uses, opened on what the panel has |
| **✕** | Removes the panel |
| **+ Add panel** | The sheet below, at the end of the page |
| **Delete** | Asks first — *"Delete Money? Every version is removed and cannot be restored."* — then removes the page and goes Home. Not offered on Home |
| **Discard / Save** | Discard drops every change; Save writes them as one version |

While a page is being edited its panels still draw their data and may be scrolled and read, but
their own controls rest — a grid's *Edit* and its column menus, a workflow's *Start*, Novia's box —
until the page is saved or discarded. Leaving the page with changes unsaved asks first.

**+ New page**, at the foot of the *Pages* menu, opens an empty page already in edit mode, its
title box focused, its place the end of the menu. It is written at its first Save — a page begun
and abandoned leaves nothing behind. Its `page_key`, the `/p/{pageKey}` it lives at, is made once
from its first title (lower case, hyphens; `-2`, `-3` when taken; never `new`, the route of a page
not yet written) and never changes with a later title.

**+ Add panel** is one sheet, a choice at a time, each offered from the registry's reads — never
typed:

| Step | Asks | Offered from |
|---|---|---|
| 1 | What it is about — *A domain's records*, *Workflows*, *A workflow's report*, *Novia on a topic* | The kinds the editor builds (below) |
| 2 | Which domain — or, for Novia, a domain or a topic of the person's own words | `GET /workflows` (§3.1) — every domain the menu offers |
| 3 | Which one: a table, view or entity; *All of this domain's workflows* or one workflow; the workflow whose report | `GET /domains/{domain}` (§4.4) for records; `GET /workflows` for workflows and reports |
| 4 | Its title and width — the title its source's label, the width `full` for records and `1/2` otherwise, both changeable | — |

*Add* puts the panel at the end of the page, drawing at once. A panel's `id` is made from its first
title, unique on the page, and kept.

**A panel's settings (✎), by kind.**

| Kind | Settings |
|---|---|
| **Records** | Title, width, the view it opens on (those that fit its source, §4.2); **its columns** — the source's columns from its schema (`GET /sources/{source}/schema`), ticked to show, ordered with ↑ ↓, none ticked meaning the source's own (its hidden columns left out, §6.3); **its sort and filter** — the panel's own, named in words (*Newest first · Deleted is empty*), with *Keep the grid's sort and filter*, which makes the viewer's column-menu choice of the moment (§6.2.1) the panel's own and clears it from the viewer's memory, and *Clear*, which removes the panel's own. Labels and formats are the registry's (§6.3); a column the panel already names with its own `label` or `format` keeps it. A source, a view's options and a `limit` the editor does not offer are kept as they are |
| **Workflows** | Title, width, one workflow or all of its domain's, *Show its latest report* (`show_output`), how many runs are listed (`limit`) |
| **A workflow's report** | Title, width, the workflow |
| **Novia** | Title, width, the domain or topic |

The editor builds the kinds and widgets that draw today: records, workflow, a summary's `report`,
and Novia. A panel of a kind or widget it does not build is kept as it is, moved, resized, retitled
and removed like any other, its ✎ not offered.

**A refusal.** Save is checked against the page contract and the live registry (§2.3) before
anything is written. A refused save writes nothing and leaves the page in edit mode, every problem
shown where it is — on the panel it names, or by the title — so the person corrects them and saves
again.

**A page changed elsewhere.** A save names the version the edit began from. If the page has moved on
since — another device, `upsert-page.mjs` — nothing is written, and the page says *"Money was changed
elsewhere while you were editing it"*, offering *Read it again*, which drops the edits and opens
the latest version in edit mode.

**On a phone** the same editor: the page's controls under its title, each panel's ↑ ↓, width, ✎ and
✕ on a row beneath its own title, the sheet full screen.

### 4.3 Workflows — stepped through as in Slack

| Surface | Design |
|---|---|
| **The run** | What Slack shows as a thread: the run's messages and questions in order, each question answered in place, the next step's output appearing below it. The backend sends what it sends Slack (§5); only the rendering differs, without Slack's limits (§5.4) |
| **Where a run is shown** | In the workflow panel that started it, which widens to `full` while the run is active; **⤢** opens it as the run page, `/runs/{runId}`. A run started anywhere else — from Slack, the command bar, Novia, a schedule, a report's Refresh — opens in the **run drawer** over the page, from 🔔 or from its label in a list |
| **History** | A workflow panel lists its runs by label (§2.4), newest first, `limit` at a time (5 unless the panel says), in its own scrolling body that reads on as its end comes into view, as a records panel does — `GET /runs` lists `limit` runs the person may see while that many exist, Novia's test runs never among them; opening a finished run shows its thread, read-only. *Ask Novia about this* carries the run id |
| **Empty** | *"You don't have any {workflow} runs yet — they will be shown here."* with *Start* |
| **Refreshing a report** | ↻ starts the report's workflow (`POST /runs`). A run that stops at a question opens in the run drawer; when it completes, the report redraws from the new output, under *Updated {date}, from {run label}* |

A question is only ever shown inside its run. 🔔 is a way to reach it, not a second place it lives.

### 4.4 Domain pages

Each domain has a page, `/d/{domain}`, drawn from the registry rather than stored — a household
cannot break one by editing it. First a workflow panel over the domain's workflows (`display.menu`
not `false`), then a records panel for each table, registered view and entity, opening on its
`display.view` (`grid` when none) with the view switch. An entity with child tables is one panel,
in place of its root table, and its rows open as documents; its child tables are shown inside the
documents, not as panels of their own, unless a child table is itself an entity's root — an
expense is a spending category's child and an entity of its own (`GET /domains/{domain}`). This is where anything not yet on a household page is
found. **Phase 0 draws the workflow panel only**; Phase 1 adds the records panels and *Copy to a new
page* — a copy icon beside the domain page's title, as ✎ is beside a household page's, its words its name on hover and to a screen reader — which turns the domain page into a household page the user can rearrange: its panels — the
workflow panel and each records panel, titled and sized as drawn — become a new page titled by the
domain's label, opened in edit mode (§4.2.1) and written at its first Save.

### 4.5 Novia

Novia has the left-hand region (§4.1), and only she answers there.

| Behaviour | Design |
|---|---|
| **Region** | Her sessions at its head, most recently active first, each named by its `label` or, without one, by its first message; opening one shows the conversation, its name renamed in place with ✎ — an empty name clears the `label`. Deep-linkable as `?minds-eye=<sessionId>` on any route |
| **Novia panels** | A panel on a page holds one topic's sessions (§4.2), for a subject the household returns to; *New* there starts a session on that topic, the only way a session gets one |
| **Messages** | `MINDS_EYE` / `MINDS_EYE_RESUME`, as `/novia` in Slack; her gated actions render with the gate components of §5 |
| **Ask Novia about this** | From any panel, record, run or question: opens her region with the item's identifiers (panel config, run id, record) in the opening message |
| **Starting a workflow** | She may start one for the user; it is then a run like any other, in the run drawer and its workflow's history |
| **A page she changed** | Her approved `propose_page_change` (`arch-minds-eye.md` §4.2) is followed by a notification carrying `pageChanged: { pageKey, version }` beside its text. On reading it the region has the shell read `/pages` again, so the Pages menu and the page on screen draw her version without a reload; Slack draws the text. A page open in the editor keeps its draft, and its Save is refused `409 page_moved` as for any page that moved (Sprint 22) |
| **Phase** | 1 |

### 4.6 🧠 Help — what the brain can do

A drawer over the page. Where it describes the brain it is generated from the household's registry,
never written by hand, so it stays true as the brain evolves; where it describes the app it is
catalog text (§13).

| Section | Holds |
|---|---|
| **What your brain can do** | Each domain with its tables and views, the workflows that act on it, what is scheduled, what it remembers |
| **Building your pages** | Adding a panel, the panel kinds, switching a view, choosing a summary widget, click-through, refreshing a report, asking Novia to build a page |
| **Words** | Nine words, used the same everywhere — in the app, in Novia's replies, in errors. *Domain*: a kind of thing you keep track of. *Workflow*: a routine the brain runs for you. *Run*: one time a workflow ran. *Question*: the brain needs your answer before it carries on (a gate). *Memory*: what the brain has learned. *Novia*: the brain's builder — she makes and fixes workflows, pages and domains. *Page*: a screen of panels you arrange. *Panel*: one box on a page. *Widget*: how a panel shows its data. A term's first use on a screen carries a dotted underline |

**ⓘ on every panel and term** opens on hover **and** on tap — a phone has no hover. A term shows its
definition. A panel shows where its data comes from, from its config and the registry: *"Items from
Inventory below their reorder level · view `running_low` · added by Novia, 24 Oct · Ask Novia to
change this"*.

### 4.7 ⚙ Settings — the user's own

Each entry is a form; none is a page of data.

| Entry | Holds | Phase |
|---|---|---|
| **Profile** | Name, email (from the sign-in), sign out | 0 |
| **Security** | Password, multi-factor sign-in, signed-in devices — Cognito's own (§1) | 1 |
| **Language** | The user's language (§13) | 1 |
| **Dates & numbers** | Date format, timezone, number and currency format; the household currency | 1 |
| **Appearance** | Wallpaper, light or dark | 1 |
| **Views** | The person's own presets for a records panel — its sort, filters, hidden columns and column formats — over the panel's config and each column's description (§6.2.1, §6.3.1) | 1 |

### 4.8 Routes

Client-side; every page has a deep link.

| Route | Page | Phase |
|---|---|---|
| (Cognito managed login) | Sign-in, then back to the page asked for | 0 |
| `/` | Home | 0 |
| `/p/{pageId}` | A household page | 0 (read-only), 1 |
| `/p/new` | A new page in edit mode, not yet written (§4.2.1); `?from=<domain>` the copy of a domain page (§4.4) | 1 |
| `/d/{domain}` | A domain page (§4.4) | 0 |
| `/runs/{runId}` | A run page (§4.3) | 0 |
| `/d` | Every domain — the *Domains* menu's *See all…* | 0 |
| `/activity/runs`, `/activity/schedules`, `/activity/memory` | Every run by its label, filterable by domain and status; the schedules; what the brain remembers, by domain | 1 |
| `/settings/{entry}` | Settings (§4.7) | 0 (Profile), 1 |
| `?run=<runId>` | The run drawer, over any route | 0 |
| `?minds-eye=<sessionId>` | Novia's region, open on a session | 1 |
| `?help=<section>` | The Help drawer | 1 |

---

## 5. Gate rendering

The app renders the `dialog` `buildDialog` produces — the same payload `dialogToBlocks` turns into
Block Kit. **No domain vocabulary, no Slack ceilings**: a gate is as long as its fields.

### 5.1 Dialog fields → components

| `dialog` field | Web component |
|---|---|
| `typography` | Markdown (GFM tables included) |
| `description_list` | A list of the options with their descriptions |
| `list` | A table, one column per key across the items, `parentHeading` above; `secondaryAction` is a button on the row |
| `input` | A labelled control by `input_type` (§5.3); with grid hints, a grid cell (§5.2) |
| `textbox` | A text area (`multiline`) or a text box |
| `review_object` | A two-column key/value table; an array value as a nested table |
| `reveal` | A disclosure (`<details>`) — closed, labelled `button_label` |
| `actions` | A button row; `primary` and `danger` styles carried; a button with `modal` opens a dialog with a text area, its text sent as `inputValue` |

### 5.2 Gate types

| `gate_type` | Web rendering | Response sent |
|---|---|---|
| `form` | Typed inputs in a column; **an editable grid** when the fields carry grid hints. One button row at the foot | `{ action, formValues: { <name>: <value>, … } }` — every field, as Slack sends |
| `list_selection` | A table; the row's action button replaces typing an ID | `{ action: <item_action.action>, inputValue: <item id>, listGroup: <responseData.table or ''> }` |
| `choice` | One radio per option with its description, then Continue | `{ action: <option value> }` |
| `confirm` | Message and buttons | `{ action }` |
| `text_input` | Text area, then the gate's buttons | `{ action, inputValue }` |
| `review_object` | Key/value table, then buttons | `{ action }` |
| `followup_prompt` | Message, and *Ask follow-up* — a text box whose text answers the gate, as Slack's button does; the dialog's own buttons are not drawn, as Slack draws none | `{ action: 'confirm', inputValue }` — written to the step's `output_key` |
| `minds_eye_gate` | Her action gate, in her conversation (§4.5): the message, then her confirm label (*Apply*, *Register*, *Drop* — drawn as danger when she says so), her test label when she offers one (*Apply and test*), and *Cancel*, as Slack draws them | `POST /minds-eye/sessions/{id}/responses` `{ atSeq, action: 'approve' \| 'test' \| 'cancel' }` |
| `minds_eye_continue_gate` | Why she paused (by its `reason`), *Continue* and *End*; a follow-up is written in her box, which answers the gate as Slack's *Follow-up* does | `{ atSeq, action: 'continue' \| 'end' }` to the same route; a follow-up `POST …/messages` `{ text }` |
| Her reply's `questions` | Under her latest reply while she waits: each question with its answer box — its choices as radios (a dropdown past ten) and a comment, or a text area — then *Anything else* and *Send answers*; under an older reply, only what she asked. *Continue with Novia* is her box | `POST /minds-eye/sessions/{id}/messages` `{ answers: [{ id, answer, comment }], note }` |

**The grid.** A field may carry three optional, generic layout properties on the `human_gate`
`PGC_StepType` contract:

| Property | Meaning |
|---|---|
| `row` | The row this field belongs to — any string, unique per row |
| `column` | The column label this field sits under |
| `group` | A heading for a run of rows (Sprint 13's form-field `group`, folded in) |

**Where the hint is written.** In the workflow — on the fields of its `human_gate` step, usually by
the `js_transform` that builds a templated `fields` array (for `manage_budget`, step 12 adds
`row: <category id>`, `column: 'Amount'`, `group: <budget type label>` to each field it already
builds). It is optional: a form without it renders as a stacked form on both providers and works
unchanged. It describes the **structure** of the form — these fields are cells of one table — not a
provider: no workflow ever says "on the web". Slack cannot draw a grid, so it ignores `row` and
`column`; it uses `group` as a header. The contract text goes on the `human_gate` `PGC_StepType` so
Novia emits the hint when she builds a bulk edit. Domain views (§6) need nothing in any workflow —
their layout comes from the registry.

When **every** input field carries `row` and `column`, the web lays the form out as a grid: rows
in first-appearance order, columns in first-appearance order, the field `label` of a row's first
field as its row header. Each run of rows under one `group` is that group's subheading over its own
table, the tables laid out alike so their columns line up, one Save under them all; keyboard
movement runs on from one table into the next. A missing cell is blank. Slack ignores `row` and
`column`, renders `group` as a header between fields, and stacks the inputs as today. The encoding
of a record id inside a field `name` stays workflow-local.

The grid marks a changed cell, counts changes beside Save, and keeps keyboard movement between
cells (Tab, Enter down, arrow keys). It never computes totals: a figure that depends on the values
is the workflow's, in the message.

### 5.3 Inputs

| `input_type` | Component |
|---|---|
| `text`, `textarea` | Text box, text area |
| `number` | A text box with numeric keyboard; validated by the shared rule (decimal comma accepted, `decimal: false` for whole numbers, `min`/`max`) on blur and again by `WebApiFunction` |
| `select`, `multi_select`, `radio`, `checkbox` | Native select; a list of tick boxes, each choice's label whole on as many lines as it needs, the list scrolling only downwards (never a native multiple select, which cuts a long label on a phone); radio group; checkbox group; `''` is "none" |
| `date`, `time`, `datetime` | Native date, time, date-time inputs |

`optional: false` is enforced before sending; `resumeGate`'s own check stays the authority.

### 5.4 Ceilings belong to the renderer

A workflow gives a gate its whole set, once, and never pages for a provider. Each renderer draws the
set within its own limits — the rule §1.5 of `architecture.md` states for the Slack block ceiling.

| Gate content | Web | Slack |
|---|---|---|
| A long `list_selection` — a list the user picks ONE record from — Sprint 23 | The whole set; a table scrolls, sorts and filters in the browser | **Slack pages the list itself**, each table of the list by itself, once its table passes 8,000 characters (Slack's 12,000 across a message's markdown, less room for the gate's message): rows packed into pages of at most 8,000 characters, every page with the whole list's columns, *Rows 51–112 of 215* and *‹ Prev* / *Next ›* under the table, above its ID box. A page click travels as a pick-several page does (below), with nothing to hold. The id typed is matched against every row of the gate, so the answer is the one an unpaged gate sends |
| A long `review_object` or markdown | The whole set | Not yet paged: a table past 12,000 characters is cut and says how many rows it withheld |
| A `form` whose pick-several (`multi_select`) field has more choices than Slack's box holds (100) — Sprint 23 | Every choice, as tick boxes in a list that scrolls in its own window; **what is picked shown above that window**, each pick with × to take it off, so the picks are in sight before Edit / Merge is pressed | **Slack pages the field**: 50 choices a page, *‹ Prev* / *Next ›* beside the gate's buttons, *Items 51–100 of 182* above the box. **The picks are kept across pages**: above the box, *Picked (n):* names every pick, on every page; a page's own picks open ticked in its box, so unticking there takes one off. The answer is the one an unpaged gate sends — every pick, from every page |
| A `form` with grid hints (§5.2) past Slack's ceiling | The whole grid, one Save | **Pick one row**: the row headers as a list; picking opens a modal with that row's fields (a modal holds 100 blocks and takes `number` inputs); its Save answers the gate with that row's fields only |
| A `form` without grid hints past Slack's ceiling | The whole form | Not drawable — L1 refuses it, as today, because nothing in the form says where to split it |

**What a workflow may receive.** An answer to a gridded form may carry a subset of its rows; a row
absent from `formValues` is unchanged, and so is a row whose values equal the fields' defaults. The
workflow writes only the rows that changed — what Sprint 14's grid needs anyway — and the rule is
contract text on the `human_gate` `PGC_StepType`, where Novia reads it.

**Any long pick-several field, in any gate.** The renderers read only what the `human_gate` contract
gives every field: its `type` (`multi_select`), `name`, `label`, `optional` and `options` (`label`,
`value`), and the gate's buttons. Nothing about a workflow, a domain, a table or an item — no step
name, no column, no option's meaning — is read, named or kept in `callback.mjs`, `interactive.mjs` or
the web's `gates/`, and `review_inventory` is only the first workflow to use it. The rules are the
renderers' own constants, not set by a workflow: Slack pages a `multi_select` with more than 100
options (its box's ceiling), 50 a page; the web draws a `multi_select` with more than 10 options as
the scrolling list with its picks above (10 and fewer stay plain tick boxes). A pick is shown by its
option's `label`, as the workflow wrote it. A gate with two long fields pages each by itself, each
with its own *‹ Prev* / *Next ›* under its box; the draft holds every field. A long single-pick list is
the same: the renderers read only a list's rows (`id`, `fields`, `secondaryAction`, the table a row
comes from) and the gate's buttons, and Slack's 8,000 characters a page is its own constant.

**Where Slack keeps the picks between pages.** A page click is not an answer: the run stays at its
gate. It travels as a Slack answer does, on the workflow queue: `interactive.mjs` enqueues
`WORKFLOW_STEP` `page_gate` with the gate's `gateId`, the message's state (this page's ticks, and any
other field's value), each pick-several box's choices on this page (`shown`), each paged field's page
to draw, and the message's `ts`. `run-workflow.mjs` checks the gate is the one waiting (a click on a
gate moved past is refused and told, `GATE_MOVED`), puts this page together with what is held —
each field's picks are those held, less this page's choices, plus this page's ticks — and holds the
result on the waiting frame as its **draft** (`{ gate_id, formValues }`). It then sends `GATE_PAGE`
to the run's callback: the gate rebuilt by `buildDialog`, the draft and the pages. The listener posts
the new page in the run's thread and deletes the message clicked (`chat.update` is unreliable on a
message holding input blocks). A list's page click holds nothing — a list gate has no draft — and
is sent the gate again for the page asked. `GATE_PAGE` is never written to the inbox. A gate's button other than
a page enqueues `resume_gate` as always, with `shown`; `resumeGate` puts the draft and this page
together the same way before it reads the answer, so the workflow gets every pick, from every page.
A draft belongs to its `gate_id`, so it ends with its gate. The web needs no draft: it holds the
picks in the page until the answer is sent.

**Workflows that page today** keep working: their pager is ordinary steps. Novia removes it as she
next works on each one (`review_inventory`, Sprint 23).

This is an Execution change in `callback.mjs` and `interactive.mjs` (the Slack pager and the
pick-one modal), contract text on `human_gate`, and a Validation change in `simulation-engine.mjs`:
L1's gate-size check stops applying to lists and gridded forms and stays for a form without grid
hints. For a pick-several field (Sprint 23): the Slack pager and the draft (`interactive.mjs`,
`callback.mjs`, `run-workflow.mjs`), the web's list with its picks above (`gates/`), and L1's
option-count check (`gate_too_many_options`, `gate_option_set_unbounded`) no longer applying to a
`multi_select` — it stays for a single `select`, a `radio` and a `checkbox`. For a single-pick list
(Sprint 23): the Slack pager (`callback.mjs`, the same `page_gate` / `GATE_PAGE`), and the
`human_gate` contract saying a workflow never pages a list either; L1 never bounded a list's rows.
The gridded form's pick-one modal is not built.

---

## 6. Domain views — records outside any workflow (Phase 1)

Domain pages (§4.4) and records panels (§4.2) read and write records through the REST resources (§3.2) — `WebApiFunction` →
PROC `records` → SERV — and **never through a workflow**. React decides the views and widgets. It decides
them from the registry, **never from a domain name**: a new rendering behaviour is a new view type
in the app (system code), and which domain uses it is registry data — the rule `step-executor.mjs`
follows for step types.

### 6.1 Cell editors — from column type

| Registry fact (`PGC_Schema`) | Editor |
|---|---|
| `date`, `timestamptz` | Date picker |
| `numeric`, `integer`, `real` | Number box — the shared rule, decimal comma accepted |
| A `check` constraint of the form `col IN (…)` | Dropdown of those values |
| An entry in `foreign_keys` | Dropdown showing the referenced table's label column (`pickLabelColumn`), saving the id; its rows read again at each Edit, and each time a document opens a record, so a row added since — in its own grid or anywhere — is offered |
| `boolean` | Checkbox |
| `varchar`, `text` | A long text — in a grid one line that, focused when its text does not fit the line or holds a line break, or typed past its edge, opens larger over the page anchored to its cell, at least 22rem wide (a phone's full width); Enter a new line, Escape or leaving it closes it (decision AF, `records/LongText.jsx`). Either type alike: its length, not its type, opens it (Sprint 21 item 9). In a document's root form a text area for `text` |
| `id`, `created_at`, `updated_at`, `*_embedding`, the soft-delete column | Not shown |

`nullable: false` makes a cell required. A foreign key declared `ON DELETE SET NULL` on a NOT NULL
column (`PGD_Expenses.category_id` today) is a registry contradiction the renderer reports rather
than guesses around.

### 6.2 Views

| View | For | Shape | Default for |
|---|---|---|---|
| **Grid** | A flat table — expenses, a stock portfolio, inventory, budgets | A spreadsheet: edit in place, add and delete rows, sort, filter, an optional totals row; changed cells marked; **one Save** sends every changed row | A table with no children |
| **Document** | One entity — a recipe | The root record as a form; each child collection inline beneath it, as a sub-grid (ingredients) or an ordered list (steps, by `step_number`); **one Save** writes the whole entity | An entity in `PGC_EntitySchema` with joined children |

These are the two views of a records panel (§4.2) — `grid` and `document` — offered together
by its view switch; "Default for" is the view it opens on when neither the panel nor `display.view`
names one. A specialised way of showing records — a calendar — is a **new view type**, joining the
switch wherever its source fits; a specialised summary — a portfolio chart — is a **new widget type**.
Computed values (market value = quantity × price) come from a database view registered like a
table and shown read-only, never from arithmetic in the app.

#### 6.2.1 Sort and filter a grid (Sprint 20)

**Mock-up:** `docs/web-app-mockup/grid-sort-filter-v0.12.html`, published as an artifact for review.

A person sorts a grid by one column and filters it by any of its shown columns. Both are done by
the server, through the rows read's own `order_by` and `filter` (§3.2), never in the browser: a grid
holds one page of rows, and sorting or filtering what is loaded would misstate the rest. A changed
sort or filter reads the rows again from the first page; reading on (§4.2) continues in the same
order and under the same filter, so every matching row is reached and none twice — the order always
ends on `id`.

**Where it starts and what it keeps.** The viewer's choice, not the page's: it writes no page
version. A panel's own `order_by` is where the grid starts and what clearing the sort returns to; a
panel's own `filter` (`deleted_at is_null`) is always applied beneath the viewer's and is never
shown or offered for removal. The choice is remembered per panel on the device, as the view is
(§4.2), and every filter in force is shown above the grid as a chip, so rows a filter leaves out
are never a mystery. Once a person's preferences are stored (Settings › Views, §4.7), the same choices are
kept there, for that person on every device, with hidden columns and formats beside them; each
layer is applied key by key over the one beneath — the column's description, the panel's config,
the person's presets, the choice of the moment.

**The column menu.** Each shown column's heading is a button opening its menu (on a phone, a sheet
from the bottom): the sort its type offers, then its filter, then *Apply* and *Clear*. A sorted
heading shows ▲ or ▼; a filtered one a mark. A chip's × removes its filter; *Clear filters* removes
them all. While the grid is being edited the menus are closed to it — a re-read would drop edits to
rows it no longer shows — and the edit grid edits the rows as sorted and filtered.

| Column (registry type) | Sort | Filter | Sent as |
|---|---|---|---|
| `date` | Oldest first · Newest first | From, to — either may be left open | `gte`, `lte` on `YYYY-MM-DD` |
| `timestamptz` | Oldest first · Newest first | From, to — days in the user's timezone | `gte` the first day's start, `lt` the day after the last, as instants |
| A number | Smallest first · Largest first | At least, at most — read as an edited cell is (§6.1): decimal comma, a currency sign dropped | `gte`, `lte` |
| `varchar`, `text` | A to Z · Z to A | Contains — case ignored | `ilike` `%…%`, the text's `%`, `_` and `\` escaped |
| A `col IN (…)` check | A to Z · Z to A | Any of its values, ticked | `in` |
| A foreign key | — | Any of the rows it may name, ticked, by label (§6.1) | `in` the ids |
| `boolean` | — | Yes · No | `eq` |
| Anything else (`jsonb`, arrays) | — | — | — |

A foreign key is not sorted: its value is an id, and the label a person reads is another table's.
Rows with no value come last in either direction (`NULLS LAST`). Text sorts by the database's
collation, which is linguistic — `Ajolote` beside `AJOLOTE`, `Barcelo` beside `Barceló`. A
column's filter combines with every other column's (all must hold); within a column, the ticked
values are any of them.

**What the server gains.** Two standard SQL forms SERV's read does not yet accept: `ilike`
(PostgreSQL's case-ignoring `LIKE`) among the filter operators, and `NULLS FIRST` / `NULLS LAST`
on an `order_by` term (`query-utils.mjs` `normalizeOrderBy`). PROC passes both through and checks
each column named is registered, as it does now.

#### 6.2.2 A long text, and a column's width (Sprint 22)

**Mock-up:** `docs/web-app-mockup/grid-long-text-width-v0.16.html`, published as an artifact for review.

**A long text** — a free text by the edit grid's rule (§6.1: `text` or `varchar`, not a key, no
fixed set of values) — shows at most two lines in a grid, ending in … when there is more. Its
column is drawn to fit its longest line up to 40 characters (60% of the screen on a phone), as the
edit grid's is, so a short text is never cut while the panel has the room. Its whole text is read
where the row already opens: a table's record drawer, an entity's document, on a phone the drawer
as a sheet. On desktop, when the text is cut, the cell's hover shows it whole too — a box of the grid's own, 40 characters wide and wrapping, beneath the cell or above it at the screen's foot — never as the only way to read it. Every long
text is clamped, whatever its length; a text that fits two lines reads whole.

**A column's width** is the viewer's, on desktop: dragging a heading's end edge widens or narrows
its column, in the grid and the edit grid alike, at least 4rem. The first drag holds every column
at the width it was drawn, so only the dragged one moves. A long text column starts at its fitted
width and the drag takes over from there: wider, its text shows more on each line; narrower, any
text in the column — short or long — wraps to two lines and ends in …, read whole as above. The
width lasts while the panel is on screen, across its Grid and Edit; reloading or leaving the page
draws every column as it starts. It writes no page version. A phone has no handle.

#### 6.2.3 Back from a document to the same place in the grid (Sprint 23)

**Mock-up:** `docs/web-app-mockup/grid-back-to-row-v0.17.html`, published as an artifact for review.

An entity's row opens as its document in the panel (§6.2), by its `id`, which an entity panel's
read always carries, whatever columns it names. Going back with *All of …* puts the grid where it was:

- **What was read, and how.** The rows read so far — every page the scroll read on — and the
  viewer's sort and filter are the panel's while the document is open, so going back draws the same
  rows in the same order without reading them again.
- **Where it stood.** The grid's scroll is kept when the row opens and restored when the grid is
  drawn again, and the row opened is brought into view if it is not already.
- **Marked.** That row is marked as the record drawer marks its row (`aria-selected`, the accent's
  soft ground) until another row is opened, the sort or filter changes, or the panel leaves the screen.

A table's record drawer is unaffected: the grid stays on screen beside it.

### 6.3 Display metadata — in the registry

A `display` object, on the table (`PGC_Schema.display`) and on the entity (`PGC_EntitySchema`). Every
key is optional; absent keys fall back to the defaults above. It is an evolving artifact, changed like
any other registry fact: the household's is written from `household/display.json` by
`dev_scripts/upsert-table-display.mjs` (§6.3.3); Novia will propose it with a domain's tables, and the
page editor will change it.

| Key | Level | Meaning |
|---|---|---|
| `view` | Table, entity | The view a records panel over it opens on: `grid`, `document`, or a specialised view type. The viewer can switch to any other that fits (§4.2) |
| `label` | Domain, table, entity, workflow | What a person reads instead of the identifier — a string or a language map (§13) |
| `description` | Domain, workflow | One line under the label in menus — a string or a language map |
| `icon` | Domain, workflow | A name from the app's own icon set; an unknown name draws the default |
| `order`, `menu` | Domain, workflow | Position in the *Domains* menu and in workflow panels; `menu: false` keeps a workflow out of them |
| `run_label` | Workflow | How one run is named in lists — a `{{…}}` template over the run's `local_state` (§2.4) |
| `columns` | Table | Per column, by name: `label`, `hidden`, a format (§6.3.1, §6.3.2); later `width`, and the order |
| `total` | Column | `sum` — a totals row on a grid |
| `soft_delete` | Table | The column a delete sets (`deleted_at`); rows with it set are hidden |
| `order_by` | Table, child collection | Default sort; a child list ordered by it can be reordered by dragging |
| `default_filter` | Table | The filter a grid opens on — e.g. the current month |

The edit policy (`arch-home-brain.md` §4.8) sits beside it, in `PGC_EditPolicy`: the columns open
to direct edits, `add_rows` and `delete_rows`, and the values a new row is given (§6.4.1), per table.
Display changes no value and opens nothing.

#### 6.3.1 A column's display (Sprint 20)

`display.columns` is an object keyed by column name:

```json
{ "columns": {
    "amount":      { "format": "currency", "currency_column": "currency" },
    "currency":    { "hidden": true },
    "category_id": { "label": { "en": "Category", "es": "Categoría" } }
} }
```

| Key | Value | Meaning |
|---|---|---|
| `label` | A string or a language map (§13) | What a person reads instead of the name. Without one, the humanised name, marked `labelFallback` |
| `hidden` | `true` or `false` | Shown by no view: grid, edit grid, document, drawer. Still read — a format may need it (`currency_column`) — and a new row still gets its value (§6.4.1) |
| `format`, `currency`, `currency_column`, `decimals` | §6.3.2 | How the value is shown |

**One description of a column, everywhere.** PROC describes each column once, from the registry and
the edit policy, and `GET /sources/{source}/schema` and `GET /sources/{source}/rows` both carry it —
each child table of an entity from its own `PGC_Schema.display`. Every view reads it; none reads the
registry. A records panel's own column entry (§4.2) overrides it key by key, and a panel that names
a hidden column shows it.

#### 6.3.2 Formats

Every format is drawn through `Intl` in the user's locale (§13), never a literal symbol.

| `format` | Column types | Shows (`es-ES`) | Options |
|---|---|---|---|
| `currency` | numeric | `5,30 €` | Exactly one of `currency_column` — a text column of the same table holding the row's ISO 4217 code — or `currency`, a fixed code. The currency's own decimals unless `decimals` |
| `percent` | numeric | `12,5 %` | The value stored is a fraction: `0.125` shows as `12,5 %`. `decimals`, at most, default 1 |
| `number` | numeric | `1.234,50` | `decimals` — exactly that many, required |
| `date` | `date`, `timestamptz` | `13 nov 2026` | A timestamp shown as its day in the user's timezone |

`decimals` is a whole number from 0 to 6. Without a format, a number is grouped with its own
decimals, a `date` is a day and a timestamp a day and time. A row whose `currency_column` holds no
ISO code shows a plain number, never a guessed symbol. A format shows a value; an editor shows the
value itself, decimal comma accepted (§6.1).

#### 6.3.3 Written from the household's file

`household/display.json` is an array of `{ "table_name": "PGD_…", "columns": { … } }`; each entry is
that table's whole `display`. `node dev_scripts/upsert-table-display.mjs household/display.json
[--check]` checks every entry against the live registry and edit policy, and writes nothing if any
fails:

- a registered `PGD_` table; each column one of its own, not a vector column; no key but those of §6.3.1;
- a format the column's type takes (§6.3.2), `currency` with exactly one of its options, a code of
  three capital letters, a `currency_column` of text type;
- a hidden column a new row can still fill (§6.4.1).

It then compares each entry with `PGC_Schema.display` by value and writes only what differs, through
SERV `updateRows` (`PGC_TableMap` allows `PGC_Schema` updates, not inserts or deletes); a rerun prints
"no changes". A table the file does not name keeps its `display`. A column named in a live `display`
that its table no longer has is reported, and ignored by the views.

### 6.4 Saving

A row's version is its `updated_at` as text, to the microsecond — read with `withVersion` (each
row's `_version`), sent back unchanged. Both saves are one transaction: every row changed or
removed is checked against the version it was read at, and any that moved fails the whole save with
`409 version_conflict` naming the rows; the app reads again. Each written row is logged to
`PGC_ChangeLog` in the same transaction.

| Save | SERV | Writes |
|---|---|---|
| **Grid** | `POST /serv/table/saveRows` | One table's changed, new and removed rows |
| **Document** | `POST /serv/entity/saveEntity` | The root and each child collection — a joined table whose registered foreign key references the root — inserted, changed and removed; the root's `updated_at` touched by any save, so the root's version is the document's; embeddings recomputed as `table.mjs` does |

A document's children are read by `getEntity` with `withVersion` (`children`, by table name). PROC's
record routes call these after checking the edit policy; the web never reaches SERV.

An entity's grid edits its root table: Edit is offered where the root table's policy opens a
column the grid shows or lets rows be added or removed, and the save is that table's rows —
`POST /sources/{root table}/rows`, under that table's policy — never the entity's. A document
offers Save and Discard only where the policy opens something in it: a column of its root, or a
child table's column, new rows or removal.

**A record never becomes its own ancestor.** In a table whose foreign key references the table
itself (`PGD_Decks.parent_id`), both saves refuse a row whose new parent is the row or one of its
descendants, as the table stands after the save's own writes — so two moves that close a cycle
together are refused too: `422 ancestor_cycle`, naming each row, nothing written. A save changing
that key takes a transaction lock on the table first, so two such saves run one after the other.
The web names the rows and keeps the edits.

#### 6.4.1 A new row's values (Sprint 20)

`PGC_EditPolicy.defaults` — `{ "<column>": <value> }`, a literal per column — gives every row the
direct path adds a value for each column it does not send: a grid's new row, a new document's root,
a document's new child row. PROC fills them after the policy check and before SERV, so the value
is the household's whatever the browser sent. A column needs no opening to carry a default; an
open column's default is the value its editor opens new rows with (`initial` on the schema's
column), and the person may change it. Workflows never meet the defaults: any writer but the
direct path gets the database's own column default.

```json
{ "table_name": "PGD_Expenses",
  "columns":  { "date": true, "title": true, "amount": true, "category_id": true },
  "defaults": { "currency": "EUR", "payment_method": "debit" },
  "add_rows": true, "delete_rows": true }
```

`dev_scripts/upsert-edit-policy.mjs` checks each default against the live registry: a column of
the table, not one the system maintains; a value of the column's type — text a string, a number a
number (whole for an integer), a `date` `YYYY-MM-DD`, a boolean `true` or `false`; one of the values
of a `col IN (…)` check where there is one; for a foreign key, the id of an existing row.

**Every new row can be completed.** On a table whose policy allows `add_rows`, each column that is
required (`nullable: false`) and has no database default must be one a new row is given: open and
shown, or with a default. Both scripts check it — `upsert-table-display.mjs` when it hides a column,
`upsert-edit-policy.mjs` when it opens `add_rows`, closes a column or removes a default — each
against the other's live rows, through one pure function.

#### 6.4.2 A column's stamp (Sprint 20)

A column the policy opens may name a **stamp** — a timestamp column set to the save's time whenever
a direct save sets the opened column. It keeps a value that is only meaningful with its moment
true when the person changes it on the web: an item's `quantity` counts from `quantity_as_of`, and a
workflow that decays the quantity measures the days since it.

```json
{ "table_name": "PGD_Inventory",
  "columns": { "quantity": { "stamp": "quantity_as_of" }, "name": true },
  "add_rows": true, "delete_rows": true }
```

A column's entry is `true` (open) or `{ "stamp": "<column>" }` (open, and stamped). PROC sets the
stamp after the policy check, with the defaults, on every update that changes the column and every
new row that carries it — the grid's save, a document's root and its child rows — so the time is the
server's whatever the browser sent; the stamped column needs no opening. Workflows never meet it:
any writer but the direct path sets its own. `upsert-edit-policy.mjs` checks each stamp against the
live registry: a `timestamptz` (or `timestamp`) column of the table, not the system's, not itself
open, not the opened column, and not a child row's parent key.

---

## 7. What the web shares with Slack

**Below the experience layer everything is shared and unchanged; each provider writes its own
renderer.** Nothing is copied.

| Piece | Shared or per provider |
|---|---|
| Workflows, `buildDialog`, `run-workflow`, Novia (`minds-eye.mjs`) | **Shared.** Workflows never learn which provider serves them. Phase 1 removes the `arch-home-brain.md` §3.2 leaks |
| The `dialog` contract | **Shared** — a JSON Schema in `docs/openapi.yaml` both renderers are tested against |
| Experience-layer rules — the `number` rule, `EMPTY_OPTION_VALUE`, the error summariser | **Shared** — §1.1 |
| The renderer | **Per provider** — `callback.mjs` emits Block Kit, React components render the web. A copied renderer drifts |
| Domain views (§6) | **Web only** — Slack keeps `list_entity` and the CRUD workflows |

The web renders more from the same contract — a grid, no block ceiling, a row click instead of a
typed id. When it needs a fact Slack has no use for, the fact is added to the contract as structure
(`row`, `column`) that Slack ignores; a workflow never branches on its provider.

**Novia on the web** sends the same `MINDS_EYE` / `MINDS_EYE_RESUME` messages; her gated actions
render with the gate components of §5; her text is markdown. *Ask Novia about this* passes the
current record, run or domain id into the opening message. New work for her: proposing a domain's
`display` metadata and edit policy with its tables.

**Later:** a gate that shows a registry view of records (review a batch before import) would reuse
the Grid component — a genuinely new rendering, so a new `gate_type`, with pick-one as Slack's
fallback.

### 7.1 How a gate reaches either provider

The workflow states the form's structure once. `buildDialog` carries it into the provider-neutral
`dialog`, each renderer draws what its medium allows, and both send the answer back in the same
shape.

```
 PROC (provider-neutral)                                   EXP (one renderer per provider)

 workflow js_transform builds fields[]:
   { name:'amt_17', type:'number', label:'Groceries',
     default:400, row:'17', column:'Amount', group:'Monthly' }
        │
        ▼
 human_gate step ─► buildDialog()  (step-executor.mjs)
        │            copies each field into dialog.fields[],
        │            row / column / group included
        ▼
   dialog { fields:[ { type:'input', name:'amt_17', input_type:'number',
                       label:'Groceries', initial:400,
                       row:'17', column:'Amount', group:'Monthly' }, … ] }
        │
        ├── provider 'slack' ──► callback.mjs dialogToBlocks()
        │                         row/column ignored; group → a header block;
        │                         inputs stacked, within Slack's block ceiling
        │
        └── provider 'web' ────► <Form>: every input carries row + column
                                  → <Grid>: rows by row, columns by column,
                                  each group a subheading over its own table;
                                  no block ceiling

 Both answer the same way:
   { action:'save', formValues:{ amt_17:'420', amt_18:'95', … } }
        ▼
   resume_gate (SQS) ─► run-workflow ─► the next step reads formValues, provider unknown
```

| Layer | Owns | Never |
|---|---|---|
| **Workflow** (`js_transform`) | Which fields exist — name, label, default — and the hints `row`, `column`, `group` | Names a provider |
| **`buildDialog`** (PROC) | The step → the neutral `dialog`, every field property the contract defines carried through | Knows Block Kit or React |
| **Renderer** (EXP) | Drawing the `dialog` with what the medium allows | Interprets what a field or value means |

`buildDialog` copies a fixed set of field properties, so a hint reaches a renderer only once it is
in that set. Adding `row`, `column` and `group` there, on the `human_gate` `PGC_StepType` contract,
and as a `group` header in `dialogToBlocks`, is scope item 2's PROC and Slack half; the `<Grid>`
is its web half.

### 7.2 Code layout

Slack **pushes** — the system posts into it. A browser **pulls** — it asks for what is new. So the
two providers are not mirror images: the web has no outbound Lambda, and its renderer runs in the
browser.

```
src/ui/
├── slackbot/                          Slack
│   ├── handler.mjs, mind.mjs, …       IN   Slack → SlackbotFunction (slash commands)
│   ├── interactive.mjs                IN   a button click → resume_gate SQS
│   ├── callback.mjs                   OUT  SlackResultsQueue → dialogToBlocks → Slack API
│   └── form-fields.mjs                form values ↔ Block Kit block_ids
│
├── web/                               Web
│   ├── api/                           WebApiFunction (Lambda), HTTP only
│   │   ├── handler.mjs                IN   browser → /api/v1/ui/web/*, Cognito token
│   │   ├── routes.mjs                      the §3.1 operations, and nothing else, each to its PROC route
│   │   ├── proc-client.mjs                 PROC as the token's sub, with the internal key; Cognito
│   │   ├── me.mjs                          GET /me → PROC /me + Cognito GetUser
│   │   └── inbox.mjs                  OUT  GET /inbox → PGC_UiMessage through PROC, errors summarised
│   └── app/                           React SPA — runs in the browser, shipped from S3 by deploy-web.mjs
│       ├── main.jsx, App.jsx          entry; the shell's data, the settings overlay, run drawer and run page
│       ├── router.mjs, Link.jsx       history routing
│       ├── auth/, api/client.mjs      Cognito sign-in (PKCE), tokens; the one fetch to /api/v1/ui/web
│       ├── shell/                     top bar, menus (nav.mjs), 🔔, drawer, the Reload notice
│       ├── pages/Settings.jsx         Settings › Profile
│       ├── panels/, records/          a page's panels: records, workflow, report
│       ├── runs/                      a run's thread, polled from GET /inbox
│       ├── Markdown.jsx               marked's tokens → React elements
│       ├── gates/                     dialog → components: the web's dialogToBlocks
│       │   ├── Gate.jsx, Input.jsx    every gate type, every input
│       │   ├── Grid.jsx               the editable grid, a table per group
│       │   └── gate.mjs               pure: values, checks, the answer, the grid's layout
│       └── locales/en.json            the catalog (§13)
│
└── shared/                            both providers
    └── workflow-error.mjs             a WORKFLOW_ERROR's summary
```

| Slack | Web | Why they differ |
|---|---|---|
| `handler.mjs` + `interactive.mjs` | `web/api/` | Same job — authenticate, then start or resume a run. Slack's proof is a request signature, the web's a Cognito token; Slack's handlers enqueue, the web's call PROC (`POST /proc/runs`, `POST /proc/gates/{runId}/responses`), which enqueues |
| `callback.mjs`, a Lambda that pushes | No Lambda: PROC writes a `PGC_UiMessage` row and the browser polls `GET /inbox` | A browser cannot be posted into without a WebSocket (§1, Phase 1 option) |
| `dialogToBlocks`, inside that Lambda | React components, in the browser | Rendering moves to the client |
| `form-fields.mjs` | Read from the inputs by name | Block Kit carries a field's name in its `block_id`; an HTML input has a `name` |

The shared rules (§1.1) are those both must apply identically — what a valid `number` is, how
"none" travels, what a failure says — so a value typed in Slack and on the web means the same thing. `PGC_UiMessage` is written
for every message, Slack's included; that is how a Slack-started run also appears on the site
(§8).

---

## 8. A gate answered on the other provider

| Case | Behaviour |
|---|---|
| **Slack-started run, gate answered on the web** | The response is enqueued with the run's own callback (Slack). The next gate and the results post to the Slack thread as always, and through the inbox they also appear in 🔔 and in the run on the web. `resumeGate` sends `GATE_ANSWERED` with the run's callback; the listener finds the gate's message in the run's thread by the `gate_id` its buttons carry and replaces the buttons with the answer — *✅ Save — answered on the web* — keeping the message's content. A click on a message not yet updated is refused by `resumeGate` (§2.2), and the clicker alone is told *"Already answered — your click was not applied."* — a `GATE_MOVED` callback the listener posts ephemerally |
| **Web-started run** | No Slack message exists, so it can only be answered on the web |
| **Every answer** | `resumeGate` writes `GATE_ANSWERED` to the inbox once it accepts an answer, from either surface: `gateId`, the answer's `label` (the option's), a form's `changes` (its inputs that moved from where they opened) and `answeredIn` (`slack`, `web`, `minds_eye`). The web draws it under its question — *You chose Save · 3 changes* — so a thread keeps its answers after a reload and on another device. Slack ignores one answered in Slack, whose click already replaced the buttons. Finding the message needs the bot's history scopes (`channels:history`, `groups:history`, `im:history`); without them the listener logs and leaves the message as it is |

---

## 9. States

| State | What the user sees |
|---|---|
| **Loading** | Skeleton panels on the page and rows in a run; a gate shows its frame and a spinner in the button row |
| **Empty** | 🔔: *Nothing is waiting for you.* A workflow with no runs: *"You don't have any {workflow} runs yet — they will be shown here."* with *Start*. A records or summary panel with no rows: its own title and *Nothing here yet*. A report before its first run: *Not run yet* with ↻. Home with no panels: §4.2. A new page: *+ Add panel*, open |
| **Run working** | A *Working…* line at the foot of the run after *Start*, ↻ or an answer, until the next message arrives |
| **Answer sent** | The gate collapses to a one-line record — *You chose Save · 3 changes* — and its inputs are disabled; the next gate or message follows below |
| **Gate moved (`409`)** | *This was answered elsewhere.* The gate reloads from `GET /gates/{runId}` |
| **Invalid fields (`422`)** | The offending cells outlined, each with its message; nothing is sent to the run |
| **Workflow error** | The summarised error in the run, with *Ask Novia about this* carrying the run id |
| **Source missing** | A panel whose `source` is gone draws a frame naming it and offers *Ask Novia about this*; the rest of the page draws normally |
| **Failed while drawing** | Caught where it happened, never a blank screen: a panel in its frame with *Try again*; an editor's sheet in a drawer that closes it, the page's changes kept; a page's body under the top bar with *Try again*; the site itself with *Reload*. Each shows the error's message |
| **Offline / API failure** | A banner, *Can't reach the home brain — retrying*; polling backs off; typed values are kept |
| **Signed out** | The token is refreshed silently; when that fails, the user returns to sign-in and then to the same page |

---

## 10. Phases

| | Phase 0 — prove the seam | Phase 1 — the console |
|---|---|---|
| **Infrastructure** | S3 + CloudFront, Cognito pool and one user, `WebApiFunction`, the web routes, `deploy-web.mjs` | WebSocket only if polling is felt |
| **PROC** | `PGC_UiMessage` and `enqueueCallback` writing it; `gate_id`; run labels (§2.4); `PGC_Page` with the seeded Home, and `upsert-page.mjs` for the household's pages; `GET /proc/gates`, `GET /proc/inbox`, `GET /proc/pages`, `GET /proc/runs`, `GET /proc/outputs` (§2.6), `GET /proc/workflows`, `GET /proc/me`, `PGC_DomainHelp.display` (`label`), the read-only `records` read behind `GET /sources/{source}/rows`, starting a named workflow | Navigate reads (§3.2), session topics (§2.5), the edit policy (`PGC_EditPolicy`) and `PGC_ChangeLog`, the `arch-home-brain.md` §3.2 Slack leaks removed |
| **Contract** | `row`, `column`, `group` on the `human_gate` contract | A gridded form's answer may carry a subset of rows (§5.4) |
| **Pages** | Sign-in; the shell — 🏠, the *Pages* and *Domains* menus, 🔔, ⚙; the household's pages from `PGC_Page`, read-only — three to start: Home, Money, Inventory; workflow panels — *Start*, runs by label, the run stepped through in place; records panels with the view switch over the `grid` (read-only) and `list` views; summary panels with the `chart`, `metric` and `report` widgets; click-through and report Refresh; domain pages with their workflow panel; the run page and run drawer; Settings › Profile; every gate type of §5.2 | The page editor — *+ New page*, *Edit page*, *+ Add panel*, delete; the `document` view and the editable grid; Novia's region and Novia panels; 🧠 Help; Activity; the command bar; the rest of Settings; ⓘ on panels and terms; *Ask Novia about this*; Novia's `propose_page_change` |
| **Slack** | `gate_id` on buttons; the ephemeral "already answered" | `GATE_ANSWERED` message update; the Slack pager and pick-one modal (§5.4), with L1's gate-size check narrowed |
| **Domain views** | — | Grid and document views, cell editors, `display` metadata (§6); SERV batch and entity writes with version checks (§6.4) |
| **First workflow** | `manage_budget` (357): month pick, then one grid grouped by budget type, after Novia's four corrections | — |

Phase 0 builds every gate type because 🔔 reaches every waiting gate, whichever provider started
its run.

---

## 11. Security

The threat model is `docs/arch-security.md`; these are the site's own controls.

| Control | Design |
|---|---|
| **No internal key in the browser** | The browser holds only Cognito tokens; `WebApiFunction` holds the internal key |
| **Identity** | The user is the token's `sub`, verified by the API Gateway authorizer. `WebApiFunction` passes it to PROC as the principal (`arch-security.md` S5); no request body field names a user |
| **Markdown** | `/proc` markdown is LLM-written and may carry injected content. It is rendered **without raw HTML** and **without remote images** — an image URL can carry data out the moment it renders. Links open in a new tab with `rel="noopener noreferrer"` |
| **Content Security Policy** | Sent by CloudFront: scripts and styles from the site's own origin only, `connect-src` the site's origin and the Cognito domain, `img-src` the site's origin and `data:`, `frame-ancestors 'none'` |
| **Object-level checks** | Every resource taking an id — a gate, a run, a page, an output, a Novia session, later a record — is checked against the principal in PROC, never trusted from the URL |
| **Dependencies** | Lockfile committed; `npm audit` in `deploy-web.mjs` stops a deploy with a high-severity finding |
| **No CSRF surface** | Requests authenticate with a bearer header, not a cookie |

---

## 12. Open questions

1. **Inbox retention** (`arch-home-brain.md` §6.5) — how long `PGC_UiMessage` keeps a row; the
   latest completed run of every workflow a report names is kept regardless (§2.6).
2. **Custom domain** — the CloudFront default domain serves Phase 0; a household domain needs an
   ACM certificate in `us-east-1` and a DNS record.

---

## 13. Languages

The analysis is `arch-home-brain.md` §7. Phase 0 ships English only; these rules keep a second
language a matter of adding catalogs and language maps, not rewriting the app.

| Rule | Detail |
|---|---|
| **Catalogs from day one** | No user-visible literal in a component. Every string is a catalog key; English is the only catalog in Phase 0. Plurals and parameters in ICU MessageFormat. App words in `src/ui/web/app/locales/<locale>.json`; system-message keys from the shared `src/ui/shared/messages/<locale>.json`. Files, not a database table — `arch-home-brain.md` §7.3 |
| **Locale and timezone on the principal** | `GET /me` returns them; every `POST /runs` and gate response sends `locale` on the callback, so a run started on the web carries its user's language into `local_state` |
| **Formatting through `Intl`** | Numbers, dates, currency and sorting (`Intl.NumberFormat`, `DateTimeFormat`, `Collator`) with the user's locale and timezone — never `toLocaleString()` without a locale, never a literal symbol. Number entry accepts the locale's decimal separator (the shared rule already accepts a comma) |
| **The `dialog` stays plain strings** | PROC resolves language maps before a gate is sent (`arch-home-brain.md` §7.2), so §5's components never see one |
| **System messages by key** | A notification or error carrying `messageKey` and `params` is rendered from the catalog; its `message` text is the fallback |
| **Fixed words** | The top bar's menus (Pages, Domains, Activity) and Activity's entries (Runs, Schedules, Memory), the Help sections, the Settings entries (Profile, Security, Language, Dates & numbers, Appearance), the panel kinds, view and widget names, Novia, Start, Refresh, the nine vocabulary terms and their definitions (§4.6) — app words, catalog keys like any other. Page titles are the household's, stored as language maps |
| **Data-driven menus** | The *Domains* menu, domain pages and workflow panels come from `GET /workflows` (§3.1) in Phase 0 and `GET /domains` (§3.2) from Phase 1, with `label` already in the user's language; the app draws them and never translates a name itself |
| **Registry labels** | `display.label` and column labels may be language maps. PROC picks the user's locale, then the household's, then the first entry, then a humanised identifier (`budgets_expenses` → *Budgets expenses*); the fallback is marked in the response (`labelFallback: true`) so missing translations can be listed |
| **Layout** | `lang` set on the document from the locale; CSS logical properties (`margin-inline`, `padding-inline-start`) so a right-to-left language is not ruled out; no text baked into images |
| **User content** | Shown as entered, never machine-translated without being asked |
