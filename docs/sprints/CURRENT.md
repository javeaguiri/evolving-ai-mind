# Sprint 24: OVH migration — dual-schema, dual-VM, CI

**Branch:** `sprint/24-ovh-migration` · **Base:** main @ 05dc985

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

## Acceptance criteria
| Status | Criterion | Scope | Threshold |
|--------|-----------|-------|-----------|
| 🟡 | Unit tests wired into GitHub Actions, blocking all deploys | CI | Failing test = no deploy step runs — ci.yml added, live when the branch merges |
| 🟡 | Phase A: prod VM + javear data port verified | A2 | Port+verify scripts committed (dev_scripts/port-data-to-ovh.mjs, verify-data-port.mjs); run blocked on OVH account |
| 🟡 | Phase A: parity with AWS confirmed | A3 | Parity smoke suite committed (dev_scripts/smoke-ovh.mjs, SERV route from arch-data §5.5); run blocked on OVH account |
| 🟡 | Phase B: bootstrap builds/populates PGC_ in env1 | B2 | Bootstrap route documented for OVH (/api/v1/serv/bootstrap, idempotent); run pending env-1 VM |
| ⬜ | Phase B: guest accounts on env-1 only, no PII leakage | B3 | Guest cannot reach javear schema (verified, not assumed) |
| 🟡 | README.md accurate post-OVH refactor | B4 | Path A (OVH) install steps written; cold-start verification pending Phase B |
| 🟡 | Two OVH VMs provisioned via terraform in infra/ | A1/B1 | Dual-env module (env-1/env-2 tfvars, workspaces) committed; apply pending secrets |
| ⬜ | AWS parity maintained on aws branch | all | aws branch deployable by user after each change |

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

## Sprint 25 prep (next session)
1. **Key rotation** per `docs/ops-key-rotation.md`: rotate `internal-api-key`,
   DB passwords, Slack/LLM keys (they lived on AWS infra) — update GitHub
   secrets on env-2 before/while cutting over.
2. **Data port AWS → OVH**: run `dev_scripts/port-data-to-ovh.mjs` +
   `verify-data-port.mjs`; verify row counts/checksums across the 30 tables,
   landing in the `javear` schema on the OVH VM.
3. **Parity shakeout**: `dev_scripts/smoke-ovh.mjs` + replay tooling until OVH
   behaviour matches AWS.
4. **MKS (Option B) is NOT set up** — we run Option A (single VM + compose);
   `ovh_cloud_project_kube` manifests/Helm don't exist yet if MKS is ever chosen.
5. Add a persistent terraform state backend (the S3 bucket) so CI runs don't
   recreate resources.
6. Phase B (env-1 test VM, env1 schema, guest accounts) remains pending.
