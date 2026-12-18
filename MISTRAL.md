# MISTRAL.md

This file provides guidance to the Mistral-based coding agent (Vibe Code, `mistral-large-4-0`) when working with code in this repository.

**CRITICAL:** Read `docs/architecture.md` at the start of every session. It contains every architectural decision, their rationale, and decisions explicitly marked final. Never suggest alternatives to decisions marked as final.

---

## Project Identity

**evolving-mind-ai** is a standalone secondary brain for individuals and households with a low cost of ownership. It builds memory structures through a `create_domain` workflow and stores them in PostgreSQL tables with a `PGD_` prefix. Complex processing is handled by user-defined workflows that are then reused with minimal or no AI.

### Static System vs Evolving Artifacts

**This boundary is the most important architectural constraint in the codebase.**

| Category | Examples |
|----------|---------|
| **Static system** (code) | `run-workflow.mjs`, `step-executor.mjs`, `classify-intent.mjs`, all Lambda handlers, shared utilities |
| **Evolving artifacts** (data) | `PGC_Workflow` rows, `PGC_Prompt` rows, `PGC_SystemContext` rows, `PGC_DomainHelp` rows, `PGC_IntentMap` rows, all `PGD_*` tables |

Rules:
- Never hard-code evolving artifact content inside system code.
- New system behaviours = new step types in `step-executor.mjs`. New business logic = updated workflow JSON in `PGC_Workflow`.
- **When unclear whether something belongs in system code or an artifact: ask, or default to treating it as an evolving artifact.**
- **User domain data must never appear in system artifacts.** Labels, placeholders, examples, and descriptions in system-level workflows (`create_workflow`, `create_domain`, `ping_core`), prompts, and seed files must be generic. References to specific user domains, table names, entity types, or workflow subjects (e.g. "Spanish flashcard", "Holdings", "Recipes") belong only in `PGD_*` tables and user-created `PGC_Workflow` rows — never in the system's own seed data or code.

### Extending the Harness to Accept Standard LLM Output

As generated workflows are tested in production, LLMs will produce outputs that are logically valid but in a form the harness does not yet accept. The correct response is to **extend system code to accept the standard form** — not to add prompt rules forcing LLMs to produce a proprietary format.

**The test:** Is the LLM's output an instance of an established standard — JSONPath, SQL syntax, standard JSON structures? If yes, extend the harness.

Examples of correct extensions:
- `orderBy: "col ASC"` — standard SQL `ORDER BY` syntax → `normalizeOrderBy` accepts both string and object forms
- `{{cards[*].id}}` — standard JSONPath wildcard → `tokenizePath` normalises bracket notation before path resolution

**The violation pattern** is the inverse: inventing a custom syntax or proprietary object shape, then adding prompt rules to force LLMs to use it. If you find yourself writing a new prompt rule to constrain LLM output format, ask first: should the harness accept what the LLM naturally produces instead?

This principle extends to all system code boundaries: `step-executor.mjs`, `template-resolver.mjs`, `table.mjs`, `review-output.mjs`, `serv-client.mjs`. When a generated workflow hits an unexpected format error, the diagnosis question is: **is the LLM's output reasonable and standard?** If yes, fix the harness, not the prompt.

### Bug Fix Philosophy

Unless the change is in **system code** (a genuine engine defect), bug fixes must be made **indirectly** — by enhancing the system's self-correction and improvement capabilities (prompt updates, workflow updates, system context updates). Never patch evolving artifact behaviour by adding `if` branches to system code.

### Experience Layer vs Procedure Layer Partitioning

The boundary is about the backend (`/proc`) giving the experience layer sufficient information so content can be rendered in a suitable and pleasant way for the user. There are two experience layers today, Slack (`/ui/slack`) and the web app (`/ui/web`), and `/proc` may serve others in the future. Each must be given UI-agnostic instructions that it translates into its own rendering; any experience layer could do the same from the same instructions.

| Category | Examples |
|----------|---------|
| **Procedure layer** (`/proc`) | workflows, `step-executor.mjs`, `js_transform` content formatting (`formatted_markdown`, report text) |
| **Experience layer** (`/ui/slack`) | `callback.mjs`, `dialogToBlocks`, Block Kit rendering |

