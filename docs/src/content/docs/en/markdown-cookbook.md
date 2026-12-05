---
id: markdown-cookbook
title: Markdown Cookbook
description: Use supported Markdown structures in Web Lair.
type: how-to
audience:
  - owner
status: published
priority: P0
owner: web-lair
productVersions:
  - current
reviewedAt: 2026-12-05
reviewTriggers:
  - markdown
  - editor
translation:
  zh-CN: approved
  en: approved
related:
  - first-post
  - content-model
verification:
  contracts:
    - runtime
---

Use these patterns first. Add extensions only when they improve reading.

## Headings and paragraphs

```markdown
# Heading 1
## Heading 2
### Heading 3

One paragraph expresses one main idea.
```

## Lists

```markdown
- Unordered item
- Another item

1. Ordered item
2. Another item
```

## Quotes and code

```markdown
> A short quote.

`inline code`

```bash
pnpm --version
```
```

## Tables

```markdown
| Field | Meaning |
| --- | --- |
| Title | Required |
| Body | Supports Markdown |
```

## Images and links

```markdown
[Example link](https://example.com)

![Alternative text](image.png)
```

Images need alternative text. Important information must not exist only inside an image.

### Wrapped images

A standalone image can float beside the following text:

```markdown
![Alt text](image.png) {layout=float-right width=33%}
```

`layout` is `float-left` or `float-right`; `width` is one of `25%`, `33%`, `50%`,
`66%`, `75%`. The default is `33%`. On narrow screens the image returns to a
full-width block. Linked images, inline images, and images inside list items or
blockquotes are not wrapped.

## Extensions

Use these when they help the reader:

- Footnotes.
- Math.
- Mermaid diagrams.
- Callouts, details, and tab-like extensions.

## Verification

Check the editor preview or public post page:

- Heading levels do not jump.
- Code blocks have languages.
- Tables scroll on small screens.
- Links and images work.
- Every extension has a purpose.

## Next

- [Publish your first post](./first-post.md)
- [Content model](./content-model.md)