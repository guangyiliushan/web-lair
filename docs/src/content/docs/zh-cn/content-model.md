---
id: content-model
title: 内容模型
description: 理解 Web Lair 的内容类型与发布关系。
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

Web Lair 是个人博客站点，也提供博客框架能力。内容模型围绕可发布内容和站点关系组织。

## 核心内容

### 文章

文章是主要长内容，适合博客、教程和公告。文章有标题、摘要、正文、语言、状态、发布时间、分类和标签。

### 页面

页面用于独立站点内容，例如关于页、联系页或使用说明。页面通常不依赖时间流展示。

### Notes

Notes 适合短篇、主题化或受限内容。Notes 可按主题组织，并支持访问控制。

### Moments 与 Thoughts

Moments 和 Thoughts 表达轻量动态。它们适合短文本、时间线和快速更新。

### Photos

Photos 用于相册、地理信息和媒体展示，可按相册或地图浏览。

### Projects

Projects 展示项目，可连接外部仓库同步信息。

### Quotes

Quotes 保存引用、摘录或短句。

### Friends

Friends 管理友情链接、申请和校验信息。

## 通用概念

### 语言

内容有语言属性。多语言内容使用同一业务意图和对应的本地化版本，避免机器直译造成语义漂移。

### 状态与发布时间

内容状态控制是否公开。发布时间决定它何时出现在公开列表或订阅中。

### 分类与标签

分类适合稳定的内容域。标签适合横切主题。两者都用于导航、筛选和关联推荐。

### Slug

Slug 是公开路径的稳定标识。变更 slug 时必须保留重定向，避免外链失效。

### 媒体

图片和附件通过媒体库引用。内容不应直接复制媒体文件；删除媒体前必须检查引用。

### 订阅与评论

订阅管理邮件通知偏好。评论支持站点级开关、审核和隐私设置。

### 版权协议

文章和手记可以带有版权协议标记。在「管理后台 → 设置 → 内容设置 → 版权协议」中设置站点默认协议，并选择显示位置：文章底部或标题信息栏。每篇内容可以继承站点默认、改用其他协议，或关闭该标记。

选择器提供固定预设：CC BY-NC-SA 4.0、CC BY 4.0、CC BY-SA 4.0、CC BY-NC 4.0、CC BY-NC-ND 4.0、CC0 1.0，以及 MIT、BSD-2-Clause、BSD-3-Clause、Apache-2.0、GPL-3.0-only、GPL-3.0-or-later、AGPL-3.0-only、AGPL-3.0-or-later 和「保留所有权利」。可索引的文章页还会把协议写入 schema.org 的 `license` 字段。

## 使用原则

1. 长内容用文章。
2. 独立静态说明用页面。
3. 短更新用 Moments 或 Thoughts。
4. 主题化受限内容用 Notes。
5. 视觉资产用 Photos 和媒体库。
6. 项目展示用 Projects。
7. 外部站点关系用 Friends。

## 相关页面

- [发布第一篇文章](./first-post.md)
- [Markdown Cookbook](./markdown-cookbook.md)
- [配置参考](./configuration-reference.md)