# Sprint 25: Production Slack on OVH — shared runtime + cutover

**Branch:** `sprint/25-ovh-cutover` · **Base:** main @ 815d9eb · **PR:** #3

## Goal
Run the complete Slack product on OVH using the permanent always-on Node.js
architecture, while the webapp remains on AWS. Reuse the existing application
code through thin transport adapters; do not create an OVH business-logic fork.
Segment AWS and OVH dependencies at composition/build roots so shared features
can merge from `main` into the AWS mirror branch without OVH runtime dependencies.

No data migration is included. OVH starts from a fresh system bootstrap; existing
AWS domains, user workflows, runs, and household data remain on AWS for the
webapp and are not visible to OVH Slack until a later data port.

Workflow messages are deleted/acknowledged on receipt. Retries use an explicit
restart message after correction, not automatic workflow redelivery. The Slack
callback's existing transient Slack-API retry behavior remains unchanged.

Coding and tests happen on PR #3. Production deployment, real Slack URL changes,
and production database writes require a separate consolidated cutover/rollback
approval.

## Target
- **Slack:** every existing Slack command and interactive route moves to OVH at
  cutover: 13 route handlers, all 22 PROC queue message types, and all workflow
  actions (`execute_top`, `resume_gate`, `page_gate`, `resume_llm`, `cancel`).
- **Webapp:** remains on AWS with its existing AWS PROC/SERV configuration.
- **Runtime:** always-on Node.js containers for Slackbot HTTP, PROC HTTP, PROC
  worker, SERV HTTP, Slack callback worker, and scheduling; RabbitMQ and Traefik.
- **Data:** the production OVH schema identified in the cutover runbook (current
  environment documentation names `javear`). Verify its contents before bootstrap;
  do not assume it is empty and do not port AWS rows. Bootstrap creates schema
  and generic system seeds only.
- **Isolation during coding:** no production deployment, Slack configuration,
  DNS change, or database write. The earlier dedicated test app, `sprint25`
  schema/hostname, and temporary overlay are removed from the plan.

## Scope
| # | Item |
|---|---|
| **1** | **Shared runtime and dependency segmentation.** Add thin Node HTTP adapters and neutral queue/scheduler ports. AWS composition roots retain Lambda/API Gateway/SQS/EventBridge; OVH composition roots use Node HTTP/RabbitMQ/PostgreSQL scheduling. Business modules keep their existing logic and message envelopes and do not import cloud-specific composition roots. Use separate build entrypoints so OVH-only packages are not placed in AWS runtime artifacts |
| **2** | **Complete HTTP application surface.** Run the existing Slackbot, PROC, and SERV handlers behind Traefik with their existing route dispatch and security policy. Cover every Slack command/interaction and every PROC/SERV route required by those workflows, not a ping-only allowlist. Preserve raw Slack bodies, HMAC/timestamp checks, internal API-key enforcement, and the documented SERV `ping-db` exemption |
| **3** | **Complete asynchronous runtime.** Replace SQS transport with RabbitMQ at the OVH composition root for every existing PROC queue type, workflow action, and Slack callback type. Adapt deliveries to the existing record/message contracts rather than duplicating workflow dispatch. Delete/acknowledge workflow messages on receipt; retries use explicit restart messages after correction. Preserve the Slack callback's existing transient-failure behavior |
| **4** | **OVH scheduling.** Replace EventBridge at the OVH composition root with a durable PostgreSQL-backed scheduler and timer loop. Preserve `schedule_workflow`, `cancel_schedule`, `list_schedules`, and the existing `SCHEDULED_RUN` message contract. Spec-first: update architecture/data docs, OpenAPI where applicable, table templates, and bootstrap registry seeds before implementation |
| **5** | **Permanent build and deployment.** Add esbuild container entrypoints and private images, Compose services, and CI deployment integration for the OVH app stack. OVH-only dependencies such as `amqplib` stay out of AWS runtime artifacts; `amqplib` addition requires the repository's dependency evaluation and registry entry. No production deploy occurs from this PR |
| **6** | **Verification and cutover runbook.** Extend target-only smoke coverage, add transport/adapter tests and safe command fixtures, and write one consolidated production cutover/rollback runbook. Live acceptance includes bootstrap/idempotency, HTTP smoke, full `/ping core`, representative safe tests for every Slack command family, queue evidence, and schedule create/list/fire/cancel evidence |

