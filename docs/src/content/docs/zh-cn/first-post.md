---
id: first-post
title: 发布第一篇文章
description: 创建站点所有者、进入后台并发布可见文章。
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

本页目标是从初始化所有者到发布一篇前台可见的文章。

## 前置条件

- 本地站点已按[本地 Quickstart](./local-quickstart.md)运行。
- `.env` 已配置管理初始化令牌。
- 你能访问应用本地地址。

## 操作步骤

1. 打开 `/admin/setup`，使用站点配置的一次性初始化令牌创建所有者。
2. 初始化完成后，使用所有者账号进入管理后台。
3. 打开文章管理页面，选择新建或编辑文章。
4. 填写标题、摘要和正文。
5. 将文章设为可发布，选择发布时间，然后保存并发布。

## 编写正文

文章支持标题、列表、引用、表格、代码块、链接、图片、脚注、数学公式和 Mermaid 图。完整写法见 [Markdown Cookbook](./markdown-cookbook.md)。

## 验证结果

- 管理后台文章列表中出现该文章。
- 前台文章列表能看到标题。
- 文章详情页能打开，正文按预期渲染。
- 退出登录后，公开读者仍能看到已发布文章。

## 常见问题

- 无法进入 `/admin/setup` 时，确认初始化令牌已配置且应用已重启。
- 文章不可见时，检查发布状态、发布时间、语言和分类过滤。
- 正文渲染异常时，先用 [Markdown Cookbook](./markdown-cookbook.md) 中的基础写法排除语法问题。

## 后续阅读

- [内容模型](./content-model.md)
- [Markdown Cookbook](./markdown-cookbook.md)