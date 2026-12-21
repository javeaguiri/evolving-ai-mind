variable "ovh_service_name" {
  description = "OVH Public Cloud project ID (from the OVH console)"
  type        = string
}

variable "ovh_application_key" {
  description = "OVH API application key"
  type        = string
  sensitive   = true
}

variable "ovh_application_secret" {
  description = "OVH API application secret"
  type        = string
  sensitive   = true
}

variable "ovh_consumer_key" {
  description = "OVH API consumer key (scoped to this project)"
  type        = string
  sensitive   = true
}

variable "region" {
  description = "OVH region"
  type        = string
  default     = "EU-WEST-PAR"
}

variable "flavor_name" {
  description = "Instance flavor. s1-8 = 2 vCPU / 8 GB (recommended, see plan §8.2)"
  type        = string
  default     = "s1-8"
}

variable "image_id" {
  description = "Image ID for Ubuntu 24.04 in the target region (resolve once, see README)"
  type        = string
  validation {
    condition     = length(var.image_id) > 0
    error_message = "image_id must be set (resolve the Ubuntu 24.04 image UUID for the region; see infra/README.md)."
  }
}

variable "storage_region" {
  description = "Object-storage region name for ovh_cloud_project_storage (e.g. GRA for EU-WEST-PAR)"
  type        = string
  default     = "GRA"
}

variable "ssh_key_name" {
  description = "Name of the SSH key registered on the OVH project"
  type        = string
}

variable "ssh_public_key" {
  description = "Public key material for the deploy SSH key (managed as ovh_cloud_ssh_key so the v2 compute API can see it)"
  type        = string
  sensitive   = true
}

variable "domain" {
  description = "Domain serving the web app, e.g. evomind.example.com"
  type        = string
}

variable "app_env" {
  description = "Environment variables for the compose stack (secrets supplied via CI, never committed)"
  type        = map(string)
  default     = {}
  sensitive   = true
}

# --- Sprint 24: dual-environment support (docs/sprints/CURRENT.md) ---
# env-2 = prod = javear schema = existing data (migrated first, Phase A)
# env-1 = test = env1 schema = fresh bootstrap for guest accounts (Phase B)
variable "env" {
  description = "Environment number: 1 (test) or 2 (prod). Resource names and CI targets derive from this."
  type        = string
  validation {
    condition     = contains(["1", "2"], var.env)
    error_message = "env must be \"1\" or \"2\"."
  }
}

variable "db_schema" {
  description = "PostgreSQL schema this environment's tables live in: javear (env-2, ported data) or env1 (env-1, fresh bootstrap). Passed to compose as DB_SCHEMA; cross-schema access is blocked by the per-env application role."
  type        = string
  validation {
    condition     = contains(["javear", "env1"], var.db_schema)
    error_message = "db_schema must be \"javear\" (env-2) or \"env1\" (env-1)."
  }
}

variable "create_instance" {
  description = "Set to false to reuse an existing VM (see vm_host) instead of creating one"
  type        = bool
  default     = true
}

variable "create_bucket" {
  description = "Set to false to reuse an existing S3 bucket instead of creating one"
  type        = bool
  default     = true
}

variable "vm_host" {
  description = "Public IP of an existing VM; used for the instance_ip output when create_instance = false"
  type        = string
  default     = ""
}
