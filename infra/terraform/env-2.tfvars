# env-2 — PROD (branch: main). Migrated first (Phase A).
# Schema javear carries the ported PGD_*/PGC_* data from AWS.
# Secrets (ovh_* keys) come from GitHub Actions secrets; never commit them.
# region / flavor_name / image_id / db_schema are NOT set here — they come from
# GitHub variables (REGION, FLAVOR_NAME, IMAGE_ID, DB_SCHEMA) passed as TF_VAR_*.
env = "2"
