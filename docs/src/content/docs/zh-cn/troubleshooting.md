---
id: troubleshooting
title: 故障排查
description: 按症状排查启动、数据库、任务、登录和媒体问题。
type: troubleshooting
audience:
  - operator
status: published
priority: P0
owner: platform-team
productVersions:
  - current
reviewedAt: 2026-11-29
reviewTriggers:
  - incidents
  - configuration
  - database
  - background-jobs
translation:
  zh-CN: approved
  en: approved
related:
  - local-quickstart
  - environment-and-secrets
  - backup-restore
verification:
  tests:
    - runtime-versions
  contracts:
    - runtime
  reviewedBy: platform-team
---

本页按症状定位问题。先确认最近变更，再检查数据库、环境变量和后台任务。

## 站点无法启动

### 先检查什么

- Node 和 pnpm 版本。
- `.env` 是否存在。
- 数据库是否运行。
- 最近一次配置变更。
- 应用启动日志中的第一条错误。

### 诊断步骤

```bash
node --version
pnpm --version
pnpm db:start
```

重新启动应用后读取启动日志。

### 修复方法

- 版本不符时，升级运行时。
- 数据库不可达时，修正数据库配置并启动数据库。
- 环境变量缺失时，按模板补齐生产或开发必需值。
- 初始化未完成时，先完成管理后台初始化。

## 数据库连接失败

### 先检查什么

- `DATABASE_URL`。
- PostgreSQL 容器状态。
- 数据库用户、密码、主机、端口和数据库名。
- 生产数据库密码是否 URL 安全。

### 修复方法

- 修正数据库地址和凭据。
- 启动 PostgreSQL 容器。
- 生产密码包含特殊字符时，更换为 URL 安全密码。
- 主配置与备份配置中的密码必须一致。

## 后台任务不运行

### 先检查什么

- 是否启动了独立 worker。
- 数据库是否可写。
- 任务队列是否有失败记录。
- 后台任务相关环境变量是否配置。

### 修复方法

- 开发环境单独运行后台任务 worker。
- 生产环境确认定时任务和 worker 都在运行。
- 检查失败任务日志，修复后重试。

## 登录或管理后台异常

### 先检查什么

- 认证密钥。
- 管理入口路径配置。
- 初始化是否已完成。
- 会话 Cookie 与站点来源是否匹配。
- 最近是否轮换认证密钥。

### 修复方法

- 修正 `ORIGIN`。
- 恢复或正确轮换认证密钥。
- 初始化失败时检查一次性初始化令牌。
- 轮换密钥后让用户重新登录。

## 媒体或存储异常

### 先检查什么

- 存储配置。
- 数据目录权限。
- 对象存储凭据。
- 磁盘空间。
- 文件引用是否完整。

### 修复方法

- 修正存储配置。
- 恢复目录权限。
- 清理前先检查引用。
- 从已验证备份恢复损坏媒体。

## 升级后异常

### 先检查什么

- 数据库迁移状态。
- 镜像版本。
- 配置契约变化。
- 最近备份是否可用。

### 修复方法

- 迁移未完成时停止写入。
- 配置缺失时补齐后重启。
- 无法快速修复时，按升级页回滚。

## 后续阅读

- [本地 Quickstart](./local-quickstart.md)
- [环境变量与密钥](./environment-and-secrets.md)
- [备份与恢复](./backup-restore.md)
- [升级](./upgrade.md)