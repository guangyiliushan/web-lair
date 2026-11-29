# Install contract

`deploy/contract.json` is the machine-readable install contract and
`deploy/contract.schema.json` validates its structure. This page is its human view:
everything between the markers below is generated, everything outside them is hand-written.

<!-- BEGIN GENERATED: contract-tables -->

### Versions

| field           | value |
| --------------- | ----- |
| schemaVersion   | 1     |
| contractVersion | 1.0.0 |

### Image

| field         | value                             |
| ------------- | --------------------------------- |
| repository    | `ghcr.io/guangyiliushan/web-lair` |
| platforms     | `linux/amd64`, `linux/arm64`      |
| user          | `1000:1000`                       |
| port          | 3000                              |
| digest pinned | yes                               |

### Environment

`required` means the installer must produce a non-empty value; `sensitive` means the
value is a credential or capability URL and must not reach logs or receipts.
`enforcedBy: boot` fails the process at startup, `feature` disables one feature,
`installer` is generated during installation, `optional` has a working default.

#### compose layer (40)

| name                         | required | sensitive | lifecycle       | enforced by | derived from | derived to     |
| ---------------------------- | -------- | --------- | --------------- | ----------- | ------------ | -------------- |
| `POSTGRES_USER`              | yes      | no        | install         | installer   | -            | `DATABASE_URL` |
| `POSTGRES_PASSWORD`          | yes      | yes       | install+upgrade | installer   | -            | `DATABASE_URL` |
| `POSTGRES_DB`                | yes      | no        | install         | installer   | -            | `DATABASE_URL` |
| `DATA_DIR`                   | no       | no        | install+upgrade | optional    | -            | -              |
| `OWNER_EMAIL`                | no       | no        | install         | installer   | -            | -              |
| `OWNER_PASSWORD`             | no       | yes       | install         | installer   | -            | -              |
| `RUSTFS_ENDPOINT`            | no       | no        | runtime         | optional    | -            | -              |
| `RUSTFS_ACCESS_KEY`          | no       | yes       | install+upgrade | optional    | -            | -              |
| `RUSTFS_SECRET_KEY`          | no       | yes       | install+upgrade | optional    | -            | -              |
| `RUSTFS_BUCKET`              | no       | no        | runtime         | optional    | -            | -              |
| `DOMAIN`                     | yes      | no        | install         | installer   | -            | -              |
| `ACME_EMAIL`                 | yes      | no        | install         | installer   | -            | -              |
| `APP_IMAGE`                  | no       | no        | install+upgrade | optional    | -            | -              |
| `WHISPER_MODEL`              | no       | no        | runtime         | optional    | -            | -              |
| `WHISPER_BUILD_PROXY`        | no       | no        | install         | optional    | -            | -              |
| `DEADMAN_PING_URL`           | no       | yes       | install+upgrade | installer   | -            | -              |
| `ALERT_WEBHOOK_URL`          | no       | yes       | runtime         | optional    | -            | -              |
| `BARK_URL`                   | no       | yes       | runtime         | optional    | -            | -              |
| `SITE_DOMAIN`                | no       | no        | install         | optional    | -            | -              |
| `DRAIN_HEARTBEAT_TOKEN`      | no       | yes       | runtime         | optional    | -            | -              |
| `MONITOR_APP_ADDR`           | no       | no        | runtime         | optional    | -            | -              |
| `MONITOR_PG_ADDR`            | no       | no        | runtime         | optional    | -            | -              |
| `MONITOR_RUSTFS_ADDR`        | no       | no        | runtime         | optional    | -            | -              |
| `MONITOR_INTERVAL`           | no       | no        | runtime         | optional    | -            | -              |
| `MONITOR_FAILURE_THRESHOLD`  | no       | no        | runtime         | optional    | -            | -              |
| `MONITOR_SUCCESS_THRESHOLD`  | no       | no        | runtime         | optional    | -            | -              |
| `GATUS_LOG_LEVEL`            | no       | no        | runtime         | optional    | -            | -              |
| `HC_DEADMAN_URL`             | no       | yes       | runtime         | optional    | -            | -              |
| `HC_BACKUP_URL`              | no       | yes       | runtime         | optional    | -            | -              |
| `BACKREST_IMAGE`             | no       | no        | install+upgrade | optional    | -            | -              |
| `BACKREST_TZ`                | no       | no        | runtime         | optional    | -            | -              |
| `BACKREST_INSTANCE`          | no       | no        | runtime         | optional    | -            | -              |
| `BACKREST_DATA_CRON`         | no       | no        | runtime         | optional    | -            | -              |
| `BACKREST_CONFIG_CRON`       | no       | no        | runtime         | optional    | -            | -              |
| `BACKREST_CHECK_CRON`        | no       | no        | runtime         | optional    | -            | -              |
| `BACKREST_CONFIG_CHECK_CRON` | no       | no        | runtime         | optional    | -            | -              |
| `BACKREST_PRUNE_CRON`        | no       | no        | runtime         | optional    | -            | -              |
| `BACKREST_RENDER_CONFIG`     | no       | no        | runtime         | optional    | -            | -              |
| `BACKREST_BUILD_PROXY`       | no       | no        | install         | optional    | -            | -              |
| `BACKUP_DIR`                 | no       | no        | install+upgrade | optional    | -            | -              |

