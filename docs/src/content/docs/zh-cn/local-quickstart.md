---
id: local-quickstart
title: 本地 Quickstart
description: 启动本地 Web Lair、数据库和后台任务。
type: tutorial
audience:
  - operator
status: published
priority: P0
owner: platform-team
productVersions:
  - current
reviewedAt: 2026-11-29
reviewTriggers:
  - setup
  - database
  - background-jobs
translation:
  zh-CN: approved
  en: approved
related:
  - first-post
  - environment-and-secrets
  - troubleshooting
verification:
  tests:
    - runtime-versions
  contracts:
    - runtime
  reviewedBy: platform-team
---

本页目标是在本机启动 Web Lair 应用、PostgreSQL 和后台任务 worker。

## 验证运行环境

<!-- docs:test=runtime-versions -->
```bash
node --version
pnpm --version
```

确认 Node 输出 `v24` 或更高版本，pnpm 可正常执行。

## 前置条件

- Node.js 24 或更高版本。
- pnpm 12.16.1。
- 可运行 PostgreSQL 容器的 Docker。
- 已复制 `.env.example` 为 `.env`。
- 已配置数据库连接、站点来源、认证密钥和管理后台初始化所需变量。

## 操作步骤

1. 安装依赖：

```bash
pnpm install
```

2. 启动本地数据库：

```bash
pnpm db:start
```

3. 在第一个终端启动应用：

```bash
pnpm dev
```

4. 在第二个终端启动后台任务 worker：

```bash
pnpm jobs:dev
```

## 验证结果

打开 Vite 输出的本地地址，通常为 `http://localhost:5173/`。站点能返回首页，数据库容器保持运行，任务 worker 能持续处理队列。

## 常见问题

- 数据库连接失败时，确认 `.env` 中的数据库地址、用户、密码和端口一致。
- 应用启动但后台任务不执行时，确认第二个终端中的 `pnpm jobs:dev` 仍在运行。
- 管理后台无法初始化时，回到[环境变量与密钥](./environment-and-secrets.md)检查初始化令牌。

## 下一步

进入[发布第一篇文章](./first-post.md)，验证完整写作和发布流程。