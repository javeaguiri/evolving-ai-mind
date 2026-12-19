# infra — OVHcloud foundation (Phase 1)

Companion to `docs/ovh-migration-plan.md`. This directory stands up the Option A VM in
`EU-WEST-PAR` with the compose stack (Postgres 16 TLS-forced, RabbitMQ, Keycloak, traefik
issuing Let's Encrypt certificates for the app domain).

## Sprint 24: two environments, one module

One terraform module, applied once per environment via workspace + tfvars:

| Env   | Branch | tfvars           | Workspace | DB schema | Data                        |
|-------|--------|------------------|-----------|-----------|-----------------------------|
| env-2 | main   | env-2.tfvars     | env-2     | javear    | prod: ported from AWS first |
| env-1 | env-1  | env-1.tfvars     | env-1     | env1      | test: fresh bootstrap (Phase B, guests) |

Postgres gets the schema and a schema-scoped `evo_app` role from
`compose/init/01-schema.sh` on first boot; cross-schema access is blocked at the
database even though each env already has its own VM and data volume.

## Deployment policy

- PRs: `ci.yml` runs unit tests only — nothing deploys from a PR.
- Merging to `main` (env-2) runs unit tests → terraform apply → compose sync to
  the prod VM, automatically. The `env-2` GitHub Environment requires your
  approval before the terraform job proceeds.
- The `env-1` branch behaves identically for the test VM once it exists (Phase B).
- Until OVH secrets are configured, merges pass cleanly with a skip notice —
  the workflow deploys for real once the one-time setup below is done.

## One-time setup (yours, when the OVH account exists)

1. OVH console: create the Public Cloud project; register your SSH public key; note the
   project ID (`OVH_PROJECT_ID`).
2. Create OVH API credentials (application key/secret + consumer key scoped to the project)
   at https://www.ovh.com/auth/api/createToken with GET/POST/PUT/DELETE on `/cloud/project/*`.
3. GitHub repo settings → Secrets and variables → Actions, add:
   - **Secrets**: `OVH_APPLICATION_KEY`, `OVH_APPLICATION_SECRET`, `OVH_CONSUMER_KEY`,
     `VM_HOST`, `VM_SSH_KEY` (populated after the first apply from the `instance_ip`
     output), plus the app secrets from `docs/ops-key-rotation.md` (`DB_PASSWORD`,
     `APP_DB_PASSWORD`, internal API key, Slack token/secret, LLM keys — Perplexity
     during migration; the LLM swap is a later sprint).
   - **Variables** (non-sensitive): repo-level `OVH_PROJECT_ID`, `OVH_SSH_KEY_NAME`
     (shared across environments); per-environment `APP_DOMAIN`, `DB_SCHEMA`,
     `KC_HOSTNAME` on `env-2` / `env-1`; repo-level `ACME_EMAIL`.
4. Resolve the Ubuntu 24.04 image ID for `EU-WEST-PAR` or pass it as a Terraform variable.
5. GitHub Environments: create `env-2` (prod) with yourself as required reviewer;
   `env-1` (test) follows in Phase B.

## Costs (plan §7)

VM s1-8 ~€15/mo each (test + prod), IPv4 ~€2.33/mo each, object storage ~€0.05–0.10/mo,
egress free. Domain: .com $9.99 first year / $16.49 renewal at OVH. TLS: Let's Encrypt,
free, auto-renewed by traefik.