#### app layer (63)

| name                             | required | sensitive | lifecycle       | enforced by | derived from                                                                              | derived to |
| -------------------------------- | -------- | --------- | --------------- | ----------- | ----------------------------------------------------------------------------------------- | ---------- |
| `DATABASE_URL`                   | yes      | yes       | install+upgrade | installer   | `compose-prod`: `postgres://${POSTGRES_USER}:${POSTGRES_PASSWORD}@db:5432/${POSTGRES_DB}` | -          |
| `ORIGIN`                         | yes      | no        | install         | installer   | -                                                                                         | -          |
| `BETTER_AUTH_SECRET`             | yes      | yes       | install+upgrade | installer   | -                                                                                         | -          |
| `BETTER_AUTH_SECRETS`            | no       | yes       | install+upgrade | optional    | -                                                                                         | -          |
| `PASSWORD_HASH_ALGO`             | no       | no        | runtime         | optional    | -                                                                                         | -          |
| `ADMIN_LOGIN_SLUG`               | no       | no        | install         | optional    | -                                                                                         | -          |
| `DEV_ADMIN_BYPASS`               | no       | no        | runtime         | optional    | -                                                                                         | -          |
| `ADMIN_SETUP_TOKEN`              | no       | yes       | install         | optional    | -                                                                                         | -          |
| `ADMIN_SETUP_TOKEN_FILE`         | no       | no        | install         | optional    | -                                                                                         | -          |
| `READY_TOKEN`                    | yes      | yes       | install+upgrade | installer   | -                                                                                         | -          |
| `SECRETS_KEYS`                   | yes      | yes       | install+upgrade | installer   | -                                                                                         | -          |
| `SECRETS_KEY_ACTIVE`             | yes      | no        | install+upgrade | installer   | -                                                                                         | -          |
| `SECRETS_KEY`                    | no       | yes       | install+upgrade | optional    | -                                                                                         | -          |
| `JOBS_HEARTBEAT_URL`             | no       | yes       | runtime         | optional    | -                                                                                         | -          |
| `HEALTHCHECKS_RESOURCES_URL`     | no       | yes       | runtime         | optional    | -                                                                                         | -          |
| `HEALTHCHECKS_MAIL_URL`          | no       | yes       | runtime         | optional    | -                                                                                         | -          |
| `TAILSCALE_OWNER_LOGINS`         | no       | no        | runtime         | optional    | -                                                                                         | -          |
| `TAILSCALE_ALLOW_LOOPBACK`       | no       | no        | runtime         | optional    | -                                                                                         | -          |
| `TAILSCALE_CLI`                  | no       | no        | runtime         | optional    | -                                                                                         | -          |
| `GITHUB_CLIENT_ID`               | no       | no        | runtime         | feature     | -                                                                                         | -          |
| `GITHUB_CLIENT_SECRET`           | no       | yes       | runtime         | feature     | -                                                                                         | -          |
| `GITHUB_TOKEN`                   | no       | yes       | runtime         | feature     | -                                                                                         | -          |
| `GOOGLE_CLIENT_ID`               | no       | no        | runtime         | feature     | -                                                                                         | -          |
| `GOOGLE_CLIENT_SECRET`           | no       | yes       | runtime         | feature     | -                                                                                         | -          |
| `STORAGE_S3_ACCESS_KEY`          | no       | yes       | runtime         | feature     | -                                                                                         | -          |
| `STORAGE_S3_SECRET_KEY`          | no       | yes       | runtime         | feature     | -                                                                                         | -          |
| `ALLOW_PRIVATE_STORAGE_ENDPOINT` | no       | no        | runtime         | optional    | -                                                                                         | -          |
| `VALKEY_URL`                     | no       | no        | runtime         | optional    | -                                                                                         | -          |
| `PROJECTS_GITHUB_TOKEN`          | no       | yes       | runtime         | feature     | -                                                                                         | -          |
| `PROJECTS_GITLAB_TOKEN`          | no       | yes       | runtime         | feature     | -                                                                                         | -          |
| `PROJECTS_GITEE_TOKEN`           | no       | yes       | runtime         | feature     | -                                                                                         | -          |
| `PROJECTS_BITBUCKET_USER`        | no       | no        | runtime         | feature     | -                                                                                         | -          |
| `PROJECTS_BITBUCKET_TOKEN`       | no       | yes       | runtime         | feature     | -                                                                                         | -          |
| `BODY_SIZE_LIMIT`                | no       | no        | install+upgrade | optional    | -                                                                                         | -          |
| `WHISPER_URL`                    | no       | no        | runtime         | optional    | -                                                                                         | -          |
| `ADDRESS_HEADER`                 | no       | no        | install+upgrade | optional    | -                                                                                         | -          |
| `XFF_DEPTH`                      | no       | no        | install+upgrade | optional    | -                                                                                         | -          |
| `GEOIP_COUNTRY_HEADER`           | no       | no        | runtime         | optional    | -                                                                                         | -          |
| `GEOIP_REGION_HEADER`            | no       | no        | runtime         | optional    | -                                                                                         | -          |
| `MAIL_ENABLED`                   | no       | no        | runtime         | optional    | -                                                                                         | -          |
| `MAIL_DEV_LOG`                   | no       | no        | runtime         | optional    | -                                                                                         | -          |
| `MAIL_DEV_LOG_OK`                | no       | no        | runtime         | optional    | -                                                                                         | -          |
| `MAIL_SMTP_HOST`                 | no       | no        | runtime         | feature     | -                                                                                         | -          |
| `MAIL_SMTP_PORT`                 | no       | no        | runtime         | optional    | -                                                                                         | -          |
| `MAIL_SMTP_SECURE`               | no       | no        | runtime         | optional    | -                                                                                         | -          |
| `MAIL_SMTP_REQUIRE_TLS`          | no       | no        | runtime         | optional    | -                                                                                         | -          |
| `MAIL_SMTP_USER`                 | no       | no        | runtime         | feature     | -                                                                                         | -          |
| `MAIL_SMTP_PASS`                 | no       | yes       | runtime         | feature     | -                                                                                         | -          |
| `MAIL_FROM`                      | no       | no        | runtime         | feature     | -                                                                                         | -          |
| `MAIL_DKIM_DOMAIN`               | no       | no        | runtime         | feature     | -                                                                                         | -          |
| `MAIL_DKIM_SELECTOR`             | no       | no        | runtime         | feature     | -                                                                                         | -          |
| `MAIL_DKIM_PRIVATE_KEY`          | no       | yes       | runtime         | feature     | -                                                                                         | -          |
| `SUBSCRIBE_TOKEN_TTL_DAYS`       | no       | no        | runtime         | optional    | -                                                                                         | -          |
| `SUBSCRIBE_HMAC_KEY`             | yes      | yes       | install+upgrade | installer   | -                                                                                         | -          |
| `SUBSCRIBE_TOKEN_SECRET`         | yes      | yes       | install+upgrade | boot        | -                                                                                         | -          |
| `SUPPRESSION_HMAC_KEY`           | yes      | yes       | install+upgrade | boot        | -                                                                                         | -          |
| `SUPPRESSION_HMAC_KEY_VERSION`   | no       | no        | runtime         | optional    | -                                                                                         | -          |
| `MAIL_EVENTS_HMAC_KEY`           | yes      | yes       | install+upgrade | installer   | -                                                                                         | -          |
| `AI_ALLOW_PRIVATE_HOSTS`         | no       | no        | runtime         | optional    | -                                                                                         | -          |
| `BARK_SERVER_URL`                | no       | no        | runtime         | feature     | -                                                                                         | -          |
| `BARK_DEVICE_KEY`                | no       | yes       | runtime         | feature     | -                                                                                         | -          |
| `SENTINEL_URL`                   | no       | no        | runtime         | optional    | -                                                                                         | -          |
| `SENTINEL_TOKEN`                 | yes      | yes       | install+upgrade | installer   | -                                                                                         | -          |

