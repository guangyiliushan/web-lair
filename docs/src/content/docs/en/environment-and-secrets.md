---
id: environment-and-secrets
title: Environment variables and secrets
description: Configure production variables and protect secrets.
type: how-to
audience:
  - operator
status: published
priority: P0
owner: web-lair
productVersions:
  - current
reviewedAt: 2026-12-04
reviewTriggers:
  - configuration
  - auth
  - security
translation:
  zh-CN: approved
  en: approved
related:
  - production-deployment
  - backup-restore
  - troubleshooting
verification:
  contracts:
    - configuration
    - deployment
---

Configure production values and keep real secrets out of version control.

## Prerequisites

- `.env` copied from `.env.example`.
- A secret management process.
- A safe way to sync configuration to the host.
- Variables reserved for database, domain, backup, and background jobs.

## Required categories

### Site and database

- `DATABASE_URL`
- `ORIGIN`
- `POSTGRES_USER`
- `POSTGRES_PASSWORD`
- `POSTGRES_DB`

The production database password must be URL-safe and must match the backup configuration.

### Authentication and admin

- `BETTER_AUTH_SECRET`
- `ADMIN_SETUP_TOKEN` or its file-based equivalent

`ADMIN_LOGIN_SLUG` is optional (it has a default). Remove the one-time setup token source after initialization succeeds.

### Security and runtime

The following are enforced, not only documented:

- `SUPPRESSION_HMAC_KEY` — suppression-list hashes; production boot refuses without it.
- `SUBSCRIBE_TOKEN_SECRET` — derives the mailed confirmation token; production boot refuses without it.
- `SECRETS_KEYS` with `SECRETS_KEY_ACTIVE` — once an encrypted secret exists, the first read or write fails closed without them.
- `READY_TOKEN` — without it the readiness route answers 404 to everyone in production.
- `SENTINEL_TOKEN` — a whole-stack `up` refuses without it.

The full key list with its comments ships in `.env.example`; backup credentials live in `deploy/backup.env`, never in `.env`.

## Steps

1. Copy the template.
2. Fill every production value; do not reuse development defaults.
3. Generate independent high-entropy values for each secret.
4. Keep the backup database password identical to the main configuration.
5. Restrict sensitive file permissions to operations accounts.
6. Validate configuration through the production Compose entry point.
7. Restart or recreate affected services.

## Verification

- Boot logs show no missing-secret alerts.
- The public site works.
- Login and logout work.
- Background jobs run.
- Readiness behaves as configured.
- Backup configuration passes the production check.
- No real secret appears in version control.

## Common problems

- Missing variables must fail closed rather than serve insecurely.
- Quoted or whitespace-padded values can parse differently; check the config rules.
- Database passwords must be identical in the main and backup configurations.

## Rollback or recovery

- Keep the previous working configuration.
- Restore it and restart affected services.
- Rotating auth secrets invalidates sessions; use a maintenance window.
- Before restoring encrypted data, confirm the key versions still exist.
- If recovery is unsafe, stop the app and restore the last backup.

## Next

- [Production deployment](./production-deployment.md)
- [Backup and restore](./backup-restore.md)
- [Troubleshooting](./troubleshooting.md)