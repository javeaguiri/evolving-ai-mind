# env-1 — TEST (branch: env-1). Stood up in Phase B, after env-2 is stable.
# Schema env1 starts empty; bootstrap builds PGC_* into it. Guests only.
# Secrets (ovh_* keys) come from GitHub Actions secrets; never commit them.
env       = "1"
db_schema = "env1"
# flavor_name = "s1-8"
# image_id    = "<resolve Ubuntu 24.04 image id for EU-WEST-PAR>"
# domain      = "test.evomind.example.com"
