# Sprint 25: OVH Slack vertical slice — bootstrap + /ping core

**Branch:** `sprint/25-ovh-cutover` (retained to update PR #3 in place) · **Base:** main @ 815d9eb · **PR:** #3

## Goal
Prove that OVH can run the application and its basic Slack integration, not only
its infrastructure. Deploy the isolated SERV + PROC HTTP services, bootstrap and
verify PGC, and pass light HTTP smoke tests. Then run the full seeded `/ping core`
workflow through a **dedicated test Slack app**, using the OVH Slackbot, RabbitMQ
workflow/result queues, PROC workflow engine, and Slack callback consumer.

The production Slack app, AWS data, production `javear` schema, and production
traffic remain unchanged. AWS data port, full key rotation, AWS/OVH parity, and
production cutover stay in later tracked work. Sprint 24 close-out: `docs/sprints/sprint-24.md`.

## Target and isolation
- Bootstrap target: a fresh isolated OVH schema and schema-scoped role, proposed
  name `sprint25`; the exact name and connection URLs are recorded before any
  call. **Never the env-2 production `javear` schema.**
- Bootstrap opens both `PGC_DATABASE_URL` and `PGD_DATABASE_URL`
  (`src/serv/init-brain.mjs:143`). Both must be scoped to the isolated bootstrap
  environment; no AWS connection is used by the target-only smoke path.
- Slack target: a dedicated test Slack app/workspace. Its `/ping` slash-command
  and interactivity URLs point to the recorded isolated OVH router/hostname;
  the production Slack app and its credentials are not changed.
- Record the isolated schema/role, OVH hostname/router, and compose project before
  deployment so the test services cannot collide with production routes or data.
- Creating the schema/role, calling bootstrap, and running `/ping core` are writes.
  They require explicit approval immediately before execution, with the targets
  identified in the approval request.
- `/ping core` may create PGC workflow-run, step-audit, and UI-message test rows in
  the isolated schema. No PGD/household data is copied or created.

## Scope
| # | Item |
|---|---|
| **1** | **Core SERV + PROC HTTP services.** Add the HTTP adapters/container packaging needed to run the existing route modules on OVH behind Traefik with the internal-API-key boundary. Expose only the routes required here: SERV `GET /api/v1/serv/ping-db`, `POST /api/v1/serv/bootstrap`, and `POST /api/v1/serv/table/{getRows,insertRow,updateRows}`; PROC `POST /api/v1/proc/ping-db` and `POST /api/v1/proc/ping-llm`. The three table routes cover seed read-back and the workflow engine's run/state/audit writes. Configure only the credentials these services need |
| **2** | **Isolated bootstrap target.** Create/identify the fresh non-production schema and role, and point both PGC and PGD connection URLs at that isolated environment. Do not use or modify `javear`; do not run `port-data-to-ovh.mjs` or `verify-data-port.mjs` |
| **3** | **Bootstrap and seed verification.** Call `POST /api/v1/serv/bootstrap`; verify every entry in `PGC_TEMPLATES` and the generic seed rows through SERV `getRows`; restart SERV and call bootstrap a second time so its in-memory cached result cannot mask database behavior, then verify idempotency without duplicate seed rows. Confirm the seeded `ping_core` workflow is present |
| **4** | **Target-only light HTTP smoke.** Extend the existing target-only path in `dev_scripts/smoke-ovh.mjs` (`SMOKE_TARGET_ONLY=1`) rather than adding a parallel tool: SERV `ping-db`, PROC `ping-db` (PROC → SERV → PostgreSQL), PROC `ping-llm`, and PGC seed read-back. This mode makes no AWS calls and performs no parity comparison. Keep the existing Phase B `env1-schema` guard separate from this sprint's isolated-schema checks. Record commands and redacted responses in the session log |
| **5** | **Slack + RabbitMQ vertical slice.** Run the Slackbot HTTP service for `POST /api/v1/ui/slack/ping` and `POST /api/v1/ui/slack/interactive`; replace its AWS SQS publishers with RabbitMQ. Run the PROC consumer for `PING_CORE` and `WORKFLOW_STEP` (`execute_top` and `resume_gate`), and the Slack callback consumer for the results queue. Preserve the existing Slack signature policy, one-run-in-flight workflow discipline, message acknowledgement/retry, and dead-letter behavior. Use only the dedicated test app's bot token and signing secret; no production Slack credentials |
| **6** | **Dedicated test app + full `/ping core`.** Javear creates/installs the dedicated test Slack app, points its `/ping` and interactivity URLs at the recorded OVH routes, and supplies its credentials through the approved secret-capture path. After bootstrap, run `/ping core` in the test workspace and follow every instruction through the final notify message. The seeded workflow has 32 defined steps and 19 human gates; follow its successful route, not the intentional error branches |

## Acceptance criteria
| Status | Criterion | Scope | Threshold |
|--------|-----------|-------|-----------|
| ⬜ | Core OVH HTTP services are reachable | 1 | SERV and PROC containers are healthy behind Traefik; the seven listed HTTP routes answer through the internal-API-key boundary; routes outside this sprint are not publicly exposed; `node --test tests/unit/*.test.mjs` passes before push |
| ⬜ | Isolated PGC bootstrap creates tables and generic seed data | 2, 3 | `POST /api/v1/serv/bootstrap` returns `success: true` against the recorded isolated target; every current `PGC_TEMPLATES` entry exists; `PGC_Schema`, `PGC_TableMap`, `PGC_Workflow`, `PGC_IntentMap`, `PGC_Prompt`, `PGC_DomainHelp`, `PGC_SystemContext`, `PGC_StepType`, `PGC_Capability`, and `PGC_Page` seed read-back succeeds through SERV `getRows`; `ping_core` is present |
| ⬜ | Bootstrap is idempotent | 3 | After a SERV restart, a second bootstrap call returns success; table/seed counts do not increase and no duplicate seed rows appear; `javear` and AWS data are untouched |
| ⬜ | Light target-only HTTP smoke passes | 4 | `SMOKE_TARGET_ONLY=1` exits 0: SERV `ping-db` reports both PGC and PGD reachable, PROC `ping-db` succeeds through SERV, PROC `ping-llm` returns a successful LLM response, and seed `getRows` succeeds; redacted evidence is in the session log |
| ⬜ | Isolated Slack and queue services are ready | 5, 6 | The dedicated test app is installed and its `/ping` plus interactivity URLs reach the OVH Slackbot; PROC and Slack callback consumers are connected to RabbitMQ; valid test requests succeed and an invalid interactive signature is rejected; no AWS SQS or production Slack configuration is used |
| ⬜ | Full `/ping core` completes through OVH | 5, 6 | In the dedicated test workspace, `/ping core` posts its ACK; `PING_CORE` is consumed and a run is created in the isolated schema; Javear completes the successful route through all 10 documented dialog tests; the final notify says all 10 dialog types verified; the run reaches `status: completed`; run/step/UI-message audit rows exist; queues drain with no unexplained unacked or dead-lettered messages; trace/run IDs and redacted evidence are recorded |
| ⬜ | Standing discipline | all | Spec/approach proposed before implementation; unit tests green before each push; this AC table updated in the same turn a state changes; close-checklist docs updated before merge; no secret values in commits, logs, transcripts, or PRs |

## Out of scope
| Item | Why |
|---|---|
| AWS → OVH data port and row/checksum verification | Deferred by Javear during Sprint 25 rescope; later migration work (backlog §0 task 19) |
| Full key rotation and revocation of old AWS-side credentials | Deferred; this sprint configures only the isolated services' required credentials (backlog §0 task 19) |
| AWS/OVH parity, replay comparison, and production cutover | Deferred by Javear; later migration work after the remaining application lift (backlog §0 task 19) |
| Phase 4 traffic switch — AWS write freeze, production Slack URLs, DNS, rollback window | Deferred; the dedicated test Slack app is not a production cutover (backlog §0 task 19) |
| Production Slack app changes and other Slack commands | Only the dedicated test app's `/ping` and interactivity paths are in scope |
| Web API, scheduler, and queue message types not exercised by `/ping core` | Not needed for this vertical slice; remaining application-lift work (backlog §0 task 19) |
| Phase B — env-1 test VM, env1 bootstrap, guest accounts, README cold-start | Separate later sprint (backlog §0 task 18); this sprint's isolated bootstrap is not Phase B |
| Persistent terraform state backend | Deferred unless this deployment specifically requires it; if needed, add it explicitly to sprint scope (backlog §0 task 20) |
| LLM routing swap, Qwen inference, Lambda-timeout guard removal | Not chosen; existing later-work sequencing remains |
| Multi-tenant work, device bridge | Standing out-of-scope |

## Prep (before implementation)
- Propose the HTTP adapter, RabbitMQ consumer, container, and Traefik approach and
  wait for confirmation before writing code, per `MISTRAL.md`.
- Read `docs/arch-data.md` §5.5 before any SERV API call; never guess route names.
  Read the queue invariants in `docs/architecture.md`, the security docs before
  exposing services, and `docs/arch-workflow-patterns.md` §`ping_core`.
- Record the isolated schema/role, database URL targets, OVH hostname/router,
  compose project, and dedicated test app identity; obtain explicit approval
  immediately before database writes, deployment, or Slack configuration changes.
- Javear performs the Slack dashboard steps. Credentials use prompt-and-capture or
  GitHub secrets, never chat, commits, logs, or issue bodies.
- No seed changes are anticipated; bootstrap already seeds `ping_core`. If a seed
  changes, follow the seed-update convention and run the required L1/L2 simulation.
- The existing branch name is retained solely to update targeted PR #3 in place.

## After this sprint
1. Remaining web/scheduler/other-Slack application lift, AWS data port, full key
   rotation, AWS/OVH parity, then the Phase 4 production traffic-switch window —
   backlog §0 task 19, split into sprint-sized items at the next scoping.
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
  `ping-llm`. AWS data port and full key rotation deferred to backlog task 19.
- 2026-12-22 — scope expanded by Javear to include a real `/ping core` run.
  Selected a dedicated test Slack app and completion of the full seeded workflow;
  production Slack remains on AWS. Added the Slackbot ping/interactive services,
  RabbitMQ PROC and Slack callback consumers, and workflow-required SERV writes.
  No implementation, deployment, external configuration, or database calls made
  in these revisions.