Rules:
- Procedure layer determines what decision the user must make and what data they need. For system workflow artifacts (e.g. `list_entity`, `add_entity`), the domain/schema knowledge required — labels, enum-driven formatting, currency, length-based reveal/no-reveal thresholds — should be handled deterministically via `js_transform`.
- For domain-specific workflows, formatted content is acceptable and encouraged (`formatted_markdown`, for example); raw data should not be left for the experience layer to interpret and format.
- Experience layer determines Slack-specific rendering mechanics: which block type wraps a piece of content, button/list/modal assembly, layout, ordering.
- **Never put domain vocabulary in `/ui/slack`.** If a rendering decision requires knowing what a field means or what a value implies, that decision belongs in a workflow step, not the shared renderer.
- Novia's direct markdown output to the user, and workflow-generated reports formatted for a human_gate, are both instances of the rule above, not exceptions to it — the domain knowledge needed to format them lives in `/proc`.

### Fault Domain Triage

When a bug surfaces, identify the fault domain before reaching for a fix. Fix in that domain only — a fix applied to the wrong domain masks the root cause and creates new bugs.

| Fault Domain | Covers | Correct fix |
|---|---|---|
| **Contract** | Wrong column type, constraint, or data shape | Update prompt instruction (e.g. `design_table`) |
| **Instruction** | Prompt rule vague, wrong default, missing example | PGC_Prompt update |
| **Generation** | LLM made a subjective but wrong call given correct instructions | Novia correction or targeted prompt example |
| **Validation** | L1/L2 should have caught this but didn't | Extend `simulation-engine.mjs` |
| **Execution** | Harness can't handle standard LLM output | Extend system code (extend-not-prompt principle) |

**Before writing any fix, state the fault domain.** If unclear, ask — don't guess and code.

Sprint 4 examples: `real` vs `numeric(4,2)` for ease_factor → Contract bug from an Instruction failure in `design_table`. `runRoutingValueRules` false positives → Validation fix in the wrong domain; correct fix was removing the function entirely.

---

## Development Process — Sprint Cycles

### Session start
A bare **"Hi"** opens a session. On it, read `docs/sprints/CURRENT.md` (if it exists) alongside `docs/architecture.md` and `docs/arch-data.md` §5.5 (curl cookbook). A bare **"Bye"** closes a session: run the sprint close checklist (below), push the branch, and leave the PR for review — no merge without explicit approval. `CURRENT.md` contains the active sprint goal, branch, acceptance criteria, and test scenarios. `arch-data.md` §5.5 contains the canonical curl commands for all SERV routes — read it before making any API calls, never guess route names.

### Sprint lifecycle

| Phase | Steps |
|-------|-------|
| **Retro** | What required multiple L1/L2 correction cycles? What broke post-simulation? What backlog items aged? Each finding maps to a prompt update, context update, or new L1 check. |
| **Scope** | Review `docs/backlog.md`. Select items. Write `docs/sprints/CURRENT.md` with goal, branch name, acceptance criteria, out-of-scope list. |
| **Prep** | Review and update relevant PGC_SystemContext rows, PGC_Prompt entries, and PGC_StepType contracts *before* writing code. Fix system self-knowledge first. |
| **Branch** | `git checkout -b sprint/NN-short-slug` |
| **Implement** | Commit to branch using conventional format. Unit tests must pass before each push. **Update the acceptance-criteria table whenever a criterion's state changes** — see below. |
| **Review** | Push branch. User reviews via `git diff` and commit messages. No merge without explicit approval. |
| **Close** | Merge to main → deploy → update all docs (see checklist below). |

### The acceptance-criteria table is the sprint's status board

`CURRENT.md`'s AC table is how the sprint's position is read at a glance, so it is maintained
**during** the sprint, not written at close. Every criterion carries:

| Column | Contents |
|---|---|
| **Status** | ⬜ not started · 🟡 in progress · ✅ met · ~~struck~~ withdrawn or moved, with the reason inline |
| **Criterion** | What must be true, and how it is evidenced |
| **Scope** | A link to the scope item or track that delivers it — every AC names its work, every scope item is reachable from an AC |
| **Threshold** | What counts as met |

**Update it in the same turn the state changes**, alongside the ✅ DONE marks on scope items —
never deferred to session close. A withdrawn or moved criterion is struck through and keeps its
reason, so the record shows what was decided rather than what quietly vanished.

### Sprint close checklist (enforce before merge)
- [ ] `node --test tests/unit/*.test.mjs` passes
- [ ] Simulate Level 1+2 pass on any new or modified workflows
- [ ] `MISTRAL.md` "Current State" updated
- [ ] `docs/architecture.md` updated if any architectural decisions were made **or any `.mjs` file was added/removed/renamed**
- [ ] `docs/arch-data.md` updated if any schema changes
- [ ] `README.md` updated if environment setup, bootstrap steps, or infrastructure changed
- [ ] `docs/backlog.md` updated — items completed, new items added
- [ ] `docs/sprints/CURRENT.md` renamed to `docs/sprints/sprint-NN.md` with outcome notes

