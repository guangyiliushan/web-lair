---
id: production-deployment
title: 生产部署
description: 使用生产 Compose 入口部署 Web Lair。
type: how-to
audience:
  - operator
status: published
priority: P0
owner: platform-team
productVersions:
  - current
reviewedAt: 2026-11-29
reviewTriggers:
  - deployment
  - configuration
  - database
translation:
  zh-CN: approved
  en: approved
related:
  - environment-and-secrets
  - backup-restore
  - upgrade
  - troubleshooting
verification:
  tests:
    - runtime-versions
  contracts:
    - deployment
    - configuration
  reviewedBy: platform-team
---

本页目标是在生产主机上启动 Web Lair 生产栈。不要用开发覆盖文件替代生产入口。

## 适用范围

- 使用项目提供的生产 Compose 配置。
- 单主机部署。
- 数据库、应用、反向代理、后台任务和备份服务在同一台主机编排。

## 前置条件

- 已准备生产 `.env`。
- 已准备生产备份配置。
- 已配置域名、TLS 和反向代理所需变量。
- 已生成生产密钥，且没有把真实密钥提交到版本库。
- Docker 与 Compose 可用。
- 已完成最近一次可用备份，或确认这是首次部署。

## 操作步骤

1. 同步应用目录和生产配置。
2. 按[环境变量与密钥](./environment-and-secrets.md)填写生产环境。
3. 创建并填写生产备份配置，设置 `600` 权限。
4. 校验 Compose 渲染结果：

```bash
bash deploy/compose-prod.sh config
```

5. 启动生产栈：

```bash
bash deploy/compose-prod.sh up -d
```

6. 查看服务状态：

```bash
bash deploy/compose-prod.sh ps
```

## 验证结果

- `ps` 显示核心服务已启动且没有持续重启。
- 浏览器能通过生产域名打开站点。
- 管理后台可访问。
- 数据库健康。
- 后台任务 worker 运行。
- 备份配置存在且没有缺失告警。
- 反向代理证书有效。

## 常见问题

- 环境变量缺失时，先停止变更，补齐配置再启动。
- 数据库密码包含特殊字符导致 DSN 失败时，改用 URL 安全密码。
- 备份配置缺失时，不要继续上线；先补齐备份配置。
- 监控域名不一致时，统一站点域名和部署域名。

## 回滚或恢复

- 保留上一个可用镜像标签。
- 保留部署前数据库备份。
- 回滚时恢复上一个镜像标签，重新启动核心服务。
- 数据异常时，先停止写入，再按[备份与恢复](./backup-restore.md)恢复已验证备份。
- 回滚后检查登录、发布、后台任务和备份。

## 后续阅读

- [环境变量与密钥](./environment-and-secrets.md)
- [备份与恢复](./backup-restore.md)
- [升级](./upgrade.md)