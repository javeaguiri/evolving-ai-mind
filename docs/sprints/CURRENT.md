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
approval. Javear reviewed the code and approved merging before final sprint close;
the remaining AC and closeout evidence will be completed during testing. Initial
testing keeps the scheduler container stopped, excludes scheduling tools and Novia
scheduling calls, and includes `PGC_Schedule` in bootstrap. Further scheduler
implementation and live acceptance move to a later task/PR.

## Target
- **Slack:** every existing Slack command and interactive route moves to OVH at
  cutover: 13 route handlers, all 22 PROC queue message types, and all workflow
  actions (`execute_top`, `resume_gate`, `page_gate`, `resume_llm`, `cancel`).
- **Webapp:** remains on AWS with its existing AWS PROC/SERV configuration.
- **Runtime:** always-on Node.js containers for Slackbot HTTP, PROC HTTP, PROC
  worker, SERV HTTP, and Slack callback worker; RabbitMQ and Traefik. The scheduler
  entrypoint remains built but its container stays stopped during initial testing.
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
| **4** | **OVH scheduling — deferred for initial testing.** The PostgreSQL adapter and `PGC_Schedule` bootstrap table remain in the shared codebase, but the scheduler container stays stopped and scheduling tools/Novia scheduling calls are excluded. Further implementation and live acceptance move to a later task/PR |
| **5** | **Permanent build and deployment.** Add esbuild container entrypoints and private images, Compose services, and CI deployment integration for the OVH app stack. OVH-only dependencies such as `amqplib` stay out of AWS runtime artifacts; `amqplib` addition requires the repository's dependency evaluation and registry entry. No production deploy occurs from this PR |
| **6** | **Verification and cutover runbook.** Extend target-only smoke coverage, add transport/adapter tests and safe command fixtures, and write one consolidated production cutover/rollback runbook. Initial live acceptance includes bootstrap/idempotency, HTTP smoke, full `/ping core`, and representative safe tests for every non-scheduler Slack command family; scheduler evidence is deferred |

## Acceptance criteria
| Status | Criterion | Scope | Threshold |
|--------|-----------|-------|-----------|
| 🟢 | Shared runtime and dependency segmentation implemented | 1 | Neutral HTTP/queue/scheduler contracts have AWS and OVH composition roots; 2513 unit/contract tests pass with the default AWS transport; both esbuild paths verify cross-cloud dependency exclusion |
| 🟡 | Complete HTTP application surface is deployed and verified | 2 | Node adapters and all existing route dispatch are implemented with raw-body, Slack HMAC, API-key, and `ping-db` exemption tests. Live TLS foundation verification passed on 2026-12-26: both hostnames serve matching Let's Encrypt certificates, SERV `ping-db` reports PGC/PGD reachable, and Keycloak returns HTTP 302. Full HTTP route acceptance and production cutover remain pending |
| 🟡 | Complete asynchronous runtime is verified | 3 | Contract tests cover all 22 PROC types, five workflow actions, nine callback types, RabbitMQ ack/requeue behavior, and explicit restart IDs; live Slack/queue evidence remains pending |
| ~~🟡~~ **deferred → later task/PR** | OVH scheduling is completed and live-verified | 4 | Local adapter/contract tests exist, but initial testing keeps the scheduler container stopped and excludes scheduling tools and Novia scheduling calls. `PGC_Schedule` remains bootstrap table 21; further implementation and create/list/fire/cancel/restart evidence move to a later task/PR |
| ⬜ | Fresh OVH bootstrap and seeds are verified | 2, 6 | Bootstrap succeeds against the approved production OVH target; every `PGC_TEMPLATES` entry and generic seed is read back; a post-restart second call is idempotent; no AWS rows are ported and no unapproved existing schema is modified |
| ⬜ | Full `/ping core` and non-scheduler Slack command-family acceptance pass | 2, 3, 6 | `/ping core` completes its successful route with final notify and `status: completed`; safe fixtures exercise every non-scheduler Slack command family and their interactive paths, with scheduling calls excluded; run/step/UI-message and queue evidence is recorded |
| 🟡 | Permanent build/deploy and AWS compatibility are verified | 1, 5 | Dockerfile, immutable image workflow, app-profile deployment gate, and CI checks are added; CI at `6e16564` passes all tests, both runtime builds, the OVH image build, both Compose validations, and actionlint. Main CI runs 51977872976 and 51977897965 are green, and deployment run 51977898043 at `939dc6b` completed with Traefik v3.6.1 recreation and healthy application services. The exact AWS-mirror merge plan remains pending |
| ⬜ | Production cutover is explicitly approved and evidenced | 6 | Javear approves the consolidated runbook, exact production targets, Slack URL changes, database writes, and rollback steps immediately before execution; post-cutover evidence and rollback status are recorded |
| 🟡 | Standing discipline | all | Approach/spec reviewed before implementation; unit tests green before each push; AC table updated in the same turn state changes; architecture/data/README docs updated as required; no secrets in commits, logs, transcripts, or PRs |

## Local evidence (not live OVH evidence)

- `node --test tests/unit/*.test.mjs` — **2513 pass, 0 fail**. This includes all 22 PROC types,
  five workflow actions, nine callback types, raw-body/HMAC/API-key tests, RabbitMQ behavior,
  scheduler expressions/transactions/timer, smoke side-effect guards, the stopped-scheduler
  deployment guard, and both runtime builds.
