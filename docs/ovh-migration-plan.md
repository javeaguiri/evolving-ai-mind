# OVHcloud Migration Plan — AWS to OVHcloud with Terraform

**Status: PROPOSED — not started.** Written 2026-12-13, grounded in `template.yaml` v3.2,
`docs/architecture.md` v5.0, `docs/arch-data.md`, `docs/arch-web-app.md`,
`docs/arch-security.md`, `docs/arch-replay.md` and the `docs/ops-*` runbooks as of `main`.

**Target:** replace the SAM/CloudFormation stack (5 Lambda functions, RDS PostgreSQL, SQS,
API Gateway, CloudFront/S3, Cognito, EventBridge Scheduler) with Terraform-managed resources
on OVHcloud: containers on a VM (Option A) or Managed Kubernetes (Option B, priced out below),
managed or self-hosted PostgreSQL, RabbitMQ for the queues, Keycloak or Cognito for identity.

---

## 1. What the current stack does (inventory)

| SAM resource | Role | Key detail that must survive |
|---|---|---|
| `SlackbotFunction` | HTTP: Slack events/commands | signing-secret verification; 29 s timeout |
| `ProcFunction` | HTTP + SQS `WorkflowQueue`; workflow engine, LLM routing | 240 s / 1024 MB, `RecursiveLoop: Allow` (intentional SQS step-chaining), API-key auth |
| `ServFunction` | HTTP: DB CRUD/DDL over JSON | 512 MB; two Postgres DBs (PGC/PGD URLs from SSM) |
| `SlackCallbackListenerFunction` | SQS `SlackResultsQueue` → threaded Slack replies | batch 1, per-item failure reporting |
| `WebApiFunction` | HTTP behind Cognito authorizer | verifies access tokens, calls PROC as the token's sub |
| `WorkflowQueue`/`SlackResultsQueue` + DLQs | async workflow execution, Slack replies | visibility 60 s, redrive maxReceiveCount 3, 14-day DLQ retention |
| `EvoMindDB` (RDS PostgreSQL 16) | the only durable store, `evo_mind`, ~101 MB, 30 tables | TLS forced, connection logging, encrypted at rest, 7-day backups, deletion protection |
| API Gateway + ApiKey/UsagePlan | single entrypoint | internal key protects `/proc/*` and `/serv/*` |
| S3 + CloudFront (+ SPA rewrite, security headers) | SPA + reverse-proxy to `/api/v1/ui/web/*` | CSP pinned to the IdP domain; no API caching |
| Cognito UserPool (+ domain, client, branding) | web sign-in, TOTP MFA, admin-only users, refresh rotation | browser CSP and callback URLs bind to it |
| EventBridge Scheduler group | Novia's `schedule_workflow`/`cancel_schedule`/`list_schedules`; enqueues to `WorkflowQueue` | per-instance group; IAM pass-role isolation |
| Bastion EC2 + SSM | deploy identity, break-glass shell, psql access | deployer's IAM role is load-bearing in stack ordering |
| SSM parameters | 6 secrets (see `ops-key-rotation.md` inventory) | |

---

## 2. OVHcloud target architecture

OVH has no like-for-like Lambda, so "five functions" becomes **containers** — either on one
Public Cloud VM under Docker Compose (Option A) or on OVHcloud Managed Kubernetes (MKS,
Option B). Terraform end to end; the OVH provider covers project/instance/storage/database,
with Kubernetes manifests / Helm for in-cluster workloads.

### 2.1 Mapping table

