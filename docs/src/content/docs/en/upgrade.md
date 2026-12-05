---
id: upgrade
title: Upgrade
description: Upgrade a production Web Lair site safely.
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
  - release
  - database
  - deployment
  - configuration
translation:
  zh-CN: approved
  en: approved
related:
  - backup-restore
  - production-deployment
  - configuration-reference
verification:
  contracts:
    - deployment
    - configuration
---

Upgrade production while keeping a rollback path.

## Prerequisites

- The latest backup succeeded and restore was drilled.
- Release notes were reviewed.
- Database migration rollback behavior is known.
- Environment, configuration keys, and jobs changes are known.
- The previous working image tag is retained.
- A maintenance window is scheduled.

## Steps

1. Freeze writes or choose low-traffic maintenance.
2. Take a pre-upgrade backup.
3. Record the current image tag, migration state, and configuration.
4. Pull the new release.
5. Compare the production Compose render.
6. Run the deploy hooks: `bash deploy/compose-prod.sh run --rm app node bin/lair deploy pre` (the migration), then the same command with `deploy post` (gates and repairs).
7. Update the image tag and recreate services.
8. Start the app and background worker.
9. Run post-upgrade checks.

Use the same process as [backup and restore](./backup-restore.md).

## Verification

- Migrations complete.
- Boot logs show no missing configuration.
- The public domain works.
- Login, publishing, comments, and background jobs work.
- Admin works.
- Media and storage read/write work.
- Backups run on schedule.
- Monitoring has no persistent errors.

## Common problems

- If a migration fails, do not continue deployment.
- Missing configuration keys must be completed before restart.
- If jobs stop, check the worker and database.
- Follow release notes for queue or cache migrations.

## Rollback or recovery

- Stop writes on the new version.
- Restore the previous image tag.
- Follow release notes for database migration rollback.
- For irreversible migrations, restore the pre-upgrade backup.
- After restore, test login, publishing, media, and backup.
- Record the failure cause.

## Next

- [Backup and restore](./backup-restore.md)
- [Production deployment](./production-deployment.md)
- [Configuration reference](./configuration-reference.md)