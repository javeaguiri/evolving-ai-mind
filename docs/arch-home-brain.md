# evolving-mind-ai — Home Brain
<!-- Copyright (c) 2026 Javea Guiri. All rights reserved. -->
<!-- Licensed under the GNU Affero General Public License v3.0 (AGPL-3.0). -->
<!-- See LICENSE file in the project root for full license terms. -->

Version: 0.1
Status: Phase 0 scheduled — Sprint 14 (2026-10-18). Front end decided as a web site; multi-tenancy (§5) deferred until a partner commits
Last updated: 2026-10-06

Source: `docs/evolving-ai-home-brain-proposal-v1.pptx` (proposal draft v1, not yet presented).

---

## 1. Purpose

The Home Brain is evolving-mind-ai presented as **one assistant for the whole home**: home
control, finances, planning, learning and whatever domains a household creates, behind a single
experience instead of a dozen single-purpose apps.

This document covers two things:

1. **The Home Brain app** (§4) — a dedicated web/app experience layer, a second provider
   alongside Slack. This is the near-term work.
2. **A multi-tenant data model** (§5) — how the service tier could hold many homes. This is a
   direction kept open, not a plan.

---

## 2. Operating model

| Aspect | Position |
|---|---|
| Deployment | **Single user, single household instance.** One SAM stack per household, as today |
| Ownership | A hobby project of Javear's. The code is AGPL-3.0 |
| Product path | **Not firm.** If one exists, it is a separate entity resourced by a partner, licensing the code, with Javear as advisor. Distribution through home building and reform is the scenario in the deck |
| Design stance | Build the app for one household, **with an eye towards** multi-tenancy: keep the habits that leave the door open (§3.3), build none of the tenancy itself |

---

## 3. Starting position

### 3.1 PROC is already UI-agnostic

The experience/procedure partition (`MISTRAL.md`) means a second experience layer consumes what
Slack consumes today:

| Seam | Where | What it gives a new provider |
|---|---|---|
| Gate payload | `buildDialog` (`step-executor.mjs`) | A provider-neutral `dialog` — `typography`, `actions`, form `fields`, list items — never Block Kit |
| Callback routing | `routeCallback` (`callback.mjs`) | `callback: { provider, channel, threadId }` on every run; `provider` is the switch |
| Gate re-render | `buildDialog(step, localState)` | Any suspended gate can be rebuilt from `PGC_WorkflowRun` alone — no stored rendering needed |
| Run state | `PGC_WorkflowRun.status` | `awaiting_human_gate` identifies every gate waiting on a person |

### 3.2 Slack leaks to remove

Small and enumerable. Each becomes a provider-neutral name:

| Leak | Becomes |
|---|---|
| `PGC_Session.slack_thread_ts` | `PGC_Session.callback` — provider, channel and thread, as a run's (Sprint 18) |
| `slackUser` in `/chat` and `/novia` request bodies | The authenticated user, from the experience layer |
| `SQS_SLACK_RESULTS_URL` in `sqs-callback.mjs` and `proc/handler.mjs` | Results routed by `callback.provider` (§4.6) |
| `explain.mjs` prompt text "rendered in Slack" | "rendered as markdown" |
| `triggered_by: 'slack'` | The provider that triggered the run |

### 3.3 Habits that keep tenancy open

1. **SERV is the only path to data.** Every workflow step reaches storage through `serv-client.mjs`
   with filters, `orderBy`, `vectorSearch` and entity reads; no seeded workflow carries SQL.
2. **Novia's `run_sql` is the one exception** — read-only, through SERV `runSql`. It stays an
   exception.
3. **The browser never holds the internal API key.** The app has a real user identity even with
   one user, and identity comes from the authenticated token, never the request body.
4. **An LLM request is ordered from most shared to least shared.** The prompt cache is a prefix
   match, so a change anywhere invalidates everything after it. Text that is identical for every
   household (tool schemas, system prompt, standing instruction) comes first, then a household's
   slow-changing context (its workflows, its memories), then the session transcript. Nothing that
   changes within a session sits ahead of the transcript: a workflow version in Novia's Layer 1 is
   exactly that, and was removed for it. A session's rebuilt transcript is byte-identical to what
   the live round sent, so a resumed round appends rather than rewrites.
