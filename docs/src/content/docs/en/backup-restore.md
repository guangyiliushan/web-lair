---
id: backup-restore
title: Backup and restore
description: Configure backups, take backups, and restore data.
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
  - database
  - storage
  - backup-format
  - restore-procedure
translation:
  zh-CN: approved
  en: approved
related:
  - production-deployment
  - environment-and-secrets
  - upgrade
verification:
  contracts:
    - deployment
---

Create verifiable backups and prove restoration works in a drill.

## Scope

- PostgreSQL logical backup.
- User uploads and runtime data.
- Object storage data.
- Site configuration.
- Backup configuration stored separately.

## Prerequisites

- Production backup configuration exists with mode `600`.
- Two independent repositories exist: data and configuration.
- The repositories use different passwords.
- Both repositories are reachable and have offsite copies.
- `DATA_DIR` and `BACKUP_DIR` are absolute paths.
- The database password matches the main and backup configurations.

## Steps

### Routine backup

1. Use the supplied Backrest schedule.
2. Confirm the daily job succeeds.
3. Confirm the latest snapshots in both repositories.
4. Confirm backup health checks receive success signals.

### Manual backup

The manual run is the fallback for a broken schedule. Backrest owns the schedule, so stop it first — two writers on one repository only fight over its lock — and load the backup credentials on the privileged side:

```bash
cd /srv/web-lair/app
deploy/compose-prod.sh stop backrest
sudo bash -c 'set -a; . /srv/web-lair/app/deploy/backup.env; set +a; exec ./deploy/backup/backup.sh'
deploy/compose-prod.sh start backrest
```

Adjust paths for your host. Do not copy a running PostgreSQL data directory instead of a logical dump.

### Restore drill

1. Use a clean environment.
2. Stop application writes.
3. Restore the database backup.
4. Restore the data directory.
5. Restore object storage.
6. Restore site configuration.
7. Check database migrations.
8. Start the app.
9. Compare users, posts, media, and recent content.
10. Record duration, errors, and manual steps.

`deploy/restore-drill.sh` automates the restore and the comparison into a scratch directory; the runbook has the exact invocation.

## Verification

- The backup job succeeds.
- The logical dump passes validation.
- Both repositories have snapshots.
- Login works after restore.
- Public content is readable.
- Admin works.
- Users, posts, media, and recent content match expectations.

## Common problems

- A successful backup without a health signal is a failure.
- Do not start the app if only the data repository was restored.
- Database passwords must match between main and backup configuration.
- Wrong absolute paths mount the wrong directories.

## Rollback or recovery

- Stop writes before restoring.
- Keep a minimal diagnostic backup of the bad state.
- Restore only the latest verified backup.
- Check in a controlled environment before reopening writes.
- If restore fails, preserve the scene and try the previous backup.

## Next

- [Production deployment](./production-deployment.md)
- [Upgrade](./upgrade.md)