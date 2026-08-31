terraform {
  required_version = ">= 1.5.0"

  required_providers {
    google = {
      source  = "hashicorp/google"
      version = "~> 6.0"
    }

    random = {
      source  = "hashicorp/random"
      version = "~> 3.6"
    }

    time = {
      source  = "hashicorp/time"
      version = "~> 0.13"
    }

    external = {
      source  = "hashicorp/external"
      version = "~> 2.3"
    }

    cloudflare = {
      source  = "cloudflare/cloudflare"
      version = "~> 4.0"
    }

    onepassword = {
      source  = "1Password/onepassword"
      version = "~> 2.0"
    }
  }

  backend "gcs" {}
}

provider "google" {
  project = var.project_id
  region  = var.region
}

# Cloudflare token is read from 1Password at apply time (see dns.tf), matching
# the noqa pattern — never committed or stored in Terraform state.
provider "onepassword" {
  account = var.onepassword_account
}

provider "cloudflare" {
  # Why: the provider rejects null during initialization even when every DNS
  # resource has count=0; this value is never used unless DNS is enabled.
  api_token = var.manage_auth_dns || var.manage_artifact_dns || var.manage_relay_dns ? local.cloudflare_api_token : "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
}
