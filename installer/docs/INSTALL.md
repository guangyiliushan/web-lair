# web-lair 安装指南

> 目标主机：Ubuntu 24.04 LTS / Debian 12（Docker CE），Rocky 9（Podman rootful + Quadlet）

## 快速安装

```bash
# 1. 下载安装器（从 GitHub Release）
curl -fsSL -o web-lair-installer https://github.com/<owner>/<repo>/releases/download/installer-v0.1.0/web-lair-installer-linux-amd64
chmod +x web-lair-installer && sudo mv web-lair-installer /usr/local/bin/

# 2. 宿主体检
web-lair-installer preflight

# 3. 准备 answers.json
web-lair-installer plan --answers answers.json --app-dir /srv/web-lair/app
# 输出 planHash —— 记下来

# 4. 执行安装（特权：sudo）
sudo web-lair-installer apply \
  --answers answers.json \
  --expect-plan-hash <planHash> \
  --data-dir /srv/web-lair \
  --app-dir /srv/web-lair/app

# 5. 验证
# state.json 由特权 apply 写入（0600），status/doctor/collect 需要 sudo。
sudo web-lair-installer status --data-dir /srv/web-lair --json
curl -s http://127.0.0.1:3000/api/health
sudo web-lair-installer verify   --answers /srv/web-lair/answers.json   --app-dir /srv/web-lair   --data-dir /srv/web-lair --json

# 配置变化后重跑同一台 installed 主机（不会新建 install_id）
sudo web-lair-installer apply --op reconfigure   --answers /srv/web-lair/answers.json   --expect-plan-hash <planHash>   --app-dir /srv/web-lair   --data-dir /srv/web-lair
```

## 前置条件

| 检查 | 命令 | 安装器代码 |
|---|---|---|
| Docker CE | `docker version` | PF-02 |
| cgroup v2 | `cat /sys/fs/cgroup/cgroup.controllers` | PF-03 |
| uid/gid 1000 | `getent passwd 1000` | PF-04 |
| 端口 80/443 空闲 | `ss -tlnp sport = :80` | PF-05 |
| DNS 解析 | `dig +short <domain>` | PF-06 |
| 磁盘 ≥ 20 GiB | `df -h /srv` | PF-07 |
| AppArmor | `cat /sys/module/apparmor/parameters/enabled` | PF-08 |
| NTP 同步 | `timedatectl show --property=NTPSynchronized` | PF-10 |

详见 `deploy/RUNBOOK.md`。

## secrets

安装器自动生成 contract 标记的 required+sensitive 键（POSTGRES_PASSWORD、
BETTER_AUTH_SECRET 等），写入 `.env` 托管块（0600）。密钥值永不出现在
answers.json、事件流、回执或支持包中——仅记录名称 + sha256 前缀。

已有 secrets？在 `.env` 托管块内填入非空值即可——安装器保留已有值不覆盖。

## SMTP

先跳过（默认）：邮件功能延后，管理界面可随时补配。
已有外部 SMTP：`external.smtp.mode=external` + 主机/端口/密钥名。
自部署 SMTP：`components` 勾选 `smtpd`（额外组件，启用前请确认）。

## 升级

```bash
sudo web-lair-installer upgrade --to <tag|digest> --schema-current X --schema-target Y \
  --answers answers.json --app-dir /srv/web-lair --data-dir /srv/web-lair
```

前置：restic 最近快照非空（备份门禁）。

## 卸载

```bash
sudo web-lair-installer uninstall --confirm --data-dir /srv/web-lair
# 默认保留 PG 卷 / DATA_DIR / 备份；仅删容器 + 安装器 state
```

## 错误码

| 码 | 含义 | 常见原因 |
|---|---|---|
| 0 | ok | |
| 1 | unexpected | panic/未分类错误 |
| 2 | 配置 | 参数/文件缺失或格式错 |
| 3 | 冲突 | planHash 不匹配 / 端口占用 / 已有安装冲突 |
| 4 | 探针失败 | 宿主体检必需项不通过 |
| 5 | 执行失败 | compose up / 迁移 / 拉取失败（含中止后） |
| 6 | 验证失败 | install verify 必需项不通过 |
| 7 | 锁冲突 | 另一个安装/操作正在运行 |

详细错误码 `WL-<area>-<n>` 见 `deploy/RUNBOOK.md`。
