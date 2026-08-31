# Custom domain for the auth service, managed end-to-end in Terraform:
#   - Cloud Run domain mapping (GCP side; Google issues + renews the TLS cert)
#   - Cloudflare CNAME -> ghs.googlehosted.com (DNS-only)
# Mirrors the DNS-in-Terraform pattern from the noqa project: the Cloudflare
# API token is fetched from 1Password at apply time, never committed or stored
# in state. Gated by var.manage_auth_dns so infra-only applies don't require
# 1Password/Cloudflare access (existing staging records must be imported once).

locals {
  # auth_base_url is e.g. https://login.onorca.dev
  auth_fqdn      = replace(replace(var.auth_base_url, "https://", ""), "http://", "")
  auth_subdomain = replace(local.auth_fqdn, ".${var.cloudflare_zone_name}", "")

  cloudflare_api_token = var.manage_auth_dns || var.manage_artifact_dns || var.manage_relay_dns ? data.onepassword_item.cloudflare[0].credential : null
}

data "onepassword_item" "cloudflare" {
  count = var.manage_auth_dns || var.manage_artifact_dns || var.manage_relay_dns ? 1 : 0
  vault = var.onepassword_vault
  title = var.cloudflare_onepassword_item
}

data "cloudflare_zone" "root" {
  count = var.manage_auth_dns || var.manage_artifact_dns || var.manage_relay_dns ? 1 : 0
  name  = var.cloudflare_zone_name
}

data "cloudflare_zone" "usercontent" {
  count = var.manage_artifact_dns ? 1 : 0
  name  = var.usercontent_zone_name
}

resource "google_cloud_run_domain_mapping" "auth" {
  count    = var.manage_auth_dns ? 1 : 0
  location = var.region
  name     = local.auth_fqdn

  metadata {
    namespace = var.project_id
  }

  spec {
    route_name = google_cloud_run_v2_service.auth.name
  }
}

resource "cloudflare_record" "auth" {
  count   = var.manage_auth_dns ? 1 : 0
  zone_id = data.cloudflare_zone.root[0].id
  name    = local.auth_subdomain
  type    = "CNAME"
  content = "ghs.googlehosted.com"
  # DNS-only: Google provisions and serves the managed cert directly. Proxying
  # (orange cloud) blocks cert issuance and breaks Cloud Run host routing.
  proxied = false
  ttl     = 1 # automatic; required when not proxied
  comment = "Managed by Terraform - Orca Cloud auth (${var.environment})"
}

locals {
  api_fqdn              = replace(replace(var.api_base_url, "https://", ""), "http://", "")
  api_subdomain         = replace(local.api_fqdn, ".${var.cloudflare_zone_name}", "")
  share_fqdn            = replace(replace(var.share_base_url, "https://", ""), "http://", "")
  share_subdomain       = replace(local.share_fqdn, ".${var.cloudflare_zone_name}", "")
  usercontent_fqdn      = replace(replace(var.usercontent_base_url, "https://", ""), "http://", "")
  usercontent_subdomain = replace(local.usercontent_fqdn, ".${var.usercontent_zone_name}", "")
  artifact_domain_names = toset([
    local.api_fqdn,
    local.share_fqdn,
    local.usercontent_fqdn
  ])
}

resource "google_cloud_run_domain_mapping" "artifacts" {
  for_each = var.manage_artifact_domain_mappings ? local.artifact_domain_names : toset([])

  location = var.region
  name     = each.value

  metadata {
    namespace = var.project_id
  }

  spec {
    route_name = google_cloud_run_v2_service.api.name
  }

  lifecycle {
    ignore_changes = [spec[0].certificate_mode]
  }
}

resource "cloudflare_record" "artifact_onorca" {
  for_each = var.manage_artifact_dns ? {
    api   = local.api_subdomain
    share = local.share_subdomain
  } : {}

  zone_id = data.cloudflare_zone.root[0].id
  name    = each.value
  type    = "CNAME"
  content = "ghs.googlehosted.com"
  proxied = false
  ttl     = 1
  comment = "Managed by Terraform - Orca Artifacts ${each.key} (${var.environment})"
}

resource "cloudflare_record" "artifact_usercontent" {
  count = var.manage_artifact_dns ? 1 : 0

  zone_id = data.cloudflare_zone.usercontent[0].id
  name    = local.usercontent_subdomain
  type    = "CNAME"
  content = "ghs.googlehosted.com"
  proxied = false
  ttl     = 1
  comment = "Managed by Terraform - Orca Artifacts user content (${var.environment})"
}

locals {
  relay_fqdn      = replace(replace(var.relay_base_url, "https://", ""), "http://", "")
  relay_subdomain = replace(local.relay_fqdn, ".${var.cloudflare_zone_name}", "")
  relay_cell_fqdns = {
    for cell_id, cell in var.relay_cells :
    cell_id => replace(replace(cell.url, "https://", ""), "http://", "")
  }
}

resource "google_cloud_run_domain_mapping" "relay" {
  count    = var.manage_relay_domain_mapping ? 1 : 0
  location = var.region
  name     = local.relay_fqdn

  metadata {
    namespace = var.project_id
  }

  spec {
    route_name = google_cloud_run_v2_service.relay.name
  }

  # gcloud-created mappings report an empty legacy certificate_mode even
  # though Google provisions the same automatic certificate; replacing it
  # would reset issuance for no behavioral change.
  lifecycle {
    ignore_changes = [spec[0].certificate_mode]
  }
}

resource "google_cloud_run_domain_mapping" "relay_cell" {
  for_each = var.manage_relay_domain_mapping ? var.relay_cells : {}

  location = var.region
  name     = local.relay_cell_fqdns[each.key]

  metadata {
    namespace = var.project_id
  }

  spec {
    route_name = google_cloud_run_v2_service.relay_cell[each.key].name
  }
}

resource "cloudflare_record" "relay" {
  count   = var.manage_relay_dns ? 1 : 0
  zone_id = data.cloudflare_zone.root[0].id
  name    = local.relay_subdomain
  type    = "CNAME"
  content = "ghs.googlehosted.com"
  # Cloud Run must terminate TLS directly; Cloudflare proxying blocks mapping.
  proxied = false
  ttl     = 1
  comment = "Managed by Terraform - Orca Relay (${var.environment})"
}

resource "cloudflare_record" "relay_cell" {
  for_each = var.manage_relay_dns ? var.relay_cells : {}

  zone_id = data.cloudflare_zone.root[0].id
  name = replace(
    local.relay_cell_fqdns[each.key],
    ".${var.cloudflare_zone_name}",
    ""
  )
  type    = "CNAME"
  content = "ghs.googlehosted.com"
  proxied = false
  ttl     = 1
  comment = "Managed by Terraform - Orca Relay ${each.key} (${var.environment})"
}