5. **Cache isolation between households is decided, not inherited.** A cache hit needs an exact
   prefix, so content cannot leak through it, but a fast response tells the sender that someone
   sent that prefix before. Whether households share a cache namespace is set by how the LLM
   provider scopes caches (per key, workspace or organisation), so before a second household joins:
   one provider key or workspace per household, or the provider's own statement that caches are
   isolated per key. Every logged LLM call carries the household, so cost is attributable per
   tenant.

---

## 4. The Home Brain app

### 4.1 Principles

- **A hybrid: the app owns navigation, the backend owns workflow content.** The app is a
  single-page application built on a JavaScript framework, with two modes of working:

  | Mode | What it covers | Who decides the content |
  |---|---|---|
  | **Navigate** | Lists the app fetches and keeps current — Novia sessions, workflows, runs, pending gates, domains — and drill-down into a domain's records, with direct edits where the registry allows them (§4.8) | The app, from JSON returned by REST services |
  | **Execute** | Running a workflow or a Novia conversation | The backend, exactly as for Slack: it pushes markdown text, forms and human gates, and the app displays them |

- **Workflow execution is unchanged.** Workflows, gates and Novia behave as they do for Slack. The
  backend sends the app what it sends Slack's renderer — markdown and the provider-neutral
  `dialog` — never Block Kit and never HTML. The app's job in this mode is the one `callback.mjs`
  does for Slack: turn markdown and `dialog` into the screen.
- **The partition rule holds as written.** `/proc` formats workflow content — `formatted_markdown`,
  report text, gate messages — so neither experience layer interprets raw workflow data. The only
  raw data the app lays out itself is in Navigate mode: lists and records, presented from the
  registry's own metadata.
- **The app holds no domain vocabulary.** It never knows what "inventory", "A/C" or "budget" means.
  Navigation comes from the domain registry, record layout from `PGC_Schema`, workflow content
  from the backend.
- **A second provider, not a replacement.** Slack keeps working. A run started in either can be
  seen in the app.
- **One page, many panels.** A console: navigation menus across the top, Novia on the left, a
  panel grid beside her. On a phone they become tabs.

### 4.2 Layout

The buildable shell — top-bar menus, pages of panels, workflows and their runs, Novia, Help and Settings — is `docs/arch-web-app.md` §4, which follows this layout.

Desktop:

```
┌────────────────────────────────────────────────────────────────────────────────┐
│ ◉ Home brain    Home › Inventory › Review          [ Ask the home brain… ]  🔔 3 │
├──────────────┬──────────────────────────────────────────────┬──────────────────┤
│ HOME         │ Needs you (3)                                │ Novia            │
│  ▸ Dashboard │ ┌──────────────────────────────────────────┐ │ ──────────────── │
│              │ │ Confirm merge of 2 items        2 min ago │ │ You: why is the  │
│ DOMAINS      │ │ [ Approve ]  [ Cancel ]                   │ │ shopping list    │
│  ▸ Inventory │ └──────────────────────────────────────────┘ │ naming the wrong │
│  ▸ Recipes   │                                              │ bread?           │
│  ▸ Budget    │ Home status                                  │                  │
│  ▸ Expenses  │ ┌──────────┐ ┌──────────┐ ┌──────────┐       │ Novia: alias 81  │
│  ▸ Flashcards│ │ tile     │ │ tile     │ │ tile     │       │ points at item   │
│              │ │ value    │ │ value    │ │ value    │       │ 17 …             │
│ ACTIVITY     │ └──────────┘ └──────────┘ └──────────┘       │                  │
│  ▸ Runs      │                                              │ [ proposed fix ] │
│  ▸ Schedules │ Recent activity                              │                  │
│              │  run · completed · 09:12                     │ ──────────────── │
│ SETTINGS     │  run · awaiting you · 08:40                  │ [ message…     ] │
└──────────────┴──────────────────────────────────────────────┴──────────────────┘
```

Phone — the same three regions as tabs, the command bar pinned to the top:

