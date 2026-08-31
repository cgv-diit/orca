# Auth Plane (`apps/auth`)

First-party desktop account API: the Orca desktop app signs users in through
this service, never against PropelAuth directly. PropelAuth sits behind an
`IdentityProvider` boundary and is replaceable; the desktop only ever sees
stable Orca-owned IDs (`usr_/org_/prof_`) and first-party tokens.

## Endpoints

| Endpoint | Purpose |
| --- | --- |
| `GET /v1/desktop/auth/authorize` | Validates PKCE requests from the desktop loopback client or configured Share browser client, then redirects to the identity provider. |
| `GET /v1/desktop/auth/callback` | Completes the IdP leg, maps provider identity to Orca IDs, returns a one-time code to the desktop loopback. |
| `POST /v1/desktop/auth/session` | Exchanges code + PKCE verifier for an ES256 access JWT and rotating refresh token, plus cloud profile metadata. |
| `POST /v1/desktop/auth/refresh` | Rotates the refresh token; replay of a rotated token revokes the whole family. |
| `POST /v1/desktop/auth/capabilities` | Cloud metadata, org list, capability flags for the bearer. |
| `POST /v1/desktop/auth/profile` | Creates an org-scoped cloud profile with fresh session material. |
| `POST /v1/desktop/auth/org` | Selects the active org after membership revalidation. |
| `POST /v1/desktop/auth/logout` | Revokes the refresh-token family. |
| `GET /.well-known/jwks.json` | Public keys so other services (share, relay) can verify access tokens. |
| `POST /v1/internal/github-smoke-token` | Environment-specific exchange from the exact main-branch deploy workflow's GitHub OIDC identity to bounded smoke principals; absent unless configured. |
| `GET /v1/desktop/orgs/:orgId/members` (+ invite/revoke/role/remove POSTs) | Teammate management with `owner > admin > member` enforcement. |

Access tokens: ES256 JWTs, `iss` = `ORCA_CLOUD_PUBLIC_URL`, `aud` = `orca-cloud`,
`sub` = Orca user id, `prof`/`org` claims. Other services should verify via the
JWKS endpoint and then do their own resource authorization.

## Local development

```sh
pnpm dev:init          # writes .env.local.generated (per-worktree ports/paths)
pnpm dev:auth          # host, tsx watch — instant reload; auth on :8787
# or:
pnpm dev:stack         # Docker Compose (api + auth); auth pinned to :8787
```

Pick by what you're doing: `dev:auth` runs on the host with `tsx watch` and
hot-reloads on save — use it while changing code. `dev:stack` builds the same
**production** image that ships to Cloud Run (`node dist/index.js`, no source
mount), so there is **no hot reload** — re-run `pnpm dev:stack` (it passes
`--build`) after code changes. Use it to exercise the real artifact.

### Environment files

Two layered files, both gitignored, both read by Compose (later wins):

- `.env.local.generated` — written by `pnpm dev:init`; per-worktree `PORT`,
  storage dir, and Compose project name. **Regenerated from scratch on every
  `dev:init`**, so never hand-edit it.
- `.env` — your secrets/overrides (e.g. `PROPELAUTH_*`). Survives `dev:init`.
  Put durable values here.

`pnpm dev:auth` loads `.env.local.generated`, pins auth to `:8787`, and runs the
**dev IdP**. To run PropelAuth
mode on the host with a stable, registrable callback, pin the port and load
`.env` explicitly:

```sh
cd apps/auth
PORT=8787 ORCA_CLOUD_PUBLIC_URL=http://127.0.0.1:8787 \
  npx tsx watch --env-file=../../.env src/index.ts
```

Verify it came up: startup logs `idp=propelauth`; `curl -s localhost:8787/healthz`
returns `{"ok":true}`; and `GET /v1/desktop/auth/authorize?...` 302-redirects to
your PropelAuth tenant. (Completing the login also needs a browser and the
redirect URI below registered.)

### Identity provider

With no `PROPELAUTH_*` env, the service runs the **dev identity provider** — a
local login form at `/dev/idp/login` where any identity/orgs can be asserted,
and org invites auto-join on the invitee's next sign-in. It refuses to start
on a non-loopback `ORCA_CLOUD_PUBLIC_URL` unless `ORCA_CLOUD_ALLOW_DEV_IDP=1`,
so it fails closed if misdeployed.

With `PROPELAUTH_*` set it runs in **PropelAuth mode**. The Compose auth service
pins `ORCA_CLOUD_PUBLIC_URL=http://127.0.0.1:8787`, so the PropelAuth client
must have `http://127.0.0.1:8787/v1/desktop/auth/callback` registered as a
redirect URI or the callback leg 400s.

Point a dev desktop build at it:

```sh
ORCA_CLOUD_API_URL=http://127.0.0.1:8787 ORCA_CLOUD_CLIENT_ID=orca-desktop <run orca>
```

For a pure-UI check with no server at all, launch the desktop build with
`ORCA_CLOUD_DEV_AUTH=1` (in-app fake auth, connects instantly).

## PropelAuth per environment

Each environment (test/staging/prod) uses its own PropelAuth environment from
the dedicated **Orca** PropelAuth project (never the Stably product project):

1. Frontend Integration → Advanced Settings → **Edit OAuth Config**: create the
   client, set redirect URI to `<auth_base_url>/v1/desktop/auth/callback`.
2. Backend Integration → API key (needed for teammate management).
3. Put `PROPELAUTH_AUTH_URL` + `PROPELAUTH_CLIENT_ID` in the environment
   tfvars; put the API key, client secret, and a generated ES256 signing key
   into the Secret Manager secrets Terraform creates
   (`propelauth-api-key`, `propelauth-client-secret`,
   `orca-cloud-auth-signing-key`):

```sh
openssl ecparam -genkey -name prime256v1 | openssl pkcs8 -topk8 -nocrypt \
  | gcloud secrets versions add orca-cloud-auth-signing-key --project <project> --data-file=-
```

## Storage

Two backends behind one async `SqlClient` boundary (`src/db/database.ts`),
selected by `DATABASE_URL`:

- **Postgres** (staging/prod): Terraform provisions Cloud SQL and injects
  `DATABASE_URL` via Secret Manager; Cloud Run connects through the
  `/cloudsql` unix-socket connector. State survives deploys and the service
  can scale past one instance. Refresh rotation and auth-code consumption are
  single conditional `UPDATE ... RETURNING` statements, so concurrent
  replicas race safely.
- **SQLite** (`node:sqlite`, no native deps) when `DATABASE_URL` is unset:
  local dev, tests, and single-node self-host, with data under
  `ORCA_CLOUD_DATA_DIR`.

Queries are written once in portable `?`-placeholder SQL (the PG client
rewrites to `$n`); keep new queries inside the subset both engines support
(ON CONFLICT, RETURNING, BIGINT, TEXT).

## On-prem / self-host

The container is the portability unit: `apps/auth/Dockerfile` +
`dev/docker-compose.yml` run it anywhere Docker runs, with a volume on
`/app/.local` for durable SQLite. Enterprise "bring your own IdP" later means
implementing another `IdentityProvider` (generic OIDC), not forking the app.