> **Deployment (OVH path, CI-driven):** PRs run `ci.yml` (unit tests only) — nothing deploys from a PR. Merging to `main` deploys **env-2 (prod)**; merging to the `env-1` branch deploys **env-1 (test)**. Each gated job waits for approval in its matching GitHub Environment (`env-2` / `env-1`). Validate end-to-end on env-1 first, then merge to main. Until the OVH secrets/variables exist, merges pass with a skip notice and nothing deploys.

> **Deployment = code + seeds.** The CI deploy updates the VM and compose stack, not the database contents. After every deploy, run `git diff main...HEAD -- src/serv/templates/pgc/seeds/` to identify changed seed files, then upsert each one against the target Postgres (`OVH_DATABASE_URL=postgres://evo_app:...@<vm>:5432/evo_mind`): `node dev_scripts/upsert-workflow.mjs`, `node dev_scripts/upsert-step-type.mjs`, `node dev_scripts/upsert-prompt.mjs`, `node dev_scripts/upsert-system-context.mjs`. Seeds not upserted means the DB is still running the old definitions.

### Lessons learned (maintain this list — add every friction, fix it, and keep it here)

The agent owns this list: when a friction is hit, record it here in the same turn it is fixed.

- **Validate workflow YAML after any edit.** `node --test` green says nothing about `.github/workflows/*.yml`. Run a YAML parse (and actionlint if available) after touching a workflow. Symptom of a parse error: push runs of that workflow fail in 0s with `jobs: []` and no log. Cause seen: unquoted `${{ … }}` inside a YAML flow mapping (`with: { username: ${{ … }} }`) — quote them (`"${{ … }}"`).
- **`node --test tests/unit` fails on Node 22** — the bare directory arg is treated as a module path (`MODULE_NOT_FOUND`). Use the glob: `node --test tests/unit/*.test.mjs`.
- **GitHub Environments are named `env-1`/`env-2`**, not `prod` — `environment:` must select from the branch (`github.ref_name == 'main' && 'env-2' || 'env-1'`).
- **Secrets vs variables:** credentials are secrets (masked); domains, schema names, key names, emails are variables (`vars.*`), scoped to each Environment where per-env (`APP_DOMAIN`, `DB_SCHEMA`, `KC_HOSTNAME`). Environment-scoped values override repo-level in the `vars`/`secrets` contexts.
- **The compose Postgres superuser is `evo_admin`** on OVH — `lambda_user` is the legacy AWS RDS role name and must not leak into the OVH instance.
- **This session's token cannot list repo secrets/variables** (HTTP 403) — never try to read secret values; reference them inside workflows only.

### Interaction shorthands
- **"add to todo"** — Claude gives a 2–3 sentence perspective on the item, then adds it to `docs/backlog.md`.
- **"add to sprint"** — Claude adds the item to `docs/sprints/CURRENT.md` scope (in-session sprint adjustment).

### Enforcement
Claude enforces sprint discipline. If any of the following are skipped, Claude calls it out before proceeding:
- Branching before implementation starts
- Unit tests before pushing
- Doc updates before merge
- Retro before scoping a new sprint
- The AC table's status column left stale while work lands

This applies even if the user does not mention it. The checklist is a hard gate, not a suggestion.

---

## Final Decisions (non-negotiable)

Never suggest changing:
- ESM module format (`.mjs`)
- esbuild bundler
- On the legacy AWS path (`aws` branch, README Path B): shared `LambdaExecutionRole`, Lambda-outside-VPC architecture, SSM `String` parameters (not `SecureString`)

---

## Commands

```bash
# Install dependencies
npm install

# Run unit tests (Node.js native test runner — no Jest/Mocha)
node --test tests/unit/*.test.mjs

# Run a single unit test file
node --test tests/unit/step-executor.test.mjs

# Run integration tests (requires env vars from .env.test.template)
node --test tests/integration/*.test.mjs

# Deploy: no local deploy command on the OVH path — push/merge and let GitHub
# Actions deploy (ci.yml gates, deploy.yml applies). See "Deployment" note above.
# Legacy AWS path (aws branch): sam build && sam deploy
```

No linter or formatter is configured. Code review is done against `docs/code-review-checklist.md`.

### Dev scripts (run manually)

