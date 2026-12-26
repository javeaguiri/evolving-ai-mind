# Production Slack on OVH — consolidated cutover and rollback

**Status: NOT APPROVED FOR FULL EXECUTION.** This runbook originated in Sprint 25 and remains the
single approval artifact for the deferred work now scoped in `docs/sprints/CURRENT.md` (Sprint 26).
Coding on PR #3 and the limited Traefik/TLS foundation deployment on 2026-12-26 do not approve any
step below. The webapp remains on AWS; no AWS data, workflows, runs, schedules, or household rows
are ported.

## 1. Scope and invariants

- Move every Slack slash command, alias, and the interactivity endpoint to OVH together.
- Run Slackbot HTTP, PROC HTTP, PROC worker, SERV HTTP, and Slack callback worker
  as always-on Node.js containers behind the existing Traefik/PostgreSQL/RabbitMQ foundation.
  The scheduler container remains stopped during initial testing; scheduling tools and
  Novia scheduling calls are excluded. `PGC_Schedule` remains bootstrap table 21, while
  further scheduler implementation and live acceptance move to a later task/PR.
- Leave the AWS webapp, Cognito, CloudFront, WebApiFunction, PROC, SERV, SQS, and EventBridge
  configuration unchanged.
- Start OVH with generic system seeds only. Existing AWS domains and household data remain
  invisible to OVH Slack until a separately approved data port.
- Workflow messages are acknowledged/deleted on receipt. Correction uses an explicit restart
  message; workflow processing is never automatically redelivered. Only Slack callback
  transient failures requeue, with the existing permanent-render-failure behavior unchanged.

## 2. Approval record — complete before any production action

| Field | Approved value / evidence |
|---|---|
| PR and exact commit SHA | _required_ |
| GitHub Environment and approver | _required_ |
| Production VM and `APP_DOMAIN` | _required_ |
| Database, schema, and application role | _required; currently documented as `javear`, verify rather than assume_ |
| Pre-cutover backup path and restore owner | _required_ |
| Slack app and every existing AWS request URL | _required; export/record before editing_ |
| Immutable GHCR image tag | _required; normally the approved commit SHA_ |
| Approved database writes | Initial bootstrap including `PGC_Schedule`, non-scheduler test fixtures/runs, and their cleanup; scheduler fixtures/runs are excluded |
| Approved external effects | Private image publish, DNS/Traefik changes if needed, real Slack messages, all Slack URL edits |
| Paid LLM approval | Separate yes/no; required for `SMOKE_LLM=1` and Novia tool calls |
| Maintenance window and rollback owner | _required_ |
| `OVH_APP_DEPLOY_ENABLED` | Set to `true` only for the approved application deployment |
| `OVH_SCHEDULER_DEPLOY_ENABLED` | Keep unset/`false` for initial testing so the scheduler is explicitly stopped; set to `true` only in the later approved scheduler phase |

The GitHub Environment approval, private image publishing, production database writes,
DNS/Traefik changes, Slack URL changes, customer-visible Slack messages, and paid LLM calls
must all be covered explicitly. A green PR or local test run is not that approval.

## 3. Prechecks

1. Require PR CI to be green: all unit/contract tests, AWS/OVH dependency-segmentation builds,
   the OVH image build, and Compose validation with and without the `ovh-app` profile.
