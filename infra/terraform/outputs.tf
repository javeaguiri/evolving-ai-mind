output "instance_ip" {
  description = "Public IPv4 of the app VM — the DNS A record target"
  value = try(one(flatten([
    for n in ovh_cloud_instance.app.current_state.networks : [
      for a in n.addresses : a.ip if n.id == null && a.version == 4
    ]
  ])), "")
}

output "site_bucket" {
  value = ovh_cloud_storage_object_bucket.site.name
}

output "s3_access_key" {
  value     = ovh_cloud_project_user_s3_credential.s3.access_key_id
  sensitive = true
}

output "s3_secret_key" {
  value     = ovh_cloud_project_user_s3_credential.s3.secret_access_key
  sensitive = true
}
