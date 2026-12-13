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
  default     = ""
}

variable "ssh_key_name" {
  description = "Name of the SSH key registered on the OVH project"
  type        = string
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