- `node dev_scripts/build-runtime.mjs` — **4 AWS artifacts and 6 OVH artifacts**, with metafile
  checks proving AWS/OVH dependency exclusion in both directions.
- `npm ls amqplib cron-parser luxon --all` — `amqplib@2.4.4` has no transitive dependencies;
  `cron-parser@5.11.0` brings exactly `luxon@3.7.2`. `npm audit --audit-level=high` reports no
  high/critical issue; the sole low advisory is the existing esbuild Windows development-server
  issue, not either added runtime package.
- Compose/workflow/OpenAPI YAML parsed successfully with PyYAML, and actionlint 1.7.12 passes
  locally. Two fresh CI runs at `6e16564` ([run 51285789806](https://github.com/javeaguiri/evolving-ai-mind/actions/runs/51285789806)
  and [run 51285799172](https://github.com/javeaguiri/evolving-ai-mind/actions/runs/51285799172))
  are green. The inspected log for run 51285789806 confirms 2512/2512 tests, both runtime builds,
  the OVH image build, both Compose validations, and actionlint. The sandbox Docker daemon/Compose
  plugin remain unavailable, so no local image or Compose semantic success is claimed.
- At the 2026-12-23 local-evidence checkpoint, no application container had been started, no image
  had been published, no production database had been written, and no Slack/DNS/Traefik configuration
  had been changed. Live acceptance steps are in `docs/ovh-slack-cutover.md` and remain gated by
  explicit approval.

## Live evidence (2026-12-26)

- Main CI runs [51977872976](https://github.com/javeaguiri/evolving-ai-mind/actions/runs/51977872976)
  and [51977897965](https://github.com/javeaguiri/evolving-ai-mind/actions/runs/51977897965) are green.
- Approved deployment [run 51977898043](https://github.com/javeaguiri/evolving-ai-mind/actions/runs/51977898043)
  completed successfully at `939dc6b`. Its deploy-stack job pulled and recreated Traefik, recreated the
  application services, and reported PostgreSQL, RabbitMQ, and SERV healthy. Superseded run 51977872958
  remains waiting and unapproved.
- Both `evolvingaimind.com` and `auth.evolvingaimind.com` now serve Let's Encrypt certificates whose
  SAN exactly matches the requested hostname; neither serves `TRAEFIK DEFAULT CERT`.
- `GET https://evolvingaimind.com/api/v1/serv/ping-db` returned `success:true` with both `pgc.reachable`
  and `pgd.reachable` true on PostgreSQL 16.16. `GET https://auth.evolvingaimind.com/` returned HTTP 302.
- This verifies only the TLS foundation, SERV database ping, and Keycloak HTTPS entrypoint. Bootstrap,
  full `/ping core`, non-scheduler Slack acceptance, queue/callback evidence, scheduler execution,
  Slack URL changes, and paid LLM calls remain unexecuted and separately gated.

## Out of scope
| Item | Why |
|---|---|
| AWS → OVH data port and row/checksum verification | Explicitly excluded by Javear; later data-migration work (backlog §0 task 19) |
| AWS/OVH data parity and production webapp migration | Webapp stays on AWS; data parity follows a later approved data port |
| Production deployment or Slack URL changes during coding | Require the separate consolidated cutover/rollback approval in AC8 |
| Initial scheduler execution and live acceptance | Javear deferred further implementation and acceptance to a later task/PR; the container stays stopped, scheduling calls are excluded, and `PGC_Schedule` remains in bootstrap |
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
- 2026-12-23 — Implemented the shared HTTP/queue/scheduler runtime, all OVH entrypoints, RabbitMQ and PostgreSQL adapters, PGC_Schedule bootstrap, segmented builds, app-profile Compose/CI deployment, smoke opt-ins, and the consolidated cutover/rollback runbook. Local AC1 is complete; all live acceptance and production execution remain open.
- 2026-12-23 — Fixed the CI-only actionlint invocation/workflow syntax in `6e16564`; fresh runs 51285789806 and 51285799172 are green, including 2512 tests, segmented builds, OVH image, Compose validation, and actionlint. The AWS-mirror merge plan and all live acceptance remain open.
- 2026-12-23 — Javear reviewed PR #3 and approved the code changes and merging before final sprint close. Initial testing will keep the scheduler container stopped, exclude scheduling tools and Novia scheduling calls, include `PGC_Schedule` in bootstrap, and defer further scheduler implementation/live acceptance to a later task/PR. Final AC and sprint-close evidence will be completed during testing.
- 2026-12-26 — Live TLS troubleshooting found that Traefik v3.3 hardcodes Docker API 1.24 while the VM daemon requires at least 1.44. The provider discovered no routers and `acme.json` remained empty, so both hostnames received `TRAEFIK DEFAULT CERT`. Compose now pins Traefik v3.6.1 for API auto-negotiation; live certificate and route verification remain pending.
- 2026-12-26 — PRs #8 and #7 merged as `dad1ad9` and `939dc6b`. Approved deployment run 51977898043 completed with Traefik v3.6.1 recreation. Live checks confirmed matching Let's Encrypt SANs for both hostnames, SERV `ping-db` success with PGC/PGD reachable, and Keycloak HTTP 302. The older deployment run remains unapproved; full bootstrap, Slack, queue, scheduler, and cutover acceptance remain open.
