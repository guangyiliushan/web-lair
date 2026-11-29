---
id: docs-home
title: 文档首页与读者分流
description: 选择适合你的 Web Lair 文档入口。
type: tutorial
audience:
  - owner
status: published
priority: P0
owner: docs-team
productVersions:
  - current
reviewedAt: 2026-11-29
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
  tests:
    - runtime-versions
  contracts:
    - runtime
  reviewedBy: docs-team
---

Web Lair 文档按你要解决的问题分流。先选择身份，再进入对应任务；不需要先读完所有概念。

## 博客主人

从[发布第一篇文章](./first-post.md)开始。之后可以阅读 [Markdown Cookbook](./markdown-cookbook.md)、[内容模型](./content-model.md) 和常见设置。

## 自部署与运维

从[本地 Quickstart](./local-quickstart.md)验证运行环境，然后按[生产部署](./production-deployment.md)、[环境变量与密钥](./environment-and-secrets.md)、[备份与恢复](./backup-restore.md)、[升级](./upgrade.md)维护站点。

## 开发者与贡献者

从[内容模型](./content-model.md)理解领域概念，再查看[配置参考](./configuration-reference.md)。公开文档只描述产品契约与用户可见行为，不要求阅读实现。

## 遇到问题

直接进入[故障排查](./troubleshooting.md)，按症状检查数据库、后台任务、环境变量和登录流程。

## AI 与自动化

AI 代理应从 [AI 可读性](./ai-readability.md)开始，优先使用每语言 `llms.txt` 中的已发布页面与推荐路径。

## 阅读约定

每页描述一个主要任务。相关页面只链接，不复述。命令、默认值和配置以契约快照为准。