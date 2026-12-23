# Sprint 24: OVH migration — dual-schema, dual-VM, CI

**Status: CLOSED (docs) 2026-12-22 — Phase A foundation landed; unmet ACs moved to Sprint 25 or later migration work (backlog §0 tasks 18–20).** Cross-references updated 2026-12-23 after Javear approved Sprint 25 as the permanent production-Slack implementation: Slack, queues, and OVH scheduling are in Sprint 25; data port, data parity, full key rotation, and webapp migration remain task 19. Prior sprint's retro: `docs/sprints/sprint-23.md`.

**Branch:** `sprint/24-ovh-migration` · **Base:** main @ 05dc985 · PR #1 merged 2026-12-19; Phase A work then landed directly on `main` per the branch strategy below (last commit 815d9eb, 2026-12-22).

## Goal
Migrate to OVHcloud with two isolated database schemas and two VMs (test +
prod), with GitHub CI gating all deployments. Migration runs in two phases:
env-2 (prod, real data) FIRST to verify parity with AWS, then env-1 (test,
fresh install) for guest access.

## Environments & schemas (test/prod semantics, NOT "named envs")
| Env   | Branch | VM            | DB schema | LLMs       | Data                                                |
|-------|--------|---------------|-----------|------------|-----------------------------------------------------|
| env-1 | env-1  | OVH test      | env1      | Perplexity | test: fresh bootstrap (empty PGC_), guests only     |
| env-2 | main   | OVH prod      | javear    | Perplexity | prod: ported PGD_* + PGC_* data                     |

Note: prod = env-2 = main = existing data (ported from AWS), migrated FIRST and
shaken out against AWS behaviour before anything else moves. test = env-1 =
env1 schema, a cold-start install for guest trial accounts — no PII from the
javear schema may be reachable from env-1 (separate VM, separate schema,
separate credentials). Mistral/EU is the target LLM state, delivered by the
post-migration LLM sprint (§8.2 of docs/ovh-migration-plan.md); during this
sprint both envs call Perplexity from OVH.

## Migration phases (this sprint)
Phase A — env-2 (prod) first:
  1. Terraform: OVH prod VM + storage (infra/)
  2. Data port: PGD_* + PGC_* → javear schema, row counts + checksums verified
  3. Deploy stack, run parity shakeout against known AWS behaviour (replay
     tooling + workflow smoke suite) until it matches AWS
Phase B — env-1 (test) after env-2 is stable:
  1. Terraform: OVH test VM
  2. Fresh bootstrap builds/populates PGC_ in env1 schema
  3. Guest accounts provisioned against env-1 only; verify zero access to javear
  4. README verified by doing the cold start from README alone

## Branch strategy & CI
- env-1 = test (env1 schema, OVH test VM) — deploy target for dev work
- main = prod (javear schema, OVH prod VM) — protected; deploys via GitHub
  Environment approval, after validation on env-1
- aws = mirror branch; AWS-affecting changes merged there for the user to
  deploy to AWS; never deployed by the agent
- CI gates (GitHub Actions):
  1. On every PR and push: build + unit tests MUST pass (no deploy otherwise)
  2. Merge to env-1 → deploy to OVH test VM → post-deploy smoke suite
  3. Promotion env-1 → main (PR) → approval gate → deploy OVH prod VM
     → smoke suite before the change touches javear data
- During Phase A (no env-1 yet), migration work lands on main via the same
  build+test gate, since prod is the thing being built.

## After this sprint (sequencing agreed)
1. LLM routing swap (Perplexity → Mistral, §8.2) — post-migration sprint
2. Qwen self-hosted inference (Phase L2) — after env-1 exists
3. Feature development on env-1, end-of-sprint deployments to env-2 (prod)

