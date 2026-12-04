# web-lair installer

目标 Linux 主机（Ubuntu 24.04 / Debian 12 · Docker，Rocky 9 · Podman/Quadlet，kind · Helm external-only）的安装器：
一条命令到首页，完整生命周期（install / verify / upgrade / rollback / repair / uninstall / restore / status / plan / doctor / collect），
CLI + TUI + 独立 GUI 三前端共享一个 core。

架构决策：不建决策文档；决策只以代码/测试/schema 约束表达（无 IR / 无 Web UI / 双二进制 / 三源状态 / pkexec+planHash / Fyne 选型）。

## 状态（v2 计划执行中）

- ✅ 内核与契约：API schema 冻结（`internal/api`，planHash 承诺 + control-dir 协议）、Fyne 原型脚手架 + IPC 协议自检、HTML 流程原型（仓库外 scratch）
- ✅ 引擎 + CLI：contract loader（schema 校验）、组件表（compose 为真值）、probes、plan/exec、state/journal/lock、receipt、doctor、collect、verify、upgrade/rollback/repair/restore/uninstall
- ✅ TUI：10 步向导 + 体检/续跑/暂停中止；终端视觉终验通过（UTF-8 xterm 截图）
- ✅ GUI：10 步 + 守卫导航/双语/无障碍暗色主题；Xvfb 截图终验通过（桌面 polkit 实测待 VM）
- ✅ Quadlet / Helm：compose-go 派生 + 真实 golden；chart lint/template/kubeconform 通过（migrations 开关修复）
- ✅ 主机 systemd 单元：drain/deadman 安装/启用，回执含文件指纹；upgrade/uninstall 容错旧安装
- ✅ 预检/修复：Docker CE×Podman 冲突警告 + `repair --check docker-ce-conflict`（终端键入 YES，默认拒绝）
- ✅ GUI pkexec 失败降级提示（无 polkit agent → 提示 sudo/TUI）
- ✅ GUI 外部服务：PG/S3 内置/外部 + SMTP 外部/禁用，测试连接（svcprobe），secrets 文件 0600 校验并透传 apply
- ✅ GUI 管理模式：状态卡/体检/验证/收集/重配置/修复/卸载（同一摘要→确认→进度→回执外壳）；升级/回滚/恢复预留并说明
- ✅ GUI 执行体验：进度条/ETA/停滞解释、结构化错误卡（重试/复制诊断）、关窗拦截、日志折叠、Enter/Esc
- ✅ 主题 `--theme light|dark|system`（默认 system），两套调色板 APCA/WCAG 达标，非纯黑白防 halation
- ✅ 无障碍：键盘 Enter/Esc 全流程、状态 ✓/⚠/✗ 非纯色、200% 缩放截图验证不截断；已知限制——Fyne a11y/读屏能力有限（AT-SPI 基础），主按钮 ≈36px（AA 达标，AAA 44px 待主题高度支持）
- ✅ core `receipt --data-dir --json`（只读回执）+ apply `--yes`（GUI 对话框确认后跳过终端键入）
- ⏳ 未实现：CI 实跑、崩溃矩阵 full、VM 矩阵（Ubuntu/Rocky/Debian）、升级路径实测、第二操作员盲装、SUS 测试

## 开发

```bash
cd installer
go test ./...        # 全部单元测试（无需 Docker）
go run ./cmd/web-lair-installer --help
```

依赖：Go 1.26+。仅 `cobra` / `yaml.v3` / `jsonschema` 三个第三方依赖；core 二进制无 GUI 库。

## CLI（headless 全量，全部支持 --json）

