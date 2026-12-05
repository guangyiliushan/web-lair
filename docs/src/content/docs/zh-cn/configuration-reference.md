---
id: configuration-reference
title: 配置参考
description: 查看由契约快照生成的站点配置契约。
type: reference
audience:
  - operator
status: published
priority: P0
owner: web-lair
productVersions:
  - current
reviewedAt: 2026-12-04
reviewTriggers:
  - configuration
translation:
  zh-CN: approved
  en: approved
related:
  - environment-and-secrets
  - production-deployment
  - troubleshooting
verification:
  contracts:
    - configuration
---

本页列出由契约快照生成的站点配置。字段表不手工维护；契约变化时重新生成文档。

## 适用版本

本页适用于 `current`。升级后必须重新核对配置契约。

## 使用方式

- 名称是站点配置键。
- 当前契约显示默认值或结构说明。
- 契约组表示该键所属的快照分区（`runtime`、`deployment` 或 `configuration`）。表格只列出键及其当前契约，不说明某个设置在哪个后台页面管理。
- 环境密钥不在这里展示；见[环境变量与密钥](./environment-and-secrets.md)。

<!-- generated:configuration -->

## 验证结果

- 本页包含契约快照生成的表格。
- 升级后重新构建文档时，表格与当前契约一致。
- 未实现的实验配置不应出现在推荐路径中。

## 注意事项

- 不要把真实密钥写入公开文档。
- 修改配置前先备份。
- 需要重启的服务必须在维护窗口处理。
- 契约变化后，受影响页面必须复审。

## 后续阅读

- [环境变量与密钥](./environment-and-secrets.md)
- [生产部署](./production-deployment.md)
- [故障排查](./troubleshooting.md)