## Acceptance criteria — final status at close (2026-12-22)
| Status | Criterion | Scope | Threshold |
|--------|-----------|-------|-----------|
| ✅ | Unit tests wired into GitHub Actions, blocking all deploys | CI | ci.yml test gate live; deploy.yml (terraform + compose) runs on merge, gated by the env-2/env-1 GitHub Environments — pipeline fixed end to end in the session log below |
| ~~🟡~~ **moved → later migration sprint** (backlog §0 task 19) | Phase A: prod VM + javear data port verified | A2 | Port+verify scripts committed (dev_scripts/port-data-to-ovh.mjs, verify-data-port.mjs); run not yet executed — deferred when Sprint 25 was rescoped on 2026-12-22 |
| ~~🟡~~ **moved → later migration sprint** (backlog §0 task 19) | Phase A: parity with AWS confirmed | A3 | Parity smoke suite committed (dev_scripts/smoke-ovh.mjs, SERV route from arch-data §5.5); run not yet executed — data parity remains task 19; production Slack cutover is Sprint 25 AC8 |
| ~~🟡~~ **moved → Phase B sprint** (backlog §0 task 18) | Phase B: bootstrap builds/populates PGC_ in env1 | B2 | Bootstrap route documented for OVH (/api/v1/serv/bootstrap, idempotent); run pending env-1 VM — out of Sprint 25 scope; Sprint 25's production bootstrap does not satisfy this env1 AC |
| ~~⬜~~ **moved → Phase B sprint** (backlog §0 task 18) | Phase B: guest accounts on env-1 only, no PII leakage | B3 | Guest cannot reach javear schema (verified, not assumed) — out of Sprint 25 scope |
| ✅ (writing) | README.md accurate post-OVH refactor | B4 | Path A (OVH) install steps written; the cold-start verification half moves with Phase B (backlog §0 task 18) |
| 🟡 half met | Two OVH VMs provisioned via terraform in infra/ | A1/B1 | Dual-env module committed and **env-2 applied — VM + bucket live** (session log); the env-1 half moves to the Phase B sprint (backlog §0 task 18) |
| ~~⬜~~ **standing discipline** | AWS parity maintained on aws branch | all | Not a sprint AC — a standing rule. Flagged at close: the remote mirror branch is named `aws-baseline`, not `aws` as this doc and MISTRAL.md say; docs left unchanged pending Javear's call on which name is correct |

## Out of scope
All LLM routing changes (Perplexity → Mistral per §8.2), Qwen self-hosted
inference (Phase L2), multi-tenant work, device bridge.

## Session log — OVH foundation landed (2026-12-19 → 12-22)
- CI deploy pipeline fixed end to end: preflight fail-fast (`-input=false`),
  `TF_VAR_ovh_*` secrets wiring, ovh provider **v2** schema (`ovh_cloud_instance`
  with `flavor_id`/`image_id`/`ssh_key_name`, `ovh_cloud_storage_object_bucket`),
  public IP read from `current_state.networks[].addresses[]`.
- API token must have GET/POST/PUT/DELETE on `/cloud/*` **and** `/publicCloud/*`
  (v2 instance creation); newest Consumer Key each save.
- SSH key is terraform-managed (`ovh_cloud_ssh_key` from `SSH_PUBLIC_KEY` secret) —
  console/v1-registered keys are invisible to the v2 compute API.
- env-2 (prod) VM **live**: d2-8, UK1, Ubuntu 26.04 UEFI (`image_id` via GitHub
  variable `IMAGE_ID`; `REGION`, `FLAVOR_NAME`, `DB_SCHEMA` also variables now).
  Bucket `evomind-env-2-site` (UK) live. `deploy-stack` syncs compose to
  `/opt/evomind/infra/compose` and runs `docker compose up -d` (ubuntu user added
  to `docker` group by CI).
- `CREATE_INSTANCE=false` / `CREATE_BUCKET=false` let terraform adopt existing
  infra; `VM_HOST` secret is all deploy-stack needs (no instance ID).
- Docs: README Path A rewritten; `docs/ovh-postman-utils.md` added (Postman signing).
- Known gap: CI terraform state is ephemeral (no backend) — clean up OVH leftovers
  after failed applies; add an S3 backend next sprint.

