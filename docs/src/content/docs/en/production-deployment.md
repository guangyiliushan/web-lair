---
id: production-deployment
title: Production deployment
description: Deploy Web Lair with the production Compose entry point.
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
  contracts:
    - deployment
    - configuration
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

The installer (`installer/docs/INSTALL.md`) runs this flow and records a receipt; the steps below are the manual path. Run them from `/srv/web-lair/app`.

1. Sync the application directory and check out the commit to deploy.
2. Complete [environment variables and secrets](./environment-and-secrets.md), then pin the image tag in `.env` (`APP_IMAGE=web-lair-app:<commit>`), so that a rollback is a tag change.
3. Create `deploy/backup.env` from its example with mode `600`; the production entry point refuses to start without it.
4. Build and verify the image:

```bash
export APP_IMAGE="web-lair-app:$(git rev-parse --short HEAD)"
bash deploy/compose-prod.sh build app
bash deploy/verify-image.sh "$APP_IMAGE"
```

5. Validate the Compose render:

```bash
bash deploy/compose-prod.sh config
```

6. Take a pre-migration database dump (the exact command is in the runbook), then run the two deploy hooks:

```bash
bash deploy/compose-prod.sh up -d db
bash deploy/compose-prod.sh run --rm app node bin/lair deploy pre
bash deploy/compose-prod.sh run --rm app node bin/lair deploy post
```

7. Install the host timers, then start the stack:

```bash
sudo cp deploy/systemd/*.service /etc/systemd/system/
sudo cp deploy/systemd/web-lair-drain.timer deploy/systemd/web-lair-deadman.timer /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now web-lair-drain.timer web-lair-deadman.timer
bash deploy/compose-prod.sh up -d
```

8. Check services:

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
- Roll back to the previous image tag and restart core services — only when no migration ran; after a migration, restore the pre-migration dump instead.
- For bad data, stop writes and restore the last verified backup using [backup and restore](./backup-restore.md).
- After rollback, test login, publishing, jobs, and backup.

## Next

- [Environment variables and secrets](./environment-and-secrets.md)
- [Backup and restore](./backup-restore.md)
- [Upgrade](./upgrade.md)