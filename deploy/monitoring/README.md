# Gatus monitoring (in-box)

The monitoring layer: Gatus runs **inside** the box and covers partial failures
(a broken app route, a dead PG/RustFS port, a certificate or domain about to
expire, a drain that stopped ticking). A whole-box or whole-line outage can only
be noticed by healthchecks.io outside the box — the two layers cannot replace
each other.

## 1. Files

| File                       | Role                                                                                                                                                                                                                                                                                    |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `gatus.yaml`               | Core config, always loaded: HTTP `/`, `/zh-cn/posts`, `/sitemap.xml`, `/admin` (303), TCP PG/RustFS, the Bark alert block (`/api/ready` lives in a fragment, next row)                                                                                                                  |
| `fragments/domain.yaml`    | TLS certificate + domain expiry, rendered only when `SITE_DOMAIN` is non-empty                                                                                                                                                                                                          |
| `fragments/drain.yaml`     | drain heartbeat external endpoint (**30m** without a push alerts; the window must cover the longest tick), rendered only when `DRAIN_HEARTBEAT_TOKEN` is non-empty                                                                                                                      |
| `fragments/app-ready.yaml` | `/api/ready` readiness probe (Bearer), **rendered only when `READY_TOKEN` is non-empty**: without the token the route answers 404 to every caller in production, and a permanent core-config endpoint would be red forever (the probe was moved out of the core config for that reason) |
| `render-config.sh`         | Assembles core + fragments into `conf.d/` (gitignored). **Content-idempotent** (writes only after `cmp`): Gatus hot-reloads on mtime every 30 s, and a no-change write would clear its in-memory state and already-triggered alerts                                                     |
| `verify-config.sh`         | Startup validation: core / full / two negative cases / hardening parameters — five assertions (including app-ready in both directions)                                                                                                                                                  |
| `compose.monitoring.yaml`  | Production overlay: pinned image, `127.0.0.1:8080`, `internal` + `edge`, `read_only`, no `depends_on: app`                                                                                                                                                                              |

Why only these three need fragments: an empty `SITE_DOMAIN` produces a
permanently red `https:///` endpoint; an external endpoint with an empty token is
rejected by Gatus outright (panic); `/api/ready` answers 404 to every caller on a
production deploy without `READY_TOKEN` (red forever). An empty
`alerting.custom.url` only warns and the provider is ignored, so the Bark block
lives permanently in `gatus.yaml` — **render gating and container env cannot
diverge into "the fragment did not render but the container has the value"**.

**Watch out:** the fragments keep the literal `${SITE_DOMAIN}`, expanded by the
**Gatus container's own env**. When `SITE_DOMAIN` is empty and `DOMAIN` is set,
`deploy/compose-prod.sh` inherits the latter and **exports the resolved value to
compose**; otherwise the rendered fragment expands to `https:///`, Gatus
validation fails with exit 2 → `restart: always` crash-loops while `up -d` still
returns 0 (monitoring silently dead).

`deploy/compose-prod.sh` is the entry point, and it calls `render-config.sh`
only before **`up` / `create`** (those two rebuild the container, so config and
env update together; `restart` / `start` do not rebuild, and `run` is called
every minute by the drain timer, where a render would trigger a pointless hot
reload). A failed render aborts the deploy (no container is started with an
empty `/config` — "green but monitoring nothing").

## 2. What is monitored

| name               | Type     | Target                           | Condition                                                                                                                    |
| ------------------ | -------- | -------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `site-home`        | HTTP     | `http://$MONITOR_APP_ADDR/`      | 200, `< 3000ms`                                                                                                              |
| `site-posts-zh`    | HTTP     | `/zh-cn/posts`                   | 200                                                                                                                          |
| `site-sitemap`     | HTTP     | `/sitemap.xml`                   | 200                                                                                                                          |
| `site-admin-guard` | HTTP     | `/admin`                         | **303** (signed-out requests must redirect to login; `ignore-redirect: true`, otherwise following the redirect shows a 200)  |
| `pg-tcp`           | TCP      | `tcp://$MONITOR_PG_ADDR`         | `[CONNECTED]`                                                                                                                |
| `rustfs-tcp`       | TCP      | `tcp://$MONITOR_RUSTFS_ADDR`     | `[CONNECTED]`                                                                                                                |
| `app-ready`        | HTTP     | `/api/ready` + Bearer            | 200 and `status == ready`; **rendered only when `READY_TOKEN` is non-empty** (fragment gating, §1)                           |
| `site-tls`         | HTTPS    | `https://$SITE_DOMAIN/`          | 200 and certificate > 720h (interval 5m / 2 failures, **hard-coded in the fragment**)                                        |
| `domain-expiry`    | HTTPS    | `https://$SITE_DOMAIN/`          | `[DOMAIN_EXPIRATION] > 336h` (every 12h, hard-coded; Gatus requires ≥ 5m)                                                    |
| `jobs-drain`       | external | the drain pushes `?success=true` | **30m** without a push alerts (the heartbeat window must cover the longest tick: job timeout 15m); **not wired yet**, see §8 |