```text
web-lair-installer preflight [--secrets-file F] [--json]  # 宿主体检 + external probes，exit 4 = 必需项失败
web-lair-installer plan --answers a.json [--json]    # 纯预览：输出 plan + planHash
web-lair-installer apply --answers a.json --expect-plan-hash H --data-dir D [--control-dir C] [--secrets-file F] [--json]
                                                     # 特权：pkexec/sudo；root 下重推导 plan，hash 不符 exit 3
sudo web-lair-installer status --data-dir D [--json] # state.json 是 root 0600
web-lair-installer verify --answers a.json --app-dir A [--json]   # 容器内 10 项自检，exit 6 = 失败
sudo web-lair-installer doctor [--answers a.json] [--secrets-file F] [--app-dir A] [--data-dir D] [--json]
sudo web-lair-installer upgrade --to <tag|digest> --schema-current X --schema-target Y …   # 预览
sudo web-lair-installer rollback --to <tag|digest> …      # 拒绝 schema 降级（只能向前修复）
sudo web-lair-installer repair --check <code> [--confirm] # dry-run 默认；破坏性需确认
sudo web-lair-installer restore --snapshot S --secrets-match --target-empty --schema-current X --schema-target Y …
sudo web-lair-installer uninstall [--confirm]             # 默认保留数据
sudo web-lair-installer collect --data-dir D --out bundle.zip   # 支持包（无 secret）
web-lair-installer tui [--secrets-file F] [--control-dir C]  # 10 步 TUI；sudo 整体 root
```

退出码：`0` ok · `1` unexpected · `2` 配置 · `3` 冲突（含 planHash 不匹配）· `4` 探针/体检失败 · `5` 执行失败（含中止后）· `6` 验证失败。

## 安全模型

- apply 不读预览文件：特权进程从 `--answers` 重新推导 plan，与用户预览时看到的
  `--expect-plan-hash` 比对，不一致即拒绝（exit 3）。
- 事件流：特权进程 stdout 输出 `installer.event/v1` JSONL（pkexec 透传）。
- 暂停/中止：用户所有的 control-dir（`--control-dir`）内 `pause` / `abort` 标记文件，
  root 进程步间轮询；abort = 完成当前原子步后停止，journal 续跑。
- 特权动作白名单 + argv，无 shell；secrets 只写不读，回执/支持包零值。
- 离线镜像可在 Answers 的 `offlineImages` 里指定 `component/tar/digest`；apply 执行 `docker load` 后校验 digest。

## 布局

```
cmd/web-lair-installer/   CLI（cobra）
cmd/web-lair-installer-gui/ Fyne GUI（Linux pkexec 调 core）
internal/gui/             10 步向导/管理界面（Icon.png = src/lib/assets/mix.svg 栅格化，作窗口图标 + 头部标识）
internal/api/             版本化契约（State/Answers/Plan/Event/Receipt/Verify + schema.json + zh/en 字符串表）
internal/model/           组件表（compose 文件 = 服务图真值）
internal/contract/        deploy/contract.json 加载 + schema/交叉校验
internal/probe/           宿主体检（PF-01..10，效果可注入）
internal/plan/            plan 构建 + .env 托管块（幂等）
internal/exec/            argv 白名单执行器 + 步进器（control-dir）
internal/state/           state.json / journal.jsonl / lock（原子写）
internal/lifecycle/       upgrade/rollback/repair/restore/uninstall 计划 + 门禁
internal/apply/           特权层：env/secrets 渲染、write/delete 步、状态机、回执
internal/verify/          install-verify/v1 解析（应用侧 10 项自检）
internal/engine/          安装状态机 Transport（CLI/TUI/GUI 共用）
internal/svcprobe/        外部服务真实探针（PG/S3/SMTP）
internal/doctor/          doctor 组合视图
internal/receipt/         install-report/v1
internal/collect/         支持包（zip，零 secret）
testdata/answers.json     示例 answers（占位路径）；本机 answers-*.json 不入库
```

## 错误码 → RUNBOOK 锚点

| 检查 | 锚点 |
|---|---|
| 容器运行时 | `deploy/RUNBOOK.md` §10 `install/docker` |
| cgroup v2 | `install/cgroup` |
| uid/gid 1000 | `install/user` |
| DNS | `install/dns` |
| 磁盘 | `install/disk` |
| 时钟 | `install/clock` |
| keyring 不匹配（restore/upgrade） | `install/keys` |
| 手动部署路径 | `install/first-deploy` |