| AWS today | OVHcloud target | Terraform |
|---|---|---|
| Lambda ×5 (Node 22, arm64) | Container images; one Deployment/compose service per layer | `ovh_cloud_project_instance` + compose, or `ovh_cloud_project_kube` + `kubernetes_*`/Helm |
| API Gateway REST | nginx Ingress (MKS) or the VM's nginx; TLS via cert-manager/Let's Encrypt | `kubernetes_ingress_v1` / nginx config |
| SQS + DLQs + SQS-triggered Lambdas | **RabbitMQ** (closest to SQS: dead-letter exchanges = DLQ, requeue = visibility) consumed by containers | Helm chart |
| EventBridge Scheduler | **In-Postgres scheduler inside proc** (table + timer loop enqueueing workflow messages). Schedules are user-created at runtime, so CronJobs cannot do it; removes the IAM pass-role pattern entirely | code change, spec before code (AC6) |
| Cognito | **Keycloak** self-hosted (TOTP MFA, admin-only users, refresh rotation), or keep Cognito in phase 1 | Helm |
| RDS PostgreSQL 16 | **Option A/B-cheap: self-hosted Postgres on the VM/in-cluster. Managed: OVH Public Cloud Databases** (TLS-only) — see §7, managed is the cost trap at this scale | `ovh_cloud_project_database` or compose service |
| S3 website bucket | **OVH Object Storage (S3-compatible)**, private; served by nginx | `ovh_cloud_project_storage` |
| CloudFront | OVH CDN / plain nginx + LB caching; SPA rewrite + security headers become nginx config (update CSP host to the new IdP) | ingress annotations |
| SSM Parameter Store | Kubernetes Secrets + SOPS, or OVH Secret Manager | external-secrets |
| IAM roles | per-pod service accounts / OVH IAM policies | `ovh_iam_*` |
| Bastion EC2 | **Drops entirely**: SSH directly into the app VM (key-only, per `ops-key-rotation.md` discipline). No second always-on host to switch off | — |
| CloudWatch Logs | Loki in-cluster or OVH Logs Data Platform — **with PII redaction before persistence, see §8** | Helm |
| SSM parameters | see above | — |

### 2.2 Compute shape decision

- **Option A — one VM (recommended):** the €5–15/month VM replaces the $15 RDS, the Lambda
  overhead and the queues; bastion role folded into the host. Flat billing, always on.
- **Option B — MKS:** control plane free, nodes from ~€15/month, LB ~€10. Self-hosted Postgres
  in-cluster keeps it ~€27–65/month; OVH *managed* PostgreSQL (Discovery DB1-4) is +$63/month,
  Essential ~€143/month — priced out.
- Today's bill is ~$22/month ($15 RDS) + $25 LLM. Option A infra lands ~€7–25/month; the LLM
  is the lever, see §8.

---

## 3. Repository restructure

```
infra/
  terraform/   # providers: ovh, kubernetes, helm; network, database, kube, storage, apps
  k8s/         # base + overlays (or compose files for Option A)
  docker/      # one container image pattern for all five handlers
```

Each `src/*/handler.mjs` gains a thin HTTP server; AWS SDK SQS client code and Lambda event
shapes become express/fastify routes and a queue consumer loop. The SAM esbuild metadata goes
away; `npm run build` produces images pushed to the OVH registry.

---

## 4. Phased plan

### Phase 0 — Decisions & prep (1 session)
- Choose Option A vs B, broker (RabbitMQ), IdP strategy, region (Paris vs us-east-2 today).
- `pg_dump` of `evo_mind`; export SSM parameter names; confirm `ops-release-readiness.md`
  passes on AWS before starting. Create OVH project, Terraform API credentials, registry.

### Phase 1 — Terraform foundation (1–2 sessions)
1. Managed or self-hosted PostgreSQL 16, TLS-only, `lambda_user`-equivalent user, forced SSL.
2. VM (or MKS + nodepool) on the private network; object storage bucket.
3. Secrets store with the six `/evolving-mind-ai/*` values — rotate `internal-api-key` and DB
   passwords as part of the move (they have lived on AWS infra).
4. Gate: `ping-db` green from the new environment; row counts match AWS across 30 tables.

### Phase 2 — Lift the compute (3–5 sessions; proc is the big one)
Repackage each Lambda as a container. Order: **serv → proc → slack-callback → slackbot → web-api**.
- serv first (no inbound deps); internal API key enforced at ingress/middleware.
- proc: point `SERV_API_URL` at new serv; port the SQS engine to RabbitMQ (redrive → DLX with
  maxReceiveCount 3; 60 s visibility → redelivery delay); **re-implement the scheduler in-Postgres
  as its own spec-before-code sprint**; keep the one-consumer-per-workflowRunId invariant.