## Acceptance criteria
| Status | Criterion | Scope | Threshold |
|--------|-----------|-------|-----------|
| 🟡 | Shared runtime and dependency segmentation implemented | 1 | Neutral HTTP/queue/scheduler contracts have AWS and OVH composition roots; existing unit tests pass with the default AWS transport; OVH builds select OVH adapters without adding OVH packages to AWS runtime artifacts |
| ⬜ | Complete HTTP application surface is deployed and verified | 2 | All Slack routes and required PROC/SERV routes answer on OVH with existing authentication and raw-body behavior; unauthorized requests are refused; no production routes are changed before cutover approval |
| ⬜ | Complete asynchronous runtime is verified | 3 | Contract tests cover all 22 PROC message types, all workflow actions, and callback types; live evidence covers Slack entry, queue consumption, workflow execution, callback delivery, delete-on-receipt, and explicit restart-after-correction |
| ⬜ | OVH scheduling is verified | 4 | Schedule create/list/update/cancel works without EventBridge; `rate`, `at`, and supported `cron` forms fire the same `SCHEDULED_RUN` envelope; durable state and timer behavior are tested, including restart and missed-fire handling |
| ⬜ | Fresh OVH bootstrap and seeds are verified | 2, 6 | Bootstrap succeeds against the approved production OVH target; every `PGC_TEMPLATES` entry and generic seed is read back; a post-restart second call is idempotent; no AWS rows are ported and no unapproved existing schema is modified |
| ⬜ | Full `/ping core` and Slack command-family acceptance pass | 2, 3, 6 | `/ping core` completes its successful route with final notify and `status: completed`; safe fixtures exercise every Slack command family and interactive path; run/step/UI-message and queue evidence is recorded |
| ⬜ | Permanent build/deploy and AWS compatibility are verified | 1, 5 | OVH images build and compose config validates; CI YAML validates; the AWS test/build path remains green; a shared-change merge plan for the AWS mirror excludes OVH-only files/dependencies |
| ⬜ | Production cutover is explicitly approved and evidenced | 6 | Javear approves the consolidated runbook, exact production targets, Slack URL changes, database writes, and rollback steps immediately before execution; post-cutover evidence and rollback status are recorded |
| ⬜ | Standing discipline | all | Approach/spec reviewed before implementation; unit tests green before each push; AC table updated in the same turn state changes; architecture/data/README docs updated as required; no secrets in commits, logs, transcripts, or PRs |

## Out of scope
| Item | Why |
|---|---|
| AWS → OVH data port and row/checksum verification | Explicitly excluded by Javear; later data-migration work (backlog §0 task 19) |
| AWS/OVH data parity and production webapp migration | Webapp stays on AWS; data parity follows a later approved data port |
| Production deployment or Slack URL changes during coding | Require the separate consolidated cutover/rollback approval in AC8 |
| Full credential rotation and revocation of old AWS credentials | Not requested; only credentials required for the OVH runtime are configured through the approved secret process |
| Phase B guest accounts and env-1 cold-start verification | Separate later work (backlog §0 task 18) |
| Persistent terraform state backend | Existing later work (backlog §0 task 20), unless a required deployment change explicitly pulls it into scope |
| Multi-tenant work and device bridge | Standing out-of-scope |

## Implementation workstreams
1. Revise sprint/architecture documents and add the shared HTTP adapter with contract tests.
2. Add the neutral queue transport and AWS/RabbitMQ adapters; mechanically route existing publishers through them while preserving envelopes and delete-on-receipt behavior.
3. Add OVH worker entrypoints and full HTTP entrypoints; prove legacy AWS tests remain green.
4. Spec and implement the PostgreSQL scheduler, including bootstrap registry/schema updates and timer tests.
5. Add container builds, Compose services, CI integration, smoke/evidence tooling, and the consolidated cutover/rollback runbook.
6. Run the complete verification suite and update this AC table as each item's evidence lands.

## Prep and execution gates
- Read `docs/architecture.md`, `docs/arch-data.md` §5.5, `docs/arch-security.md`, and the queue/scheduler contracts before editing.
- `amqplib` and any scheduling-library dependency require the repository's dependency evaluation, audit, and registry entry before addition.
- New `.mjs` files require `docs/architecture.md` updates; schema changes require `docs/arch-data.md` and bootstrap registry updates; deployment/setup changes require README updates.
- Local verification must not be represented as live OVH verification. The sandbox may lack Compose/actionlint; those checks run in CI or on the approved VM.
- Immediately before production execution, obtain explicit approval for the exact schema/database writes, private image publishing, DNS/Traefik changes, Slack URL changes and notifications, and any paid LLM calls.

## Session log
- 2026-12-22 — initial OVH cutover scope, then isolated bootstrap and `/ping core` vertical-slice revisions.
- 2026-12-23 — Javear approved the consolidated permanent scope: production Slack on OVH, webapp on AWS, no data migration, full Slack/queue/scheduler surface, shared code with segmented AWS/OVH dependencies, delete-on-receipt, and explicit restart messages. Approved coding on PR #3; production execution remains separately gated.
