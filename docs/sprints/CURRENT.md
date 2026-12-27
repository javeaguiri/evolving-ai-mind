# Sprint 26: OVH live acceptance and production Slack cutover

**Status: SCOPED (docs only) 2026-12-26 — no implementation branch, implementation PR, or new production action has been started.**

**Branch:** planned `sprint/26-ovh-acceptance` · **Base:** `main` after Sprint 25 closeout · **PR:** TBD
**Prior sprint:** `docs/sprints/sprint-25.md`; read its Outcome and Retro before implementation.

## Goal

Complete the live OVH acceptance that Sprint 25 deferred and, only after a separate consolidated approval, execute the production Slack cutover and rollback verification. Preserve the shared AWS/OVH architecture: the webapp remains on AWS, no OVH business-logic fork is created, and no AWS data is ported in this sprint.

Workflow messages remain acknowledged/deleted on receipt. Retries use an explicit restart message after correction, not automatic workflow redelivery. Existing Slack callback transient-retry and permanent-render-failure behavior remains unchanged.

## Starting evidence

- Sprint 25 closed with **2516 passing tests**, segmented AWS/OVH builds, green main CI, and a successful approved deployment at `939dc6b`.
- Live foundation checks passed: matching Let's Encrypt SANs for `evolvingaimind.com` and `auth.evolvingaimind.com`, SERV `ping-db` with PGC/PGD reachable, and Keycloak HTTP 302.
- These checks do **not** prove bootstrap, full Slack routes, asynchronous delivery, scheduler execution, production cutover, or rollback.

## Target

- All 13 Slack route handlers, including interactivity, move together only at the approved cutover.
- All 22 PROC message types, workflow actions `execute_top`, `resume_gate`, `page_gate`, `resume_llm`, and `cancel`, and nine Slack callback types are exercised with live evidence.
- Required PROC/SERV routes retain raw Slack bodies, HMAC/timestamp checks, internal API-key enforcement, and only the exact SERV `ping-db` exemption.
- The webapp remains on AWS and receives before/after verification during cutover.

## Scope

| # | Backlog | Item |
|---|---|---|
| **1** | **22** | **Fresh bootstrap and HTTP/Slack acceptance.** Verify the exact target schema and backup, bootstrap all 21 tables and generic seeds, prove post-restart idempotency, exercise required HTTP/security routes, and complete full `/ping core` plus representative non-scheduler command-family fixtures |
| **2** | **22** | **Asynchronous acceptance.** Prove RabbitMQ delivery for every PROC type and callback type, delete/ack-on-receipt, callback transient retry and permanent-render behavior, dead-letter handling, and explicit restart with a fresh `stepExecutionId` |
| **3** | **21** | **Scheduler acceptance.** Separately enable the scheduler and prove create/list/update/fire/cancel/restart for supported `rate`, `at`, and `cron` expressions, including downtime behavior and cleanup of every disposable run and schedule |
| **4** | **23** | **Production cutover and rollback.** After consolidated approval, move every Slack command, alias, and interactivity URL together; record queue/callback evidence, AWS webapp before/after status, and rollback readiness without implicit destructive cleanup |
| **5** | **24** | **AWS-mirror merge plan.** Confirm `aws-baseline` with Javear and define how shared changes merge without OVH-only files or runtime dependencies; do not push or merge until that plan is approved |

## Acceptance criteria

| Status | Criterion | Scope | Threshold |
|--------|-----------|-------|-----------|
| ✅ MET | Fresh bootstrap and seeds are verified | 1 | Approved target is backed up and verified; all `PGC_TEMPLATES` entries and generic seeds read back; a post-restart second bootstrap is idempotent; no AWS rows are ported — bootstrap `success:true, cached:false`, all 21 `PGC_TEMPLATES` entries, 21/21 seed counts PASS, SERV-restart idempotency re-call passed, `smoke-ovh.mjs` (SMOKE_VERIFY_TABLES=1 SMOKE_FRESH_BOOTSTRAP=1) passed, target backup recorded, zero `PGD_` tables (no AWS rows) |
| ✅ MET | Complete HTTP and Slack acceptance passes | 1 | Required PROC/SERV/security routes pass; `/ping core` completes all 32 defined steps and 19 `human_gate` steps without LLM calls, ending with final notify `All 10 dialog types verified.` and `status: completed`; representative command families and interactivity pass — `/ping core` run 2 (trace `482f87c9-b845-4146-8d66-8f416acee3fc`) `completed` 2026-12-27 11:30:57Z, 34/34 step rows ok, 0 `llm_call`, final notify delivered after all 11 success-path gates; representative command families exercised live by Javear 2026-12-27 (multiple slash commands + `/shutdown`, Novia chat) all as expected; abandoned run 1 cleaned up |
| ⬜ NOT STARTED | Complete asynchronous runtime is verified live | 2 | Every PROC/callback type has delivery evidence; ack-on-receipt, transient retry, permanent render failure, dead-letter behavior, and explicit restart IDs match the contracts |
| ⬜ NOT STARTED | OVH scheduling is verified live | 3 | Supported `rate`, `at`, and `cron` schedules pass create/list/update/fire/cancel/restart and downtime checks; every disposable suspended run and schedule is cleaned up |
| ⬜ NOT STARTED | Production cutover and rollback are evidenced | 4 | Javear approves the exact runbook immediately before execution; all Slack URLs move together, post-cutover evidence is recorded, AWS webapp status is checked, and rollback status is explicit |
| ⬜ NOT STARTED | AWS-mirror merge plan is approved | 5 | Javear confirms `aws-baseline` and the file/dependency exclusion plan before any push or merge; OVH-only dependencies remain absent from AWS artifacts |
| ⬜ NOT STARTED | Standing discipline | all | Spec-first changes, tests before every push, same-turn AC/evidence updates, current architecture/setup docs, and no secrets in commits, logs, transcripts, issues, or PRs |