| Script | Purpose |
|--------|---------|
| `node dev_scripts/upsert-workflow.mjs` | Push all workflow definitions to PGC_Workflow |
| `node dev_scripts/upsert-workflow.mjs ping_core` | Push one named workflow (any `name` from seed file) |
| `node dev_scripts/upsert-prompt.mjs` | Push prompts to PGC_Prompt |
| `node dev_scripts/upsert-step-type.mjs` | Push step type definitions |
| `node dev_scripts/upsert-system-context.mjs` | Push system context |
| `node dev_scripts/deploy-web.mjs [--check]` | Ship the web app (`sam deploy` does not): `npm audit` gate, esbuild into `dist/web/`, upload what changed, refresh CloudFront's `/index.html`; `--check` uploads nothing. A rerun prints "no changes — already current" |
| `node dev_scripts/pull-page.mjs [--check]` | Pull the household's pages from `PGC_Page` into `household/pages.json` — the database is where pages live (the page editor writes them), the file their record, each page with the `version` it was pulled at. Compared by value, so a rerun prints "no changes" |
| `node dev_scripts/upsert-page.mjs [household/pages.json] [--check]` | Push web app pages to `PGC_Page`: no file = the generic Home seed (only created, never overwrites); a file = the household's pages, a new version when changed — refused whole when a page's live version is not the file's (edited or deleted on the web since): pull first. Each panel checked against the live registry first; `--check` writes nothing |
| `node dev_scripts/upsert-domain-display.mjs [household/domains.json] [--check]` | Push `PGC_DomainHelp.display` (a domain's label and menu visibility): no file = the seed's rows, a file = the household's domains. Existing domains only; compared by value, so a rerun prints "no changes" |
| `node dev_scripts/upsert-edit-policy.mjs household/edit-policy.json [--check]` | Push `PGC_EditPolicy` (what the web may edit directly, per table, and a new row's `defaults`). No system seed; every entry checked against the live registry first, system columns never opened; compared by value, so a rerun prints "no changes" |
| `node dev_scripts/upsert-table-display.mjs household/display.json [--check]` | Push `PGC_Schema.display` (a column's label, `hidden`, format) for the household's tables. No system seed; every entry checked against the live registry and edit policy (a hidden column must leave every new row completable); compared by value, so a rerun prints "no changes" |
| `node dev_scripts/upsert-table-map.mjs [PGC_Table] [--check]` | Push the PGC tables' `PGC_TableMap` gates (`allow_insert`, `allow_update`, `allow_delete`) from `seed_PGC_TableMap.json`. Update only; compared by value, so a rerun prints "no changes" |
| `node dev_scripts/upsert-schema-registry.mjs [--check]` | Push PGC tables' `PGC_Schema` registry rows from `seed_PGC_Schema.json`; refuses any row the live database disagrees with |
| `node dev_scripts/pull-prompt.mjs` | Pull prompts from DB to seed file |
| `node dev_scripts/backfill-embeddings.mjs` | Embed PGC_DomainHelp rows |
| `node dev_scripts/smoke-ovh.mjs` | OVH/AWS parity smoke suite against the deployed stack (`OVH_SERV_API_URL`, `INTERNAL_API_KEY`, `OVH_DATABASE_URL`; `SMOKE_TARGET_ONLY=1` for a quick pass) — README Step A6 |
| `node dev_scripts/verify-data-port.mjs` | Row-count + checksum verification of the AWS→OVH data port |
| `node dev_scripts/port-data-to-ovh.mjs` | The AWS→OVH data port itself (`AWS_DATABASE_URL` → `OVH_DATABASE_URL`, pg_dump/pg_restore) |

Bootstrap (install-time only, NOT on cold start): `POST https://<APP_DOMAIN>/api/v1/serv/bootstrap`

### Testing and troubleshooting on OVH

- **Unit tests** are the CI gate: `ci.yml` runs `node --test tests/unit/*.test.mjs` on every push/PR; `deploy.yml` requires them green before terraform runs. Run them locally before every push.
- **End-to-end smoke:** after a deploy, run `node dev_scripts/smoke-ovh.mjs` (README Step A6) against the environment's URL and database. On env-1 vs env-2 compare with `verify-data-port.mjs` when data was ported.
- **Logs** live in the compose containers on the VM, not CloudWatch. SSH in (`VM_HOST`/`VM_SSH_KEY`) and read them scoped by time — each command returns:
  ```bash
  ssh ubuntu@<vm> 'cd /opt/evomind/infra/compose && docker compose logs --since 10m <service>'   # postgres | keycloak | rabbitmq | traefik
  ```
  Never pipe a `--follow` stream into a file: the writers block-buffer and the file lags during a live diagnosis.
- **Workflow diagnosis:** `PGC_WorkflowRunStep` and `PGC_WorkflowRun` in Postgres are usually the better evidence than any log — query via `psql "$OVH_DATABASE_URL"` on the VM or through a SERV `serv_query` call. Replay (`/replay`) and the simulation engine work unchanged against the OVH API base.

---

## Architecture Reference

Full architecture: `docs/architecture.md` — tier structure, transport-agnostic pattern, SQS queues, Step Processor, step types, all decisions and invariants.
Component quick reference (impact index, fault triage map): `docs/architecture.md` Section 1.5.
Full data/SERV API + curl cookbook: `docs/arch-data.md` — PGC schema, SERV endpoints, filter operators, common queries.

---

## Key Conventions

- **Copyright header** required on every `.mjs` file (lines 1–3):
  ```js
  // Copyright (c) 2026 Javea Guiri. All rights reserved.
  // Licensed under the GNU Affero General Public License v3.0 (AGPL-3.0).
  // See LICENSE file in the project root for full license terms.
  ```
- **Spec first:** Add entries to `openapi.yaml` before implementing new endpoints. Update `docs/architecture.md` for new SQS message types, step types, and gate types. Update `docs/arch-data.md` for new or modified PGC tables.
- **Seed files** use `\uXXXX` escape sequences (native `JSON.stringify` output). `.gitattributes` enforces LF line endings.
- **Template JSON files** in `src/serv/templates/pgc/*.json` are ES module static imports bundled by esbuild — not read via `fs` at runtime.
- **Environment (OVH path):** Credentials are GitHub Actions **secrets**, non-sensitive config (domains, schema names, hostnames, emails) are repo/Environment **variables** — see README Path A Step A3. The deploy workflow writes them to the VM at compose time; no `.env` files are committed. Use `.env.test.template` for local test setup only. (Legacy AWS path: all secrets in SSM Parameter Store.)
- **Human Gate flow:** Step Processor suspends → `HUMAN_GATE` queue → Slack callback listener renders Block Kit → user clicks → `/interactive` → `resume_gate` queue → Step Processor resumes. (AWS path: SQS queues; OVH path: RabbitMQ, per `docs/ovh-migration-plan.md`.)
- **Seed file updates:** Never write directly to the database to update seeded values. Edit `seed_PGC_Workflow.json` or `seed_PGC_Prompt.json` then run the corresponding `dev_scripts/upsert-*.mjs` script.
- **New PGC_SystemContext entries:** When adding a row with `inject_for`, every listed `intent_category` must have a matching `{{key}}` token in the corresponding prompt text. `inject_for` alone does nothing — `assembleInstructions` substitutes inline tokens only. Verify the token is present before upsetting.
- **New PGC_StepType entries:** The step type name must appear in the `known system prompts` list inside `generate_workflow_steps` prompt text, or in `step_type_contracts` if that token is injected into the relevant prompts. A step type not referenced in any prompt is invisible to the LLM during workflow generation.
- **DB connections:** All `pg` connections use `ssl: { rejectUnauthorized: false }` — never change this. The 13 PGC system tables are bootstrapped and seeded — do not recreate them.
- **Diagnose before coding:** After reading logs or curl output, present findings and agree on the fault domain and fix before writing any code. Wrong diagnoses produce wrong code.
- **Commit and push after each meaningful change:** Do not batch unrelated changes across a session. Push to the branch so changes are visible on GitHub for review.
- **Propose before implementing:** On complex tasks, propose the approach and wait for confirmation before writing code.
- **No whitespace drift:** Do not add whitespace to lines or comments not affected by a change. Keeps diffs and git logs clean.
- **No defensive code:** Do not add error handling, guards, or workarounds for problems that are symptoms of a missing architectural piece. Identify the root cause and the correct fix. Defer only usability/cosmetic items to the tech debt register.
- **No file content inference:** Always read the actual file before modifying it. Never reconstruct contents from memory or prior session context.
- **Reuse before adding:** Check existing patterns in the codebase before introducing new utilities or abstractions. Propose extracting common code when duplication is found.

---

## Current State

Sprints 7–23: see `docs/sprints/sprint-07.md` through `docs/sprints/sprint-23.md` (outcome, validation, retro).

**Sprint 23 closed 2026-12-13 → 5 days, branch `sprint/23-web-flow`. 2432 → 2460 unit tests. All ACs met or withdrawn — AC2, AC5, AC7 live, AC8 on read-back and the live Slack run, AC3 by tests, AC1/AC6 by review; AC4 withdrawn (item 2 dropped).** **A long list is the surfaces' to page, never the workflow's.** A question a run waits at drawn whole when it arrives (`readThread`, `questionBeforeWait`). Back from a document, the grid where it was, the opened row marked (`scrollToShow`). Slack pages a pick-several field past 100 choices (50 a page, the picks named above the box) and a single-pick list past 8,000 characters, each page click on the workflow queue (`WORKFLOW_STEP` `page_gate` → `GATE_PAGE`, never in the inbox), the picks held as the gate's draft and put together by `withPage`; the web lists a long pick-several field whole, its picks above it. L1 and the `human_gate` contract drop the pick-several cap; a workflow pages neither. `review_inventory` v16 one field of every item (Novia). `propose_workflow_fix` takes a `description`. A continue gate after a cut-off says so (`cut_off`); `sop_schema_change` probes a constraint in the sandbox. Backlog: files and OCR (§2.3), OVHcloud and open-weight models (§2.4), *Continue in a new session* (§2.5). Spec `arch-web-app.md` v0.17.

**Sprint 22 closed 2026-12-06 → 2 days, branch `sprint/22-novia-pages`. 2398 → 2432 unit tests. All 11 ACs met, seven live, AC4/AC6 by tests, AC1/AC9 by review.** **Novia changes the household's pages, and troubleshoots what a panel shows.** `read_pages` and gated `propose_page_change` — the whole page, checked before her gate and at the write by the editor's own check (`preparePage`), one *Apply*, `created_by 'novia'`, her gate's text the same on web and Slack (`pageChangeLines`); the web draws her change at once from a conversation open there (`pageChanged`), a page made from Slack at the next reload. `check_entity` and gated `propose_entity_fix`, checked by `entityJoinProblems` against the registry's foreign keys; `sop_page_config`, `sop_panel_data`; her data tools refuse `PGC_Page` and `PGC_EntitySchema` (decision AS). She found and fixed the Inventory and `Spendingcategorie` entities herself. A long text two lines in a grid, its column fitted to its text, a cut text's hover a box of the grid's own; a column widened by its heading's edge on desktop, for as long as the panel is on screen. An entity's dates read as dates (`stripVectors`). Her prompts name the project `evolving-ai-mind`. Spec `arch-web-app.md` v0.16.

**Sprint 21 closed 2026-12-05 → 5 days, branch `sprint/21-page-editor`. 2350 → 2398 unit tests. All 13 ACs met, eleven live, AC4/AC6 also by tests, AC7 by review.** **The household builds its own pages on the web.** The page editor: a page edited where it is drawn — the pencil beside a household page's title, *+ New page*, *+ Add panel* (records, workflows, a report, Novia), each panel's ✎, *Copy to a new page* a copy icon on a domain page — saved as one new version by `PUT /proc/pages/{pageKey}` (`baseVersion` → `409`, every problem placed on its panel → `422`), deleted by `DELETE` (every version, never Home). `PGC_Page` the source of truth: `pull-page.mjs` writes `household/pages.json`, `upsert-page.mjs` refuses a stale file; the registry read shared (`readPageRegistry`). `ErrorBoundary.jsx` for an editor's sheet, a page body and the site. A Novia turn always one folded line. A workflow panel's runs read on as scrolled (`MoreRows.jsx`); `GET /runs` lists `limit` runs the principal may see, reading on past Novia's test runs. A long text by its length, not its type. Spec 3.19.2; `arch-web-app.md` v0.14.

**Sprint 20 closed 2026-11-30 → 8 days, branch `sprint/20-web-usability`. 2178 → 2350 unit tests. AC1–AC6, AC8, AC11 met; AC9 built, its live check at the next receipt; AC7, AC10 withdrawn (no defect).** **The web is comfortable for everyday editing.** A column's display in the registry — `PGC_Schema.display` (label, `hidden`, format) from `household/display.json`, read by every view; currency in its row's currency, percent, number, date. A grid sorted and filtered on the server from its column menus. An entity's grid edits its root table. A row never its own ancestor in a self-referencing table (SERV `422 ancestor_cycle`). The edit policy's `defaults` and a column's **stamp** — `{ "stamp": "<timestamptz column>" }`, set by PROC to the save's time on every direct save that sets the column (an inventory quantity keeps `quantity_as_of`, the decay's anchor). A foreign key's choices read again at each Edit. A pick-several field as tick boxes; a long text opening over its cell. The household's policy opens flashcards, spending categories, budgets (no adds), recurring expenses, inventory with aliases and categories, ingredients; Flashcards page, Money v9, Inventory v4. Spec 3.18.0.

**Sprint 19 closed 2026-11-22 → 1 day, branch `sprint/19-web-records`. 1976 → 2178 unit tests. All 8 ACs met, seven live, AC7 by review and tests.** **The household views and edits records on the web.** A table is edited in a grid and an entity — a recipe — as one document, each saved at once in one transaction, checked against the version every row was read at (`updated_at::text`; `409 version_conflict` names what moved and nothing is written). SERV `saveRows`/`saveEntity` on the shared `row-writes.mjs`; `PGC_ChangeLog` written in the same transaction through the save's own connection (PGC and PGD are one database). The edit policy, `PGC_EditPolicy` (`add_rows`, `delete_rows`), from `household/edit-policy.json`, checked in PROC on the direct path only, a request refused whole (`403 not_editable`). PROC's record routes on `/sources/{source}/…` (schema with `editable` and `references`, `with_version`, the grid's and the document's saves) and `GET /domains/{domain}` — an entity with child tables is one panel, its children inside its documents unless themselves an entity's root. A foreign key is a drop-down of existing rows by label, never a typed id, and shown by label. Each panel in an error boundary. The `list` view retired.

**Sprint 18 closed 2026-11-22 → 5 days, branch `sprint/18-web-novia`. 1774 → 1976 unit tests. All 7 ACs met, six live, one by review and tests.** **The household talks to Novia on the web page.** Her region sits left of every page (collapsible, resizable, a tab on a phone): sessions by last activity, named by `label` or first message and renamed in place; a conversation reopened with its history; her gates and questions answered there. `minds_eye` panels keep one domain's or topic's sessions (Money's `ask-money`). `/proc/minds-eye/sessions…` read `minds_eye` sessions only, each checked against the principal. `PGC_Session.callback` replaced `slack_thread_ts`; `topic`, `label`, `last_active_at` (a trigger, installed by SERV's new `addTrigger` from `trigger-functions.mjs`); `PGC_UiMessage.session_id`. `GATE_ANSWERED`: a gate answered anywhere is kept in the inbox and drawn under its question; Slack replaces the buttons of a gate answered elsewhere (bot history scopes added). Records panels read on as scrolled (`offset`). Lambda concurrency quota raised from 10 to 1000.

**Sprint 17 closed 2026-11-17 → 3 days, branch `sprint/17-web-front`. 1571 → 1774 unit tests.** The household uses the brain from a web page — Phase 0's front end: the SPA on S3 + CloudFront (`dxghnv4qmxz62.cloudfront.net`), Cognito sign-in with TOTP, `WebApiFunction` an allow-list calling PROC as the token's `sub`; shipped by `dev_scripts/deploy-web.mjs`, not `sam deploy`. Pages of panels from `PGC_Page`; every gate type answered in the browser.

Read `docs/sprints/sprint-23.md` (outcome, retro) before scoping Sprint 24.

### Open Work

None — Sprint 24 not yet scoped. Candidates: *Continue in a new session* (backlog §2.5); files and OCR (§2.3); *Ask Novia about this*; `chart`/`metric` panels; Novia's domain procedure setting the edit policy, display and stamps (backlog); a person's view presets (backlog); the backlog's web items (custom domain, managing a session's topic); paging a long `review_object` or markdown in Slack, and the gridded form's pick-one modal (`arch-web-app.md` §5.4).

### Deferred

- `soft_drift` and `dev_scripts/replay.mjs`'s own file-loop — built but never exercised live (no memory drift between corpora to trigger `soft_drift`; AC3 was driven directly against the endpoints).
- Richer episodic memory content (distil session outcomes vs generic one-liners)
- `PGC_Memory` semantic deduplication / TTL cleanup
- Pass 2 keyword scan excludes `domain: null` workflows (unnecessary Tier 2 LLM calls)
- `design-domain.mjs` Phase 4 — HUMAN_GATE refactor

> Full tech debt register: `docs/backlog.md`

---

## Key Reference Files

### Architecture (read the narrowest doc that covers your task)

| Doc | What's in it |
|---|---|
| `docs/architecture.md` | System overview, component quick ref (§1.5), tier structure, SQS queues, directory structure, inter-module call rules, PGC config table roles |
| `docs/arch-intent.md` | Intent classification pipeline — Pass 1a/1b/1c/2/3, I/O contracts, handoff() routing, generic CRUD workflows |
| `docs/arch-step-types.md` | Step type reference — every field, schema, and example for `llm_call`, `serv_*`, `iterator`, `human_gate`, `condition`, `js_transform`, `simulate`, `write_memory`, `notify`, `end` |
| `docs/arch-step-processor.md` | Step Processor execution engine — PGC_WorkflowRun, execution stack, local_state, human gate lifecycle |
| `docs/arch-simulation-engine.md` | Simulation engine (`simulation-engine.mjs`) — L1/L2a/L2b/L2c validation levels, data-flow trace, result structure, standalone `/proc/simulate-workflow` endpoint. Consumer-agnostic: used by `create_workflow`/`fix_workflow`, Novia's `simulate_workflow` tool, `troubleshoot-workflow.mjs`, and `upsert-workflow.mjs`'s pre-write guard |
| `docs/arch-workflow-patterns.md` | Output validation, workflow authoring, session, memory layer, self-repair, monitoring |
| `docs/arch-data.md` | PGC/PGD schema (all 18 tables), SERV API reference, **curl cookbook (§5.5)** |
| `docs/arch-security.md` | Threat model, Slack signing, PROC/SERV API key enforcement |
| `docs/arch-create-domain.md` | `create_domain` workflow — annotated step-by-step design reference (live v33) |
| `docs/arch-create-workflow.md` | `create_workflow` workflow — full design reference, LLM call chain, L1/L2 validation |
| `docs/arch-memory.md` | Memory layer design — PGC_Memory schema, write paths, retrieval, scope, provenance |
| `docs/arch-session.md` | Session and chat design — PGC_Session/PGC_SessionEntry, `/chat`, `/explain`, diagnostics |
| `docs/arch-minds-eye.md` | Minds-eye agent — tool catalog, use cases, agentic loop, implementation sequence (Sprint 5) |
| `docs/arch-home-brain.md` | Home Brain — proposed single-page app: navigation and domain drill-down over REST, workflow execution pushed by the backend as for Slack (console layout, panels, `provider: 'web'` flows, REST resources, phasing) and the multi-tenant flexible-records direction. buildable detail in `arch-web-app.md`; tenancy deferred |
| `docs/arch-sandbox.md` | The test sandbox — policy, what a sandbox holds, `x-sandbox` routing, Novia's test tools, the uncommitted test copy |
| `docs/arch-web-app.md` | Web app design, **approved, v0.17; Phase 0 built (Sprint 17)** — platform, `PGC_UiMessage` inbox, `gate_id`, `PGC_Page`, API surface, the shell (top-bar menus, Novia left, pages of panels and widgets), gate rendering incl. the editable grid, renderer-owned ceilings, domain views, phases, security, languages |

### Process and reference

- `docs/backlog.md` — tech debt register, tangential feature designs
- `docs/arch-prompt-rules.md` — decision framework for where rules go (prompt vs system context); full migration backlog; contradiction log
- `docs/code-review-checklist.md` — enforced patterns and anti-patterns
- `openapi.yaml` — all HTTP endpoint specs
- `template.yaml` — SAM/CloudFormation infrastructure

---

## GitHub Access

- The `gh` CLI is available and authenticated in this session, and a GitHub connector is configured — use `gh` for all repo work (PRs, runs, issues) instead of raw HTTP: `gh pr checks`, `gh run list`, `gh run view --log-failed`, `gh pr create`.
- Work happens on sprint branches pushed to `origin`; changes are reviewed as PRs (e.g. PR #1 for `sprint/24-ovh-migration`). Never create a GitHub repository; never push to `main` without explicit approval.
- The session token **cannot** list Actions secrets/variables (`HTTP 403 Resource not accessible by integration`) — secret *values* are never readable via the API anyway. Reference them in workflows as `${{ secrets.* }}` / `${{ vars.* }}`; configure them in repo Settings → Secrets and variables → Actions.

## Environment — OVHcloud (Path A, target platform)

- **Environments:** `env-2` = prod (branch `main`, schema `javear`, domain from the `env-2` GitHub Environment's `APP_DOMAIN`); `env-1` = test (branch `env-1`, schema `env1`, Phase B). Each is one OVH Public Cloud VM running the compose stack (Postgres+pgvector, RabbitMQ, Keycloak, traefik) — see `infra/compose/docker-compose.yml`, deployed by `.github/workflows/deploy.yml` on merge, gated by the matching GitHub Environment approval.
- **API base:** `https://<APP_DOMAIN>/api` (SERV), web app at `https://<APP_DOMAIN>`, Keycloak at `KC_HOSTNAME`.
- **Secrets/variables:** repo Settings → Secrets and variables → Actions. Secrets = credentials only (`OVH_*` API keys, `DB_PASSWORD`, `APP_DB_PASSWORD`, `KC_ADMIN_PASSWORD`, `INTERNAL_API_KEY`, Slack/LLM keys, `VM_HOST`, `VM_SSH_KEY`); variables = non-sensitive (`OVH_PROJECT_ID`, `OVH_SSH_KEY_NAME`, `ACME_EMAIL` at repo level; `APP_DOMAIN`, `DB_SCHEMA`, `KC_HOSTNAME` scoped to each Environment).
- **Legacy AWS path:** README Path B, kept deployable on the `aws` branch — stack `evomind-infrastructure`, region `us-east-2`, API base `https://enwwi5aulf.execute-api.us-east-2.amazonaws.com/Prod`, Lambdas `evolving-mind-ai-{slackbot,proc,serv,slack-callback-listener}`.
