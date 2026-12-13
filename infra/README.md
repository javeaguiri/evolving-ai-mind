# infra — OVHcloud foundation (Phase 1)

Companion to `docs/ovh-migration-plan.md`. This directory stands up the Option A VM in
`EU-WEST-PAR` with the compose stack (Postgres 16 TLS-forced, RabbitMQ, Keycloak, traefik
issuing Let's Encrypt certificates for the app domain).

## One-time setup (yours)

1. OVH console: create the Public Cloud project; register your SSH public key; note the
   project ID (`OVH_PROJECT_ID`).
2. Create OVH API credentials (application key/secret + consumer key scoped to the project)
   at https://www.ovh.com/auth/api/createToken with GET/POST/PUT/DELETE on `/cloud/project/*`.
3. GitHub repo settings → Secrets and variables → Actions, add:
   `OVH_APPLICATION_KEY`, `OVH_APPLICATION_SECRET`, `OVH_CONSUMER_KEY`, `OVH_PROJECT_ID`,
   `OVH_SSH_KEY_NAME`, `APP_DOMAIN`, `VM_HOST`, `VM_SSH_KEY` (populated after the first
   apply from the `instance_ip` output), plus the app secrets from
   `docs/ops-key-rotation.md` (DB password, internal API key, Slack token/secret, LLM keys).
4. Resolve the Ubuntu 24.04 image ID for `EU-WEST-PAR` or pass it as a Terraform variable.

## Workflow

- `push` to `main` touching `infra/**` runs **terraform plan only** — the plan output is
  the review gate, matching the repo's review-before-change discipline.
- `workflow_dispatch` runs plan + apply + compose sync. The cutover (Phase 4) stays manual.

## Costs (plan §7)

VM s1-8 ~€15/mo, IPv4 ~€2.33/mo, object storage ~€0.05–0.10/mo, egress free.
Domain: .com $9.99 first year / $16.49 renewal at OVH. TLS: Let's Encrypt, free, auto-renewed
by traefik.