Intervals and thresholds for HTTP/TCP (including `app-ready`) come from
`MONITOR_INTERVAL` (default `30s`), `MONITOR_FAILURE_THRESHOLD` (default `3`) and
`MONITOR_SUCCESS_THRESHOLD` (default `2`); with the defaults a failure is
confirmed in about 90 s. **The two domain checks ignore these three variables** —
their thresholds live in `fragments/domain.yaml`; change the file to change the
certificate window.

Checks go straight to `app:3000`, not through the public domain: Caddy,
certificate and DNS are covered by `site-tls`; the in-box checks only answer
"does the app process still respond correctly on its routes". `/api/ready` must
stay internal: `deploy/Caddyfile` already carries `respond /api/ready* 404` and
adds the path to `log_skip` (the URI carries a Bearer and must not reach the
access log); Gatus' `app-ready` calls it only from inside the network, never
through the public edge.

## 3. Deployment

```bash
# Production (compose-prod.sh renders conf.d before up/create and validates that BARK_URL is https)
deploy/compose-prod.sh up -d gatus

# Manual / troubleshooting: the explicit -f list, but render first (conf.d is
# gitignored and absent on a new machine). Three files are enough for gatus;
# compose-prod.sh adds the Sentinel overlay.
bash deploy/monitoring/render-config.sh deploy/monitoring/conf.d
docker compose --project-directory . -f compose.yaml -f compose.prod.yaml \
  -f deploy/monitoring/compose.monitoring.yaml up -d gatus
```

The UI binds to host `127.0.0.1:8080` only (no authentication): reach it through
an SSH tunnel and never expose it (`tailscale serve` is out of scope — a bare
loopback bind is not reachable by tailnet peers). Note that this isolates the
public internet only — Gatus sits on both `internal` and `edge`, so other
containers can still reach `gatus:8080` directly (the app shares that network);
do not treat it as host-only either.

The manual path must also run `render-config.sh`: every monitoring env
validation (`BARK_URL` scheme/charset, `SITE_DOMAIN`, the drain token,
`READY_TOKEN`) lives in that script, the single entry point; skipping it and
running `docker compose up` directly reuses whatever `conf.d` was left behind.

After changing a monitoring variable in `.env`, run `up -d` (only a rebuild
picks up the new env); `restart` does not rebuild the container, so the old env
stays in effect.

Rollback: stop the `gatus` container; the Kuma container and the `kuma_data`
volume stay untouched until the cutover (§9).

## 4. Alerts: Bark

`alerting.custom` in `gatus.yaml` uses Gatus' custom provider to POST to
`BARK_URL`. The payload has three fields only:

```json
{ "title": "TRIGGERED web-lair", "body": "site-home — 首页不可用", "group": "web-lair" }
```

- `[ALERT_TRIGGERED_OR_RESOLVED]` → `TRIGGERED` / `RESOLVED` (recovery
  notifications, `send-on-resolved: true`)
- Contains no endpoint URL, error stack, token, visitor IP or page content.
- **Exactly one URL form**: `https://<bark-server>/<DEVICE_KEY>` (the key is in
  the path). Bark's `POST /push` needs `device_key` in the request body, and this
  config's body has no such field, so do not write `.../push`. `BARK_URL` must be
  `https://` and contain no whitespace, quotes, backslashes or `$`: these checks
  live in `render-config.sh` (the single entry point; `up`/`create` and the
  manual path above all run it). A local mock over http requires
  `BARK_ALLOW_INSECURE=1` explicitly; never set it in production.
- **Logs carry the key**: when a send fails, Gatus prints the Go `url.Error` into
  the container log, shaped like `Post "https://api.day.app/<KEY>": ...`. Treat
  `docker logs gatus` as credential-bearing — never paste it into an issue or
  notes as is; redact first with
  `sed -E 's#(https?://[^/]+/)[A-Za-z0-9]+#\1<redacted>#g'`.
- **`BARK_URL` unset** = the provider is ignored (one startup line,
  `Ignoring provider=custom`); checks still run and state is still recorded,
  nothing is **sent**.
- One incident sends **one message per failed endpoint**: with every endpoint
  down (whole-box network loss) that is 6 by default, 8 with `SITE_DOMAIN`, 9
  with `READY_TOKEN`, 10 once drain is wired; a typical app fault hits only 4–5
  (HTTP routes + possibly TLS) while the two TCP checks stay green. Gatus does
  no cross-endpoint deduplication and has no reminder re-send by default
  (`minimum-reminder-interval` is unset). If that gets too noisy, remove
  `alerts` from the redundant endpoints first (sitemap / posts can be read from
  the UI) instead of adding another gateway layer.

