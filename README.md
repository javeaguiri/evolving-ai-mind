# evolving-mind-ai

> A self-evolving, low-cost assistant for home or work — it builds the memory and the routines you ask for, then runs them with little or no AI.

[![License: AGPL-3.0](https://img.shields.io/badge/License-AGPL%203.0-blue.svg)](LICENSE)
[![AWS SAM](https://img.shields.io/badge/infra-AWS%20SAM-orange)](https://docs.aws.amazon.com/serverless-application-model/)
[![Node.js 24](https://img.shields.io/badge/runtime-Node.js%2024%20ESM-green)](https://nodejs.org/)

---

## What Is evolving-mind?

**A self-evolving assistant for home or work: environment controls, finances, planning, learning, science labs and more.** It works through **Slack** and through **its own website**, a customizable site of pages that adapts to a PC or a mobile phone.

You describe what you want to keep track of or get done in plain language. evolving-mind designs the tables to hold it, builds the routines (workflows) that act on it, and stores both in PostgreSQL, where they are reused indefinitely. Over time the brain becomes more capable: it adds new domains, new workflows and new prompts, and it records how well its own outputs worked so it can improve them. This is what makes it self-evolving.

The design philosophy is strict: **LLMs are used sparingly.** Once a workflow exists it runs as ordinary code against the database, and the great majority of operations are Lambda + PostgreSQL with no LLM call at all. LLMs are invoked for genuinely new problems and for conversation with the agent.

### What it costs to run

| | Monthly cost |
|---|---|
| **Today** | **$22–$50/month**, depending on how much the minds-eye agent is used. The database (RDS) is about **$15/month**; the rest is LLM API fees. Creating and altering workflows with the agent is the expensive part: a session can cost up to **$6** in Perplexity API fees. Running finished workflows costs little or nothing in LLM fees |
| **Goal** | **Under $15/month**, by exploring other platform and LLM API sourcing and cheaper model types and versions |
| **Multi-tenant target** | **$10/month** per household, once the multi-tenant enhancements share the platform across households |

What makes it *usable* is the **minds-eye agent**, a conversational agent that reasons about the system's own state and extends, repairs and maintains it on request. You give the agent whatever name you like.

---

## Who Can Benefit?

Anyone who keeps track of things, repeats routines, or wants one assistant that remembers how they like things done, without paying for a large AI subscription on every action.

| Who | What it does for them |
|---|---|
| **Households** | Pantry and inventory, recipes and meal planning, spending, receipts, budgets and recurring bills, and, through the planned device bridge, the home's climate, lighting, energy and cameras |
| **Small businesses and teams** | Stock, orders, expenses and schedules kept in structured records the whole team can see and edit on the web, with routine paperwork turned into reusable workflows |
| **Learners and teachers** | Flashcard decks, practice drills, quiz scoring and spaced repetition, with progress kept over time |
| **Investors** | Holdings, lots, prices and performance tracking |
| **Labs, makers and hobbyists** | Sample and experiment logs, equipment and supplies, observations recorded and reported the same way every time |
| **Anyone else** | Any domain you can describe in plain language: the brain designs it on request |

Because routines are stored and reused rather than re-asked of an LLM each time, running costs stay low (see *What it costs to run*), and everything the brain builds stays in your own database.

---

## Two Ways In — Slack and the Web

| Surface | What it offers |
|---|---|
| **Slack** | Slash commands (`/mind`, `/help`, `/novia`, …), threaded replies, and interactive Block Kit questions whenever a workflow needs a decision |
| **Website** | A customizable site of **pages made of panels**: records in editable grids, a record and its related rows as one document, workflows and their runs, reports, and the agent itself in a region beside every page. It adapts to the screen: panels sit side by side on a PC and stack on a mobile phone, where the agent becomes a tab. Pages are built and rearranged on the site itself (or by asking the agent), and sign-in uses Cognito with TOTP two-factor authentication |

Both surfaces answer the same workflows. A question a run waits on can be answered on either, and the other shows that it was answered. The procedure layer decides *what* is shown. Each surface decides only *how* it is drawn, so further surfaces (a voice interface, another chat tool) can be added without touching business logic.

---

## Troubleshooting Tools — Replay, Explain and Test

When a workflow does something unexpected, the evidence is already recorded. Every LLM call writes its full assembled prompt, input, output and reasoning to a diagnostic session (`PGC_Session` / `PGC_SessionEntry`), and every step writes an audit row (`PGC_WorkflowRunStep`). The troubleshooting tools are built on those records.

| Tool | What it does |
|---|---|
| **Replay** (`/replay`, `replay.mjs`) | Re-runs a past workflow run as a **real run**, with real state, transforms, database reads and writes, and questions. Only the LLM calls are answered from the original run's recordings, so it costs nothing in LLM spend. A recording is matched by a fingerprint of the exact request. If a prompt, schema or input has changed since the run, replay **stops at that step** and reports what differs, and you choose to use the recording, call the LLM live, supply a response yourself, or abort. `/replay` lists recent runs, `/replay <runId>` replays one, and `/replay <runId> record` stops at every LLM call. With no differences, a replay is a free regression test: a change that alters nothing replays without stopping |
| **`/explain`** | Ask why a run did what it did. It lists the run's LLM steps and answers questions about the one you choose, using the exact prompt, input and output that step had, including the model's own reasoning when it gave some. Follow-up questions keep going from there |
| **The agent's test tools** | The agent tests in the **sandbox**, a copy of the tables, so household data is never written (`start_test`, `reset_test`, `end_test`). There she runs a workflow and answers its questions herself (`run_workflow`), replays a past run (`replay_run`), and reads every step of a run and every LLM exchange (`read_workflow_run`, `read_session_entry`). Given only a symptom, she diagnoses from these records and proposes the fix through a confirmation gate |
| **Simulation** (`simulate_workflow`) | Checks a workflow without running it: shape and routing (L1), then data flow through every step with its transforms executed (L2). Every workflow passes it before it is registered |
| **Self-repair** | When an LLM's output fails validation twice, the prompt's error log records why. Repeated truncation raises the prompt's output limit automatically, and an output schema the LLM provider rejects is repaired by a system workflow (`diagnose_prompt_schema`) |

---

## The Minds-Eye Agent — The Central Tenet

**Everything else in this system exists to be operated by an agent that reasons about it.**

The minds-eye agent is how a person works with evolving-mind. Where the rest of the system runs pre-defined workflows in response to classified intents, the agent reasons dynamically about the system's current state and chooses its own sequence of actions: it reads the schema, queries live rows, simulates a change, tests it in a sandbox, and proposes a write that a human confirms before it lands. You talk to it in Slack or in its region on the website, and its scope is the whole system rather than one workflow.

### It has a name, and the name is yours to choose

The agent has two names, and only one of them belongs to the code:

| Name | Where it lives | How to change it |
|---|---|---|
| **`minds-eye`** | System code: `minds-eye.mjs`, the `MINDS_EYE` SQS message types, `session_type = 'minds_eye'` | A code change. This is the static system name |
| **Your name for the agent** | `PGC_SystemContext.minds_eye_preferences.name` | One `updateRows` call, with no code change, migration or deploy |

In this repository the second name is **Novia**, because that is what the author calls her. That is a runtime preference, not a system fact. Every user-facing message reads the display name from `PGC_SystemContext` at session start, so a household that prefers *Ada*, *Jarvis*, or simply *Brain* changes one row and the system answers to that name. The Slack command (`/novia` here) is registered in the Slack app dashboard rather than in code, and is renamed the same way.

### What the agent does

| Role | What it means |
|---|---|
| **Extender** | Designs, simulates and registers new workflows; extends existing ones; chains workflows around a decision; changes the website's pages. This is the primary role |
| **Improver** | Changes data, configuration and schema. Every write passes a human confirmation gate |
| **Tester** | Tests her own work in a sandbox (a copy of the tables, so household data is never written), answering the workflow's questions herself and replaying past runs with their recorded LLM responses |
| **Advisor** | Mentions what it noticed in passing (cost patterns, routing gaps, domain health) as part of the answer it was asked for, never as an unsolicited session |

It works through a catalog of native function-calling tools. Read tools (`query_table`, `read_workflow`, `read_prompt`, `read_pages`, `check_entity`, `simulate_workflow`, `search_domain_help`, …) run without confirmation. Write tools (`register_workflow`, `propose_workflow_fix`, `propose_schema_fix`, `propose_page_change`, `propose_entity_fix`, `update_data`, `schedule_workflow`, …) are gated: the agent proposes, the human approves, and only then does anything change. Defects in the harness itself it diagnoses and reports; it does not patch system code.

### Why this is the central tenet and not a feature

Workflow generation used to be a fixed pipeline (`create_workflow`) that asked the questions it had been told to ask and produced what it could. That pipeline was measured against the agent doing the same job in conversation, and the agent won on the two properties that matter for a system meant to be lived with:

- **It costs no more.** Building a real workflow end to end through the agent came in at **$1.376**, against the pipeline's **$1.42** for equivalent work.
- **It repairs.** Given a symptom and nothing else, it diagnosed and fixed a live defect unaided for **$0.672**. A generation pipeline cannot do this at all, because it cannot inspect what it built.

The agent is therefore not a helper added to the brain after the fact. It is how the brain is extended, corrected and maintained over its life. Everything else this README describes is machinery the agent operates.

---

## Roadmap

| Plan | What it brings |
|---|---|
| **Domain creation moves into the agent** | Creating a new domain is still a fixed workflow (`create_domain`): research, preference questions, schema design, DDL, registration. As happened with workflow building, this moves into the minds-eye agent. She designs the domain in conversation, asks only the questions that matter for it, checks the schema against the registry, tests it in the sandbox and proposes it through a confirmation gate. She can then repair a domain later, which the pipeline cannot. The `create_domain` workflow is then retired, as `create_workflow` was |
| **An MCP server: devices, security and files** | A Model Context Protocol server that bridges the brain to the outside world: **device and security bridges** (Home Assistant, Matter devices, ONVIF cameras) for climate, lighting, energy and security, and **files and media on S3** (receipts, documents, photos). The agent and the workflows can then read status, act on a device behind a confirmation gate, and file what they receive, each integration being configuration, not code |
| **Charts and metrics on the website** | `chart` and `metric` panels, so a page shows trends and figures alongside its records |
| **Ask the agent about this** | Ask the agent about any panel, record or run directly from where it is shown |
| **Several households** | Multi-tenancy is designed for but deferred. The system is built for one household today, with tenancy kept open |

---

## What Can evolving-mind Create?

From a plain-language request in Slack or on the website, the brain can:

- **Create new domains on demand.** Ask for one in plain language, for example *"I want to track lab samples"*, and the brain designs a full relational schema, creates the tables in PostgreSQL, registers their metadata, and makes the domain available at once for data entry, queries and the website, with no manual coding. Today a request like this runs through `/create-domain`; it is moving fully into the agent (see Roadmap).

- **Example domains** (none are built in; each is created on request):
  - 🍳 **Recipes**: ingredients, instructions, nutritional data, tags
  - 📦 **Inventory**: items, quantities, locations, categories, reorder levels
  - 💶 **Spending**: receipts, categories, budgets, recurring expenses
  - 📈 **Stock portfolios**: holdings, lots, prices, performance tracking
  - 🎓 **Teaching tools**: flashcard decks, practice drills, quiz scoring, spaced repetition
  - 🔬 **Lab records**: samples, experiments, observations, equipment
  - 🎯 Any domain the user can describe in plain language

- **Build workflows for a domain**: processing a receipt, reviewing the inventory, a quiz session. The agent builds them, and they can run on demand or on a schedule.

- **Manage its own domains**: the brain knows which domains it has built (`PGC_Schema`, `PGC_DomainHelp`), answers `/help` with each domain's commands and workflows, and changes a schema when needs change.

---

## How the Brain Thinks — Intent Pipeline

```
User (Slack or web): "add 3 cans of tomatoes to my pantry"
       │
       ▼
Tier 1 — Intent Preprocessor (coded logic, no LLM cost)
       │
       ├── Exact match in PGC_IntentMap?     → load cached workflow → run
       ├── Simple CRUD pattern?              → build ad-hoc step   → run
       ├── Alias match in PGC_DomainHelp?    → load workflow       → run
       └── Novel / ambiguous intent          → cheap LLM classify
             └── Known workflow suggested?   → load workflow       → run
             └── Genuinely new problem?      → hand to the agent
       │
       ▼
Step Processor  (SQS-driven, one Lambda invocation per stack frame)
       │
       ├── serv_* steps    → SERV layer (database operations)
       ├── llm_call steps  → LLM provider (model chosen by task category)
       ├── iterator        → one item frame at a time on the execution stack
       ├── human_gate      → question on Slack or the web, stack suspends
       ├── js_transform    → sandboxed JS with AST security gate
       └── notify          → reply to the Slack thread or the web inbox
```

The execution stack lives in `PGC_WorkflowRun.stack`. A sequential iterator **never** fans out: it pushes one item frame, waits for it to complete, then pushes the next. At any moment there is exactly one SQS message in flight per workflow run.

---

## Architecture Summary

### AWS Stack

| Component | Choice |
|---|---|
| Runtime | Node.js 24.x ESM, arm64 Graviton2 |
| Bundler | esbuild (ESM-native, CJS shim banner) |
| Infrastructure | AWS SAM + CloudFormation |
| Compute | AWS Lambda (5 functions); EventBridge Scheduler for scheduled workflows |
| Queuing | AWS SQS (WorkflowQueue + SlackResultsQueue, each with a dead-letter queue) |
| Database | PostgreSQL 16 on RDS (PGC + PGD tables), pgvector, encrypted at rest (`aws/rds`) |
| UI | Slack bot, and a web app (React, S3 + CloudFront, Cognito sign-in with TOTP): `docs/arch-web-app.md` |
| LLM | Pluggable, currently routed through Perplexity's gateway; model selection is coded logic |
| Region | us-east-2 |

### OVH Slack Stack (Sprint 25)

| Component | Choice |
|---|---|
| Runtime | Node.js 22.x ESM in always-on containers |
| Application services | Slackbot HTTP, PROC HTTP, PROC worker, SERV HTTP, and Slack callback worker; scheduler entrypoint built but stopped initially |
| Infrastructure | Docker Compose, Traefik, private immutable GHCR image |
| Keycloak | Production mode behind Traefik; HTTP backend on port 8080 with `xforwarded` headers and strict external HTTPS |
| Queuing | Durable RabbitMQ quorum queues and DLQs; workflow ack-on-receipt |
| Scheduling | `PGC_Schedule` included in bootstrap; timer/tools deferred to a later task/PR |
| Database | PostgreSQL 16 + pgvector; 21 generic PGC tables, no AWS data port |
| Deployment gate | Compose profile `ovh-app` **and** `OVH_APP_DEPLOY_ENABLED=true`; scheduler also requires `OVH_SCHEDULER_DEPLOY_ENABLED=true` |
| Webapp | Remains on AWS; no webapp migration in Sprint 25 |

### AWS Mirror — Five Lambda Functions

| Function | Trigger | Tier | Purpose |
|---|---|---|---|
| `evolving-mind-ai-slackbot` | API Gateway | Experience | Receives Slack slash commands + interactive button clicks, enqueues to WorkflowQueue |
| `evolving-mind-ai-proc` | API Gateway + SQS WorkflowQueue | Process | Step Processor, intent pipeline, minds-eye agent, workflow orchestration, the web's pages and records |
| `evolving-mind-ai-serv` | API Gateway | Service | DDL executor, table and entity CRUD, the test sandbox, PGC bootstrap |
| `evolving-mind-ai-slack-callback-listener` | SQS SlackResultsQueue | Experience | Posts threaded Slack replies, renders Block Kit dialogs |
| `evolving-mind-ai-web-api` | API Gateway, Cognito authorizer | Experience | The web app's routes: an allow-list, each called on PROC as the signed-in person |

`evolving-mind-ai-proc` has a dual trigger: HTTP for direct API calls and SQS for asynchronous workflow execution. The same endpoint modules handle both transports identically. `req.source` (`'http'` or `'sqs'`) determines only the response path.

### Two Families of Tables

| Prefix | Purpose |
|---|---|
| **`PGC_*`** | System config: workflow definitions, prompts, schemas, intent maps, sessions, pages |
| **`PGD_*`** | User domain data: everything the brain creates at runtime |

PGC and PGD are one PostgreSQL database separated by table prefix.

### PGC System Tables (21 bootstrapped)

| Table | Role |
|---|---|
| `PGC_Schema` | Registry of every table in the system, including itself, with each column's display (label, hidden, format) |
| `PGC_TableMap` | Security gatekeeper: SERV rejects any write to an unregistered table |
| `PGC_EntitySchema` | Multi-table business entity definitions (a record and its related rows), queried with `jsonb_agg` |
| `PGC_DomainHelp` | User-facing command aliases and help text per domain; pgvector embedding for semantic search |
| `PGC_Workflow` | Reusable workflow definitions, versioned, with quality scores and guardrail thresholds |
| `PGC_WorkflowRun` | One row per execution, holding the live execution stack and safety counters |
| `PGC_WorkflowRunStep` | Append-only audit log, used for idempotency and debugging |
| `PGC_WorkflowRunLock` | Reserved for future parallel execution (optimistic locking) |
| `PGC_Prompt` | LLM prompts with version history, output schema, samples and error log |
| `PGC_IntentMap` | Pattern-to-workflow mappings for coded intent matching |
| `PGC_SystemContext` | Runtime self-description injected into LLM prompts, including the agent's name |
| `PGC_StepType` | Catalogue of valid step types with input/output contracts |
| `PGC_Capability` | Registry of what the system can currently do, injected into LLM prompts |
| `PGC_Memory` | Persistent memory: episodic, semantic and procedural memories injected into LLM calls by scope and budget |
| `PGC_Session` | One row per agent / chat / explain session: topic, label, last activity, and where replies go |
| `PGC_SessionEntry` | One row per turn; rebuilds the LLM messages array, with `role = 'tool'` for the agent's tool calls |
| `PGC_UiMessage` | The web inbox: every message and question a run sends, and every answer given |
| `PGC_Page` | The website's pages and their panels, versioned |
| `PGC_EditPolicy` | What the website may edit directly, per table, and a new row's defaults |
| `PGC_ChangeLog` | Every direct edit made on the website, written in the same transaction as the edit |
| `PGC_Schedule` | Durable OVH schedules, original expressions/input, and next/last fire times; empty on fresh bootstrap |

A SQL view `PGC_WorkflowStats` is also installed on bootstrap. PROC uses it when building LLM prompts for workflow evaluation.

### Step Types

Workflows are JSON documents built from 19 registered step types (`PGC_StepType`): `llm_call`, `js_transform`, `human_gate`, `condition`, `iterator`, `simulate`, `notify`, `end`, `write_memory`, and the SERV data steps `serv_schema`, `serv_insert`, `serv_query`, `serv_update`, `serv_upsert`, `serv_delete`, `serv_entity_query`, `serv_entity_get`, `serv_entity_schema`, `serv_entity_insert`. A new system behaviour is a new step type in `step-executor.mjs`; new business logic is a new or updated workflow, never code. `docs/arch-step-types.md` documents each one.

### Validation and Testing of Workflows

Every workflow passes the **simulation engine** (`simulation-engine.mjs`) before it is registered: L1 checks shape and routing, and L2 traces data flow through every step and runs its transforms. The agent can then test a workflow in the **sandbox** (`docs/arch-sandbox.md`), a schema of copied tables where her test runs write nothing to household data. See **Troubleshooting Tools** for replay and the rest.

### Semantic Search — pgvector

Embeddings (`pplx-embed-v1-4b`, 2560 dimensions) power domain matching in the agent's `search_domain_help` tool, the intent classifier's domain alias pass, and `/help` search.

> **Changing the embedding model dimension requires updates in two places:** `EMBEDDING_DIMENSION` in `src/shared/embed-client.mjs` AND the `embedding_config` row in `PGC_SystemContext`.

---

## Directory Structure

```
evolving-ai-mind/
├── template.yaml                     # SAM / CloudFormation: all infrastructure
├── openapi.yaml                      # API Gateway OpenAPI definition
├── docs/                             # architecture.md (read first), arch-*.md, backlog, sprints/
├── dev_scripts/                      # upsert-* (seeds → PGC), pull-*, deploy-web.mjs, replay.mjs, migrations
├── household/                        # This household's pages, domains, edit policy and display (data, not system seeds)
├── tests/                            # unit/ (node --test) and integration/
│
└── src/
    ├── shared/                       # Cross-cutting utilities: Lambda, SQS, LLM, embedding, SERV and scheduler clients
    │
    ├── ui/                           # Experience tier
    │   ├── slackbot/                 # Slack: slash commands, interactive clicks, callback.mjs (Block Kit rendering)
    │   ├── web/api/                  # WebApiFunction: the web app's allow-listed routes, on PROC as the signed-in person
    │   ├── web/app/                  # The web app: React, built by dev_scripts/deploy-web.mjs, runs in the browser
    │   └── shared/                   # Rules both surfaces apply alike
    │
    ├── proc/                         # Process tier: all business logic
    │   ├── handler.mjs               # Dual HTTP + SQS dispatch
    │   ├── classify-intent*.mjs      # Intent pipeline
    │   ├── run-workflow.mjs          # Step Processor: generic declarative workflow execution
    │   ├── step-executor.mjs         # Per-step-type handlers
    │   ├── template-resolver.mjs     # {{variable}} resolution, path traversal
    │   ├── review-output.mjs         # Ajv + semantic validation of LLM output, correction loop
    │   ├── simulation-engine.mjs     # L1/L2 workflow validation
    │   ├── minds-eye.mjs             # The minds-eye agent's loop and tools
    │   ├── llm-harness.mjs           # LLM call assembly, memory retrieval
    │   ├── pages.mjs, sources.mjs, gates.mjs, runs.mjs, inbox.mjs, …   # The web's resources
    │   └── …                         # create/delete domain and workflow, help, chat, explain, scheduling, replay
    │
    └── serv/                         # Service tier: DB access only
        ├── handler.mjs               # Route dispatcher
        ├── schema.mjs                # DDL + PGC_Schema registry
        ├── table.mjs, entity.mjs     # Table and entity CRUD, gated by PGC_TableMap
        ├── row-writes.mjs            # The web's versioned grid and document saves
        ├── sandbox.mjs               # The agent's test sandbox
        ├── init-brain.mjs            # Bootstrap: PGC table creation + seeding
        └── templates/pgc/            # PGC table definitions (static ES imports) and seeds/
```

---

## Current State

The system runs daily for one household in production, used from Slack and the website. **2,432 unit tests** (`node --test tests/unit/*.test.mjs`).

| Capability | Status |
|---|---|
| Intent pipeline: `/mind`, coded matching first, LLM only for the unmatched | ✅ Live |
| Domain creation (`/create-domain`, the `create_domain` workflow) | ✅ Live; moving into the agent (see Roadmap) |
| Step Processor, all 19 step types, human gates of every type | ✅ Live |
| The minds-eye agent (`/novia`): build, repair, test in the sandbox, change pages, schedule | ✅ Live, in Slack and on the web |
| Workflow validation: simulation engine L1/L2 | ✅ Live |
| Scheduled workflows (EventBridge Scheduler) | ✅ Live |
| Memory layer: episodic, semantic, procedural | ✅ Live |
| pgvector semantic search | ✅ Live |
| Website: pages of panels, editor, records in grids and documents, the agent beside every page, every gate answered in the browser, PC and phone | ✅ Live |
| `/help`: each domain's commands and workflows | ✅ Live |
| `/shutdown`: cancel all active runs | ✅ Live |
| `create_workflow`: the original generation pipeline | ⚠️ Superseded by the agent; pending removal |
| `design-domain.mjs` | ⚠️ Dead code; pending removal |

Open items and known limitations are kept in `docs/backlog.md`.

### Milestones

| Milestone | Status |
|---|---|
| Foundations: three-tier serverless stack, SERV CRUD, PGC bootstrap, Slack interactivity, the Step Processor, `/create-domain`, the intent pipeline (tags `v3.2-*`) | ✅ Done |
| Sprints 2–4: generated workflows run end to end; validation by routing matrix and smoke tests; memory layer; sessions, `/chat` and `/explain` | ✅ Done |
| Sprint 5: the minds-eye agent, phase 1 (read tools, gated writes, sessions, memory); pgvector live | ✅ Done |
| Sprints 6–8: pantry and expense domains, MVP gaps, replay harness and cost stop | ✅ Done |
| Sprints 9–12: the agent builds workflows (superseding `create_workflow`), viability checkpoints, usability and administration, the repair loop | ✅ Done |
| Sprints 13–16: editing lists of records; encryption at rest; the agent tests her own work in a sandbox; the web app's backend | ✅ Done |
| Sprint 17: the website, phase 0 (S3 + CloudFront, Cognito with TOTP, pages of panels, every gate type) | ✅ Done |
| Sprints 18–20: the agent on the web; records viewed and edited in grids and documents; edit policy, column display, server-side sort and filter | ✅ Done |
| Sprints 21–22: the household builds its own pages on the web; the agent changes pages and repairs what a panel shows | ✅ Done |
| Sprint 23: the web keeps up with you (a question drawn at once, the grid where you left it, a page change shown before it is approved) | ✅ Done |
| Sprint 24: OVH foundation — VM, PostgreSQL/pgvector, RabbitMQ, Keycloak and Traefik | ✅ Done |
| Sprint 25: permanent production Slack on OVH; webapp stays on AWS; no data migration | 🟡 Active |

Each sprint's outcome and retro: `docs/sprints/sprint-NN.md`.

---

## Installation

> **Two install paths.** **Path A (OVHcloud)** runs all Slack traffic in always-on Node.js containers on one VM, with Docker Compose, PostgreSQL/pgvector, RabbitMQ, Keycloak and Traefik. **Path B (AWS)** keeps the webapp and the legacy Slack stack deployable for rollback. Sprint 25 starts OVH with generic seeds only: no AWS data migration is included. Application deployment requires both the Compose `ovh-app` profile and `OVH_APP_DEPLOY_ENABLED=true`; foundation-only deploys do not start the app or publish its image. See `docs/ovh-slack-cutover.md` for the separate production approval and rollback procedure.

---

## Path A — OVHcloud (target platform)

### Prerequisites (Path A)

| Tool | Version | Notes |
|---|---|---|
| Node.js | 22.x LTS | Same runtime the OVH application containers use; the AWS mirror uses Node.js 24.x |
| Git | any | |
| `psql`, `pg_dump`, `pg_restore` | Postgres 15+ | For bootstrap verification and data port |
| A GitHub account | | A fork or push access — CI deploys the stack |

You will also need:

- An **OVHcloud Public Cloud project** (create in the OVH console) with an SSH key registered
- **OVH API credentials** (application key/secret + consumer key scoped to the project)
- A **Slack app** with a bot token and signing secret
- An **LLM API key** (Perplexity during migration; a later sprint switches providers)
- A **registered domain** you control, with an active DNS zone and authoritative nameservers
  (manual Step A0; TLS is issued automatically by Let's Encrypt)

### Step A0 — Register the Domain and Configure DNS

Domain registration and DNS delegation are manual steps at your registrar and DNS provider;
deployment does not perform them.

1. Register the root domain and confirm that its exact spelling is active. Registration may be a
   paid external step.
2. Set the domain's authoritative nameservers at the registrar to your DNS provider, and create
   the matching DNS zone there. The registrar and DNS provider must reference the same nameservers.
3. Set `APP_DOMAIN` and `KC_HOSTNAME` in the appropriate GitHub Environment to the exact public
   hostnames you will use.
4. After the first apply provides `instance_ip`, create these records, replacing the variable names
   with your actual hostnames:

   | Hostname | Type | Value |
   |---|---|---|
   | `APP_DOMAIN` | `A` | VM `instance_ip` |
   | `KC_HOSTNAME` | `A` | The same VM `instance_ip` |

   Instead of a second `A` record, `KC_HOSTNAME` can be a `CNAME` to `APP_DOMAIN`.

5. Verify public resolution before testing HTTPS. Replace these example names with yours:

   ```bash
   dig +short app.example.com A
   dig +short auth.app.example.com A
   dig +short example.com NS
   ```

   The commands must return the expected IP addresses and authoritative nameservers, not
   `NXDOMAIN`. If `curl` reports `Could not resolve host`, check registration and nameserver
   delegation before investigating Keycloak.

Let's Encrypt uses the public HTTP challenge, so ports 80 and 443 must be reachable. Certificate
issuance can take several minutes after DNS propagates.

### Step A1 — Clone and Install Dependencies

```bash
git clone https://github.com/javeaguiri/evolving-ai-mind.git
cd evolving-ai-mind
npm install
```

### Step A2 — Create the OVH Project, API Credentials, and Pick an Instance Image

1. OVH console → Public Cloud → create the project. Note the project ID (`OVH_PROJECT_ID`).
2. Create API credentials at https://www.ovh.com/auth/api/createToken with **GET/POST/PUT/DELETE on both `/cloud/*` and `/publicCloud/*`**. Both are required: the terraform provider reads flavors/images via the v1 API (`/cloud/...`) but creates instances via the v2 API (`/publicCloud/...` on `api.eu.ovhcloud.com`). Read-only or v1-only tokens fail with `403 "This call has not been granted"` at apply time. Note: every save on that page issues a **new Consumer Key** — always copy the newest one into the `OVH_CONSUMER_KEY` secret.
3. **Do not register the SSH key in the console** — terraform creates it (`ovh_cloud_ssh_key`) from the `SSH_PUBLIC_KEY` secret, because the v2 compute API only sees keys created through the v2 SSH-key API.
4. Pick the instance flavor and image:
   - **A) Choose a flavor in a region near you.** We used **d2-8 (4 vCPU / 8 GB RAM / 50 GB disk, ~€20/mo) in UK1 (London)** — enough to co-host the prod and test compose stacks plus Postgres on one VM. Cheaper flavors (s1-4, b2-7) were out of stock in EU-WEST-PAR; check availability per region with `GET /cloud/project/{{PROJECT_ID}}/flavor?region={{REGION}}` (each entry has `available` and `quota`).
   - **B) Resolve the image ID** for your chosen region with curl, Postman (see `docs/ovh-postman-utils.md`), or the OVH Developer Hub:
     ```
     GET https://api.ovh.com/1.0/cloud/project/{{PROJECT_ID}}/image?region={{REGION_ID}}
     ```
     Pick the plain **Ubuntu** entry (e.g. `Ubuntu 26.04 - UEFI`, `status: "active"`) — avoid `NVIDIA`/`NGC` images, those are for GPU flavors only — and copy its `id` (UUID). Then set the GitHub **variables** `REGION` (e.g. `UK1`), `FLAVOR_NAME` (e.g. `d2-8`) and `IMAGE_ID` (the UUID) — terraform reads them as `TF_VAR_region` / `TF_VAR_flavor_name` / `TF_VAR_image_id`, so nothing is hardcoded in `env-2.tfvars`. `DB_SCHEMA` is likewise the environment-scoped variable, not a tfvars value.

### Step A3 — Add GitHub Secrets, Variables, and the env-2 Environment

Two different settings pages:
- **Repo-level secrets and variables:** Repo **Settings → Secrets and variables → Actions**. **Secrets** for credentials only; **Variables** (`vars.*`) for non-sensitive configuration — a public domain, a schema name or a key *name* has nothing to mask:
- **Environments:** Repo **Settings → Environments** — create `env-2` (prod) / `env-1` (test) there first, then attach the environment-scoped variables (`APP_DOMAIN`, `DB_SCHEMA`, `KC_HOSTNAME`) and any environment-scoped secrets to the Environment itself.

**Secrets** (`secrets.*`) — credentials only, values masked in logs:

| Secret | Value | Example shape |
|---|---|---|
| `OVH_APPLICATION_KEY` / `OVH_APPLICATION_SECRET` / `OVH_CONSUMER_KEY` | OVH API credentials from Step A2 | from https://www.ovh.com/auth/api/createToken |
| `DB_PASSWORD` | Postgres superuser password for compose role `evo_admin` — created by the postgres container on first boot, used by Keycloak too | `openssl rand -hex 24` |
| `APP_DB_PASSWORD` | password for the schema-scoped `evo_app` role created by `infra/compose/init/01-schema.sh` | `openssl rand -hex 24` |
| `KC_ADMIN_PASSWORD` | Keycloak bootstrap admin password | `openssl rand -hex 24` |
| `INTERNAL_API_KEY` | PROC↔SERV shared secret and API Gateway key value; 20–128 chars, no whitespace | `openssl rand -hex 32` |
| `PGC_DATABASE_URL`, `PGD_DATABASE_URL` | Container-network PostgreSQL URLs for the approved schema/role; both select the same OVH database | `postgresql://evo_app:<password>@postgres:5432/evo_mind` |
| `RABBITMQ_URL` | Container-network AMQP URL with the approved application user | `amqp://<user>:<password>@rabbitmq:5672` |
| `RABBITMQ_DEFAULT_PASS` | RabbitMQ password for a fresh volume; existing volumes need the runbook's explicit user setup | `openssl rand -hex 24` |
| `SLACK_BOT_TOKEN`, `SLACK_SIGNING_SECRET` | Existing Slack app credentials; the same app moves all URLs at cutover | per `docs/ops-key-rotation.md` |
| `LLM_API_KEY` | LLM provider key; also used for embeddings when `EMBEDDING_API_KEY` is unset | per `docs/ops-key-rotation.md` |
| `SSH_PUBLIC_KEY` | public key material; terraform registers it as the `OVH_SSH_KEY_NAME` key via the v2 API | `ssh-rsa AAAA…` / `ssh-ed25519 AAAA…` |
| `VM_HOST`, `VM_SSH_KEY` | VM public IP and the matching **private** key used by CI to scp/ssh | `instance_ip` output (or the manager), private key file contents |
| `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | S3 credentials for the site/backups bucket | OVH console → project → Object Storage → S3 users |

**Variables** (`vars.*`) — non-sensitive config, visible in logs, safe to change anytime:

| Variable | Value | Example (env-2) |
|---|---|---|
| `OVH_PROJECT_ID` | OVH project ID — an identifier, not a credential (the API keys authenticate) | repo-level, e.g. `a1b2c3…` |
| `OVH_SSH_KEY_NAME` | name of the registered SSH key (key material stays on your machine) | repo-level, e.g. `my-laptop-key` |
| `ACME_EMAIL` | Let's Encrypt account contact; public in issued certificates; changeable later without re-issuing certs | repo-level, e.g. `admin@evomind.es` |
| `APP_DOMAIN` | public domain serving the app; **scoped to each Environment** (env-2 = prod, env-1 = test); DNS A record → VM `instance_ip` | on `env-2`: `env2.evomind.es` |
| `DB_SCHEMA` | schema the app's tables live in, per environment | on `env-2`: `javear` (on `env-1`: `env1`) |
| `OVH_APP_DEPLOY_ENABLED` | Explicit application cutover gate; must be exactly `true` to publish/start app containers | unset/`false` during coding and foundation deploys |
| `OVH_SCHEDULER_DEPLOY_ENABLED` | Separate scheduler opt-in; unset/`false` explicitly stops the scheduler during initial testing | unset/`false`; later scheduler phase only |
| `RABBITMQ_DEFAULT_USER` | RabbitMQ application user for a fresh volume | `evo_app`; existing volumes follow the cutover runbook |
| `HOUSEHOLD_PRINCIPALS`, `HOUSEHOLD_LOCALE`, `HOUSEHOLD_TIMEZONE` | Optional household web-family defaults used by shared PROC code | comma-separated principal IDs, BCP 47 locale, IANA zone |
| `KC_HOSTNAME` | public Keycloak hostname, per environment; own DNS A record → same VM IP | on `env-2`: `auth.env2.evomind.es` |
| `REGION` | OVH region for the VM and image lookup | repo-level, e.g. `UK1` |
| `FLAVOR_NAME` | instance flavor name (availability is per-region) | repo-level, e.g. `d2-8` |
| `IMAGE_ID` | image UUID for `REGION` (from Step A2) | repo-level, UUID |
| `S3_ENDPOINT` | S3 endpoint for the bucket's storage region | `https://s3.uk.io.cloud.ovh.net` (legacy: `https://s3.uk.cloud.ovh.net`) |
| `S3_BUCKET` | object-storage bucket name | `evomind-env-2-site` |
| `CREATE_INSTANCE` | `false` to reuse an existing VM (`VM_HOST`) instead of creating one; default `true` | repo-level, e.g. `false` |
| `CREATE_BUCKET` | `false` to reuse an existing bucket; default `true` | repo-level, e.g. `false` |

First create the GitHub **Environments** — `env-2` (prod, branch `main`) and `env-1` (test, branch `env-1`) — with yourself as required reviewer; **then** add the variables and secrets (environment-scoped ones like `APP_DOMAIN`/`DB_SCHEMA`/`KC_HOSTNAME` go on the Environment, repo-wide ones at repo level). Deploys wait for that approval: on the run page, click the waiting job → **Review deployments** → **Approve**. Environments are tied to branches by the workflow expression (`github.ref_name == 'main' && 'env-2' || 'env-1'`), but you can configure **any number** of them; they may be **stand-alone** (one VM per environment) or **co-located** (prod + test on one VM — set `CREATE_INSTANCE=false` after the first VM exists and point both environments' `VM_HOST` at it). Per-environment values (`APP_DOMAIN`, `DB_SCHEMA`, `KC_HOSTNAME`) go on the Environment itself — environment-scoped variables override repo-level ones when the job runs in that Environment.

### Step A4 — Deploy by Merging to `main`

Deployment is CI-driven. A PR runs unit/contract tests, both runtime builds, the OVH image build,
and Compose validation; it never deploys. Merging to `main` runs the foundation workflow
(terraform → Postgres/pgvector, RabbitMQ, Keycloak, Traefik). Application images and containers
are separate: both `OVH_APP_DEPLOY_ENABLED=true` and the Compose `ovh-app` profile are required.
Application deployment starts the five non-scheduler services and explicitly stops `scheduler`
unless `OVH_SCHEDULER_DEPLOY_ENABLED=true` is separately set for the later scheduler phase.
Scheduling tools and Novia scheduling calls are excluded from initial testing; `PGC_Schedule`
remains bootstrap table 21.
Approve the exact production run in the `env-2` Environment only after completing the approval
record in `docs/ovh-slack-cutover.md`.

After the first apply, add the `instance_ip` terraform output as the `VM_HOST` secret (with
`VM_SSH_KEY`) and create both the `APP_DOMAIN` and `KC_HOSTNAME` records described in Step A0.
Set `CREATE_INSTANCE=false` / `CREATE_BUCKET=false` to adopt existing resources. S3 access uses
`S3_ENDPOINT` / `S3_BUCKET` and `S3_ACCESS_KEY_ID` / `S3_SECRET_ACCESS_KEY`.

> Until the foundation secrets exist, merges pass cleanly with a skip notice. If application
> deployment is enabled but any application secret is missing, the application gate fails rather
> than starting a partially configured stack.

### PostgreSQL TLS certificate setup

Compose mounts `./certs` at `/certs` and starts PostgreSQL with `ssl=on`. If the certificate
files are not provisioned, PostgreSQL exits with `could not load server certificate file
"/certs/fullchain.pem"`. The existing database volume is not the problem; do not delete `pgdata`
or run `docker compose down -v`.

For the household's private Compose network, create a self-signed certificate on the VM. Run these
commands on the host, not inside the container. If `certs` already contains files, inspect them
rather than overwriting an existing key.

```bash
cd /opt/evomind/infra/compose
mkdir -p certs
umask 077

openssl req -x509 -newkey rsa:2048 -nodes -days 365 \
  -subj "/CN=postgres" \
  -addext "subjectAltName=DNS:postgres" \
  -keyout certs/privkey.pem \
  -out certs/fullchain.pem
```

Set ownership with the same PostgreSQL image. This temporary container does not start PostgreSQL
or touch `pgdata`.

```bash
docker run --rm --user root \
  -v "$PWD/certs:/certs" \
  --entrypoint bash pgvector/pgvector:pg16 -c \
  'chown postgres:postgres /certs/fullchain.pem /certs/privkey.pem && chmod 644 /certs/fullchain.pem && chmod 600 /certs/privkey.pem'
```

Restart the existing container and verify that it accepts connections.

```bash
docker compose restart postgres
docker compose ps
docker compose logs --tail=50 postgres
docker compose exec postgres pg_isready -U evo_admin -d evo_mind
```

`docker compose restart` does not recreate the container or apply blank values from an interactive
shell. The expected log ends with `database system is ready to accept connections`.

Clients using `sslmode=verify-full` must trust this self-signed certificate and accept the
`postgres` hostname. Rotate the certificate before it expires, and never commit `privkey.pem`.
A fresh VM needs the same provisioning before PostgreSQL starts.

The deployment workflow excludes `certs/` from its ownership reset. Do not recursively assign
`/opt/evomind` to `ubuntu`; that changes `privkey.pem` ownership and prevents PostgreSQL from
starting.

### Existing-volume PostgreSQL initialization

Deployment does not create the application database, roles, schema, or pgvector extension on an
existing `pgdata` volume. Perform these steps only after confirming that the target cluster is
intentionally empty and backed up. If you expected existing application data, stop and locate its
backup instead. These commands use the env-2 names `evo_admin`, `evo_app`, `evo_mind`, and
`javear`; substitute your approved names if they differ.

Open an administrative TCP session on the VM:

```bash
cd /opt/evomind/infra/compose
docker compose exec -it postgres psql -h 127.0.0.1 -W -U evo_admin -d postgres
```

Enter the actual `evo_admin` password. Confirm the existing databases and roles before continuing:

```sql
SELECT datname FROM pg_database ORDER BY datname;
SELECT rolname FROM pg_roles WHERE rolname IN ('evo_admin', 'evo_app');
```

If the cluster is intentionally empty, create the missing application objects one statement at a
time:

```sql
CREATE DATABASE evo_mind;
CREATE ROLE evo_app LOGIN;
```

Set the application password without putting it in shell history:

```text
\password evo_app
```

Enter `APP_DB_PASSWORD` at the prompt, then continue:

```sql
\connect evo_mind
CREATE SCHEMA javear;
CREATE EXTENSION IF NOT EXISTS vector WITH SCHEMA public;
GRANT CONNECT ON DATABASE evo_mind TO evo_app;
GRANT USAGE ON SCHEMA public TO evo_app;
GRANT USAGE, CREATE ON SCHEMA javear TO evo_app;
ALTER ROLE evo_app SET search_path TO javear, public;
```

The `\password` and `\connect` commands do not use semicolons. Stop and inspect any error rather
than blindly rerunning the `CREATE` statements.

Verify both TCP logins and the extension:

```bash
docker compose exec -it postgres psql -h 127.0.0.1 -W -U evo_app -d evo_mind -c "SELECT current_user, current_database(), current_schema();"
docker compose exec -it postgres psql -h 127.0.0.1 -W -U evo_admin -d evo_mind -c "SELECT extname FROM pg_extension WHERE extname = 'vector';"
```

The application query must return `evo_app`, `evo_mind`, and `javear`; the extension query must
return `vector`. Using `-h 127.0.0.1` is important: a local-socket login can succeed without
proving the password used by remote containers.

Set the env-2 secrets to the same passwords verified above:

```text
DB_PASSWORD=<actual evo_admin password>
APP_DB_PASSWORD=<raw evo_app password>
PGC_DATABASE_URL=postgresql://evo_app:<URL-encoded evo_app password>@postgres:5432/evo_mind
PGD_DATABASE_URL=postgresql://evo_app:<URL-encoded evo_app password>@postgres:5432/evo_mind
```

Use raw passwords in psql and non-URL secrets. Percent-encode password characters in the URLs—for
example, `!` becomes `%21`. Check for stale repository-level overrides of environment secrets.
Redeployment does not change passwords stored in an existing database volume. Application tables
remain a separate bootstrap operation in Step A5.

### Existing-volume RabbitMQ user setup

`RABBITMQ_DEFAULT_USER` and `RABBITMQ_DEFAULT_PASS` initialize a fresh `rabbitdata` volume only;
they do not create or update users on an existing volume. Create a dedicated application user
rather than using `guest`:

```bash
cd /opt/evomind/infra/compose
docker compose exec -it rabbitmq rabbitmqctl add_user evo_app
docker compose exec rabbitmq rabbitmqctl set_permissions -p / evo_app ".*" ".*" ".*"
docker compose exec rabbitmq rabbitmqctl list_users
docker compose exec rabbitmq rabbitmqctl list_permissions -p /
```

Enter the raw password at the interactive `add_user` prompt. The application user does not need
the `administrator` tag. Set the env-2 connection secret to the same credentials:

```text
RABBITMQ_URL=amqp://evo_app:<URL-encoded password>@rabbitmq:5672
```

Percent-encode special characters in the URL password. Redeployment alone does not repair
RabbitMQ authentication on an existing volume.

### Step A5 — Bootstrap the Brain

With the approved application profile up, create and seed all 21 PGC tables in the approved
schema. Bootstrap is an explicit, API-key-protected install-time write; it is never called on
cold start. Verify the target schema and back it up first:

```bash
curl --fail-with-body -X POST https://<your-domain>/api/v1/serv/bootstrap \
  -H "x-api-key: ${INTERNAL_API_KEY}" \
  -H 'Content-Type: application/json' -d '{}'
```

Require `"success": true` and every `PGC_TEMPLATES` entry. Restart SERV and call it again to prove
database idempotency: the new container returns `cached:false` and existing tables report
`"already_existed"`. A second call in the same container only demonstrates its response cache.
Bootstrap includes the generic seeds; do not run the old redundant seed-upsert scripts. No AWS
rows are ported.

### Step A6 — Verify

```bash
OVH_SERV_API_URL=https://<your-domain> \
INTERNAL_API_KEY="${INTERNAL_API_KEY}" \
SMOKE_TARGET_ONLY=1 SMOKE_VERIFY_TABLES=1 SMOKE_FRESH_BOOTSTRAP=1 \
node dev_scripts/smoke-ovh.mjs
```

The default target-only path is read-only and checks SERV/PROC authentication, DB ping, and Slack
HTTP `ping-api`. `SMOKE_BOOTSTRAP=1` enables the bootstrap write; `SMOKE_LLM=1` enables a paid LLM
call; `SMOKE_SLACK_PING_TYPE=sqs|e2e|core` with `SMOKE_SLACK_CHANNEL` sends a real Slack message.
Each side effect requires separate approval. `OVH_DATABASE_URL` enables only the separate env1
pre-bootstrap guard; do not set it for the production `javear` check.

**If curl receives `TRAEFIK DEFAULT CERT`, inspect Traefik before changing firewall rules:**

```bash
docker compose logs --tail=200 traefik
docker compose exec traefik ls -l /letsencrypt
```

An error saying Docker client API `1.24` is too old and the daemon minimum is `1.44` means the
Traefik image is incompatible with Docker Engine 29+. Compose pins Traefik v3.6.1 or newer, which
auto-negotiates the Docker API. Older images cannot discover routers or issue ACME certificates;
an empty `acme.json` is another symptom. Redeploy the corrected Compose file through the workflow,
then verify the certificate SAN and HTTPS endpoints.

Continue with Step 6 only during the approved consolidated cutover. Move every Slack command and
interactivity to `https://<your-domain>/api/v1/ui/slack/...` together. The webapp remains on AWS;
do not publish or migrate it as part of Slack cutover.

> **Phase status (Sprint 26).** Sprint 25 closed with the shared runtime, OVH build/deploy, and live
> TLS foundation verified: both hostnames have matching Let's Encrypt certificates, SERV `ping-db`
> reports PGC/PGD reachable, and Keycloak returns HTTP 302. Fresh bootstrap, full HTTP/Slack/queue
> acceptance, scheduler execution, consolidated cutover/rollback, and the `aws-baseline` merge plan
> are scoped in `docs/sprints/CURRENT.md` and backlog tasks 21–24. The scheduler remains stopped
> unless `OVH_SCHEDULER_DEPLOY_ENABLED=true` is separately approved; production writes, real Slack
> messages or URL changes, and paid LLM calls remain subject to `docs/ovh-slack-cutover.md`.

---

## Path B — AWS (legacy)

### Prerequisites


| Tool | Version | Notes |
|---|---|---|
| Node.js | 24.x | Required for ESM and Lambda runtime match |
| AWS CLI | v2 | `aws --version` |
| AWS SAM CLI | latest | `sam --version` |
| Git | any | |

You will also need:
- An **AWS account** with permissions to create Lambda, API Gateway, RDS, SQS, SSM, IAM, S3, CloudFront, Cognito, EventBridge Scheduler and CloudFormation resources
- A **Slack app** with a bot token and signing secret
- An **LLM API key** (Perplexity by default)

---

### Step 1 — Clone and Install Dependencies

```bash
git clone https://github.com/javeaguiri/evolving-ai-mind.git
cd evolving-ai-mind
npm install
```

---

### Step 2 — Configure AWS CLI

```bash
aws configure
# Region: us-east-2 | Output: json
aws sts get-caller-identity  # verify
```

---

### Step 3 — Load Secrets into AWS SSM Parameter Store

evolving-mind does **not** use `.env` files at runtime. All secrets are stored in SSM and resolved by CloudFormation at deploy time.

**Nine parameters, and every one is `String`, not `SecureString`.** That is an architectural decision, and it matters at this step rather than being merely a preference: `template.yaml` reads these with `{{resolve:ssm:...}}`, which resolves only `String` and `StringList`. A `SecureString` needs `{{resolve:ssm-secure:...}}`, which CloudFormation does not support for Lambda environment variables, so storing these encrypted would not just weaken the deploy, it would prevent it. IAM access is what protects these values; `docs/ops-key-rotation.md` §0 sets out the consequence in full.

```cmd
aws ssm put-parameter --name "/evolving-mind-ai/slack-bot-token" --value "xoxb-..." --type String --region us-east-2
aws ssm put-parameter --name "/evolving-mind-ai/slack-signing-secret" --value "..." --type String --region us-east-2
aws ssm put-parameter --name "/evolving-mind-ai/llm-api-key" --value "..." --type String --region us-east-2
aws ssm put-parameter --name "/evolving-mind-ai/internal-api-key" --value "..." --type String --region us-east-2
aws ssm put-parameter --name "/evolving-mind-ai/pgc-database-url" --value "postgresql://..." --type String --region us-east-2
aws ssm put-parameter --name "/evolving-mind-ai/pgd-database-url" --value "postgresql://..." --type String --region us-east-2
aws ssm put-parameter --name "/evolving-mind-ai/household-principals" --value "<user-id>[,<user-id>]" --type String --region us-east-2
aws ssm put-parameter --name "/evolving-mind-ai/household-locale" --value "en" --type String --region us-east-2
aws ssm put-parameter --name "/evolving-mind-ai/household-timezone" --value "Europe/Madrid" --type String --region us-east-2
```

**`internal-api-key` is generated here, not obtained from anywhere.** It is the PROC↔SERV shared secret *and* the API Gateway key value, so it must be 20–128 characters with no whitespace. `openssl rand -hex 32` always meets that. Do not invent a passphrase: one containing a space or symbol is accepted by SSM and then rejected at deploy, failing the stack update partway through. The PowerShell equivalent is in `docs/ops-key-rotation.md` §2.2, along with the reason the value should never be typed inline.

**`household-principals` lists who the household is; it is not a secret.** It holds the ids of the people who may see the household's runs, gates, pages and records on the web, comma-separated (`docs/arch-security.md` S5). It holds ids only: signing in is handled by the web app, and each id is the one sent as `x-principal-user`. Once Cognito signs people in, each id is that person's Cognito `sub`.

**`household-locale` and `household-timezone` are the household's formats**: a BCP 47 language tag and an IANA timezone. The web app formats dates, numbers and money with them until people have profiles of their own.

**The two database URLs hold the identical value.** PGC and PGD are one database separated by table prefix, not by credentials: same user, same host, same database. Write both from the same variable in the same session. If they drift, one Lambda authenticates and the other does not, which shows up as an intermittent fault rather than a clean failure.

> **Reset the version pins before Step 4.** `template.yaml` pins every SSM reference to an explicit version (for example `{{resolve:ssm:/evolving-mind-ai/llm-api-key:5}}`) so that a rotation cannot silently fail to deploy (`docs/ops-key-rotation.md` §2.1). Those numbers are *this* installation's rotation history, not defaults. **On a fresh install every parameter is at version `1`, and the committed pins will not resolve.** Change the trailing `:N` on every pinned reference to `:1`, or to whatever version each `put-parameter` returned; `grep -n 'resolve:ssm:[^}]*:[0-9]' template.yaml` lists them. The two Slack parameters are unpinned and need no edit.

> **Windows note:** Use `cmd.exe` for AWS CLI commands, not PowerShell. For local scripts use `set VAR=value && node script.mjs`; `--env-file` has CRLF issues on Windows.

---

### Step 4 — Build and Deploy

```bash
sam build && sam deploy
```

On first deploy SAM will prompt for stack parameters:
- **Stack name** → `evomind-infrastructure`
- **Region** → `us-east-2`
- **DBPassword** → your RDS master password

---

### Step 5 — Bootstrap the Brain

After the first deploy, create and seed the PGC system tables by calling the bootstrap endpoint:

```cmd
curl -s -X POST https://<api-id>.execute-api.us-east-2.amazonaws.com/Prod/api/v1/serv/bootstrap
```

You should see `"success": true` with every PGC table listed as `"created"` (or `"already_existed"` on a second call). This is idempotent, so it is safe to call again if anything goes wrong.

Then push the system seeds (each script compares by value, so a rerun prints "no changes"):

```cmd
node dev_scripts/upsert-step-type.mjs
node dev_scripts/upsert-system-context.mjs
node dev_scripts/upsert-prompt.mjs
node dev_scripts/upsert-workflow.mjs
```

> **Why not on cold start?** Running bootstrap automatically on Lambda cold start causes PostgreSQL `tuple concurrently updated` errors when several Lambda containers start at once and race to seed the same rows. Bootstrap is install-time logic, not request infrastructure.

---

### Step 6 — Configure Slack App

In the [Slack API dashboard](https://api.slack.com/apps):

1. **Slash Commands**, each pointing to `https://<api-id>.execute-api.us-east-2.amazonaws.com/Prod/api/v1/ui/slack/<command>`

   | Command | URL suffix | Purpose |
   |---|---|---|
   | `/ping` | `ping` | Health checks: `/ping api`, `sqs`, `llm`, `db`, `e2e` or `core` |
   | `/mind` | `mind` | Natural language intent: the primary command |
   | `/m` | `mind` | Alias for `/mind` (same URL) |
   | `/novia` | `minds-eye` | The minds-eye agent (name the command after your own agent) |
   | `/help` | `help` | Interactive help: system commands and registered domains |
   | `/create-domain` | `create-domain` | Design and create a new data domain |
   | `/create-workflow` | `create-workflow` | Create a workflow directly |
   | `/delete-domain` | `delete-domain` | Drop a domain's tables and deregister it |
   | `/delete-workflow` | `delete-workflow` | Remove a workflow |
   | `/chat` | `chat` | A general conversation companion |
   | `/explain` | `explain` | Ask why a run did what it did, step by step, with follow-ups |
   | `/replay` | `replay` | Replay a past run with its recorded LLM responses (`/replay`, `/replay <runId>`, `/replay <runId> record`) |
   | `/shutdown` | `shutdown` | Emergency stop: cancel all active workflow runs |

2. **Interactivity** → Request URL:
   ```
   https://<api-id>.execute-api.us-east-2.amazonaws.com/Prod/api/v1/ui/slack/interactive
   ```

   For OVH, use `https://<your-domain>/api/v1/ui/slack/interactive` and the same domain for every
   command. Move all URLs together during the approved window in `docs/ovh-slack-cutover.md`;
   never split commands and interactivity across clouds.

3. **OAuth Scopes** → `chat:write`, `chat:write.public`, `commands`, `app_mentions:read`, `channels:history`, `groups:history`, `im:history` (the history scopes let Slack mark a question answered on the web)

---

### Step 7 — Verify

```bash
# SERV directly
curl https://<api-id>.execute-api.us-east-2.amazonaws.com/Prod/api/v1/serv/ping-db

# From Slack
/ping api
/ping sqs
/ping llm
/ping e2e
```

Read the logs from a time window:
```bash
aws logs tail /aws/lambda/evolving-mind-ai-proc --since 10m --format short --region us-east-2
```
Repeat for `-serv`, `-slackbot`, `-slack-callback-listener` and `-web-api`.

---

### Step 8 — Publish the Web App

`sam deploy` creates the site's bucket, its CloudFront distribution and the Cognito user pool, but does not ship the app itself:

```bash
node dev_scripts/deploy-web.mjs           # audit, build, upload what changed, refresh CloudFront
node dev_scripts/deploy-web.mjs --check   # the same, uploading nothing
```

The site's address is the stack output `WebSiteUrl`. The pool admits only people an administrator creates (`aws cognito-idp admin-create-user --user-pool-id <WebUserPoolId> …`), and each person sets up a TOTP authenticator at first sign-in. Then add each person's Cognito `sub` to `household-principals` and redeploy, so the web shows them the household's runs and pages.

The pages themselves are data. A fresh install gets a generic Home page (`node dev_scripts/upsert-page.mjs`), and from then on pages are built on the site, by the household or by the agent. What the web may edit directly is data too, and nothing is editable until it is declared: `node dev_scripts/upsert-edit-policy.mjs household/edit-policy.json` (`--check` first).

---

## Collaboration Wanted

The experience layer is fully abstracted: the procedure layer says what must be shown and decided, and each surface only draws it. Slack and the website are the first two surfaces. The callback object `{ provider, channel, threadId }` routes replies to wherever the user is, without changes to SERV or PROC.

We are looking for collaborators on:

- **The MCP device and media bridge**: Home Assistant, Matter, ONVIF and S3, as in the Roadmap
- **Web panels**: charts, metrics and domain visualisation
- **Voice input**: transcription feeding the intent pipeline and the agent
- **Further surfaces**: Microsoft Teams, a native mobile app with push notifications

If you are interested in contributing, please open an issue or reach out directly. The full API contract is documented in `openapi.yaml`.

---

## License

Copyright (c) 2026 Javea Guiri. All rights reserved.  
Licensed under the [GNU Affero General Public License v3.0 (AGPL-3.0)](LICENSE).
