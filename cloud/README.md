# Orca Cloud

Backend and infrastructure for Orca cloud-hosted features. This directory is an
independent pnpm workspace inside the Orca monorepo; run its commands from
`cloud/`, not the repository root.

The source is covered by the repository's root [MIT license](../LICENSE).

The first slice is infrastructure for shareable HTML and Markdown artifact links. The goal is also to create the baseline for future Orca hosted features: deployable services, repeatable infrastructure, staging/production environments, and local development that works across parallel worktrees.

## Current Scope

- Fastify API with `/health` and the first artifact share/update/delete flow.
- GCS artifact storage in staging/production and filesystem artifact storage locally.
- Auth plane (`apps/auth`): first-party desktop account API (OAuth/OIDC PKCE bridge, org + teammate management) in front of a replaceable identity provider — see [docs/auth-plane.md](./docs/auth-plane.md).
- Docker images for Cloud Run.
- Terraform/OpenTofu-compatible GCP infrastructure skeleton.
- GitHub Actions deploy templates for staging and production.
- Local DevX scripts that generate per-worktree ports and state paths.

Billing and durable relational data are intentionally deferred (auth state is on-instance SQLite until the Postgres port).

## Local Development

```sh
cd cloud
pnpm install
pnpm dev:init
pnpm dev
```

`pnpm dev:init` writes `.env.local.generated` with a stable per-worktree port, local storage path, and Docker Compose project name. The script probes for an open port near the worktree's preferred port so parallel local worktrees do not fight over the same listener.

Local development can run in either mode:

- `pnpm dev` runs the API directly on the host with TypeScript watch mode.
- `pnpm dev:stack` runs the API in Docker Compose.

Isolation comes from the generated `.env.local.generated` file. Each worktree gets its own derived ID, port, storage directory, and Docker Compose project name:

```text
PORT=47001
ORCA_ARTIFACT_STORAGE_DIR=.local/storage/<worktree-id>
COMPOSE_PROJECT_NAME=orca_cloud_<worktree-id>
```

That means multiple worktrees can run at the same time without sharing ports, local artifact files, Docker containers, Docker networks, or Docker volumes.

To run the API in Docker:

```sh
pnpm dev:init
pnpm dev:stack
```

`pnpm dev:stack` runs both the API and the **auth plane** (`apps/auth`, on
`:8787`). For the auth service on its own use `pnpm dev:auth` (host, hot
reload). Secrets like `PROPELAUTH_*` go in `.env` (gitignored, survives
`dev:init`); the generated file holds only ports/paths. See
[docs/auth-plane.md](./docs/auth-plane.md#local-development) for modes, the
dev identity provider, and the PropelAuth redirect-URI requirement.

## Infrastructure

Terraform is the default IaC tool for now, with the configuration kept compatible with OpenTofu where practical.

```sh
cd cloud
pnpm infra:init --env staging
pnpm infra:plan --env staging
```

Cloud workflows live in the repository-level `.github/workflows/` directory
with a `cloud-` filename prefix. See
[GitHub Actions configuration](./docs/github-workflows.md) before running one.

Do not run `apply` until GCP billing is linked and the remote state bucket exists for the target environment.

Staging is deployed at:

```text
https://cloud-api-staging.onorca.dev
https://share-staging.onorca.dev
```

Uploaded artifact HTML loads from `orcausercontent.dev`, a separate registrable domain reserved for untrusted user-generated content. Staging uses `https://content-staging.orcausercontent.dev`; production uses `https://content.orcausercontent.dev`.

The artifact deploy workflows publish an immutable `apps/api` image, atomically stamp the full Terraform-owned runtime environment on a no-traffic Cloud Run candidate, and smoke-test that revision before promotion. After promotion they verify the API, share, and isolated user-content domains; a failure restores and re-smokes the previous revision. Auth releases remain owned by the dedicated auth workflows.

## Artifact Sharing API

The first implementation supports server-side uploads. The CLI/app can switch to direct signed uploads later without changing the user-facing share/update/delete model.

The share-domain root serves a browser uploader for one HTML or Markdown file. Artifact viewer URLs stay under `/a/:slug`.

Artifacts expire from the API after 30 days. GCS also has a 30-day lifecycle rule as a backstop for stored objects.

Creating, updating, and deleting artifacts requires an Orca account access token. The share page uses the same PKCE authorization-code flow as the desktop app through the `orca-share` public client; its tokens live only in tab-scoped `sessionStorage`. Public share viewing remains open.

Clients may send an `Idempotency-Key` header with `POST /v1/artifacts`. Keys are scoped to the signed-in owner; an exact retry returns the original artifact, while reuse with another request body returns `409`. `GET /v1/artifacts` returns about 50 newest artifacts and may include `nextCursor`; pass that opaque value back as the `cursor` query parameter for the next page.

Writes keep an in-memory per-IP burst limit and also enforce a distributed per-account limit: create is 10/hour and update/delete are 30/hour. Public reports are limited to 10/hour per IP, and global traffic is limited to 300/minute. Deployed environments fail closed if the distributed limit store is unavailable.

Accepted upload inputs are intentionally narrow for V1: `.html`, `.htm`, `.md`, or `.markdown`, with matching HTML/Markdown MIME types. Plain `.txt`, folders, and external asset bundles are rejected for now.

The basic abuse flow is deliberately no-database until auth/admin tooling lands. Viewers can report an artifact with `POST /v1/artifacts/:slug/report`; reports are written to structured server logs. Updates require both the owning account and edit token, while owners can delete from their account without the token. Only legacy records with no owner metadata retain edit-token-only update and delete access.

The Orca CLI integration uses the signed-in desktop app's Orca access token. Set `ORCA_ARTIFACTS_API_URL` or pass `--api-url` when targeting a local API; do not copy access tokens into shell commands or static environment files.

```sh
ORCA_ARTIFACTS_API_URL=http://127.0.0.1:47001 orca artifacts share ./mock.html
ORCA_ARTIFACTS_API_URL=http://127.0.0.1:47001 orca artifacts update ./mock.html
ORCA_ARTIFACTS_API_URL=http://127.0.0.1:47001 orca artifacts unshare ./mock.html
```

`share` stores the edit token in Orca's local app data, not in the public URL or project files. `update` and `unshare` reuse that local record so agents can keep the same URL without leaking the edit token.

V1 uploads one HTML or Markdown file only. Relative local assets such as images, videos, stylesheets, scripts, and fonts are not uploaded yet. The CLI warns when it detects these references, but shared HTML should be self-contained.

## Billing

Both GCP projects are linked to the shared USD billing account `01538F-9FAE32-F3FC4B`:

```text
onorca-cloud
onorca-cloud-staging
```
