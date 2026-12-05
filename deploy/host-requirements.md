# Host requirements (web-lair)

What the machine must provide before the first `deploy/compose-prod.sh up`.
These requirements are deliberately **not** part of `deploy/contract.json`: the
contract promises only what runs inside the containers. Procedures live in
`deploy/RUNBOOK.md`, edge configuration in `deploy/EDGE.md`, and the image's own
promises (user, port, entrypoint, migration entry) in `deploy/contract.json`.

## Requirements

| #   | Item                    | Requirement                                                                                                                                                                                                                                                                                                                                                                                            | Check                                            |
| --- | ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------ |
| 1   | OS                      | Ubuntu 24.04 LTS, 64-bit, `x86_64` or `arm64`. Docker publishes packages for both; other distributions are untested.                                                                                                                                                                                                                                                                                   | `lsb_release -ds && getconf LONG_BIT`            |
| 2   | Runtime                 | Docker Engine with the compose **v2** plugin (`docker compose`; `docker-compose` v1 is end-of-life). `deploy/compose-prod.sh` shells out to `docker compose` with an explicit `-f` list.                                                                                                                                                                                                               | `docker version && docker compose version`       |
| 3   | cgroup                  | cgroup v2 (the Ubuntu 24.04 default). `system.resources` reads `memory.max`/`memory.current`; on cgroup v1 the memory metric reports "not observable" instead of alerting.                                                                                                                                                                                                                             | `stat -fc %T /sys/fs/cgroup` → `cgroup2fs`       |
| 4   | Deploy user             | uid/gid `1000:1000`, the same identity as the image `node` user (contract `image.user`). `${DATA_DIR}` and `${BACKUP_DIR}` are bind-mounted; another host uid cannot write them.                                                                                                                                                                                                                       | `id -u && id -g`                                 |
| 5   | Time                    | NTP-synchronised clock — TLS validity, TOTP and database timestamps all depend on it.                                                                                                                                                                                                                                                                                                                  | `timedatectl` → `System clock synchronized: yes` |
| 6   | Public ports            | `80/tcp` and `443/tcp`, plus `443/udp` when HTTP/3 is wanted. Nothing else listens on a public interface.                                                                                                                                                                                                                                                                                              | `ss -lntp \| grep -E ':(80\|443)\b'`             |
| 7   | Loopback ports          | Kuma `3001`, Gatus `8080` and Backrest `9898` bind to `127.0.0.1` (SSH tunnel) or the tailnet only. With the bundled Caddy the app publishes no host port; the installer's existing-edge topology publishes it on host loopback (port `3000`) only.                                                                                                                                                    | `ss -lntp \| grep -E ':(3001\|8080\|9898)\b'`    |
| 8   | DNS and TLS             | `${DOMAIN}` resolves to the box (`A`/`AAAA`). Grey-cloud / DNS-only while Caddy issues certificates over HTTP-01; an orange-cloud proxy needs an Origin CA certificate or DNS-01 (see `deploy/EDGE.md`).                                                                                                                                                                                               | `dig +short "$DOMAIN"`                           |
| 9   | Disk                    | A manual deploy builds the app image on the box, and every box stages a `pg_dump` under `${BACKUP_DIR}` before restic uploads it. Measured on 2026-11-15 on a development machine, not a release runner: a 251 MB image and a 640 MB in-container app tree (`deploy/image-size-baseline.json`); leave room for those, the BuildKit cache and one full dump. `system.resources` warns at 85% per mount. | `df -h / /srv`                                   |
| 10  | Memory                  | Manual deploys only: the local build gate is ≤ 4 GB peak RSS; over it, build elsewhere and load the image. The gate itself is in `deploy/RUNBOOK.md`.                                                                                                                                                                                                                                                  | `/usr/bin/time -v` on the build                  |
| 11  | In containers, not host | PostgreSQL 18 (`postgres:18`), Valkey, RustFS and the app run as compose services; the host needs no Node, pnpm or database packages.                                                                                                                                                                                                                                                                  | `—`                                              |
| 12  | Outbound network        | The image registry — GHCR with a `read:packages` credential when the installer pulls the published image; a manual deploy pulls only the base images — plus ACME, the restic repository endpoint, and the enabled notification providers (SMTP, Bark, webhooks).                                                                                                                                       | `curl -sI https://ghcr.io/v2/`                   |
| 13  | Security modules        | Ubuntu AppArmor defaults suffice; SELinux is not enabled on the target distribution, so bind mounts need no `:z`/`:Z` labels. RHEL/Fedora/Podman and OpenShift arbitrary UIDs are out of scope.                                                                                                                                                                                                        | `aa-status` (no SELinux policy expected)         |

## Not required

- A host PostgreSQL, Node or pnpm installation, or a Docker socket inside the app
  container — `BACKUP_PG_MODE=local` runs `pg_dump` inside Backrest on purpose.
- A host login to GHCR for the app image: the installer pulls with a per-command
  `read:packages` credential (`installer.pullCredential`), never into the app.
- Windows, macOS or WSL hosts; FIPS mode; multi-host and HA topologies.
- Tailscale specifically: the reference deployment reaches the loopback-only
  UIs through an SSH tunnel over the tailnet, but any tunnel or VPN works.
- Swap tuning: the app container gets whatever memory the host gives it, and no
  behaviour depends on swap.

## If a check fails

Fix the host, not the contract. The failure modes that look like application
bugs but are host problems: uid ≠ 1000 (permission denied on `${DATA_DIR}`), an
unsynchronised clock (TOTP and TLS fail), a blocked port 80 (the ACME
challenge fails), cgroup v1 (the memory metric disappears from
`system.resources`).

## References

- Docker Engine on Ubuntu (supported releases and architectures):
  <https://docs.docker.com/engine/install/ubuntu/>
- Caddy automatic HTTPS (HTTP-01 and DNS-01):
  <https://caddyserver.com/docs/automatic-https>
- Cloudflare Origin CA (origin certificates behind the orange cloud):
  <https://developers.cloudflare.com/ssl/origin-configuration/origin-ca/>
- `timedatectl` (systemd man page):
  <https://www.freedesktop.org/software/systemd/man/latest/timedatectl.html>