The email fallback is not implemented (Gatus' email provider needs SMTP
credentials; later phase). Today there is a single channel, and without
`BARK_URL` the setup is "UI only".

## 5. Environment variables to set or replace

Written in `.env` (`chmod 600`); `.env.example` carries a same-named placeholder:

| Variable                    | Required       | When unset             | Notes                                                                                                                                                              |
| --------------------------- | -------------- | ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `BARK_URL`                  | after go-live  | log only               | `https://<bark>/<DEVICE_KEY>`; **secret**, and it appears in docker inspect / compose config / gatus logs                                                          |
| `SITE_DOMAIN`               | with a domain  | TLS/domain checks off  | bare hostname, no scheme; when empty and `DOMAIN` is set, compose-prod **inherits DOMAIN and exports it to the container** (not just a hint)                       |
| `DRAIN_HEARTBEAT_TOKEN`     | once wired     | heartbeat endpoint off | random string (`[A-Za-z0-9._~+/=-]`); the drain sends it as Bearer                                                                                                 |
| `READY_TOKEN`               | before go-live | ready endpoint off     | Bearer for `/api/ready`; `zz-app-ready.yaml` is rendered only when non-empty (without the token the route 404s in production; with a wrong value it answers 401)   |
| `MONITOR_APP_ADDR`          | no             | `app:3000`             | override for a local mock                                                                                                                                          |
| `MONITOR_PG_ADDR`           | no             | `db:5432`              | same                                                                                                                                                               |
| `MONITOR_RUSTFS_ADDR`       | no             | `rustfs:9000`          | same                                                                                                                                                               |
| `MONITOR_INTERVAL`          | no             | `30s`                  | HTTP/TCP check interval                                                                                                                                            |
| `MONITOR_FAILURE_THRESHOLD` | no             | `3`                    | consecutive failures before an alert                                                                                                                               |
| `MONITOR_SUCCESS_THRESHOLD` | no             | `2`                    | consecutive successes before recovery                                                                                                                              |
| `GATUS_LOG_LEVEL`           | no             | `INFO`                 | `DEBUG` while debugging (widens the log exposure of §4)                                                                                                            |
| `HC_DEADMAN_URL`            | healthchecks   | ping skipped           | **wired**: `deploy/systemd/web-lair-deadman.service` prefers it and falls back to `DEADMAN_PING_URL`                                                               |
| `HC_BACKUP_URL`             | no             | ping skipped           | **no consumer (reserved)**: the backup success ping is sent from `BACKUP_PING_URL` in `deploy/backup.env` (Backrest `SNAPSHOT_END` hook); do not put the UUID here |

Generate tokens with `openssl rand -hex 32`. `BARK_URL` / `*_TOKEN` are injected
as env and therefore appear in `docker inspect` and `docker compose config`
output (an accepted trade-off); before pasting either, extract only the fields
you need. No value ever goes into git or an image.

Monitoring variables are validated only in `render-config.sh` (i.e.
`up`/`create`); `run` (the drain, every minute) and `restart` are no longer
blocked by a monitoring config error. The flip side: **after changing a
monitoring env value only `up -d` applies and validates it** — `restart` neither
re-renders nor rebuilds the container.

## 6. Validation

```bash
# Locally (run directly; there is no heavy.sh in the repo — that is the global
# lock wrapper in the author's coordination directory)
bash deploy/monitoring/verify-config.sh

# If it runs in parallel with build/check/vitest, go through your environment's
# global lock first.

# CI (GitHub Actions; ubuntu-latest ships docker/curl)
- name: Gatus config
  run: bash deploy/monitoring/verify-config.sh
- name: .env.example must stay empty
  # The template is committed; real values go only into .env (mode 600). The
  # pattern matches a non-empty quoted value; empty placeholders do not count.
  run: |
    ! grep -nE '^(BARK_URL|DRAIN_HEARTBEAT_TOKEN|READY_TOKEN|HC_DEADMAN_URL|HC_BACKUP_URL)="[^"]+"' .env.example
```

The script asserts five things (each one can really fail):

1. **Core** (all three fragments off): `/health` 200,
   `Validated 6 endpoints / 0 external endpoints`,
   `Ignoring provider=custom due to error=url not set` (empty `BARK_URL` = log
   only), and no `endpoint=app-ready` in the log (not rendered without
   `READY_TOKEN`);
2. **Full** (domain + drain + app-ready + non-empty `BARK_URL`): `/health` 200,
   `Validated 9 endpoints / 1 external endpoints`, `configuredProviders=[custom]`,
   and `endpoint=app-ready;` present (`/api/ready` must really be monitored once
   the token is set);