```
┌────────────────────────┐
│ [ Ask the home brain…] │
├────────────────────────┤
│ Needs you (3)          │
│ ┌────────────────────┐ │
│ │ Confirm merge …    │ │
│ │ [Approve] [Cancel] │ │
│ └────────────────────┘ │
│ Home status            │
│ ┌────────┐┌────────┐   │
│ │ tile   ││ tile   │   │
│ └────────┘└────────┘   │
├────────────────────────┤
│  Home   Domains  Novia │
└────────────────────────┘
```

Domain names and tiles above are illustrative. Both are data.

### 4.3 Regions and panels

Resources are in §4.7. **Mode** is from §4.1: *Navigate* is laid out by the app from REST JSON,
*Execute* is workflow content pushed by the backend.

| Region / panel | Mode | What it shows | Fed by |
|---|---|---|---|
| **Command bar** | Execute | One input, the equivalent of `/mind`; replies arrive as pushed content | `POST /commands` |
| **Breadcrumbs** | Navigate | Where the user is: Home › domain › record, or Home › run › gate | The client's own router |
| **Navigator** (top-bar menus) | Navigate | Home, each domain, Activity, Settings | `GET /domains` — the domain registry (`PGC_DomainHelp`) and each domain's live workflows from `PGC_Workflow`, the same read `/help` and `search_domain_help` make |
| **Needs you** | Navigate → Execute | The list of gates waiting on a person, newest first; opening one shows the gate as pushed content, answerable in place | `GET /gates` — runs at `awaiting_human_gate`, each rebuilt with `buildDialog`. **Includes scheduled runs**, whose `callback` is null — today such a gate suspends with nobody to answer it |
| **Home status** | Execute | Device and system state; pinned output of a status workflow (§4.9) | The latest inbox message of the named status workflow |
| **Recent activity** | Navigate | Runs by status and time; drill into a run's steps | `GET /runs`, `GET /runs/{runId}` |
| **Domain page** | Navigate | Drill-down into a domain: its records as a sortable, filterable table, a record and its child records, and the domain's workflows as actions. Fields the edit policy allows are editable in place; add and delete appear where the table allows them (§4.8) | `GET /domains/{domain}/schema`, `GET /domains/{domain}/records`, `GET /domains/{domain}/records/{id}` |
| **Workflow output** | Execute | A started workflow's markdown, forms and gates, in a panel beside the page that started it | Pushed inbox messages for the run |
| **Novia** (right) | Navigate → Execute | The session list, kept current; opening one shows the conversation, with her gated actions (`propose_workflow_fix`, `register_workflow`) as gates | `GET /minds-eye/sessions`; history from `PGC_SessionEntry`; new turns pushed |
| **Ask Novia about this** | Execute | From any panel, opens Novia with the current view as context — the run id, the domain, the record, the gate | The panel's own identifiers, passed into the opening message |

### 4.4 Gate rendering

Each `gate_type` gets one client component. The `dialog` the backend pushes is the one Slack's
renderer receives, with its content already decided and formatted by `/proc`; the app only
displays it. Markdown in a `dialog` or a notification is shown by a markdown component.

| `gate_type` | Web rendering |
|---|---|
| `list_selection` | A sortable table; row click or row action replaces typing an id |
| `form` | Typed inputs; with a grid hint (below), an **editable grid** with a single Save |
| `text_input` | Inline text area |
| `confirm` | Message and buttons |
| `review_object` | Read-only object or table view with actions |
| `choice` | Button group |
| `followup_prompt` | Inline prompt in the conversation |

