# env-2 — PROD (branch: main). Migrated first (Phase A).
# Schema javear carries the ported PGD_*/PGC_* data from AWS.
# Secrets (ovh_* keys) come from GitHub Actions secrets; never commit them.
env            = "2"
db_schema      = "javear"
region         = "UK1"
flavor_name    = "d2-8"
image_id       = "c0933836-ae6c-432f-aa78-1f22adf339f1" # Ubuntu 26.04 - UEFI, UK1
storage_region = "UK"
