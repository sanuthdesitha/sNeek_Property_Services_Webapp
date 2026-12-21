# Beta site

A second deployment of the same image where the owner and staff can try a
change on a recent copy of real data before it reaches the live site. Built
2026-12-20 (build brief feature 2). **Not set up on any server yet**: the host
and address are still to be decided by the owner.

## What makes a deployment the beta site

One setting on the beta container: `SNEEK_SITE_MODE=beta`. It is an
environment setting, not a switch in Settings, because the beta database is a
copy of production: a switch stored there would arrive copied from the live
site.

On a beta site:

- every page shows a yellow "Beta" strip and the browser tab starts with "Beta ·";
- search engines are told to stay out (`/robots.txt` disallows everything);
- **nothing leaves the system**, enforced in code whatever the copied settings
  and credentials say (`lib/site/beta.ts`):
  - email: not sent, reported as not sent (`lib/notifications/email.ts`);
  - SMS: not sent, status `disabled` (`lib/notifications/sms.ts`);
  - web push and mobile push: not sent (`web-push.ts`, `mobile-push.ts`);
  - the automation worker does not run: no iCal sync, reminders or scheduled
    sends (`workers/boss.ts`, `scripts/embedded-worker.cjs`);
  - Xero: no call at all, including token refresh, connect and disconnect.
    A refresh from beta would rotate the live site's Xero sign-in and a
    disconnect would revoke it (`lib/xero/client.ts`, `token-service.ts`);
  - payments: no Stripe, Square or PayPal call; payment links answer 503
    `BETA_SITE` (`lib/payments/service.ts`, the two payment-link routes).
  The notification inbox inside the app still works, because it never leaves
  the system.

## The start-up guard

`npm run start` (the Docker `CMD`) runs `scripts/beta/beta-site.cjs` first.
On a site that is not beta it does nothing. On a beta site it refuses to start
unless both hold:

1. `SNEEK_PRODUCTION_DATABASE_ID` is set to production's `host:port/database`
   and `DATABASE_URL` is a different database; and
2. the database carries the beta mark (`AppSetting` key `siteEnvironment`,
   `{"mode":"beta", ...}`), which only the refresh writes. Production never has
   it, so a beta site pointed at production stops even if (1) was set wrongly.

Check by hand: `npm run beta:check` (with the beta environment).

## Beta container settings

| Setting | Value |
|---|---|
| `SNEEK_SITE_MODE` | `beta` |
| `DATABASE_URL` / `DIRECT_URL` | the beta database (never production's) |
| `SNEEK_PRODUCTION_DATABASE_ID` | production's `host:port/database` |
| `NEXTAUTH_URL`, `NEXT_PUBLIC_SITE_URL` | the beta address |
| `NEXTAUTH_SECRET` | its own value, not production's |
| `S3_BUCKET_NAME` etc. | a separate beta bucket (see Uploads) |
| `RESEND_API_KEY`, Twilio, VAPID, Stripe keys | leave unset; they are refused anyway |

Do not create Dokploy preview deployments that use production's environment
(see `vps-triage.md`, the May 2026 incident).

## Refreshing the data

```bash
BETA_DATABASE_URL=postgresql://…/sneek_beta \
SNEEK_PRODUCTION_DATABASE_ID=prod-host:5432/sneek \
npm run beta:refresh -- --confirm
```

- It restores `database.dump` from the newest folder under `backups/`
  (`npm run backup:create` on production makes one) or `--backup-dir=…`.
- It only ever writes `BETA_DATABASE_URL`, never `DATABASE_URL`, and refuses
  production's identity.
- It refuses a target that already holds data but is not marked as a beta
  copy; `--first-time` allows that once, for the very first refresh.
- After restoring it writes the beta mark (with the backup name and time).
- Stop the beta site while refreshing; start it again afterwards.

### Uploads

Photos and files are not copied. Point the beta site at its own bucket so a
test upload never lands in the live bucket. Old photos then show as missing on
beta unless the owner decides to copy the bucket too (not built).

## Migrations: by hand, beta first

`scripts/migrate-once.sh` never runs at start-up.

1. On beta: `SNEEK_SITE_MODE=beta DATABASE_URL=<beta> sh scripts/migrate-once.sh`.
   It first confirms the database is a beta copy.
2. Check the beta site.
3. On production: `SNEEK_BETA_MIGRATED=yes sh scripts/migrate-once.sh`.
   Without `SNEEK_BETA_MIGRATED=yes` it refuses, as a reminder to do beta
   first.

## Verified locally (2026-12-20)

On a disposable local PostgreSQL, with one local database standing in for
production: the refresh refused the "production" database and an unmarked
database with data, restored into an empty database and marked it, and ran
again on the marked copy; the start guard refused an empty database,
"production", and an unmarked database with a wrong production identity, and
accepted the marked copy; migrate-once ran on beta and refused elsewhere
without the confirmation. Not tried on a server.
