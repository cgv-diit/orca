# Orca Cloud Runbook

## Before First Deploy

1. Link billing to `onorca-cloud` and `onorca-cloud-staging`.
2. Create Terraform state buckets.
3. Configure GitHub Actions Workload Identity Federation.
4. Set GitHub repository variables listed in [`docs/github-workflows.md`](./github-workflows.md).
5. Deploy staging first.

## DNS

Do not change existing `onorca.dev`, `www.onorca.dev`, `pets.onorca.dev`, `_vercel.onorca.dev`, or `api.onorca.dev` records.

Before Cloud Run custom domain mappings can be created, Google must verify ownership of `onorca.dev` for the active GCP account. Keep this Cloudflare DNS record in place:

```text
Type: TXT
Name: @
Content: google-site-verification=GQDZYVe2hgDmjo_QnjznRb2rOelpFSFmonehaj9U80o
TTL: Auto
Proxy status: DNS only
```

Current status: `onorca.dev` and `orcausercontent.dev` are verified for `jinwoo@stably.ai`.

`orcausercontent.dev` is the dedicated domain for untrusted uploaded artifact content. Keep viewer/share UI on an Orca-owned product domain, and load raw artifact HTML from this separate registrable domain to reduce security and reputation blast radius.

Current authoritative nameservers:

```text
jay.ns.cloudflare.com
michelle.ns.cloudflare.com
```

User-content hostnames:

```text
content-staging.orcausercontent.dev
content.orcausercontent.dev
```

Before creating new Cloud Run mappings for `orcausercontent.dev`, verify the domain for the active GCP account:

```sh
gcloud domains verify orcausercontent.dev
gcloud domains list-user-verified | grep orcausercontent.dev
```

The staging Cloud Run domain mapping has been created:

```sh
gcloud beta run domain-mappings create \
  --project=onorca-cloud-staging \
  --platform=managed \
  --region=us-central1 \
  --service=orca-cloud-api-staging \
  --domain=content-staging.orcausercontent.dev
```

This Cloudflare DNS record is configured for `orcausercontent.dev`:

```text
Type: CNAME
Name: content-staging
Target: ghs.googlehosted.com
TTL: Auto
Proxy status: DNS only
```

Current status: DNS and the Google-managed certificate are ready. Staging uses:

```text
ORCA_USERCONTENT_BASE_URL=https://content-staging.orcausercontent.dev
```

Do not switch `ORCA_USERCONTENT_BASE_URL` before the certificate is ready, because artifact viewers will iframe that origin.

Staging Cloud Run domain mappings have been created. These Cloudflare DNS records are configured:

```text
Type: CNAME
Name: cloud-api-staging
Target: ghs.googlehosted.com
TTL: Auto
Proxy status: DNS only

Type: CNAME
Name: share-staging
Target: ghs.googlehosted.com
TTL: Auto
Proxy status: DNS only

Type: CNAME
Name: content-staging
Target: ghs.googlehosted.com
TTL: Auto
Proxy status: DNS only
```

Production mappings and DNS are ready for `share.onorca.dev` and `content.orcausercontent.dev`.

## Staging

Current Cloud Run URL:

```text
https://orca-cloud-api-staging-gjzz5mc7ka-uc.a.run.app
```

Current staging custom domains:

```text
https://cloud-api-staging.onorca.dev
https://share-staging.onorca.dev
https://content-staging.orcausercontent.dev
```

Raw uploaded content must load only from `https://content-staging.orcausercontent.dev`; the share origin must return 404 for `/usercontent/*`.

`https://share-staging.onorca.dev/` serves the browser uploader. `https://share-staging.onorca.dev/a/:slug` serves the artifact viewer.

The friendlier staging alias `staging.share.onorca.dev` has a Cloud Run domain mapping, but needs this Cloudflare DNS record before Google can finish certificate provisioning:

```text
Type: CNAME
Name: staging.share
Target: ghs.googlehosted.com
TTL: Auto
Proxy status: DNS only
```

`ORCA_SHARE_HOST_ALIASES=staging.share.onorca.dev` is deployed so the uploader/viewer can serve that hostname once DNS is ready. Keep `ORCA_SHARE_BASE_URL=https://share-staging.onorca.dev` until the alias certificate is ready; then switch it so new share URLs use `staging.share.onorca.dev`.

Smoke test:

```sh
ORCA_EXPECTED_AUTH_BASE_URL=https://auth-staging.onorca.dev \
ORCA_EXPECTED_SHARE_CLIENT_ID=orca-share \
ORCA_USERCONTENT_BASE_URL=https://content-staging.orcausercontent.dev \
  node dev/scripts/smoke-artifact-api.mjs https://share-staging.onorca.dev
```

This verifies the public/auth boundary without credentials. For an authenticated lifecycle smoke, set a short-lived access token obtained through the real Orca account flow:

```sh
ORCA_CLOUD_AUTH_TOKEN="$SHORT_LIVED_ACCESS_TOKEN" \
ORCA_USERCONTENT_BASE_URL=https://content-staging.orcausercontent.dev \
  node dev/scripts/smoke-artifact-api.mjs https://share-staging.onorca.dev
```

Never persist access tokens in repository files or long-lived environment configuration. Artifact listing and mutations require an Orca account access token; public viewer routes remain anonymous.

Custom-domain certificates are ready. If a future domain mapping is added, Cloud Run needs to provision Google-managed certificates for the new custom domain. This usually takes minutes, but can take longer. While certs are pending, `gcloud beta run domain-mappings list` shows `CertificatePending` and HTTPS requests to the custom domain can fail.

Check custom domain readiness:

```sh
gcloud beta run domain-mappings list \
  --project=onorca-cloud-staging \
  --platform=managed \
  --region=us-central1
```

Delete marks the artifact as deleted immediately. Stored GCS objects remain until the 30-day bucket lifecycle removes them.

Artifact limits and abuse controls:

```text
Maximum artifact input/rendered size: 10 MiB
Accepted files: .html, .htm, .md, .markdown
API artifact expiry: 30 days
GCS lifecycle deletion: 30 days
Create burst limit: 10/hour/process
Update/delete burst limit: 30/hour/process
Report burst limit: 10/hour/process
Global burst limit: 300/minute/process
```

Reports are logged by the API for now:

```sh
curl --fail --show-error --silent -X POST "$ORCA_CLOUD_API/v1/artifacts/$SLUG/report" \
  -H 'content-type: application/json' \
  --data '{"reason":"viewer_report","details":"short note"}'
```

Stably's GCP organization blocks `allUsers` IAM bindings through domain-restricted sharing. Public Cloud Run services should use `invoker_iam_disabled = true` instead of a `roles/run.invoker` binding for `allUsers`.