**The form grid.** A bulk edit (Sprint 13's pattern) is a `form` gate whose `fields` hold one field
per editable cell. The web renders it as a grid when the fields carry a **generic layout hint**: a
row key and a column label per field. The hint is rendering vocabulary, not domain vocabulary, and
belongs on the `human_gate` `PGC_StepType` contract so Novia emits it. Slack ignores the hint and
stacks the fields as it does today. The row-id encoding in the field `name` stays workflow-local,
as Sprint 13 requires.

**Ceilings are per provider, and belong to the renderer.** A message caps a Slack form at 50 blocks;
the web has no comparable ceiling. A workflow gives a gate its whole set and never pages; Slack pages
or picks one row itself (`arch-web-app.md` §5.4).

### 4.5 Components

```
 Browser — single-page app (JS framework)
   │  Navigate: REST over HTTPS, JSON            ▲ Execute: pushed markdown,
   │  Execute: start, answer, send               │ forms and gates
   ▼                                             │
 ┌──────────────────────────────────┐
 │ WebApiFunction  EXP              │  /api/v1/ui/web/*  +  WebSocket
 └───────┬──────────────────┬───────┘
         │ SQS              │ HTTP + internal key
         │ (writes: the     │ (reads)
         │  same messages   │
         │  Slack sends)    │
         ▼                  ▼
 ┌─────────────────────────────────────────────────────────┐
 │ ProcFunction  PROC — unchanged business logic           │
 │ results for provider 'web' → inbox row → pushed         │
 └───────────────────────────┬─────────────────────────────┘
                             ▼
                 ServFunction  SERV  →  PostgreSQL
```

| Component | Role |
|---|---|
| **Single-page app** | A JavaScript framework app — React is the recommendation — bundled with esbuild, the bundler the Lambdas already use. Static files on S3 behind CloudFront. Client-side routing gives the breadcrumbs and deep links |
| **Identity** | A Cognito user pool, one user per household member. API Gateway validates the bearer token; the browser never holds the internal API key |
| **`WebApiFunction`** (EXP) | The app's REST service layer. Navigate reads call PROC with the internal key, as `SlackbotFunction` does; Execute actions enqueue the same SQS messages Slack enqueues |
| **PROC read endpoints** | The reads the REST resources need — domains, schema, records, gates, runs, sessions. PROC calls SERV; the experience tier never calls SERV directly |
| **Results for the web** | `enqueueCallback` routes by `callback.provider`: Slack's results go to the Slack results queue for Block Kit rendering; the web's are written to the inbox (§4.6) and pushed |
| **Push** | An API Gateway WebSocket carries each new inbox message — markdown, form or gate — to the open app, and list changes (a new session, a run finishing) so Navigate lists stay current. `GET /inbox` since a cursor catches up after a disconnect and is Phase 0's only mechanism |

All final decisions hold: ESM, esbuild, shared `LambdaExecutionRole`, Lambdas outside the VPC, SSM
`String` parameters.

### 4.6 Message flows

**Inbound.** The app sends the messages Slack already sends, with `callback.provider = 'web'` and
`threadId` set to the app's own thread reference:

| User action | Message |
|---|---|
| Command bar | `CLASSIFY_INTENT` |
| Novia message | `MINDS_EYE` / `MINDS_EYE_RESUME` |
| Gate response | `WORKFLOW_STEP resume_gate`, with the run's `stepExecutionId` so a second answer from another provider is a no-op |
| Start a domain workflow | `POST /proc/run-workflow` |

**Outbound.** PROC records every message it sends a person — gate, notification, error — in a
provider-neutral **inbox** (`PGC_UiMessage`: provider, thread reference, message type, JSON
payload, created/read times). For Slack it then enqueues the message as today; for the web the
inbox row is the delivery. The app reads the inbox for history, for new messages and on reconnect.
Slack keeps its own channel history and ignores the inbox.

**Reconnect.** Pending gates come from runs at `awaiting_human_gate`, rebuilt with `buildDialog`,
never from stored renderings — the gate the user sees is always the gate the run is waiting on.

### 4.7 API surface

REST resources, JSON in and out, spec-first in `openapi.yaml` before implementation. All under
`/api/v1/ui/web/`, bearer-token authorized.

**Navigate** — the app lays out what these return:

| Method and resource | Purpose | Behind it |
|---|---|---|
| `GET /domains` | Domains and their workflows | Domain registry, `PGC_Workflow` |
| `GET /sources/{source}/schema` | A table's or entity's columns, types, labels, foreign key targets, and what the edit policy opens — what the app needs to lay out and edit records. A source is a table, view or entity name | `PGC_Schema`, `PGC_EntitySchema`, `PGC_EditPolicy` |
| `GET /sources/{source}/rows` | Records with filter, sort and page parameters in the SERV filter vocabulary; `with_version` for a grid that saves | SERV `getRows` |
| `GET /sources/{entity}/records/{id}` | One document — the root and its child rows, each with its version | SERV `getEntity` `withVersion` |
| `GET /gates` | Gates waiting on a person | Runs at `awaiting_human_gate` |
| `GET /runs`, `GET /runs/{runId}` | Activity and a run's steps | `PGC_WorkflowRun`, `PGC_WorkflowRunStep` |
| `GET /minds-eye/sessions`, `GET /minds-eye/sessions/{id}/messages` | Sessions, and a conversation's history | `PGC_Session`, `PGC_SessionEntry` |
| `GET /inbox` | Pushed messages since a cursor, for catch-up | `PGC_UiMessage` |

**Execute** — each returns `202 Accepted` with the run or session it touched; what follows is
pushed:

| Method and resource | Purpose | Behind it |
|---|---|---|
| `POST /commands` | Free-text intent | `CLASSIFY_INTENT` |
| `POST /runs` | Start a named workflow with input | Run entry, as `POST /proc/run-workflow` |
| `POST /gates/{runId}/responses` | Answer a gate | `resume_gate` |
| `POST /minds-eye/sessions`, `POST /minds-eye/sessions/{id}/messages` | Open a session; send a message | `MINDS_EYE` / `MINDS_EYE_RESUME` |

**Edit** — direct record edits under the edit policy (§4.8); synchronous, each save one transaction
checked against the versions read, returning what was written. A source's domain comes from the
registry, never the request:

| Method and resource | Purpose | Behind it |
|---|---|---|
| `POST /sources/{table}/rows` | A grid's save — changed, new and removed rows, each changed or removed row with its version | Policy check, then SERV `saveRows` |
| `POST /sources/{entity}/records/{id}` | A document's save — the root's fields and each child table's rows, with the root's version | Policy check, then SERV `saveEntity` |
| `POST /sources/{entity}/records` | A new document, where the root table allows adding | Policy check, then SERV `saveEntity` |

### 4.8 Direct edits and the edit policy

A record changes by one of two paths:

| Path | Who uses it | Governed by |
|---|---|---|
| **Workflow** | Every workflow step that writes, whether started from Slack, the app, a schedule or Novia | The workflow's own design — its gates, validation and run record |
| **Direct** | The app's Edit resources (§4.7), from a domain page | The **edit policy** in the registry |

**The edit policy governs the direct path only.** Workflows are never restricted by it. A field
that is read-only to direct edits is one that only workflows change — a flashcard's review
schedule, written by the quiz — not one that nothing changes. A field can be open to both paths:
inventory quantity is edited directly from the app and also decremented by a meal-planning
workflow.

**Shape.** The policy is a row per table in `PGC_EditPolicy` (`arch-data.md` §4.3.7), an evolving
artifact beside the table's `PGC_Schema` row:

| Level | Declares | Where |
|---|---|---|
| **Field** | Open to direct edits, or not | `PGC_EditPolicy.columns` — a column named `true` is open; `{ "stamp": "<column>" }` opens it and stamps a timestamp column with each direct save's time (`arch-web-app.md` §6.4.2) |
| **Table** | Whether direct add and direct delete are allowed | `PGC_EditPolicy.add_rows`, `.delete_rows` |
| **New row** | The value a row added directly is given for a column it does not send | `PGC_EditPolicy.defaults` (`arch-web-app.md` §6.4.1) |

Illustrations: flashcard front and back are editable while session results are read-only; a
portfolio's holdings are editable, with add and delete allowed; a session table allows neither.

**Default: `read_only`.** A field is editable only when declared so. Columns the system maintains —
the primary key, timestamps, embedding columns, foreign keys a workflow resolves — are never
editable directly. Novia creates domains, and the policy is part of the domain she designs: she
proposes it with the tables, the gate confirming the domain shows it, and the user or Novia changes
it afterwards like any other registry fact. With tenancy (§5), a row without a tenant is a
domain's default and a home's row overrides it: an application-wide domain ships its default, a
tenant-specific domain has its home's row only. A column the system maintains is never opened by
any row.

**Enforcement is server-side.** `GET /domains/{domain}/schema` returns the policy so the app offers
edit controls only where it allows them, but the app is never the guard. The PROC endpoint behind
the Edit resources checks every field in the request against the policy and refuses the request
whole if any field is not editable. That endpoint is the only route for a direct edit — the
experience tier never calls SERV — so the check has one home, and workflows, which call SERV
directly, never meet it.

**What a direct edit inherits from SERV.** The database constraints, and embedding upkeep:
`updateRows` re-computes an embedding when one of its `embed_source` columns changes, so editing a
field that feeds an embedding keeps similarity search correct.

**Concurrent changes.** Every record read carries a version — an `ETag` from the row's
`updated_at`, which a per-table trigger maintains on domain tables. A table without `updated_at`
accepts no direct edits. A direct edit sends it back in `If-Match`; if a workflow or another edit changed the record
since, the edit is refused with `409 Conflict` and the app re-reads. A direct edit therefore never
silently overwrites a workflow's write, or the reverse.

**Audit.** Each direct edit writes one row — who, when, domain, record, and each field's old and new
value — to `PGC_ChangeLog`, in the same transaction as the edit. A workflow's changes are already traceable through its run record;
this gives the direct path the same, so "why does this record read 4?" is answerable by the user or
by Novia.

**Changing a read-only field.** A domain page lists the domain's workflows as actions; that list is
how a user reaches the workflow that changes a field they cannot edit directly.

**Who may edit.** The policy applies to every household member alike until Phase 3, where a
column's `true`, and a table's `add` and `delete`, may instead be a list of roles. The check is one
pure function given the whole principal — `{ user, roles }` now, `{ tenant, user, roles }` with
tenancy — so neither change alters its callers. The policy says which fields; which rows a person
may touch is tenant isolation, a different mechanism.

### 4.9 Home status and the device bridge

No step type reaches an external API today. Device state and control need **one new step type**
that calls an external HTTP API — a new system behaviour, so a new case in `step-executor.mjs` and
a `PGC_StepType` contract, never a hard-coded integration. The first target is a home-automation
hub such as Home Assistant, which already bridges climate, lighting, solar inverters and Matter
devices; the step type stays generic so any API qualifies.

- **Reading:** a status workflow calls the hub and formats its response, and the Home status
  panel pins that workflow's latest output. What each reading means is decided in the workflow.
- **Control:** a tile action starts a workflow; consequential actions pass a `confirm` gate.
- **Credentials:** hub tokens live in SSM like every other secret.

### 4.10 Phasing

| Phase | Delivers | Proves |
|---|---|---|
| **0 — Spike** | The framework app shell; `GET /gates`, `POST /gates/{runId}/responses` and `GET /inbox`; `provider: 'web'` end to end for one workflow; a `form` gate shown as an editable grid | The seam in §3.1 holds for a second provider; the grid answers the bulk-edit ceiling |
| **1 — Console** | Identity, the §4.7 resources, the edit policy and `PGC_ChangeLog` (§4.8), the WebSocket push, command bar, Needs you, navigator, domain drill-down, Novia panel; the Slack leaks in §3.2 removed | Daily use without Slack |
| **2 — Home status** | The external-API step type, a status workflow, tiles with actions | Device control from the brain |
| **3 — Household** | Several household members; per-member Novia threads; per-role edit policy (§4.8) | A family uses one brain |
| **Later** | Document, image and voice input; spoken output; always-on voice through an assistant device | The deck's "future work: the product experience" |

---

## 5. Multi-tenant data model (direction, not plan)

### 5.1 Flexible records

Domain data is stored as **records with JSON fields** instead of a physical table per domain. The
change lives **entirely in the service tier**: PROC, workflows, gates and Novia's designs keep
calling the same SERV contract and cannot tell a JSON-backed domain from a table-backed one.

Domains are registered with a **scope**:

| Scope | Examples | Owner |
|---|---|---|
| **Application-wide** | Pre-seeded domains — recipes, inventory, budget and expenses | Seeded with the system; every home gets the definition, each home its own records |
| **Tenant-specific** | One-off domains a household creates | That household alone |

### 5.2 What SERV takes on

| Concern | Today | With flexible records |
|---|---|---|
| **Integrity** | PostgreSQL enforces NOT NULL, CHECK enums, types, defaults, foreign keys and uniqueness; the registry mirrors the database | **SERV enforces** every constraint from `PGC_Schema` on write. Uniqueness is the hard case: code-level checks race, so each unique constraint becomes a unique expression index on the records table |
| **Typed comparison** | Column types | Filters and `orderBy` cast JSON values by the registered type |
| **Embeddings** | `vector` columns; similarity search is a sequential scan | Embeddings stored in the record's JSON and cast to `vector` at query time — the cast and `cosine_distance` are `IMMUTABLE`, so a partial HNSW expression index per domain and field is available when scale warrants it. `embed_source` inference is unchanged |
| **Entity joins** | Physical foreign keys via `PGC_EntitySchema` | Joins on JSON fields, with relationships enforced by SERV |
| **Novia's `run_sql`** | SQL against physical `PGD_` tables | SERV generates a typed view per domain over the records, so her SQL and debugging keep a relational face |

### 5.3 The `PGC_` half

Flexible records cover `PGD_` data. Many `PGC_` rows are also per home: workflows and intent
patterns Novia builds, memory, sessions and runs. The same **scope** applies to them — seeded rows
are application-wide, evolved rows belong to a tenant.

---

## 6. Open questions

1. **Scope of flexible records** — do application-wide domains also live as flexible records, or
   remain physical tables with only tenant one-offs in JSON?
2. **Cross-provider gates** — when a Slack-started run is answered in the app, how does the Slack
   message show it was answered elsewhere?
3. **Gate-size validation** — the L1 field-count check enforces Slack's ceiling. Does it stay at
   the lowest common provider ceiling while Slack remains a provider?
4. **Grid hint shape** — the exact field properties for row key and column label on the
   `human_gate` contract.
5. **Inbox retention** — how long `PGC_UiMessage` keeps delivered messages.
6. **Display metadata in the registry** — domain drill-down lays out raw records from
   `PGC_Schema`. Which display facts (label, format, currency, reveal threshold) the registry must
   carry for that, beyond types and enums.
7. **Framework** — React is the recommendation; the choice is open until Phase 0.
8. **Languages** (§7) — which languages first; whether a household has one language or each
   member their own; who translates the existing artifacts, and when.
9. **Proposal deck v1 corrections before it is presented** — slide 21 says external API connections
   are already built (they are not, §4.9); slides 2 and 18 quote the README's monthly cost rather
   than the measured steady state in `architecture.md` §16; slide 14 states schema-per-home
   isolation in the present tense; slide 17 places all `PGC_` tables in the shared layer (§5.3).

---

## 7. Multiple languages (analysis, 2026-10-22)

Nothing in the system is translated today, and nothing yet stops it being. This section says where
user-visible text comes from, how each source becomes multilingual, and which habits must start now
so the feature is not locked out. The web app's share is in `docs/arch-web-app.md` §13.

### 7.1 Where user-visible text comes from

| Source | Example | Who writes it | Today |
|---|---|---|---|
| **App chrome** | *Needs you*, *Save*, *Nothing is waiting for you* | The experience layer's code | English literals (Slack: `callback.mjs`, `interactive.mjs`) |
| **System messages** | *Workflow cancelled.*, a refusal, an error summary | System code — PROC and EXP | English literals in `run-workflow.mjs`, `callback.mjs` |
| **Workflow text** | A `message_template`, a field `label`, an option `label`, a `notify` template | The workflow author — Novia, or a seed | One language per string |
| **Workflow-computed text** | Markdown built in a `js_transform` — headings, totals, *Budget saved for …* | The workflow's code | One language, and **formatting baked in**: 1 of 18 workflows formats with `'en-US'`, 4 carry `USD` (measured 2026-10-22) |
| **Registry names** | Domain, table, column and workflow names; `PGC_DomainHelp` descriptions | `create_domain`, Novia | Identifiers double as labels — `budgets_expenses`, `planned_amount` |
| **LLM output** | Novia's replies, an `llm_call` summary | The model | Follows the language of the conversation, by accident rather than instruction |
| **Intent matching** | `/mind gastos de octubre` | `PGC_IntentMap` (110 patterns), domain aliases, embeddings | Patterns are English; another language falls through to the LLM tiers |
| **User data** | An expense title, a recipe step | The user | Stored as entered — the right behaviour |

### 7.2 How each source becomes multilingual

**The locale is part of the principal.** A user has a `locale` (and a `timezone`); a household has a
default. The web reads it from the user's profile, Slack from the user's Slack locale. It travels
with the run like the provider does — on `callback`, and seeded into `local_state` as `locale` — so
every step can use it.

| Source | Mechanism |
|---|---|
| **App chrome** | Message catalogs per experience layer, keyed, with ICU MessageFormat for plurals and parameters. Standard tooling (`react-i18next` or FormatJS on the web) |
| **System messages** | PROC sends a **message key with parameters** beside today's English text — `{ messageKey: 'run.cancelled', params: {…}, message: 'Workflow cancelled.' }`. The experience layer renders the key from its catalog and falls back to `message`. The partition rule holds: PROC decides *what* is said, the experience layer *in which words* |
| **Workflow text** | A display string may be a plain string **or a language map** — `{ "en": "Month", "es": "Mes" }`, the shape JSON-LD, ActivityPub and most headless CMSs use. The resolver (`resolveDisplayText`, `buildDialog`) picks the run's locale, then the household default, then the map's first entry. **Resolved in PROC**, so a `dialog` still carries plain strings and no renderer changes. A plain string keeps working — single-language households need nothing |
| **Workflow-computed text** | Numbers, dates and currency through `Intl` with `local_state.locale` and the row's own currency — never a literal locale or symbol. Words a transform writes come from a language map on the step (its `strings`) rather than literals in the code. This is the source that locks the feature out if left alone: text inside code cannot be translated without rewriting the code |
| **Registry names** | Identifiers stay identifiers. What a person reads comes from `display` labels — language maps — on the domain, table, column, entity and workflow (`arch-web-app.md` §6.3). A missing label falls back to a humanised identifier, as today |
| **LLM output** | An injected system-context token stating the reply language from the run's locale, in both brains' prompts. Prompts themselves stay in English — they are written for the model |
| **Intent matching** | Embedding and LLM tiers already accept any language if the embedding model is multilingual (to verify for `pplx-embed`). Patterns and aliases gain a `locale`; a pattern is matched only against input in its language |
| **User data** | Not translated. Optional *translate this* through Novia, on request |

### 7.3 Where translated text is stored — no translation table

**Translated text lives with the thing it describes**: in the artifact for evolving text, in catalog
files for system text. No PGC table holds translations.

| Text | Stored in | Form |
|---|---|---|
| Workflow text | The `PGC_Workflow` row's own step JSON | A language map in place of a plain string |
| Registry labels | `display` on `PGC_Schema`, `PGC_EntitySchema`, `PGC_DomainHelp`, `PGC_Workflow` | A language map per label |
| System messages | A catalog **file** per language, shared by the experience layers — `src/ui/shared/messages/<locale>.json`, keyed by the `messageKey` PROC sends | Static system code, versioned and deployed with the code that emits the key |
| App chrome | A catalog **file** per language in the app — `src/ui/web/app/locales/<locale>.json`; Slack's own words in `src/ui/slackbot/locales/` | Static system code |
| A user's locale and timezone | The identity provider — Cognito's standard `locale` and `zoneinfo` attributes; Slack's user locale | Profile attributes |
| The household default | A `PGC_SystemContext` preferences row | One value |

**No schema change is needed until a second language is.** `display` (Phase 1 of the web app) is
the first column to carry language maps; `docs/arch-data.md` records it when it is added.

**Translating existing artifacts.** Language maps are filled **once per change**, not per render: an
LLM pass over a workflow's or registry row's display strings writes the other languages, reviewed
like any other artifact change (Novia's gate, or a dev script for seeds). This keeps the system's
cost principle — an LLM is never called twice for the same problem.

### 7.4 Habits that keep the door open — start now

1. **No literal locale or currency in workflow code.** `Intl` with `local_state.locale`; currency
   from the data. Novia's `js_transform` contract says so.
2. **No user-visible literals in experience-layer code** — the web app routes every string through
   its catalog from the first component, even with only English in it.
3. **New system messages carry a key** beside their English text.
4. **Labels come from `display`, never from identifiers**, wherever a new view or gate needs one.
5. **Dates stored as `timestamptz`**, shown in the user's timezone.

Nothing in 7.2 needs a schema change before a second language is wanted; 7.4 is what keeps that true.