### Installer

| field                | value             |
| -------------------- | ----------------- |
| registry             | `ghcr.io`         |
| digest source        | `image-label`     |
| pull credential      | `GHCR_PULL_TOKEN` |
| pull scope           | `read:packages`   |
| pull lifecycle       | install+upgrade   |
| credential session   | `per-command`     |
| credential sensitive | yes               |

### Probes

| field              | value         |
| ------------------ | ------------- |
| liveness           | `/api/health` |
| readiness          | `/api/ready`  |
| readyAuth          | `bearer`      |
| readyNoTokenStatus | `404`         |

### Signals

| field                  | value  |
| ---------------------- | ------ |
| sigterm                | `true` |
| shutdownTimeoutSeconds | `30`   |

### Storage

| field            | value                          |
| ---------------- | ------------------------------ |
| postgres minimum | 18                             |
| s3 addressing    | `path`                         |
| s3 operations    | `PUT`, `GET`, `DELETE`, `HEAD` |

### Migrations

| field | value                           |
| ----- | ------------------------------- |
| entry | `node bin/lair db migrate-prod` |
| mode  | `single-instance`               |

### Logs

| field           | value          |
| --------------- | -------------- |
| destination     | `stdout`       |
| requestIdHeader | `x-request-id` |

### Verify