## Sprint 25 prep (written 2026-12-22) — disposition updated after the Sprint 25 rescope
1. **Key rotation** per `docs/ops-key-rotation.md` → **deferred to later migration work** (backlog §0 task 19); Sprint 25 configures only the credentials required by its production OVH runtime.
2. **Data port AWS → OVH** (`port-data-to-ovh.mjs` + `verify-data-port.mjs`) → **excluded from Sprint 25 and deferred to later migration work** (backlog §0 task 19).
3. **Parity shakeout** (`smoke-ovh.mjs` + replay tooling) → **data parity remains later migration work** (backlog §0 task 19); Sprint 25 verifies the production Slack runtime and cutover, not data parity.
4. **MKS (Option B) is NOT set up** — we run Option A (single VM + compose); `ovh_cloud_project_kube` manifests/Helm don't exist yet if MKS is ever chosen. Standing note, not a work item.
5. **Persistent terraform state backend** → **deferred unless Sprint 25 specifically requires it** (backlog §0 task 20).
6. **Phase B** (env-1 test VM, env1 schema, guest accounts) → **out of Sprint 25 scope**; backlog §0 task 18.

## Outcome

**Phase A foundation met; its unfinished migration work was initially moved to Sprint 25, then reassigned as Sprint 25's scope evolved.** The CI AC is met: unit tests gate every PR and push, and `deploy.yml` provisions and deploys env-2 on merge behind the GitHub Environment approval. The dual-environment terraform module is committed and **env-2 is live** — d2-8 VM in UK1, bucket `evomind-env-2-site`, compose stack (Postgres+pgvector, RabbitMQ, Keycloak, traefik) synced and started by CI, `evo_admin` superuser with schema-scoped `evo_app`. README Path A rewritten; `docs/ovh-postman-utils.md` added. The data-port, verify and parity-smoke scripts are committed but **never ran**. On 2026-12-23 Javear approved Sprint 25 as the permanent production-Slack implementation with OVH scheduling and no data migration; AWS data port, data parity, full key rotation, and webapp migration remain in backlog task 19. All Phase B ACs (env-1 VM, bootstrap, guest accounts, README cold-start) remain in backlog task 18; the persistent state backend is task 20 unless explicitly added to Sprint 25. 2460 unit tests.

## Retro

**What worked**
- **Adoption flags over recreation** — `CREATE_INSTANCE=false` / `CREATE_BUCKET=false` and the `VM_HOST` secret let CI iterate on the deploy pipeline against the existing VM instead of recreating it every run.
- **Fail-fast preflight** (`-input=false`) turned hanging terraform runs into immediate, readable failures.
- **Evidence tooling committed before the window** — port, verify and smoke scripts existed before the OVH account could run them, so the deferred data-port/parity work can start with execution, not authoring.
- **Secrets/variables split** — credentials as secrets, non-sensitive values (`IMAGE_ID`, `REGION`, `FLAVOR_NAME`, `DB_SCHEMA`) as repo/Environment variables; per-env values stayed out of code.

**What didn't**
- **Ephemeral terraform state in CI** — no backend, so failed applies left OVH leftovers to clean up by hand. Known and named in the session log, but deferred instead of fixed when the first failed apply proved the cost. Now tracked as backlog task 20 unless Sprint 25 explicitly needs it.
- **The AC table went stale while work landed** — statuses sat at 🟡/⬜ through 2026-12-19 → 12-22 while the env-2 VM went live; this close-out had to reconstruct final status from the session log. The table discipline (update in the same turn the state changes) was not held.
- **Doc/remote branch-name drift** — this doc and MISTRAL.md say the AWS mirror branch is `aws`; the remote has `aws-baseline`. Found at close by listing remote branches. Left unchanged pending Javear's call on the correct name.

**Retro lessons to apply (sprint-25)**
- **State backend before the next apply, not after the next failure.**
- **Update the AC table in the same turn a criterion's state changes** — the status board is read at a glance, not reconstructed at close.
- **Verify remote branch names (`git ls-remote`) before writing them into docs.**