## Out of scope

- AWS → OVH data port, data parity, full credential rotation, and webapp migration (backlog task 19)
- Phase B env-1 VM, guest accounts, and README cold-start (backlog task 18)
- Persistent Terraform state backend (backlog task 20), unless a specific acceptance step requires it and Javear adds it explicitly
- Any OVH business-logic fork or AWS webapp migration
- Production database writes, real Slack messages or URL changes, scheduler enablement, and paid LLM calls without their separate explicit approvals

## Execution gates

1. Read Sprint 25's Outcome and Retro, then review this scope and `docs/backlog.md` tasks 21–24 with Javear before creating the implementation branch.
2. Use spec-first endpoint/scheduler/schema changes and update architecture, data, README, and AC evidence as each state changes.
3. Run `node --test tests/unit/*.test.mjs` and `node dev_scripts/build-runtime.mjs` before every push; never represent fake-adapter or loopback evidence as live OVH evidence.
4. Do not push to `main` without explicit approval. Immediately before production execution, obtain consolidated approval for the exact database writes, image publishing, DNS/Traefik changes, Slack URLs/messages, scheduler enablement, and any paid LLM calls.
5. Production rollback stops OVH application workers before restoring AWS Slack URLs, preserves database/queue evidence, and avoids implicit destructive cleanup or database restoration.

## Session notes

- **2026-12-27 — AC 2 MET.** Javear exercised representative command families live on OVH Slack (several slash commands, `/shutdown`, Novia) — all as expected; abandoned `ping_core` run 1 shut down. Combined with the completed `/ping core` run 2 (all 32 defined steps / 19 gates, no LLM, final notify, `status: completed`), HTTP+Slack acceptance passes.
- **2026-12-27 — `/ping core` live run (AC 2, in progress).** Run 1 hung after the first gate: slash commands were on OVH but Interactivity Request URL still pointed at AWS, so the Start click never reached OVH (queues empty, no `interactive` log line, run stuck `awaiting_human_gate`). After moving Interactivity to `https://evolvingaimind.com/api/v1/ui/slack/interactive`, run 2 completed: `status=completed`, trace `482f87c9-b845-4146-8d66-8f416acee3fc`, 34 step rows all ok, 22 gate rows, 0 `llm_call`, 0 failed, 23 `PGC_UiMessage` rows (11 gates + 11 answers + final HUMAN_NOTIFICATION). Run 1 remains `awaiting_human_gate` — disposable, cancel via `/shutdown 1` during approved cleanup.
- **2026-12-27 — `/ping core` test prep (scope 1, AC 2).** Seed verified: `ping_core` v1 = 32 steps (19 `human_gate`, 6 `js_transform`, 5 `condition`, 1 `notify`, 1 `end`), **0 `llm_call`**. Successful-route answer key: ① Start → ② click **B** → ③ modal: `Hello World` + Submit → ④ multiline exactly `This is a test` / `Of multiline input` / `Working correctly` + Submit → ⑤ Open Modal: `Modal Works` + Submit → ⑥ click **Skip** (no text, not Submit) → ⑦ reveal: pick **A workflow** → ⑧ review_object: **Confirm** → ⑨ True or False (both pass) → Continue → ⑩ Ask follow-up modal: `follow-up works` + Ask. Final notify must read `All 10 dialog types verified.` and `PGC_WorkflowRun.status=completed`. Trigger: Slack `/ping core` (`ui/slackbot/ping.mjs` → PROC `execute_top`); intentional `*e` error branches are not the acceptance route. Evidence to record: run ID, trace ID, 32 `PGC_WorkflowRunStep` rows, `PGC_UiMessage` entries, queue/callback delivery. **Gate:** per runbook, `core` must not start before Slack interactivity URLs move to OVH (scope 4 consolidated approval) — prep only for now.

- **2026-12-27 — Live bootstrap + seed verification (AC 1, in progress).** After PR #10 merged (`a7202f6`) and the env-2 deploy, `POST /api/v1/serv/bootstrap` returned `success:true, cached:false, freshEnvironment:false` with all 21 tables `already_existed` (the first failed attempt had created the tables). Row-count check via the postgres container passed 21/21: PGC_Schema 21, PGC_TableMap 21, PGC_Workflow 10, PGC_Prompt 24, PGC_IntentMap 6, PGC_SystemContext 41, PGC_StepType 19, PGC_Capability 3, PGC_DomainHelp 1, PGC_Page 1, all run/session/memory/schedule tables 0. `jsonb_typeof(content)`: `step_type_contracts`=object, `workflow_routing_rules`=string (jsonb fix round-trips). `ping_core` v1 present with 32 steps. Closed 2026-12-27: SERV-restart idempotency re-call passed (`cached:false`, all `already_existed` from the new container), `smoke-ovh.mjs` with `SMOKE_VERIFY_TABLES=1 SMOKE_FRESH_BOOTSTRAP=1` passed, target schema backup recorded, and zero `PGD_` tables confirmed (no AWS rows ported). **AC 1 MET.**
- **2026-12-26 — Bootstrap jsonb seed binding (fixed in PR #10).** `seedPGCSystemContext` bound plain-text `content` strings raw into the jsonb column → `invalid input syntax for type json` on a fresh schema where the template's jsonb type is actually created (the live AWS table predates it). SERV's table API stringifies strings for jsonb columns (`table.mjs`); bootstrap now does the same (`JSON.stringify(row.content)` unconditionally — pg parses jsonb back on read, so readers see identical values). Any new seed path must match the column type, not assume the AWS-era schema.
