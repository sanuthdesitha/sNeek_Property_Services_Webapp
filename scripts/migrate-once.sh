#!/usr/bin/env sh
# One-shot Prisma migration runner.
#
# Run this BEFORE deploying a new version of the app that includes new
# Prisma migrations. Do NOT add this to container startup — see Dockerfile
# comment and docs/ops/vps-triage.md §14.
#
# Beta first: on the beta site (SNEEK_SITE_MODE=beta) it runs straight away;
# elsewhere it needs SNEEK_BETA_MIGRATED=yes (see below).
#
# From the host (Dokploy / SSH):
#   docker run --rm --env-file=/path/to/.env \
#     <production-image> \
#     sh /app/scripts/migrate-once.sh
#
# Or interactively inside a running app container:
#   docker exec -it <web-container> sh /app/scripts/migrate-once.sh
#
# Exits 0 on success, non-zero on failure.

set -e

# Beta first (brief feature 2): migrations are run by hand, on the beta site
# before production.
#  - On a beta site (SNEEK_SITE_MODE=beta) the database must be confirmed as
#    a beta copy before anything is changed.
#  - Anywhere else, set SNEEK_BETA_MIGRATED=yes to confirm this release's
#    migrations already ran on the beta site and it was checked.
case "$(printf '%s' "${SNEEK_SITE_MODE:-}" | tr '[:upper:]' '[:lower:]')" in
  beta)
    node "$(dirname "$0")/beta/beta-site.cjs"
    ;;
  *)
    if [ "${SNEEK_BETA_MIGRATED:-}" != "yes" ]; then
      echo "[migrate-once] REFUSING: run this release's migrations on the beta site first."
      echo "[migrate-once] When beta is migrated and checked, run again with SNEEK_BETA_MIGRATED=yes."
      exit 1
    fi
    ;;
esac

echo "[migrate-once] Running prisma migrate deploy..."
npx prisma migrate deploy

echo "[migrate-once] Done. Schema is up to date."
