---
id: production-deployment
title: Production deployment
description: Deploy Web Lair with the production Compose entry point.
type: how-to
audience:
  - operator
status: published
priority: P0
owner: platform-team
productVersions:
  - current
reviewedAt: 2026-11-29
reviewTriggers:
  - deployment
  - configuration
  - database
translation:
  zh-CN: approved
  en: approved
related:
  - environment-and-secrets
  - backup-restore
  - upgrade
  - troubleshooting
verification:
  tests:
    - runtime-versions
  contracts:
    - deployment
    - configuration
  reviewedBy: platform-team
---

This page deploys the production stack. Do not substitute development overrides for the production entry point.

## Scope

- Uses the supplied production Compose configuration.
- Single-host deployment.
- App, database, reverse proxy, background jobs, monitoring, and backup run as one stack.

## Prerequisites

- Production `.env` is prepared.
- Production backup configuration is prepared.
- Domain, TLS, and reverse proxy variables are configured.
- Production secrets exist outside version control.
- Docker and Compose are available.
- A recent restoreable backup exists, or this is the first deployment.

## Steps

1. Sync the application directory and production configuration.
2. Complete [environment variables and secrets](./environment-and-secrets.md).
3. Create the production backup configuration with mode `600`.
4. Validate the Compose render:

```bash
bash deploy/compose-prod.sh config
```

5. Start the production stack:

```bash
bash deploy/compose-prod.sh up -d
```

6. Check services:

```bash
bash deploy/compose-prod.sh ps
```

## Verification

- Core services remain running without restart loops.
- The public domain loads.
- Admin is reachable.
- The database is healthy.
- Background jobs run.
- Backup configuration has no missing-value alerts.
- The reverse proxy certificate is valid.

## Common problems

- Missing variables: stop, complete the configuration, then start again.
- URL-unsafe database password: use a URL-safe password.
- Missing backup configuration: do not continue deployment.
- Monitoring domain mismatch: unify site and deployment domains.

## Rollback or recovery

- Keep the previous working image tag.
- Keep the pre-deployment database backup.
- Roll back to the previous image tag and restart core services.
- For bad data, stop writes and restore the last verified backup using [backup and restore](./backup-restore.md).
- After rollback, test login, publishing, jobs, and backup.

## Next

- [Environment variables and secrets](./environment-and-secrets.md)
- [Backup and restore](./backup-restore.md)
- [Upgrade](./upgrade.md)