FROM node:22-bookworm-slim

RUN apt-get update && apt-get install -y \
  ca-certificates \
  ffmpeg \
  openssl \
  && rm -rf /var/lib/apt/lists/*

# The app runs as the image's unprivileged `node` user (security review
# 2026-12-14), not root. Everything it writes at run time (the .next-prod
# cache, the Prisma client the worker regenerates, the PDF browser) is owned
# by that user; temporary files go to the system temp folder.
ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright
WORKDIR /app
RUN mkdir -p /ms-playwright && chown node:node /app /ms-playwright
USER node

COPY --chown=node:node package*.json ./
# Retry npm ci: esbuild's post-install can hit a transient ETXTBSY ("text file
# busy") in Docker when it execs its just-written binary under load. Each npm ci
# reinstalls node_modules from scratch, so retrying is safe and idempotent.
RUN npm ci --no-audit --no-fund \
  || (echo "npm ci failed, retrying (1/2)..." && sleep 3 && npm ci --no-audit --no-fund) \
  || (echo "npm ci failed, retrying (2/2)..." && sleep 5 && npm ci --no-audit --no-fund)

# Chromium for server-side PDF rendering (lib/reports/pdf.ts uses Playwright).
# Done BEFORE copying source so this slow step (browser download + ~80 apt deps)
# is cached and only re-runs when dependencies change — not on every code edit.
# The system libraries need root; the browser is downloaded by the app user.
USER root
RUN npx playwright install-deps chromium && rm -rf /var/lib/apt/lists/*
USER node
RUN npx playwright install chromium

COPY --chown=node:node . .

ENV NODE_ENV=production
ENV NEXT_DIST_DIR=.next-prod
# Skip the type check and lint inside the image build (see next.config.mjs):
# they need more memory than a small VPS has and are run before every merge.
ENV SNEEK_SKIP_BUILD_CHECKS=true

RUN npx prisma generate
RUN node ./scripts/run-next.cjs build

EXPOSE 3000

# NOTE: Migrations are NO LONGER part of the container startup.
# Running `prisma migrate deploy` here meant every preview/replica/restart
# fought for the same DB lock — sustained CPU thrash on shared-vCPU VPS hosts.
#
# Run migrations manually as a one-shot before deploying:
#   docker run --rm --env-file=.env <this-image> npx prisma migrate deploy
# Or via package.json:
#   npm run db:deploy
# See docs/ops/vps-triage.md §14.
# `npm run start` also supervises the automation worker (iCal sync, reminders,
# notification dispatch). Set SNEEK_WORKERS_DISABLED=true to run web only.
CMD ["npm", "run", "start"]
