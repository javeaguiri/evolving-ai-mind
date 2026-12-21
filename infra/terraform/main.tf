# OVHcloud foundation — evolving-ai-mind migration (Phase 1)
# Providers: OVH (project, instance, storage). PostgreSQL, RabbitMQ and Keycloak run as
# containers on the instance (see infra/compose), not as managed services — see
# docs/ovh-migration-plan.md §7 for the pricing decision.
#
# Sprint 24: one apply per environment (var.env + var.db_schema via env-1.tfvars /
# env-2.tfvars). env-2 (prod, javear schema) is migrated first; env-1 (test, env1
# schema) is stood up in Phase B. Separate VM, separate data volume, separate state.

terraform {
  required_version = ">= 1.7"
  required_providers {
    ovh = {
      source  = "ovh/ovh"
      version = "~> 2.0"
    }
  }
}

provider "ovh" {
  endpoint           = "ovh-eu"
  application_key    = var.ovh_application_key
  application_secret = var.ovh_application_secret
  consumer_key       = var.ovh_consumer_key
}

locals {
  service_name = var.ovh_service_name
  name         = "evomind-env-${var.env}"
}

# --- Public Cloud instance (Option A): runs compose with Postgres, RabbitMQ, Keycloak
# and the app containers. Flavor/region/image come from env-N.tfvars (env-2: d2-8, UK1).
data "ovh_cloud_project_flavors" "app" {
  service_name = local.service_name
  region       = var.region
  name_filter  = var.flavor_name
}

locals {
  flavor_id = one([for f in data.ovh_cloud_project_flavors.app.flavors : f.id if f.name == var.flavor_name])
}

# The v2 compute API only sees keys created through the v2 SSH-key API, so the
# deploy key is managed here (not via the console) and referenced by name.
resource "ovh_cloud_ssh_key" "deploy" {
  count        = var.create_instance ? 1 : 0
  service_name = local.service_name
  name         = var.ssh_key_name
  public_key   = var.ssh_public_key
}

resource "ovh_cloud_instance" "app" {
  count        = var.create_instance ? 1 : 0
  service_name = local.service_name
  region       = var.region # from tfvars, e.g. UK1
  name         = "${local.name}-app"

  flavor_id    = local.flavor_id
  image_id     = var.image_id # Ubuntu image UUID for the region, from tfvars
  ssh_key_name = ovh_cloud_ssh_key.deploy[0].name

  networks = [{ auto_assign_public_ip = true }]

  user_data = base64encode(templatefile("${path.module}/cloud-init.yaml.tftpl", {
    domain = var.domain
  }))
}

# --- Object storage for the built SPA and DB backups (S3-compatible, egress free)
# Backups of the env-2 (javear) data go to this bucket; env-1 never writes here.
resource "ovh_cloud_storage_object_bucket" "site" {
  count        = var.create_bucket ? 1 : 0
  service_name = local.service_name
  region       = var.storage_region # upper-case storage region, e.g. UK
  name         = "${local.name}-site"
  versioning = {
    status = "ENABLED"
  }
}

resource "ovh_cloud_project_user" "s3" {
  count        = var.create_bucket ? 1 : 0
  service_name = local.service_name
  description  = "S3-compatible credentials for the env-${var.env} site bucket and backups"
  role_name    = "objectstore_operator"
}

# S3 credentials are exposed as outputs once; rotate via the OVH console if lost
resource "ovh_cloud_project_user_s3_credential" "s3" {
  count        = var.create_bucket ? 1 : 0
  service_name = local.service_name
  user_id      = ovh_cloud_project_user.s3[0].id
}
