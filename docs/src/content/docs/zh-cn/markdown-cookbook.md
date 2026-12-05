---
id: markdown-cookbook
title: Markdown Cookbook
description: 使用 Web Lair 支持的 Markdown 写作结构。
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

本页提供常用写作结构。先使用这些基础写法，再逐步使用扩展语法。

## 标题与段落

```markdown
# 一级标题
## 二级标题
### 三级标题

一个段落表达一个主要意思。
```

## 列表

```markdown
- 无序列表项
- 另一项

1. 有序列表项
2. 另一项
```

## 引用与代码

```markdown
> 引用说明。

`行内代码`

```bash
pnpm --version
```
```

## 表格

```markdown
| 字段 | 说明 |
| --- | --- |
| 标题 | 必填 |
| 正文 | 支持 Markdown |
```

## 图片与链接

```markdown
[示例链接](https://example.com)

![替代文本](image.png)
```

图片必须提供替代文本；重要信息不能只出现在图片里。

### 环绕图片

独立成段的图片可以浮动在后续文字旁边：

```markdown
![替代文本](image.png) {layout=float-right width=33%}
```

`layout` 取 `float-left` 或 `float-right`；`width` 取 `25%`、`33%`、`50%`、
`66%`、`75%` 之一，默认 `33%`。窄屏下图片回落为整宽块级显示；链接图片、行内图片以及列表项或引用块内的图片不支持环绕。

## 扩展语法

以下结构适合有明确阅读收益时使用：

- 脚注。
- 数学公式。
- Mermaid 流程图。
- 提示、折叠和标签类扩展。

## 验证结果

在编辑器预览或前台文章详情检查：

- 标题层级连续。
- 代码块语言正确。
- 表格在窄屏可横向滚动。
- 链接和图片可用。
- 每个扩展语法都有明确目的。

## 后续阅读

- [发布第一篇文章](./first-post.md)
- [内容模型](./content-model.md)