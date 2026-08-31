# Auth Plane: Staging Deployment Checklist

Ordered, end-to-end. Staging first; production repeats the same steps with the
production PropelAuth environment, project, and tfvars.

## 0. Prerequisites (already true if the api service is deployed)

- GCS state bucket exists (`onorca-cloud-staging-terraform-state`).
- GitHub environment `staging` has `STAGING_GCP_WORKLOAD_IDENTITY_PROVIDER`,
  `STAGING_GCP_DEPLOY_SERVICE_ACCOUNT`, `STAGING_GCP_REGION` configured.

## 1. PropelAuth (staging environment of the Orca project)

In the PropelAuth dashboard, switch the Orca project to its **staging**
environment (test/staging/prod have separate Auth URLs, keys, and clients —
do not reuse the test-env values):

1. Note the staging **Auth URL** (Frontend Integration page).
2. Frontend Integration → Advanced Settings → **Edit OAuth Config**: create
   the client; set redirect URI to exactly
   `https://auth-staging.onorca.dev/v1/desktop/auth/callback`.
   Copy the client id + client secret.
3. Backend Integration → create an **API key** (needed for teammate
   management).

## 2. Fill tfvars

Replace the `REPLACE` placeholders in
`infra/terraform/environments/staging.tfvars`:

```hcl
propelauth_auth_url  = "https://<staging-tenant>.propelauth.com"
propelauth_client_id = "<oauth-client-id>"
```

## 3. Terraform secret-container bootstrap

```sh
pnpm infra:init --env staging
terraform -chdir=infra/terraform plan -input=false \
  -var-file=environments/staging.tfvars \
  -target=google_secret_manager_secret.auth \
  -out=/tmp/orca-auth-secret-containers.tfplan
terraform -chdir=infra/terraform show /tmp/orca-auth-secret-containers.tfplan
terraform -chdir=infra/terraform apply /tmp/orca-auth-secret-containers.tfplan
unlink /tmp/orca-auth-secret-containers.tfplan
```

Accept only the three out-of-band auth secret containers and any genuinely
missing Secret Manager API prerequisite. Do not target the auth Cloud Run
service: it references `latest`, so creating it before every secret has a
version is an invalid partial bootstrap.

## 4. Secret versions (values never live in Terraform)

```sh
P=onorca-cloud-staging
printf '%s' '<propelauth-api-key>'       | gcloud secrets versions add propelauth-api-key       --project $P --data-file=-
printf '%s' '<propelauth-client-secret>' | gcloud secrets versions add propelauth-client-secret --project $P --data-file=-
openssl ecparam -genkey -name prime256v1 | openssl pkcs8 -topk8 -nocrypt \
  | gcloud secrets versions add orca-cloud-auth-signing-key --project $P --data-file=-
```

The signing key is the JWT identity of the environment — losing/rotating it
invalidates all outstanding access tokens (refresh flow recovers clients).

Verify every out-of-band secret now has an enabled version before continuing:

```sh
for secret in propelauth-api-key propelauth-client-secret orca-cloud-auth-signing-key; do
  gcloud secrets versions list "$secret" --project "$P" --filter='state=ENABLED' --limit=1
done
```

## 5. Full Terraform apply

```sh
pnpm infra:plan --env staging
pnpm infra:apply --env staging
```

The full apply creates the Terraform-owned database secret version before the
auth service. The service starts on the placeholder hello image; that's
expected until step 7. Production follows the same two phases and also
requires the dedicated production skill notification channel described in
`infra/terraform/README.md` before its full plan can pass.

## 6. DNS

Map `auth-staging.onorca.dev` the same way `share-staging.onorca.dev` is
mapped today. If that was a Cloud Run domain mapping:

```sh
gcloud beta run domain-mappings create \
  --service orca-cloud-auth-staging \
  --domain auth-staging.onorca.dev \
  --region <region> --project onorca-cloud-staging
```

then add the CNAME/A records it prints to the `onorca.dev` zone and wait for
the managed cert. If share uses a proxy/LB instead, replicate that. Interim
option: after step 7, set `auth_base_url` in tfvars to the service's
`*.run.app` URL (Terraform output `auth_cloud_run_service_uri`), re-apply, and
update the PropelAuth redirect URI to match — the two must always agree.

## 7. First real deploy

Run the **Deploy Auth Staging** workflow (Actions → workflow_dispatch). It
builds `apps/auth`, pushes an immutable digest to Artifact Registry, and first
smoke-tests the currently serving canonical revision. It then creates a
no-traffic candidate revision, verifies both serving and candidate revisions
against the environment's exact Terraform-owned shape and secret references,
smoke-tests health/JWKS plus a valid `orca-share` redirect to
PropelAuth, and only then promotes it. The same smoke runs through the canonical
domain after promotion; failure restores and verifies the exact previous
revision automatically.

## 8. Verify end-to-end

```sh
ORCA_EXPECTED_AUTH_PUBLIC_URL=https://auth-staging.onorca.dev \
ORCA_EXPECTED_SHARE_CLIENT_ID=orca-share \
ORCA_EXPECTED_SHARE_REDIRECT_URI=https://share-staging.onorca.dev/ \
ORCA_EXPECTED_PROPELAUTH_AUTH_URL=https://327993609.propelauthtest.com \
ORCA_EXPECTED_PROPELAUTH_CLIENT_ID=95eacdd000a859afe01ba29b7fc12102 \
  node dev/scripts/smoke-auth-api.mjs https://auth-staging.onorca.dev
```

Then a real login from a desktop dev build:

```sh
ORCA_CLOUD_API_URL=https://auth-staging.onorca.dev ORCA_CLOUD_CLIENT_ID=orca-desktop <run orca>
```

Account menu → Connect profile → browser sign-in through PropelAuth staging →
back in Orca: connected, org list populated, sign-out keeps local state.

## Gotchas

- `ORCA_CLOUD_PUBLIC_URL` (Terraform `auth_base_url`), the PropelAuth redirect
  URI, and the URL desktops use must all be the same origin.
- The dev identity provider cannot start in this deployment (non-loopback
  public URL fails closed) — if the service crash-loops with a dev-IdP error,
  the PropelAuth env vars/secrets are missing.
- Storage: `terraform apply` provisions Cloud SQL Postgres and wires
  `DATABASE_URL` automatically (no manual secret for the DB — the generated
  password lives in Terraform state, which is private + versioned). Sessions
  survive deploys; `auth_max_instances` may exceed 1. Without `DATABASE_URL`
  the service falls back to on-instance SQLite (local/self-host mode).
