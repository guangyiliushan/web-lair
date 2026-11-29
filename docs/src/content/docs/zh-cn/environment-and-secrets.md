---
id: environment-and-secrets
title: 环境变量与密钥
description: 配置生产环境变量并保护密钥。
type: how-to
audience:
  - operator
status: published
priority: P0
owner: security-team
productVersions:
  - current
reviewedAt: 2026-11-29
reviewTriggers:
  - configuration
  - auth
  - security
translation:
  zh-CN: approved
  en: approved
related:
  - production-deployment
  - backup-restore
  - troubleshooting
verification:
  tests:
    - runtime-versions
  contracts:
    - configuration
    - deployment
  reviewedBy: security-team
---

本页目标是为生产环境配置必要变量，并避免真实密钥进入版本库。

## 前置条件

- 已复制 `.env.example` 为生产 `.env`。
- 已准备密钥管理方式。
- 能安全地把配置同步到生产主机。
- 已预留生产数据库、域名、备份和后台任务所需变量。

## 必须检查的类别

### 站点与数据库

- `DATABASE_URL`
- `ORIGIN`
- `POSTGRES_USER`
- `POSTGRES_PASSWORD`
- `POSTGRES_DB`

生产数据库密码必须 URL 安全，并与备份配置保持一致。

### 认证与管理后台

- `BETTER_AUTH_SECRET`
- `ADMIN_LOGIN_SLUG`
- `ADMIN_SETUP_TOKEN` 或对应文件配置

初始化完成后，移除一次性初始化令牌来源。

### 安全与运行

- 抑制邮件所需 HMAC 密钥。
- 加密密钥存储所需的 `SECRETS_KEYS` 和激活版本。
- 后台任务心跳、备份健康检查和就绪探针所需变量。
- 生产域名与监控域名保持一致。

## 操作步骤

1. 从模板复制环境配置。
2. 逐项填写生产值；不复制开发默认值。
3. 为每类密钥生成独立高熵值。
4. 把备份专用配置与主配置中的数据库密码保持一致。
5. 设置敏感文件权限，只允许运维账号读取。
6. 使用生产 Compose 入口校验配置。
7. 重启或重新创建受影响服务。

## 验证结果

- 应用启动日志没有缺失密钥告警。
- 生产站点可用。
- 登录和退出正常。
- 后台任务可运行。
- 就绪探针按预期工作。
- 备份配置能通过生产入口检查。
- 版本库中没有真实密钥。

## 常见问题

- 变量遗漏时，应用应失败关闭，而不是继续提供不安全服务。
- 密钥值带引号或空白时，按配置文件解析规则检查。
- 数据库密码不一致时，同时更新主配置和备份配置。

## 回滚或恢复

- 变更前保存上一份可用配置。
- 恢复上一份配置后重启受影响服务。
- 轮换认证密钥会使旧会话失效，应安排在维护窗口。
- 恢复加密数据前，确认对应密钥版本仍可用。
- 无法安全恢复时，停止应用并从最近备份恢复。

## 后续阅读

- [生产部署](./production-deployment.md)
- [备份与恢复](./backup-restore.md)
- [故障排查](./troubleshooting.md)