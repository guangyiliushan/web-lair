---
id: backup-restore
title: 备份与恢复
description: 配置备份、执行备份和恢复数据。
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
  - database
  - storage
  - backup-format
  - restore-procedure
translation:
  zh-CN: approved
  en: approved
related:
  - production-deployment
  - environment-and-secrets
  - upgrade
verification:
  tests:
    - runtime-versions
  contracts:
    - deployment
  reviewedBy: platform-team
---

本页目标是建立可验证的备份，并在演练中确认能恢复。

## 适用范围

- PostgreSQL 逻辑备份。
- 用户上传与运行数据目录。
- 对象存储数据。
- 站点配置。
- 生产备份配置本身单独保管。

## 前置条件

- 已创建生产备份配置，权限为 `600`。
- 已配置两个独立备份仓库：数据仓库和配置仓库。
- 两个仓库使用不同密码。
- 两个仓库都能访问，且有异地副本。
- `DATA_DIR` 与 `BACKUP_DIR` 使用绝对路径。
- 数据库密码在主配置和备份配置中一致。

## 操作步骤

### 日常备份

1. 使用项目提供的 Backrest 定时任务。
2. 确认每日任务成功完成。
3. 确认数据仓库和配置仓库都有最新快照。
4. 确认备份健康检查收到成功信号。

### 手动备份

```bash
APP_DIR=/srv/web-lair/app BACKUP_DIR=/srv/web-lair/backup bash deploy/backup/backup.sh
```

路径按实际部署调整。不要在数据库运行时直接复制数据目录代替逻辑备份。

### 恢复演练

1. 使用干净环境。
2. 停止应用写入。
3. 恢复数据库备份。
4. 恢复数据目录。
5. 恢复对象存储数据。
6. 恢复站点配置。
7. 运行数据库迁移检查。
8. 启动应用。
9. 对比用户数、文章数、媒体数和最近内容。
10. 记录耗时、错误和需要人工处理的步骤。

## 验证结果

- 备份任务返回成功。
- 逻辑备份能通过完整性校验。
- 数据仓库和配置仓库分别有快照。
- 恢复演练后站点可登录。
- 前台内容可读。
- 管理后台可访问。
- 最近文章、媒体和用户数量一致。

## 常见问题

- 备份任务成功但健康检查缺失时，按失败处理。
- 只恢复了数据仓库而缺少配置仓库时，不要直接启动应用。
- 数据库密码与备份配置不一致时，先统一密码再恢复。
- 绝对路径错误时，挂载点会指向错误目录，必须修正后重试。

## 回滚或恢复

- 恢复前必须停止写入。
- 保留当前异常状态的最小诊断备份。
- 只恢复最近一个已验证备份。
- 恢复后先在受控环境检查，再开放写入。
- 如果恢复失败，保留现场并尝试上一个备份。

## 后续阅读

- [生产部署](./production-deployment.md)
- [升级](./upgrade.md)