# web-lair installation guide

> Target hosts: Ubuntu 24.04 LTS / Debian 12 (Docker CE), Rocky 9 (Podman rootful + Quadlet)

## Quick install

```bash
# 1. Download the installer (from the GitHub Release)
curl -fsSL -o web-lair-installer https://github.com/<owner>/<repo>/releases/download/installer-v0.1.0/web-lair-installer-linux-amd64
chmod +x web-lair-installer && sudo mv web-lair-installer /usr/local/bin/

# 2. Host preflight
web-lair-installer preflight

# 3. Prepare answers.json
web-lair-installer plan --answers answers.json --app-dir /srv/web-lair/app
# Prints the planHash — write it down

# 4. Apply (privileged: sudo)
sudo web-lair-installer apply \
  --answers answers.json \
  --expect-plan-hash <planHash> \
  --data-dir /srv/web-lair \
  --app-dir /srv/web-lair/app

# 5. Verify
# state.json is written by the privileged apply (0600); status/doctor/collect need sudo.
sudo web-lair-installer status --data-dir /srv/web-lair --json
# Health check: the app publishes no host port with the bundled edge — use the
# public domain. Only the existing-edge topology exposes it on host loopback.
curl -fsS https://<domain>/api/health            # bundled edge (Caddy in the stack)
curl -fsS http://127.0.0.1:3000/api/health       # existing-edge topology only
sudo web-lair-installer verify --answers /srv/web-lair/answers.json --app-dir /srv/web-lair/app --data-dir /srv/web-lair --json

# Re-apply on an installed host after a configuration change (keeps the same install_id)
sudo web-lair-installer apply --op reconfigure --answers /srv/web-lair/answers.json --expect-plan-hash <planHash> --app-dir /srv/web-lair/app --data-dir /srv/web-lair
```

`--app-dir` is the repository checkout (the directory that contains `deploy/`),
not the install target; the install paths come from `answers.json`
(`paths.appDir`, `paths.dataDir`, `paths.backupDir`).

## Prerequisites

| Check               | Command                                                       | Installer code |
| ------------------- | ------------------------------------------------------------- | -------------- |
| Docker CE           | `docker version`                                             | PF-02          |
| cgroup v2           | `cat /sys/fs/cgroup/cgroup.controllers`                     | PF-03          |
| uid/gid 1000        | `getent passwd 1000`                                         | PF-04          |
| Ports 80/443 free   | `ss -tlnp sport = :80`                                       | PF-05          |
| DNS resolves        | `dig +short <domain>`                                        | PF-06          |
| Disk ≥ 20 GiB       | `df -h /srv`                                                 | PF-07          |
| AppArmor            | `cat /sys/module/apparmor/parameters/enabled`                | PF-08          |
| NTP synchronised    | `timedatectl show --property=NTPSynchronized`                | PF-10          |

Details: `deploy/RUNBOOK.md`.

## Secrets

The installer generates the contract's required + sensitive keys
(`POSTGRES_PASSWORD`, `BETTER_AUTH_SECRET`, …) and writes them into a managed
`.env` block (mode 0600). Secret values never appear in `answers.json`, the
event stream, receipts or support bundles — only names and sha256 prefixes are
recorded.

Already have secrets? Fill the non-empty value into the managed `.env` block;
the installer keeps existing values and never overwrites them.

## SMTP

Skip it first (default): mail is deferred and can be configured later in the
admin UI at any time.

- Existing external SMTP: `external.smtp.mode=external` plus host, port and the
  secret name.
- Self-hosted SMTP: tick `smtpd` under `components` (an extra component; confirm
  before enabling it).

## Upgrade

```bash
sudo web-lair-installer upgrade --to <tag|digest> --schema-current X --schema-target Y \
  --answers answers.json --app-dir /srv/web-lair/app --data-dir /srv/web-lair
```

Precondition: the latest restic snapshot is non-empty (backup gate).

## Uninstall

```bash
sudo web-lair-installer uninstall --confirm --data-dir /srv/web-lair
# By default the PG volume / DATA_DIR / backups are kept; only the containers and
# the installer state are removed.
```

## Exit codes

| Code | Meaning           | Common cause                                                     |
| ---- | ----------------- | ---------------------------------------------------------------- |
| 0    | ok                |                                                                  |
| 1    | unexpected        | panic / unclassified error                                       |
| 2    | configuration     | missing or malformed argument / file                             |
| 3    | conflict          | planHash mismatch / port in use / an existing install conflicts  |
| 4    | probe failure     | a required host preflight item did not pass                      |
| 5    | execution failure | compose up / migration / pull failed (including after an abort)  |
| 6    | verification      | a required install-verify item did not pass                      |
| 7    | lock conflict     | another install or operation is running                          |

Detailed `WL-<area>-<n>` codes: `deploy/RUNBOOK.md` §9.
