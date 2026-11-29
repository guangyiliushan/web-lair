---
id: first-post
title: Publish your first post
description: Create the owner, enter admin, and publish a visible post.
type: tutorial
audience:
  - owner
status: published
priority: P0
owner: product-team
productVersions:
  - current
reviewedAt: 2026-11-29
reviewTriggers:
  - auth
  - admin
  - posts
translation:
  zh-CN: approved
  en: approved
related:
  - local-quickstart
  - markdown-cookbook
  - content-model
verification:
  tests:
    - runtime-versions
  contracts:
    - runtime
  reviewedBy: product-team
---

This page takes you from owner initialization to a publicly visible post.

## Prerequisites

- The local site runs from the [local Quickstart](./local-quickstart.md).
- `.env` contains the admin setup token.
- You can reach the local application.

## Steps

1. Open `/admin/setup` and use the one-time setup token from your configuration.
2. Create the owner account.
3. Enter the admin area.
4. Open post management and create a new post.
5. Add a title, summary, and body.
6. Set the post as publishable, choose a publish time, then save and publish.

## Writing the body

Posts support headings, lists, quotes, tables, code blocks, links, images, footnotes, math, and Mermaid diagrams. See the [Markdown Cookbook](./markdown-cookbook.md).

## Verification

- The post appears in the admin list.
- The public post list shows the title.
- The post detail page opens and renders the body.
- The post remains visible to readers after you log out.

## Common problems

- If `/admin/setup` is unavailable, confirm the setup token and restart the app.
- If the post is invisible, check status, publish time, language, and category filters.
- If rendering is wrong, simplify with the [Markdown Cookbook](./markdown-cookbook.md).

## Next

- [Content model](./content-model.md)
- [Markdown Cookbook](./markdown-cookbook.md)