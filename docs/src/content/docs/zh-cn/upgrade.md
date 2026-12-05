---
id: upgrade
title: 升级
description: 安全升级 Web Lair 生产站点。
type: how-to
audience:
  - operator
status: published
priority: P0
owner: web-lair
productVersions:
  - current
reviewedAt: 2026-12-04
reviewTriggers:
  - release
  - database
  - deployment
  - configuration
translation:
  zh-CN: approved
  en: approved
related:
  - backup-restore
  - production-deployment
  - configuration-reference
verification:
  contracts:
    - deployment
    - configuration
---

本页目标是在保留回滚路径的前提下升级生产站点。

## 前置条件

- 已完成最近一次成功备份和恢复演练。
- 已阅读版本变更说明。
- 已确认数据库迁移是否包含不可回滚变更。
- 已确认环境变量、配置键和后台任务是否变化。
- 已保留上一个可用镜像标签。
- 已安排维护窗口。

## 操作步骤

1. 冻结写入或安排低峰维护窗口。
2. 执行升级前备份。
3. 记录当前镜像标签、数据库迁移状态和环境配置。
4. 拉取新版本。
5. 对比生产 Compose 渲染结果。
6. 运行部署钩子：先执行 `bash deploy/compose-prod.sh run --rm app node bin/lair deploy pre`（迁移），再以 `deploy post` 执行同一命令（闸门与幂等修复）。
7. 更新镜像标签并重建服务。
8. 启动应用和后台任务。
9. 执行升级后检查。

升级前备份必须使用与[备份与恢复](./backup-restore.md)相同的流程。

## 验证结果

- 数据库迁移完成。
- 应用启动没有缺失配置告警。
- 生产域名可访问。
- 登录、发布、评论和后台任务正常。
- 管理后台可访问。
- 媒体和存储读写正常。
- 备份任务按计划运行。
- 监控指标没有持续错误。

## 常见问题

- 迁移失败时，不要继续部署新版本。
- 配置键缺失时，先补齐配置。
- 后台任务停止时，检查 worker 与数据库。
- 缓存或队列结构变化时，按版本说明清理或迁移。

## 回滚或恢复

- 停止新版本写入。
- 恢复上一个镜像标签。
- 按版本说明决定是否回退数据库迁移。
- 不可回滚迁移必须恢复升级前备份。
- 恢复后执行登录、发布、媒体和备份检查。
- 记录失败原因，避免下一次重复。

## 后续阅读

- [备份与恢复](./backup-restore.md)
- [生产部署](./production-deployment.md)
- [配置参考](./configuration-reference.md)