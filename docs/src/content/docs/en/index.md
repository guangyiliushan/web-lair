---
id: docs-home
title: Documentation home
description: Choose the Web Lair documentation path for your task.
type: tutorial
audience:
  - owner
status: published
priority: P0
owner: web-lair
productVersions:
  - current
reviewedAt: 2026-12-04
reviewTriggers:
  - documentation-structure
translation:
  zh-CN: approved
  en: approved
related:
  - local-quickstart
  - first-post
  - production-deployment
verification:
  contracts:
    - runtime
---

Web Lair documentation is organized by the problem you need to solve. Choose your role first, then follow one task.

## Blog owner

Start with [publish your first post](./first-post.md). Then read the [Markdown Cookbook](./markdown-cookbook.md), [content model](./content-model.md), and configuration guides.

## Operator

Validate the machine with the [local Quickstart](./local-quickstart.md), then follow [production deployment](./production-deployment.md), [environment variables and secrets](./environment-and-secrets.md), [backup and restore](./backup-restore.md), and [upgrade](./upgrade.md).

## Developer and contributor

Start with the [content model](./content-model.md), then use the [configuration reference](./configuration-reference.md). Public documentation describes product contracts and user-visible behavior.

## Troubleshooting

Go directly to [troubleshooting](./troubleshooting.md) to check the database, background jobs, environment variables, or login flow.

## AI and automation

AI agents should start with [AI readability](./ai-readability.md) and use the per-language `llms.txt` indexes.

## Reading rules

Each page has one primary task. Related pages link instead of repeating content. Commands must exist in the project's command catalog (a CI check rejects removed ones); the configuration table comes from the contract snapshot.