| field  | value                                 |
| ------ | ------------------------------------- |
| entry  | `node bin/lair install verify --json` |
| schema | `install-verify/v1`                   |

<!-- END GENERATED: contract-tables -->

## Admin setup token

`/admin/setup` is the one-time first-owner bootstrap. Its token is read at
request time, in this order:

1. the file at `ADMIN_SETUP_TOKEN_FILE` when set, otherwise
   `/run/secrets/admin-setup-token` (the compose/Docker `secrets:` mount);
2. the `ADMIN_SETUP_TOKEN` environment variable.

The file wins when both exist. A missing, unreadable or empty file falls through
to the environment, and neither present means `/admin/setup` reports "not
configured" instead of accepting an empty token. The file path is the preferred
source because a mounted secret never becomes an environment variable: it does
not appear in `docker inspect`, in `/proc/<pid>/environ` or in a child process.

Production boot prints exactly one line with the source and never the value:

```text
{"evt":"boot","adminSetupTokenSource":"file"}
```

`file`, `env` or `none` are the only values. It is the audit trail for "did the
mount actually work", not a health check.

The token is consumed by the first successful setup. The durable
`admin.setup_complete` audit row (with a token fingerprint, never the value) is
checked **before** the token is read, so a leftover env value or an unmounted
secret cannot reopen the page: any later attempt answers 403. Remove the
source afterwards anyway — delete the env entry or unmount the secret and
recreate the container — so the credential stops existing; see
[`deploy/RUNBOOK.md`](RUNBOOK.md) §1.

Note that `ADMIN_SETUP_TOKEN` is `required: false` and `ADMIN_SETUP_TOKEN_FILE`
is optional in the table above: `install verify` reports on the installed
stack, and a file-only or already-consumed token is not an install failure.

## Job scripts and backups

`job_scripts` is code, not user data: each row is TypeScript materialized to a
temporary file and imported by the drain. The write surface is the authenticated
admin maintenance UI and the `jobs import-scripts` CLI; the database role and
that surface are therefore equivalent to remote code execution on the app host.
The loader re-checks `content_hash` before import and never logs or returns the
source. Treat every database dump and backup as source code: it contains the
scripts and is protected by the same access controls as the application.

