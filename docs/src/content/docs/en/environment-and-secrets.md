---
id: environment-and-secrets
title: Environment variables and secrets
description: Configure production variables and protect secrets.
type: how-to
audience:
  - operator
status: published
priority: P0
owner: security-team
productVersions:
  - current
reviewedAt: 2026-11-29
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
  tests:
    - runtime-versions
  contracts:
    - configuration
    - deployment
  reviewedBy: security-team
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
- `ADMIN_LOGIN_SLUG`
- `ADMIN_SETUP_TOKEN` or its file-based equivalent

Remove the one-time setup token source after initialization succeeds.

### Security and runtime

- HMAC key for suppression hashes.
- `SECRETS_KEYS` and active key for encrypted secret storage.
- Background job heartbeat, backup health, and readiness variables.
- Site and monitoring domains must agree.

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