---
id: troubleshooting
title: Troubleshooting
description: Diagnose startup, database, jobs, login, and media symptoms.
type: troubleshooting
audience:
  - operator
status: published
priority: P0
owner: platform-team
productVersions:
  - current
reviewedAt: 2026-11-29
reviewTriggers:
  - incidents
  - configuration
  - database
  - background-jobs
translation:
  zh-CN: approved
  en: approved
related:
  - local-quickstart
  - environment-and-secrets
  - backup-restore
verification:
  tests:
    - runtime-versions
  contracts:
    - runtime
  reviewedBy: platform-team
---

Diagnose by symptom. Check recent changes first, then database, environment, and background jobs.

## The site does not start

### Check first

- Node and pnpm versions.
- Whether `.env` exists.
- Whether the database runs.
- The most recent configuration change.
- The first error in boot logs.

### Diagnosis

```bash
node --version
pnpm --version
pnpm db:start
```

Restart the app and read the boot logs.

### Fix

- Upgrade the runtime if the version is wrong.
- Correct database configuration and start PostgreSQL.
- Complete missing required variables.
- Finish admin initialization before using the admin area.

## Database connection fails

### Check first

- `DATABASE_URL`.
- PostgreSQL container state.
- User, password, host, port, and database name.
- Whether the production password is URL-safe.

### Fix

- Correct database address and credentials.
- Start PostgreSQL.
- Replace special-character production passwords with URL-safe values.
- Keep main and backup database passwords identical.

## Background jobs do not run

### Check first

- A separate worker is running.
- The database is writable.
- Failed jobs are visible.
- Job environment variables are configured.

### Fix

- Run the development worker in a separate terminal.
- Confirm the production schedule and worker both run.
- Read failed-job logs, fix the cause, then retry.

## Login or admin is broken

### Check first

- Authentication secret.
- Admin entry path configuration.
- Whether initialization completed.
- Session cookies and public origin.
- Whether the auth secret was rotated.

### Fix

- Correct `ORIGIN`.
- Restore or correctly rotate the auth secret.
- Check the one-time setup token if initialization failed.
- Ask users to sign in again after rotation.

## Media or storage fails

### Check first

- Storage configuration.
- Data directory permissions.
- Object storage credentials.
- Disk space.
- File references.

### Fix

- Correct storage configuration.
- Restore permissions.
- Check references before cleanup.
- Restore damaged media from a verified backup.

## The site breaks after upgrade

### Check first

- Migration state.
- Image versions.
- Configuration contract changes.
- Latest backup availability.

### Fix

- Stop writes if migrations are incomplete.
- Complete missing configuration and restart.
- Follow the upgrade page rollback path if the issue cannot be fixed quickly.

## Next

- [Local Quickstart](./local-quickstart.md)
- [Environment variables and secrets](./environment-and-secrets.md)
- [Backup and restore](./backup-restore.md)
- [Upgrade](./upgrade.md)