A restore is valid only when the dump, the `drizzle.__drizzle_migrations` ledger
and the image's migration set come from the same generation. The
`deploy/RUNBOOK.md` restore and rollback procedures document the pairing; a
chart or deployment template must not mix generations.

## Install verify document

`node bin/lair install verify --json` prints one `install-verify/v1` document: the
answer to "did this installation work", in the shape the installer reads.

| field                      | type   | meaning                                                                |
| -------------------------- | ------ | ---------------------------------------------------------------------- |
| `schema`                   | string | always `install-verify/v1`                                             |
| `ok`                       | bool   | true **iff** every check with `required: true` has `status: pass`      |
| `startedAt` / `finishedAt` | string | ISO-8601 instants bracketing the run                                   |
| `app`                      | object | `version`, `commit`, `contractVersion` (empty string when unpublished) |
| `checks`                   | array  | exactly ten entries, in the order documented by `--help`               |

Each entry of `checks`:

| field        | type    | meaning                                                                                    |
| ------------ | ------- | ------------------------------------------------------------------------------------------ |
| `id`         | string  | `app`, `config`, `db`, `migrations`, `valkey`, `storage`, `mail`, `ready`, `drain`, `disk` |
| `required`   | bool    | whether a non-`pass` status fails the install                                              |
| `status`     | string  | `pass`, `fail`, `skip`, `error`, `timeout`                                                 |
| `reason`     | string  | present on `skip`; a stable code such as `not_configured`                                  |
| `code`       | string  | present on a failure; see the table below                                                  |
| `detail`     | string  | operator context, at most 500 characters, never a secret value                             |
| `durationMs` | integer | probe wall time                                                                            |

`required` is derived from this contract, not from the probe: the `app` layer
entries with `required: true` and `enforcedBy: installer` or `boot` must be
present, and `config` fails when one is missing. `valkey`, `mail` and `ready`
stay optional in the document when their switch (`VALKEY_URL`, `MAIL_ENABLED`,
`READY_TOKEN`) is absent, so an install is never called broken for a feature it
did not enable. `READY_TOKEN` itself is required, and `config` reports its
absence even though the `ready` probe can only skip.

`ADMIN_SETUP_TOKEN` is deliberately **not** in that set (`required: false`,
`lifecycle: install`). It is a one-time bootstrap credential, not a property of
a complete installation: the application boots and runs without it, `/admin/setup`
reports "not configured" until a token is supplied, and the durable
`admin.setup_complete` marker closes setup permanently after the first success.
It is also allowed to arrive as a mounted file secret, which `install verify`
cannot see; requiring the environment variable would report a false failure for
a correctly hardened install and for every install after setup.

An install that has not created its owner yet still needs a token. The
bootstrap-secrets step generates one by default (see
[`secret-inventory.json`](secret-inventory.json)), and `deploy/RUNBOOK.md` §1
documents both delivery paths and their removal. `install verify` therefore
answers for the installed stack, not for "setup is still pending".

### Failure codes

`code` is an **open set in v1**. This table lists the codes this version emits;
a consumer that meets an unrecognised code MUST treat the check as failed —
never as a pass, and never as "ignore and continue". The set grows within a
contract version precisely so a new diagnosis does not force a new schema.

