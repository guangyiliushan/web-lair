---
id: configuration-reference
title: Configuration reference
description: View configuration contracts generated from the snapshot.
type: reference
audience:
  - operator
status: published
priority: P0
owner: platform-team
productVersions:
  - current
reviewedAt: 2026-11-29
reviewTriggers:
  - configuration
translation:
  zh-CN: approved
  en: approved
related:
  - environment-and-secrets
  - production-deployment
  - troubleshooting
verification:
  tests:
    - runtime-versions
  contracts:
    - configuration
  reviewedBy: platform-team
---

This page is generated from the contract snapshot. Do not maintain the table by hand.

## Version

This page applies to `current`. Re-check contracts after every upgrade.

## How to read it

- Name is the configuration key.
- Current contract shows a default or structure description.
- Surface identifies the admin area where the setting is normally managed.
- Secret variables are not shown here; see [environment variables and secrets](./environment-and-secrets.md).

<!-- generated:configuration -->

## Verification

- The table is generated from the contract snapshot.
- Rebuilding documentation updates the table with current contracts.
- Experimental unimplemented settings do not belong in recommended paths.

## Notes

- Never put real secrets in public documentation.
- Back up before changing configuration.
- Services that require restart belong in a maintenance window.
- Contract changes require review of affected pages.

## Next

- [Environment variables and secrets](./environment-and-secrets.md)
- [Production deployment](./production-deployment.md)
- [Troubleshooting](./troubleshooting.md)