3. **Negative A**: an endpoint without `url` → **exit 2**, and the log contains
   `you must specify an url`;
4. **Negative B**: the drain fragment present with an empty token → **exit 2**,
   and `must specify a token`;
5. Both positive starts use `--read-only --cap-drop ALL --tmpfs /tmp` and
   `GATUS_LOG_LEVEL=INFO`, matching the hardening and log level of the production
   compose file.

The image tag's single source is `compose.monitoring.yaml` (the script `sed`s
out `image:`; `GATUS_IMAGE` overrides it explicitly). The full case's
`SITE_DOMAIN=example.com` makes Gatus issue a real TLS/RDAP request, so that case
needs outbound network; use `SKIP_FULL=1` offline.

## 7. healthchecks (out of the box)

Nothing in this repository provisions the healthchecks.io checks; the operator
creates them. The convention below is what the env vars mean — real UUIDs go
into env, and an unset variable always skips the ping:

| check   | Meaning                       | Period / grace | Env                            | Consumer                                                                                |
| ------- | ----------------------------- | -------------- | ------------------------------ | --------------------------------------------------------------------------------------- |
| deadman | the box is alive (timer ping) | 5m / 5m        | `HC_DEADMAN_URL`               | `deploy/systemd/web-lair-deadman.service` (preferred; falls back to `DEADMAN_PING_URL`) |
| backup  | last night's backup succeeded | 1d / 6h        | `BACKUP_PING_URL` (backup.env) | `deploy/backup/hook-snapshot-end.sh` (Backrest `SNAPSHOT_END`)                          |

- Both checks need **email + Bark** notifications configured on the healthchecks
  side; it is the only channel that can make noise when the whole box is dead,
  so do not rely on in-box Gatus alone. Gatus itself runs from a scratch image
  with no shell, so it cannot get a Docker healthcheck — its own death is only
  noticed by the deadman here.
- Wiring status and the cutover window are tracked in the operator's
  coordination notes (outside this repository).

## 8. Drain heartbeat (not wired yet)

Contract:

```bash
curl -fsS -X POST -H "Authorization: Bearer $DRAIN_HEARTBEAT_TOKEN" \
  "http://127.0.0.1:8080/api/v1/endpoints/web-lair_jobs-drain/external?success=true&duration=1s"
```

Current state: `jobs/drain.ts` still sends a plain **GET** to
`JOBS_HEARTBEAT_URL` (Kuma push shape); it carries no Bearer and does not use
this POST. So:

- **Do not set `DRAIN_HEARTBEAT_TOKEN`** before the drain is changed to POST
  (or the curl above is appended to a successful exit of the systemd
  `web-lair-drain.service`);
- once set, **30 minutes** without a push alerts (the window covers the longest
  tick; 5m would false-alarm on a healthy slow tick) — that is correct dead-man
  behaviour, not a bug.

Wiring is tracked in the operator's coordination notes (to be done together with
the Kuma shutdown).

## 9. Kuma exit (not executed)

Kuma is still in `compose.prod.yaml` (`127.0.0.1:3001` + the `kuma_data`
volume). Deleting it is a **cutover** action. The order must not be reversed —
**prove the new channel makes noise first, then silence the old one**:

1. With Kuma notifications still on, set `BARK_URL` and cause one real failure;
   confirm the device receives `TRIGGERED` and `RESOLVED` (duplicates are
   expected at this stage);
2. disable every Kuma notification (it keeps observing, but no longer notifies);
3. stop Kuma and soak for 24 h;
4. only then delete the `kuma` service and the `kuma_data` volume (historical
   monitoring data is lost; acceptable).

Tracked in the operator's coordination notes.

## 10. Known boundaries

- Gatus is in the box: a dead box, a dropped network or a dead Docker daemon
  raises nothing — that is healthchecks' job.
- Gatus' own crash loop (bad config, bad token) is only noticed by the
  out-of-box deadman; the container has no healthcheck (the scratch image has no
  shell).
- `pg-tcp` / `rustfs-tcp` prove that the port accepts, not that the service
  works; availability is covered by the app-side `/api/health`, `/api/ready` and
  the backup gates.
- `domain-expiry` depends on outbound RDAP/WHOIS and a real domain; not rendered
  without one.
- Recovery notifications (`RESOLVED`) are sent only when Gatus itself observes
  consecutive successes; a Gatus restart (including a hot reload) clears
  triggered alerts, so a recovery during the restart is not re-sent.
- The `/admin` **303** is guaranteed by the app (`redirect(303, …)` in
  `authz.ts`), but has so far only been verified against a mock (the mock always
  answers 303); the first `curl -i /admin` on the real stack should be re-checked
  as a go-live item.