| code                                                                      | check      | meaning and operator action                                                                                                                           |
| ------------------------------------------------------------------------- | ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `db_behind`                                                               | migrations | the ledger's newest hash is an older file in this image: run `node bin/lair db migrate-prod`                                                          |
| `db_ahead`                                                                | migrations | the ledger row was applied **after** this image's newest migration was generated: deploy the newer image                                              |
| `schema_mismatch`                                                         | migrations | the ledger hash belongs to no file in this image and predates its newest migration: the two histories diverged; inspect the database before migrating |
| `config_missing`                                                          | config     | `detail` lists the missing `required` variables by name                                                                                               |
| `app_unreachable`                                                         | app        | `/api/health` did not answer 200 `status=ok`                                                                                                          |
| `db_unreachable`                                                          | db         | `select 1` failed                                                                                                                                     |
| `valkey_unreachable`                                                      | valkey     | the configured cache did not answer PING                                                                                                              |
| `s3_config_missing`                                                       | storage    | the active provider cannot be resolved: a missing variable or credential pair, an unreadable `storage.active` row, or a database that cannot be read  |
| `s3_put_failed` / `s3_get_failed` / `s3_head_failed` / `s3_delete_failed` | storage    | one step of PUT/GET/HEAD/DELETE failed; `detail` names `driver=rustfs` or `driver=s3`                                                                 |
| `smtp_connect_failed` / `smtp_ehlo_failed` / `smtp_starttls_failed`       | mail       | the SMTP conversation stopped at that stage                                                                                                           |
| `ready_not_ready`                                                         | ready      | `/api/ready` answered with a non-`ready` status                                                                                                       |
| `schedule_missing` / `drain_stale`                                        | drain      | no enabled schedule, or no job run within the freshness window                                                                                        |
| `disk_unwritable`                                                         | disk       | no candidate directory (`DATA_DIR`, `/data`, `cwd`) accepted a write; `detail` lists each path tried                                                  |
| `disk_low`                                                                | disk       | the writable volume has less than 1 GiB free                                                                                                          |
| `<id>_timeout` / `<id>_error`                                             | any        | the probe exceeded its ceiling or threw; emitted by the runner                                                                                        |

**Change policy.** `schema_mismatch` and `db_ahead` are both in `v1`: adding an
optional code is a minor change to `contractVersion`, renaming or removing one
is a major change, and a consumer's default for an unknown code is failure.
`install-verify/v1` gains a field only as an optional one.

## How an installer consumes it

The installer never trusts a tag. It resolves the manifest list digest, pulls
that digest, and reads the contract labels baked into the image
(`io.web-lair.contract.schema`, `.version`, `.sha256`, `.commit`). The install
medium carries its own copy of this contract plus the expected digest; a
mismatch aborts before any container starts, and the Release asset is for
humans only — it is never the trust anchor. `installer.pullCredential` is
scoped to `read:packages`, used per command, and is never passed into an
application container.

## Versioning and change policy

- `schemaVersion` (integer) changes only when the shape changes — a field is
  added, removed or retyped. An installer must refuse a `schemaVersion` it does
  not recognise.
- `contractVersion` (semver) tracks the promise: major changes a required field
  or its meaning, minor adds an optional field, patch only rewords.
- A change regenerates the tables above with `node bin/lair contract docs` and
  keeps `--check` clean. The consistency tests in `src/lib/server/contract` run
  in the required `ci/verify` job, so a contract edit that skips the
  regeneration or drifts from `.env.example`, the compose files or the
  monitoring fragments fails the pull request.

What the pull request gate cannot see is a change that arrives on a deployment
branch by direct push or admin merge. `.github/workflows/contract-regression.yml`
re-runs the two mechanical gates after such a push and maintains a single
`[contract-regression]` issue with a failure ledger; two failures within 90 days
are the threshold for proposing the runtime gate as required. It never opens a
pull request and never edits the required-check list. `.github/CODEOWNERS` names
the owner of every contract artifact.

| contractVersion | schemaVersion | change                     |
| --------------- | ------------- | -------------------------- |
| 1.0.0           | 1             | initial installer contract |

## Migration entry

`migrations.entry` is the only upgrade command this contract promises. It
applies the journal embedded in the image and runs single-instance
(`migrations.mode`), with the application stopped first. `scripts/migrate.ts`
is an internal module: installers and documentation must not call it by path.

## Host requirements

The host side — OS, runtime, cgroup, ports, DNS, time and disk — is
deliberately outside this contract. It is enumerated, with its checks, in
[`deploy/host-requirements.md`](host-requirements.md), the path in
`hostRequirements`. Operational procedures stay in
[`deploy/RUNBOOK.md`](RUNBOOK.md).

## Non-goals (P0)

The contract does not cover the installer binary, IR rendering, Quadlet units
or a Helm chart (later phases); CNPG/HA or multi-host topologies; Windows,
macOS or FIPS hosts; readiness checks for S3, SMTP or the schema version; SBOM
or attestations (the labels are the carrier); or a full-stack arm64 promise —
only the application image is published for arm64. Job-script version history
and import-state UI are also out of scope.
