output "instance_ip" {
  description = "Public IPv4 of the app VM — the DNS A record target"
  value = var.create_instance ? try(one(flatten([
    for n in ovh_cloud_instance.app[0].current_state.networks : [
      for a in n.addresses : a.ip if n.id == null && a.version == 4
    ]
  ])), "") : var.vm_host
}

output "site_bucket" {
  value = try(ovh_cloud_storage_object_bucket.site[0].name, "")
}

output "s3_access_key" {
  value     = try(ovh_cloud_project_user_s3_credential.s3[0].access_key_id, "")
  sensitive = true
}

output "s3_secret_key" {
  value     = try(ovh_cloud_project_user_s3_credential.s3[0].secret_access_key, "")
  sensitive = true
}
