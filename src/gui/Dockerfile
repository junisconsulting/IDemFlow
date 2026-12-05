# syntax=docker/dockerfile:1

# Build from the REPOSITORY ROOT: docker build -f src/gui/Dockerfile .
# The root is the context only so the image can carry LICENSE (AGPL § 4: a
# published image conveys the program). The root .dockerignore admits nothing
# but LICENSE and src/gui, so the gitignored folders at the repository root
# (local working material) never enter the context; inside src/gui it keeps
# out only what it lists.

# ── Build stage: compile the React SPA into dist/ ────────────────────
FROM node:22-alpine AS build
WORKDIR /app

# The Entra App-Registration Client/Tenant IDs are PUBLIC identifiers and
# are baked into the SPA bundle at build time as a fallback: the frontend
# reads them from GET /api/auth-config (the backend's ENTRA_* env) and uses
# these VITE_ vars only when the backend has none (src/config/runtimeConfig.ts).
ARG VITE_ENTRA_CLIENT_ID
ARG VITE_ENTRA_TENANT_ID
ENV VITE_ENTRA_CLIENT_ID=$VITE_ENTRA_CLIENT_ID
ENV VITE_ENTRA_TENANT_ID=$VITE_ENTRA_TENANT_ID

COPY src/gui/package*.json ./
RUN npm ci
COPY src/gui/ .
RUN npm run build         # tsc -b && vite build  ->  dist/  +  build-server.mjs  ->  dist-server/

# ── Runtime stage: Express serves the API + the built SPA ────────────
FROM node:22-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production
ENV PORT=3030
# Admin-mutable state is written here; mount a volume at this path to
# persist it across container recreation (see docker-compose.yml).
ENV DATA_DIR=/app/data

# Tenant Documentation publishes its pages with the git CLI (git >= 2.32 for
# GIT_CONFIG_GLOBAL, which shuts out the user's config; GIT_CONFIG_COUNT carries
# the Azure DevOps token outside the command line).
RUN apk add --no-cache git

# The backend (server.cjs + helpers) requires `express` and `jose`
# (ID-token validation for the IDemFlow-Admin gate) at runtime.
COPY src/gui/package*.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY LICENSE ./
# The bundles quote Microsoft's role and permission descriptions (MIT / CC BY 4.0): their notice travels with the image.
COPY src/gui/src/data/tiering/NOTICE.md ./NOTICE-tier-data.md

# Backend source + the built frontend. Globbed, not listed: a hand-kept
# list silently drops any module added later, and that only surfaces as
# MODULE_NOT_FOUND at container start (it bit automation-schedule.cjs and
# naming-config.cjs). Every backend module lives flat in src/gui; the root
# .dockerignore keeps tests and runtime state out of the build context.
COPY src/gui/*.cjs ./
# Roboto (OFL 1.1, its OFL.txt travels along) for the tenant documentation's pictures and PDF.
COPY src/gui/fonts ./fonts
COPY --from=build /app/dist ./dist
# The baselines engine bundled for the backend (scheduled drift report).
# Built in the build stage because esbuild is a devDependency; kept out of
# dist/ because express.static serves that directory publicly.
COPY --from=build /app/dist-server ./dist-server

RUN mkdir -p /app/data

EXPOSE 3030
CMD ["node", "server.cjs"]
