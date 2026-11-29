---
id: local-quickstart
title: Local Quickstart
description: Start the Web Lair app, database, and background worker locally.
type: tutorial
audience:
  - operator
status: published
priority: P0
owner: platform-team
productVersions:
  - current
reviewedAt: 2026-11-29
reviewTriggers:
  - setup
  - database
  - background-jobs
translation:
  zh-CN: approved
  en: approved
related:
  - first-post
  - environment-and-secrets
  - troubleshooting
verification:
  tests:
    - runtime-versions
  contracts:
    - runtime
  reviewedBy: platform-team
---

This page starts the Web Lair application, PostgreSQL, and background job worker on your machine.

## Check the runtime

<!-- docs:test=runtime-versions -->
```bash
node --version
pnpm --version
```

Confirm Node reports `v24` or later and pnpm runs successfully.

## Prerequisites

- Node.js 24 or later.
- pnpm 12.16.1.
- Docker capable of running PostgreSQL.
- `.env` copied from `.env.example`.
- Database connection, public origin, authentication secret, and admin setup variables configured.

## Steps

1. Install dependencies:

```bash
pnpm install
```

2. Start the local database:

```bash
pnpm db:start
```

3. Start the app in one terminal:

```bash
pnpm dev
```

4. Start the background worker in another terminal:

```bash
pnpm jobs:dev
```

## Verification

Open the local address printed by Vite, normally `http://localhost:5173/`. The site loads, the database container stays running, and the worker can process queued jobs.

## Common problems

- If the database fails to connect, check the database host, user, password, and port in `.env`.
- If the app starts but jobs do not run, keep `pnpm jobs:dev` running in the second terminal.
- If admin setup fails, review [environment variables and secrets](./environment-and-secrets.md).

## Next

Continue with [publish your first post](./first-post.md).