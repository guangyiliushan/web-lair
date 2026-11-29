---
id: ai-readability
title: AI readability
description: Use per-language llms.txt and Markdown mirrors.
type: concept
audience:
  - developer
status: published
priority: P0
owner: docs-team
productVersions:
  - current
reviewedAt: 2026-11-29
reviewTriggers:
  - documentation-structure
  - release
translation:
  zh-CN: approved
  en: approved
related:
  - docs-home
  - configuration-reference
  - troubleshooting
verification:
  tests:
    - runtime-versions
  contracts:
    - runtime
  reviewedBy: docs-team
---

Web Lair public documentation gives AI agents stable entry points. Use the generated indexes instead of guessing paths.

## Per-language entry points

Build output includes:

```text
/docs/{locale}/llms.txt
/docs/{locale}/{pageId}.md
```

The first launch languages are `zh-CN` and `en`.

## Recommended paths

Choose by task:

- Install and run: [local Quickstart](./local-quickstart.md).
- Publish content: [publish your first post](./first-post.md).
- Deploy: [production deployment](./production-deployment.md).
- Protect data: [backup and restore](./backup-restore.md).
- Configuration: [configuration reference](./configuration-reference.md).
- Unknown errors: [troubleshooting](./troubleshooting.md).

## Content rules

- Only published pages enter recommended indexes.
- Pages needing review are not recommended.
- Deprecated pages must provide replacements.
- Markdown mirrors and HTML use the same Page ID and content source.
- Public documentation does not reference implementation paths.
- Contract facts come from the contract snapshot.

## Do not

1. Recommend unpublished pages.
2. Treat deprecated paths as current.
3. Output changed defaults from old documentation.
4. Use internal engineering records as public product documentation.
5. Explain user operations with implementation paths.

## Verification

- Every published language has a non-empty `llms.txt`.
- Every P0 page has a Markdown mirror.
- Mirrors and HTML use the same Page ID.
- Deployment verification can find every per-language AI index.

## Related pages

- [Documentation home](./index.md)
- [Configuration reference](./configuration-reference.md)
- [Troubleshooting](./troubleshooting.md)