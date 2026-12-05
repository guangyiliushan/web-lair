---
id: content-model
title: Content model
description: Understand Web Lair content types and publishing relationships.
type: concept
audience:
  - owner
status: published
priority: P0
owner: web-lair
productVersions:
  - current
reviewedAt: 2026-12-04
reviewTriggers:
  - content-schema
  - public-routes
translation:
  zh-CN: approved
  en: approved
related:
  - first-post
  - markdown-cookbook
  - configuration-reference
verification:
  contracts:
    - runtime
---

Web Lair is both a personal blog product and a blog framework. The model is organized around publishable content and site relationships.

## Core content

### Posts

Posts are long-form content for blog articles, tutorials, and announcements. They have title, summary, body, language, status, publish time, categories, and tags.

### Pages

Pages hold standalone site content such as About, Contact, or usage notes. They usually do not depend on a time stream.

### Notes

Notes are short, topical, or gated content. They can be organized by topic and access control.

### Moments and thoughts

Moments and thoughts express lightweight updates and timeline entries.

### Photos

Photos represent albums, geographic information, and media presentation.

### Projects

Projects present work and can connect to external repository sync.

### Quotes

Quotes store citations, excerpts, or short statements.

### Friends

Friends manage links, applications, and site checks.

## Shared concepts

### Language

Content has a language. Translations preserve the same intent and localized expression rather than literal machine wording.

### Status and publish time

Status controls public visibility. Publish time controls when content appears in lists and feeds.

### Categories and tags

Categories describe stable domains. Tags describe cross-cutting topics. Both support navigation and filtering.

### Slug

A slug is the stable public path. Preserve redirects when changing it.

### Media

Images and attachments are referenced through the media library. Check references before deleting media.

### Subscriptions and comments

Subscriptions manage notification preferences. Comments support site switches, moderation, and privacy settings.

### Licensing

Posts and notes can carry a license marker. Set a site-wide default under Admin → Settings → Content → Licensing, then choose where it renders: the article footer or the header info row. Each article can inherit the default, override it with another license, or turn the marker off.

The picker offers a fixed preset list: CC BY-NC-SA 4.0, CC BY 4.0, CC BY-SA 4.0, CC BY-NC 4.0, CC BY-NC-ND 4.0, CC0 1.0, the MIT, BSD-2-Clause, BSD-3-Clause, Apache-2.0, GPL-3.0-only, GPL-3.0-or-later, AGPL-3.0-only and AGPL-3.0-or-later licenses, and "All Rights Reserved". Indexable article pages also expose the license through the schema.org `license` field.

## Principles

1. Use posts for long content.
2. Use pages for standalone explanations.
3. Use moments or thoughts for short updates.
4. Use notes for topical gated content.
5. Use photos and media for visual assets.
6. Use projects for work presentation.
7. Use friends for external site relationships.

## Related pages

- [Publish your first post](./first-post.md)
- [Markdown Cookbook](./markdown-cookbook.md)
- [Configuration reference](./configuration-reference.md)