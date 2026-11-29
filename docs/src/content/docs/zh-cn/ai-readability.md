---
id: ai-readability
title: AI 可读性
description: 使用每语言 llms.txt 和 Markdown 镜像。
type: concept
audience:
  - developer
status: published
priority: P0
owner: docs-team
productVersions:
  - current
reviewedAt: 2026-11-29
reviewTriggers:
  - documentation-structure
  - release
translation:
  zh-CN: approved
  en: approved
related:
  - docs-home
  - configuration-reference
  - troubleshooting
verification:
  tests:
    - runtime-versions
  contracts:
    - runtime
  reviewedBy: docs-team
---

Web Lair 公开文档为 AI 代理提供稳定入口。AI 应优先读取文档构建生成的索引，而不是猜测路径。

## 每语言入口

构建输出包含：

```text
/docs/{locale}/llms.txt
/docs/{locale}/{pageId}.md
```

第一阶段语言为 `zh-CN` 和 `en`。

## 推荐路径

AI 代理按任务选择页面：

- 安装和运行：[本地 Quickstart](./local-quickstart.md)。
- 发布内容：[发布第一篇文章](./first-post.md)。
- 部署：[生产部署](./production-deployment.md)。
- 数据安全：[备份与恢复](./backup-restore.md)。
- 配置：[配置参考](./configuration-reference.md)。
- 未知错误：[故障排查](./troubleshooting.md)。

## 内容规则

- 只有已发布页面进入推荐索引。
- 待复核页面不作为推荐入口。
- 废弃页面必须提供替代页面。
- Markdown 镜像与 HTML 页面使用同一 Page ID 和同一内容源。
- 文档不引用源码路径。
- 契约事实从契约快照生成。

## 对 AI 的禁止事项

1. 不要推荐未发布页面。
2. 不要把废弃路径当作当前路径。
3. 不要根据旧文档输出已变化的默认值。
4. 不要把内部工程记录当作公开产品文档。
5. 不要用源码路径解释用户操作。

## 验证结果

- 每个已发布语言都有非空 `llms.txt`。
- 每个 P0 页面有 Markdown 镜像。
- 镜像与 HTML 页面使用同一 Page ID。
- 部署验证能找到每语言 AI 索引。

## 相关页面

- [文档首页与读者分流](./index.md)
- [配置参考](./configuration-reference.md)
- [故障排查](./troubleshooting.md)