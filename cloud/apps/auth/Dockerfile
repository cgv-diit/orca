FROM node:24-alpine AS build

WORKDIR /app
RUN corepack enable

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY apps/auth/package.json apps/auth/package.json
RUN pnpm install --frozen-lockfile

COPY apps/auth apps/auth
RUN pnpm --filter @orca-cloud/auth build

FROM node:24-alpine AS runtime

ENV NODE_ENV=production
ENV PORT=8080
# SQLite state (users/orgs/tokens). Ephemeral unless a volume is mounted; on
# Cloud Run this is acceptable pre-Postgres (identity re-derives at login).
ENV ORCA_CLOUD_DATA_DIR=/app/.local/auth

WORKDIR /app
RUN corepack enable

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/auth/package.json apps/auth/package.json
COPY --from=build /app/apps/auth/dist apps/auth/dist
RUN pnpm install --prod --frozen-lockfile --filter @orca-cloud/auth \
  && mkdir -p /app/.local/auth && chown -R node:node /app/.local

USER node
EXPOSE 8080
CMD ["node", "apps/auth/dist/index.js"]
