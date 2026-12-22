# Sprint 25: OVH cutover — rotate, port, prove parity, persist state

**Branch:** `sprint/25-ovh-cutover` · **Base:** main @ 815d9eb · **PR:** #3

## Goal
Finish Phase A and cut production over to the env-2 OVH VM: rotate every
credential that lived on AWS, port the AWS data into the `javear` schema and
verify it row-for-row, prove parity with AWS behaviour, and make CI's terraform
state persistent — so the env-2 stack can serve production and AWS enters a
rollback window instead of remaining the live system.

Sprint 24 built the foundation (env-2 VM live, compose stack deployed by CI,
port/verify/smoke scripts committed but never run). This sprint runs them.
Sprint 24 close-out, outcome and retro: `docs/sprints/sprint-24.md`.

## Environments & schemas (unchanged from Sprint 24)
| Env   | Branch | VM            | DB schema | LLMs       | Data                                                |
|-------|--------|---------------|-----------|------------|-----------------------------------------------------|
| env-1 | env-1  | OVH test      | env1      | Perplexity | test: fresh bootstrap (empty PGC_), guests only     |
| env-2 | main   | OVH prod      | javear    | Perplexity | prod: ported PGD_* + PGC_* data                     |

## Scope
| # | Item |
|---|---|
| **1** | **Persistent terraform state backend — sequenced first.** Move CI's terraform state from ephemeral runner storage to S3-compatible OVH Object Storage: backend config in `infra/terraform/`, wired into `deploy.yml`. Sprint 24's known gap: failed applies left OVH leftovers to clean by hand. Every later apply builds on this |
| **2** | **Key rotation** per `docs/ops-key-rotation.md`: `internal-api-key`, DB passwords, Slack bot token + signing secret, LLM key — they lived on AWS infra. New values live in GitHub Actions secrets for env-2 (and env-1 when it exists); the runbook gains an OVH section (GitHub secrets/variables replace SSM + `sam deploy`; compose env replaces Lambda env vars). Steps needing Javear (Slack admin, LLM dashboard) are marked and scheduled with him before the window. Old AWS-side values revoked only after env-2 verifies on the new ones. No secret value in any commit, transcript or issue — the runbook's prompt-and-capture discipline applies |
| **3** | **Data port AWS → OVH** — run `dev_scripts/port-data-to-ovh.mjs` then `dev_scripts/verify-data-port.mjs` in a quiet window (no active workflows; the source is dumped per-table, not as one global snapshot). Every PGC_*/PGD_* table lands in the `javear` schema on env-2, row counts + checksums verified across the 30 tables. Requires `AWS_DATABASE_URL`, `OVH_DATABASE_URL` and the pg CLI tools |
| **4** | **Parity shakeout** — `dev_scripts/smoke-ovh.mjs` (alive + parity checks; SERV routes per `docs/arch-data.md` §5.5, read before any API call) plus replay tooling until OVH behaviour matches AWS. Every diff investigated and explained in the session log, not ignored |
| **5** | **Deployment = code + seeds** — before merge, `git diff main...HEAD -- src/serv/templates/pgc/seeds/` lists changed seed files; after the deploy each is upserted against the OVH Postgres (`dev_scripts/upsert-workflow.mjs`, `upsert-step-type.mjs`, `upsert-prompt.mjs`, `upsert-system-context.mjs`) and read back. Few or no seed changes are expected this sprint — the AC is that the check runs and its result is recorded, so the DB never quietly runs old definitions |

## Acceptance criteria
| Status | Criterion | Scope | Threshold |
|--------|-----------|-------|-----------|
| ⬜ | Terraform state persists across CI runs | 1 | Backend config + CI wiring committed; two consecutive `deploy.yml` runs against env-2 leave the state intact and the second plan empty (nothing recreated); a failed apply no longer leaves untracked leftovers |
| ⬜ | Every credential rotated onto env-2 values | 2 | Post-rotation sweep (`ops-key-rotation.md` §6) clean; env-2 services green using only the new GitHub secrets; old AWS-side values revoked; the runbook's OVH section written; `git grep` secret scan clean |
| ⬜ | Data port verified row-for-row | 3 | `verify-data-port.mjs` exit 0 — every table matches on row count and checksum (a table existing on only one side is a failure, not a skip); output recorded in the session log |
| ⬜ | Parity with AWS confirmed | 4 | `smoke-ovh.mjs` exit 0 (alive + parity) and replay tooling green against the OVH endpoints; any diff explained in the session log |
| ⬜ | Seeds deployed with the code | 5 | The pre-merge seed diff ran; every changed seed upserted against OVH and read back, or the empty diff recorded |
| ⬜ | Standing discipline | all | `node --test tests/unit/*.test.mjs` green before each push; spec before code for any contract change; the AC table updated in the same turn a state changes; close-checklist docs updated before merge |

## Out of scope
| Item | Why |
|---|---|
| Phase B — env-1 test VM, env1 bootstrap, guest accounts, README cold-start | Not chosen; moved from Sprint 24, scheduled after cutover (backlog §0 task 18) |
| Phase 4 traffic switch — AWS write freeze, Slack URLs, DNS, rollback window | A separate window with Javear, scheduled once AC3–AC4 pass (`docs/ovh-migration-plan.md` §4) |
| LLM routing swap Perplexity → Mistral (§8.2) | The declared post-migration sprint; sequencing agreed in Sprint 24 |
| Qwen self-hosted inference (Phase L2) | After env-1 exists |
| Lambda-timeout guard removal + seed rewording (`ovh-migration-plan.md` §8.4, backlog §0 task 17) | Not chosen; candidate for a later sprint |
| Multi-tenant work, device bridge | Standing out-of-scope |

## Prep (before implementation)
- No PGC_SystemContext / PGC_Prompt / PGC_StepType changes anticipated — this
  sprint is ops and infra. If a seed changes, the seed-update convention
  applies (edit the seed, bump the version, upsert; the live twins move in the
  same commit).
- Read `docs/arch-data.md` §5.5 (curl cookbook) before any SERV API call;
  never guess route names.
- Key-rotation steps that need Javear are scheduled with him before the
  window, not discovered mid-window.
- Retro lessons carried from Sprint 24: state backend before the next apply;
  AC table updated in the same turn; verify remote branch names before writing
  them into docs.

## After this sprint (sequencing carried from Sprint 24)
1. Phase 4 traffic switch window, then Phase B (env-1) — backlog §0 task 18
2. LLM routing swap (Perplexity → Mistral, §8.2) — post-migration sprint
3. Qwen self-hosted inference (Phase L2) — after env-1 exists
4. Feature development on env-1, end-of-sprint deployments to env-2 (prod)

## Session log
- 2026-12-22 — sprint opened. Scope chosen by Javear at session start
  ("Cutover to OVH prod"). Sprint 24 closed (docs) in the same first commit:
  `CURRENT.md` renamed to `sprint-24.md` with outcome notes and retro.