2. Confirm the exact reviewed SHA is the SHA deployed. Do not deploy a later main-branch commit
   by accident. Do not merge or push the AWS mirror as part of this cutover; its exact branch
   (`aws-baseline` versus older documentation's `aws`) and shared-change merge plan are separate.
3. Confirm the production schema and role using read-only catalog queries. Record existing
   tables/rows before bootstrap; never assume the schema is empty. Confirm both database URLs
   select the approved schema and are available only inside the container network.
4. Confirm RabbitMQ authentication on the **existing** volume. Docker default-user variables
   initialize only a fresh volume. For an existing volume, create the approved application user
   and permissions with `rabbitmqctl` through the VM's root-only secret process, then verify
   `rabbitmqctl list_users` and `list_permissions` without printing credentials.
5. Record zero active AWS runs and zero active OVH runs before changing Slack URLs. Do not
   cancel someone else's active work to make the window look clean.
6. Back up the target database and export RabbitMQ definitions to the approved root-only backup
   location. Record the backup path and a restore test/owner; do not write secrets into the run
   log or this document.
7. Confirm the webapp's current AWS URL and a successful read-only `/me` or inbox check. Record
   the existing Slack command/interactivity URLs for immediate rollback.

## 4. Deploy and bootstrap OVH

1. Set `OVH_APP_DEPLOY_ENABLED=true` for the approved Environment and deploy the exact SHA through
   the normal Environment-approved workflow. The workflow publishes the immutable private image
   and applies only the `ovh-app` profile. A foundation deploy with the variable unset/false must
   not start application containers or publish an application image.
2. On the VM, inspect `docker compose --profile ovh-app ps` and time-bounded logs for `serv`,
   `proc`, `proc-worker`, `slackbot`, and `slack-callback`. Confirm those five containers
   are running the approved image, `scheduler` is stopped, and Traefik has the three existing
   route prefixes. Application deployment starts the five services and explicitly stops
   `scheduler` unless `OVH_SCHEDULER_DEPLOY_ENABLED=true` is separately approved.
3. Call bootstrap once with the internal key; this is the first approved production DB write:

   ```bash
   curl --fail-with-body -X POST "https://${APP_DOMAIN}/api/v1/serv/bootstrap" \
     -H "x-api-key: ${INTERNAL_API_KEY}" \
     -H 'Content-Type: application/json' -d '{}'
   ```

   Require `success:true` and all 21 `PGC_TEMPLATES` entries. Save the response as evidence without
   credentials. Do not run the old redundant seed-upsert scripts.
4. Restart SERV, then call bootstrap again. Require `cached:false` from the new container and
   `already_existed` for the tables. A second call in the same container only proves its cache,
   not database idempotency.
5. Run read-only verification before creating any domain or schedule:

   ```bash
   OVH_SERV_API_URL="https://${APP_DOMAIN}" \
   INTERNAL_API_KEY="${INTERNAL_API_KEY}" \
   SMOKE_TARGET_ONLY=1 SMOKE_VERIFY_TABLES=1 SMOKE_FRESH_BOOTSTRAP=1 \
   node dev_scripts/smoke-ovh.mjs
   ```

   Require every template to be readable, `ping_core` and all generic seeds present, 21 schema
   rows, zero domain workflows, public SERV `ping-db`, missing-key 403s on PROC/SERV, PROC→SERV
   DB ping, and Slack HTTP `ping-api`.
6. Only if separately approved, run `SMOKE_LLM=1` for the paid LLM ping. Record the approval and
   response; never enable it by default.
7. Verify RabbitMQ queue type/durability and consumers with `rabbitmqctl list_queues name type
   durable messages consumers`. Require durable quorum `evomind.workflow` and `evomind.callback`
   plus both DLQs. Only with real-Slack approval, submit `SMOKE_SLACK_PING_TYPE=sqs` and then
   `e2e` with `SMOKE_SLACK_CHANNEL` set. Record trace IDs, Slack thread evidence, queue consumption,
   and callback delivery. Do not start `core` before interactivity moves.

## 5. Move all Slack to OVH

During the approved maintenance window, with zero active runs, update **all** of these in the
same Slack app to `https://${APP_DOMAIN}/api/v1/ui/slack/<suffix>`:

| Command | Suffix |
|---|---|
| `/ping` | `ping` |
| `/mind` and alias `/m` | `mind` |
| `/novia` (or the agent-named alias) | `minds-eye` |
| `/help` | `help` |
| `/create-domain` | `create-domain` |
| `/create-workflow` | `create-workflow` |
| `/delete-domain` | `delete-domain` |
| `/delete-workflow` | `delete-workflow` |
| `/chat` | `chat` |
| `/explain` | `explain` |
| `/replay` | `replay` |
| `/shutdown` | `shutdown` |

Set **Interactivity → Request URL** to `https://${APP_DOMAIN}/api/v1/ui/slack/interactive`.
Slack's dashboard has no atomic multi-URL save, so keep the window closed until every URL and the
first interactive verification are complete. Do not leave commands on AWS while interactivity is
on OVH, or the reverse: a click could resume against the wrong database.

Verify in order:

1. `/ping api`, `/ping db`, `/ping sqs`, and `/ping e2e`; record Slack threads, trace IDs, queue
   evidence, and callback delivery. Run `/ping llm` only with paid-LLM approval.
2. Full `/ping core`: follow the successful route through all 19 human gates and all dialog types.
   Require the final notify `All 10 dialog types verified.` and `PGC_WorkflowRun.status=completed`.
   Record run ID, trace ID, run/step counts, UI messages, and queue evidence. Intentional error
   branches are not the successful acceptance route.
3. Safe fixtures for every non-scheduler command family: help, mind/m, create/delete workflow, create/delete
   domain (use a disposable approved fixture), chat, explain, replay, minds-eye/novia with all
   scheduling tools and calls explicitly excluded, shutdown (disposable run only), and every
   interactive control used by those fixtures. Record the fixture and cleanup for each; do not
   run destructive commands against household data.
4. Confirm the AWS webapp still signs in and reads its existing AWS data. No webapp URL or data
   configuration changes are part of this step.

## 6. Scheduler acceptance — DEFERRED TO A LATER TASK/PR

Initial testing must not start the scheduler container or call `schedule_workflow`,
`list_schedules`, `cancel_schedule`, or other Novia scheduling tools. `PGC_Schedule`
is still created as bootstrap table 21. The following procedure is retained for the
later separately approved scheduler phase; it is not initial acceptance evidence.

For that later phase, use Novia's existing `schedule_workflow`, `list_schedules`, and
`cancel_schedule` tools; these calls may require separately approved paid LLM use. There
is no generic seed that is both gate-free and LLM-free. Therefore use `ping_core` only as
a controlled **fire** fixture, not as a completed scheduled workflow:

1. Create and list an `at(...)` schedule two minutes ahead, update it, and list again. Verify the
   stored input, timezone, enabled state, and `SCHEDULED_RUN` envelope evidence.
2. Let it fire. Because scheduled runs have `callback:null`, require the expected suspended run at
   a human gate, with no Slack callback. Record run ID and `SCHEDULED_RUN`/`execute_top` evidence,
   then cancel that disposable run with `/shutdown <runId>` and cancel the schedule.
3. Repeat the fire evidence with `rate(1 minute)` and a supported `cron(...)` expression in an
   approved timezone. Verify one immediate misfire after a scheduler restart, not a catch-up storm.
   Cancel every disposable suspended run and every schedule afterward.
4. Verify unsupported `L`, `W`, `#`, and a specific cron year are refused. Verify durable rows and
   next/last fire timestamps through read-only queries. Record create/list/update/fire/cancel and
   restart evidence for all three expression forms.

## 7. Rollback

Rollback starts on authentication failure, missing seeds, lost/duplicated queue delivery, callback
failure, incomplete `/ping core`, uncontrolled scheduling, or any webapp regression.

1. Stop further Slack edits and keep the maintenance window closed. On the VM stop the application
   profile before changing URLs so no OVH worker can post another callback:

   ```bash
   cd /opt/evomind/infra/compose
   docker compose --profile ovh-app stop slackbot proc proc-worker slack-callback scheduler serv
   ```

2. Set `OVH_APP_DEPLOY_ENABLED=false` so a later foundation deploy cannot restart the application.
   Restore every Slack command, alias, and interactivity URL to the exact AWS values recorded in
   §2. Verify one AWS Slack ping and one interactive path before reopening the window.
3. Leave PostgreSQL, RabbitMQ, Traefik, and the AWS webapp running. Do not drop the OVH schema,
   purge queues, delete runs, or restore a backup as an implicit cleanup step. Preserve logs, rows,
   and messages for diagnosis. Restarting OVH workers or restoring/destructively cleaning data
   requires a new explicit approval.
4. Verify the AWS webapp and its existing data again. Record the rollback time, Slack URL status,
   container status, queue depths, unresolved messages, and any duplicate/missed delivery.
5. If DNS or Traefik was changed for this cutover, restore the recorded prior value. Do not remove
   the foundation stack. A database restore is a separate destructive operation requiring its own
   approval and the backup owner named in §2.

## 8. Evidence to attach to PR #3 after execution

- Approved SHA/image, Environment approval, maintenance window, and backup path.
- Both bootstrap responses and the 21-table/read-only seed verification.
- HTTP security and light-smoke results; paid-LLM approval/result if enabled.
- RabbitMQ queue topology, all Slack command-family fixtures, full `/ping core` successful-route
  evidence, and explicit restart-after-correction evidence.
- Scheduler create/list/update/fire/cancel/restart evidence and cleanup confirmation are deferred to the later scheduler task/PR; initial evidence must show the container stopped and no scheduling calls.
- AWS webapp before/after checks, final Slack URL inventory, and rollback status (including "not
  invoked" when applicable).
