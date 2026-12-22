# Sprint 25: OVH application bootstrap — SERV + PROC vertical slice

**Branch:** `sprint/25-ovh-cutover` (retained to update PR #3 in place) · **Base:** main @ 815d9eb · **PR:** #3

## Goal
Prove that OVH can run the application, not only its infrastructure. Deploy the
smallest useful HTTP vertical slice — SERV and PROC behind Traefik — then call
`POST /api/v1/serv/bootstrap` against a **fresh, isolated, non-production OVH
schema** to create and seed the PGC system tables. Finish with target-only light
smoke tests: SERV `ping-db`, PROC `ping-db`, and PROC `ping-llm`.

This sprint does not port AWS data, compare AWS and OVH behaviour, rotate every
credential, or switch Slack/website traffic. Those move to later tracked work.
Sprint 24 close-out, outcome and retro: `docs/sprints/sprint-24.md`.

## Target and isolation
- Bootstrap target: a fresh isolated OVH schema and schema-scoped role, proposed
  name `sprint25`; the exact name and connection URLs are recorded before any
  call. **Never the env-2 production `javear` schema.**
- Bootstrap opens both `PGC_DATABASE_URL` and `PGD_DATABASE_URL`
  (`src/serv/init-brain.mjs:143`). Both must be scoped to the isolated bootstrap
  environment; no AWS connection is used by the target-only smoke path.
- Creating the schema/role and calling bootstrap are database writes. They require
  explicit approval immediately before execution, with the target identified in
  the approval request.
- No PGD/user data is copied or created for this sprint. PGC seed data is generic
  system data only.

## Scope
| # | Item |
|---|---|
| **1** | **Minimal SERV + PROC HTTP vertical slice.** Add the HTTP adapters/container packaging needed to run the existing SERV and PROC route modules on the OVH VM, with Traefik routing and the existing internal-API-key boundary. Expose only the routes needed here: SERV `GET /api/v1/serv/ping-db`, `POST /api/v1/serv/bootstrap`, and `POST /api/v1/serv/table/getRows` for seed read-back; PROC `POST /api/v1/proc/ping-db` and `POST /api/v1/proc/ping-llm`. Configure only the credentials these routes need. No RabbitMQ consumers, Slackbot, callback listener, web API, or scheduler port |
| **2** | **Isolated bootstrap target.** Create/identify the fresh non-production schema and role, and point both PGC and PGD connection URLs at that isolated environment. Do not use or modify `javear`; do not run `port-data-to-ovh.mjs` or `verify-data-port.mjs` |
| **3** | **Bootstrap and seed verification.** Call `POST /api/v1/serv/bootstrap`; verify every entry in `PGC_TEMPLATES` and the generic seed rows through SERV `getRows`; restart SERV and call bootstrap a second time so its in-memory cached result cannot mask database behavior, then verify idempotency without duplicate seed rows |
| **4** | **Target-only light smoke.** Extend the existing target-only path in `dev_scripts/smoke-ovh.mjs` (`SMOKE_TARGET_ONLY=1`) rather than adding a parallel tool: SERV `ping-db`, PROC `ping-db` (PROC → SERV → PostgreSQL), PROC `ping-llm`, and PGC seed read-back. This mode makes no AWS calls and performs no parity comparison. Keep the existing Phase B `env1-schema` guard separate from this sprint's isolated-schema checks. Record commands and redacted responses in the session log |

## Acceptance criteria
| Status | Criterion | Scope | Threshold |
|--------|-----------|-------|-----------|
| ⬜ | Minimal OVH HTTP application slice is reachable | 1 | SERV and PROC containers are healthy behind Traefik; the five listed routes answer through the internal-API-key boundary; routes outside this sprint are not publicly exposed; `node --test tests/unit/*.test.mjs` passes before push |
| ⬜ | Isolated PGC bootstrap creates tables and generic seed data | 2, 3 | `POST /api/v1/serv/bootstrap` returns `success: true` against the recorded isolated target; every current `PGC_TEMPLATES` entry exists; `PGC_Schema`, `PGC_TableMap`, `PGC_Workflow`, `PGC_IntentMap`, `PGC_Prompt`, `PGC_DomainHelp`, `PGC_SystemContext`, `PGC_StepType`, `PGC_Capability`, and `PGC_Page` seed read-back succeeds through SERV `getRows` |
| ⬜ | Bootstrap is idempotent | 3 | After a SERV restart, a second bootstrap call returns success; table/seed counts do not increase and no duplicate seed rows appear; `javear` and AWS data are untouched |
| ⬜ | Light target-only smoke passes | 4 | `SMOKE_TARGET_ONLY=1` exits 0: SERV `ping-db` reports both PGC and PGD reachable, PROC `ping-db` succeeds through SERV, PROC `ping-llm` returns a successful LLM response, and seed `getRows` succeeds; redacted evidence is in the session log |
| ⬜ | Standing discipline | all | Spec/approach proposed before implementation; unit tests green before each push; this AC table updated in the same turn a state changes; close-checklist docs updated before merge; no secret values in commits, logs, transcripts, or PRs |

## Out of scope
| Item | Why |
|---|---|
| AWS → OVH data port and row/checksum verification | Deferred by Javear during Sprint 25 rescope; later migration work (backlog §0 task 19) |
| Full key rotation and revocation of old AWS-side credentials | Deferred; this sprint configures only the credentials required by the vertical slice (backlog §0 task 19) |
| AWS/OVH parity, replay comparison, and production cutover | Deferred by Javear; later migration work after the remaining application lift (backlog §0 task 19) |
| Phase 4 traffic switch — AWS write freeze, Slack URLs, DNS, rollback window | Deferred; no production traffic changes in this sprint (backlog §0 task 19) |
| RabbitMQ consumers, Slackbot, callback listener, web API, scheduler | Not needed for the five-route HTTP vertical slice; later application-lift work |
| Phase B — env-1 test VM, env1 bootstrap, guest accounts, README cold-start | Separate later sprint (backlog §0 task 18); this sprint's isolated bootstrap is not Phase B |
| Persistent terraform state backend | Deferred unless this deployment specifically requires it; if needed, add it explicitly to sprint scope (backlog §0 task 20) |
| LLM routing swap, Qwen inference, Lambda-timeout guard removal | Not chosen; existing later-work sequencing remains |
| Multi-tenant work, device bridge | Standing out-of-scope |

## Prep (before implementation)
- Propose the minimal HTTP adapter/container approach and wait for confirmation
  before writing code, per `MISTRAL.md`.
- Read `docs/arch-data.md` §5.5 before any SERV API call; never guess route names.
  Read the relevant security docs before exposing PROC/SERV through Traefik.
- Record the isolated schema/role and both database URL targets, then obtain
  explicit approval immediately before creating them or calling bootstrap.
- No PGC_SystemContext / PGC_Prompt / PGC_StepType changes are anticipated. If a
  seed changes, follow the seed-update convention: edit the seed, bump the
  version, upsert, and move the live twins in the same commit.
- The existing branch name is retained solely to update targeted PR #3 in place.

## After this sprint
1. Remaining application lift, AWS data port, full key rotation, AWS/OVH parity,
   then the Phase 4 traffic-switch window — backlog §0 task 19, split into
   sprint-sized items at the next scoping.
2. Phase B (env-1 test VM, env1 bootstrap, guest accounts) — backlog §0 task 18.
3. Persistent terraform state backend if not pulled into this sprint — task 20.
4. LLM routing swap (Perplexity → Mistral, §8.2), then Qwen inference (Phase L2)
   after env-1 exists.

## Session log
- 2026-12-22 — sprint opened with the original OVH cutover scope. Sprint 24
  closed (docs) in the same first commit: `CURRENT.md` renamed to `sprint-24.md`
  with outcome notes and retro.
- 2026-12-22 — scope revised by Javear: move parity and cutover to a later
  sprint; make the acceptance criterion an isolated `/api/v1/serv/bootstrap`
  that creates and seeds PGC, plus light smoke tests such as `ping-db` and
  `ping-llm`. Selected the minimal SERV + PROC HTTP vertical slice with a fresh
  isolated schema; AWS data port, full key rotation, parity, and cutover deferred
  to backlog task 19. No implementation or database calls made in this revision.