- slack-callback: consumer + DLQ, per-message ack (replaces ReportBatchItemFailures).
- slackbot: HTTP service; update the Slack app Request URL; keep signing verification.
- web-api: JWKS-verification authorizer (IdP-swappable), still calling PROC as the token's sub.
- Gate after each layer: replay tests (`docs/arch-replay.md`) green against the new endpoints.

### Phase 3 — Web app & identity (2 sessions)
1. nginx serves the SPA from object storage (rewrite rule from `WebSpaRewrite`), security
   headers from `WebSecurityHeaders` (CSP host updated), HSTS, frame DENY, no API caching.
2. Keycloak realm mirroring `WebUserPoolClient`: TOTP MFA required, admin-only user creation,
   refresh rotation, 60 min access/id, 30-day refresh; re-enroll TOTP per user.
3. Callback/logout URLs updated; site re-synced; sign-in/MFA/refresh verified desktop + iPhone.

### Phase 4 — Cutover (single window ≤ 2 h)
1. Freeze writes on AWS (the `lambda_user` freeze from `ops-encryption-at-rest.md` §3.1);
   final `pg_dump`; restore diff.
2. Switch Slack URLs, DNS/CDN, web app endpoints. Run one `process_receipt` end to end on Slack
   and web; one scheduled workflow; verify gate drawing, grid scroll (sprint 23 items), Slack paging.
3. AWS stack paused and retained (RDS deletion protection + Retain) for a 1–2 week rollback window.

### Phase 5 — Decommission & cleanup (1 session)
- Delete Lambda/CloudFront/Cognito/API GW; keep the final RDS snapshot per retention policy.
- Re-rotate every secret that crossed environments (`ops-key-rotation.md` §5).
- Update `architecture.md`, `arch-web-app.md`, `arch-security.md`, `ops-*` runbooks, README
  costs; retire `template.yaml` (kept tagged in git history) and `samconfig.toml`.

---

## 5. Risks & watch-items

| Risk | Mitigation |
|---|---|
| Scheduler re-implementation changes `schedule_workflow` semantics (the SSM-scoped group was a security boundary) | Design doc + spec commit before code (AC6); schedule rows per-instance, deleted with the instance |
| RabbitMQ redrive ≠ SQS partial-batch semantics | Per-message ack/nack; tests against real `callback.mjs`/`interactive.mjs` captures, as today |
| Cognito features assumed by the web app (refresh rotation, token scopes) | Keycloak equivalents exist but are configured differently; keep web-api a pure JWKS verifier so the IdP stays swappable |
| OVH managed Postgres parameter surface smaller than RDS parameter groups | Verify `force_ssl`, connection logging, backup window before restore |
| OVH price drift (9–11% increases announced for 2026–2028; local storage and IPv4 billed separately on Gen 3) | Re-check the price list at Phase 0 |

---

## 6. Effort estimate

~9–12 working sessions total; the scheduler re-implementation is a dedicated sprint.

---

## 7. Estimated monthly cost (Dec 2026 list prices, ex-VAT)

LLM spend (Perplexity, $25/month today) is separate and addressed in §8.

**Option A — single VM:** VPS-1 2027 (2 vCPU/4 GB) €4.49–6.49, or a larger flex instance ~€15;
public IPv4 ~€2.33; object storage ~€0.05–0.10 (SPA + backups at €0.0071–0.0081/GiB); egress
free. Postgres/RabbitMQ/Keycloak self-hosted. **Infra total ~€7–25/month.**

**Option B — MKS:** control plane free (Standard SLA plan ~$0.099/h); 1–3 nodes (2 vCPU/4 GB)
€15–50; LB ~€10; IPv4 ~€2.33. **~€27–65/month** self-hosting Postgres; **managed PostgreSQL
pushes it to ~€90–125+/month and is priced out at this scale.**

---

## 8. LLM cost and PII strategy

Two goals: cut the $25/month Perplexity bill, and stop household PII leaking into third-party
LLM prompts and logs.

### 8.1 Prompt/log PII exposure today
Every LLM step (workflow reasoning, page edits, receipt classification) sends household data to
Perplexity; CloudWatch logs and API Gateway logs may echo prompt fragments. Mitigations at three
levels, cheapest first:

1. **Log redaction (small sprint, do regardless of LLM choice):** scrub PII from what reaches
   Loki/CloudWatch, per `arch-security.md` patterns. Logging is where leaks persist longest.
2. **Prompt minimisation:** per-step allowlists of fields that may enter a prompt, enforced in
   the LLM routing layer. A week of per-step logging (existing replay tooling) shows which steps
   actually need full data.
3. **Self-hosted inference for PII-heavy steps** (below).

### 8.2 Getting off Perplexity 100% (phased; decided 2026-12-13)

**Decision: Perplexity is fully retired by the end of this plan.** Three phases, each gated by
the same replay-test discipline as the migration phases:

**Phase L0 — during migration Phase 2 (compute lift):**
- `LLM_AGENT_URL` (`api.perplexity.ai/v1/agent`) → **Mistral API**: Mistral Small 4
  ($0.15/$0.60 per M tokens) as the default for classification, routing, entity extraction and
  short generation; Mistral Large 3 ($0.50/$1.50) where a step needs stronger reasoning.
- `EMBEDDING_API_URL` (`api.perplexity.ai/v1/embeddings`) → **mistral-embed** (same provider,
  one key for both — replaces `llm-api-key`'s dual use in SSM).
- Prompt minimisation (§8.1 item 2) lands here: per-step field allowlists before any step
  switches provider.

**Phase L1 — search-dependent steps (the Sonar replacement):**
- **Mistral's built-in `web_search` tool** (and `web_search_premium` where news verification
  matters) via the **Conversations API** — the model searches the web on demand and the
  response carries the search references, which Chat Completions does not support. This is the
  direct functional replacement for Sonar's search-augmented answers.
- Each search step is switched per-step after an output comparison on replayed runs
  (§8.3 quality evaluation); a step stays on the old path until its replay outputs match.
- **Gate: every step off Perplexity → cancel the Perplexity subscription.** The SSM
  `llm-api-key` rotation in `ops-key-rotation.md` §5 then covers a single provider.

**Phase L2 — self-hosted Qwen (later, optional, PII-first):**
- The CPU inference setups below move PII-bearing steps fully in-house. With Perplexity gone,
  the only remaining cloud LLM is Mistral; Qwen adoption is about PII (§8.1) and cost floor,
  not about escaping Perplexity.

**Expected result after L1:** no Perplexity at all; LLM spend $5–12/month on Mistral
(less after prompt minimisation and caching at ~10% of input price); the PII surface for cloud
prompts limited to minimised prompts at one provider until Phase L2.

| Setup (L2, for reference) | Cost | What it runs |
|---|---|---|
| Qwen3-4B (Q4_K_M, ~2.6 GB) on the Option A VM upgraded to 8 GB | +€5–10/month | classification, routing, entity extraction, short generation — most workflow steps |
| Qwen3-8B (Q4, ~5 GB) on a 16 GB VM | +€15–25/month | better long-context reasoning; still fine on CPU (seconds per step, not ms) |
| A small GPU instance **on demand** for bursts | ~$0.60–1.00/hour, stopped when idle | optional; only if CPU latency proves unacceptable |

### 8.3 Additional work items this adds

| Item | Sprint-sized? | Notes |
|---|---|---|
| Log PII redaction | Yes, do first | `arch-security.md` follow-up; applies on AWS too, not just post-migration |
| Prompt field allowlists per step | Yes | LLM routing layer change; needs the per-step logging week first |
| Qwen CPU inference service + routing split | Yes (its own sprint, spec before code) | New `llm-local` service in the Docker/manifest set; proc's routing picks per-step; replay tests must pass with the local model for PII steps |
| Model quality evaluation | Fold into the above | Compare local vs Perplexity outputs per step type on replayed runs before switching each step |

---

## 9. Decisions needed before Phase 1

1. Option A (VM) vs B (MKS) — B is priced out unless the household values the HA posture.
2. Identity: Keycloak now vs Cognito during Phase 1–2.
3. Region: Paris (latency, data residency) vs keeping US-east.
4. LLM split: adopt §8.2 fully, partially, or cloud-only with redaction (§8.1 items 1–2) only.
