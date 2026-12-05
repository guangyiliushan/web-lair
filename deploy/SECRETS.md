# Secrets — threat model and key lifecycle

> Scope: runtime credentials stored in the database (`ai_provider_secrets`, `webhook_secrets`, `storage_secrets`, `notification_secrets`), the master-key keyring, and the backup split that makes the encryption meaningful. Design decisions are recorded in the operator's decision register, kept outside this repository.
>
> This document states what the controls buy and what they do not: an "encrypted" claim without its boundary is an overstatement. It is the security model only — operating steps live in `deploy/RUNBOOK.md` (auth keyring, backup split, restore/rotation).

## 1. Assets

| Asset                                          | Where it lives                                                                                                                 | Who can read it                                                     | Why it matters                                                                               |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| AI provider keys                               | `ai_provider_secrets.ciphertext` (AES-256-GCM)                                                                                 | app process at call time; owner via write-only UI (never displayed) | spend, upstream account take-over                                                            |
| Webhook signing secrets                        | `webhook_secrets.ciphertext` + `previous_ciphertext`                                                                           | app process and job drain at delivery time                          | forged deliveries to every receiver that trusts the endpoint                                 |
| External storage credentials                   | `storage_secrets.access_key_ciphertext` / `secret_ciphertext` (AES-256-GCM)                                                    | app process at call time; owner via write-only UI (never displayed) | read, write and delete of every object in the S3 bucket                                      |
| Bark device key                                | `notification_secrets.ciphertext` (AES-256-GCM)                                                                                | app process and job drain at delivery time                          | forged push alerts to the owner's device                                                     |
| OAuth access/refresh tokens                    | better-auth `account` table (`encryptOAuthTokens`)                                                                             | app process                                                         | GitHub repository access of the signed-in reader                                             |
| Auth signing secret / keyring / master keyring | `.env` → process env (`BETTER_AUTH_SECRET`, `BETTER_AUTH_SECRETS`; `SECRETS_KEYS`, `SECRETS_KEY_ACTIVE`, legacy `SECRETS_KEY`) | host root, container env                                            | session forgery, 2FA/OAuth token decryption; the keyring decrypts every DB-stored credential |
| Database dumps                                 | restic data repository (encrypted)                                                                                             | restic password holder                                              | offline copy of the DB                                                                       |
| Config backup                                  | restic config repository, different password                                                                                   | config-repo password holder                                         | `.env`: DB password, auth secret, master keyring                                             |

### What the installer generates and what it does not

`deploy/secret-inventory.json` is the machine-readable boundary. `secrets` lists
the values `deploy/bootstrap-secrets.sh` generates (`.env` and
`deploy/backup.env`, mode 600); `unmanagedSecrets` names every other sensitive
contract variable the operator supplies — SMTP/Bark/OAuth tokens, S3 and
repository credentials, healthchecks.io URLs — so nothing sensitive sits
silently outside the inventory. A contract variable flagged `sensitive` is
either generated or listed unmanaged, never neither; the rule is enforced by
`src/lib/server/contract/env-consumers.test.ts`. The database password is the
one generated value with two targets — `.env` and `deploy/backup.env` (the
backup hook's `pg_dump` credential) — and bootstrap keeps the copies equal.

## 2. Adversaries and what each control buys

| #   | Adversary / scenario                                                      | Control                                                                                                                                | What it buys                                                                                                                                                               | What it does **not** buy                                                                                                                                                                                                  |
| --- | ------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A1  | **Data-repository leak** (restic repo + its password, i.e. the DB dump)   | Envelope encryption with a keyring that is never inside the data repository                                                            | Provider keys, webhook secrets, storage credentials and the Bark device key stay ciphertext; OAuth tokens stay `$ba$…` ciphertext. A DB-only dump cannot decrypt anything. | Plaintext rows the app keeps for functional reasons (§4); a dump that also carries the master key.                                                                                                                        |
| A2  | **Read-only DB access** (SQL injection read, replica, `pg_dump` by a DBA) | Same encryption; UI returns status only; audit payloads carry hints, never values                                                      | No plaintext secret is reachable with `select *`.                                                                                                                          | Attacker sees ciphertext, provider names, hints (`sk-…Abcd`), timestamps; traffic analysis and denial of service remain.                                                                                                  |
| A3  | **Both repositories + both passwords leak**                               | Separate passwords, different key material, offline copy in the password manager                                                       | Forces two independent compromises and raises the bar for the "backup" thief.                                                                                              | Both stolen = DB + `.env` = application compromise (A5).                                                                                                                                                                  |
| A4  | **Host root / container escape / malicious dependency**                   | None. Documented non-goal.                                                                                                             | Nothing.                                                                                                                                                                   | Root reads `/proc/<pid>/environ`, process memory, code and audit rows, and decrypts everything; DB encryption only raises the bar for a leaked _file_.                                                                    |
| A5  | **Admin account takeover** (owner credentials, session theft)             | Owner-only writes; write-only display; audit rows; 3 alert rules; admin 2FA policy                                                     | A stolen _reader_ session cannot read or write secrets; a stolen owner session can rotate/clear keys (destructive, audited) but still cannot read existing values.         | Owner can point a provider at an attacker host (SSRF guard limits this) or clear/rotate keys — availability and future calls at risk; any admin can be impersonated via `impersonate-admins` (existing product decision). |
| A6  | **Support bundle / logs / error pages**                                   | Typed errors carry no ciphertext; redaction at every log site; audit payload = `{providerId, hint, source}`                            | Diagnostics do not become a credential leak.                                                                                                                               | Operator-taken crash dumps / heap snapshots can still contain plaintext in memory.                                                                                                                                        |
| A7  | **CI logs**                                                               | Secret values are never in the repo; guards only compare schema/SQL                                                                    | A public CI log cannot leak a runtime credential.                                                                                                                          | A compromised CI runner with deployment secrets has the same power as A4.                                                                                                                                                 |
| A8  | **Laptop theft / `.env` copy**                                            | `.env` is in the config repository only, `chmod 600`, never in the data repository                                                     | A data-repo-only theft cannot read the env.                                                                                                                                | A copied `.env` is plaintext; full-disk encryption and a password manager are the controls there; the app cannot detect a copy.                                                                                           |
| A9  | **Old dump after a key rotation**                                         | Keyring keeps every version used by a retained backup for at least the backup retention window + one release cycle                     | A dump from before the rotation still decrypts with the old version in the keyring.                                                                                        | A dump restored after the old version is retired is unreadable — the documented cost of retiring a version.                                                                                                               |
| A10 | **Decrypt failure treated as "try another key"**                          | Typed resolver: `missing`, `decrypt_failed`, `unknown_key_version`, `store_unavailable`, `denied`; only `missing` may fall back to env | A wrong master key fails closed (no silent failover to another provider / env value), so a rotation bug is visible instead of billing another account.                     | A misconfigured environment still takes the feature down; the failure is deliberate and visible.                                                                                                                          |

## 3. Restic scenario, stated exactly

Mechanics (backup execution, repository init, drills) live in RUNBOOK: `deploy/backup/backup.sh`, two repositories, two passwords — data = `pg.dump` (compressed logical dump), `$DATA_DIR`, RustFS volume under `RESTIC_PASSWORD`; config = `.env` only (one file) under `RESTIC_CONFIG_PASSWORD`. What each combination buys and does not:

- **Data repo + its password, no config repo** → every encrypted column is ciphertext; `SECRETS_KEYS` is not in this repository by construction (the backup script mounts neither `.env` nor the app directory).
- **Config repo + its password, no data repo** → the env is readable but there is no ciphertext to decrypt (`.env` still holds the DB password; treat it as a full infrastructure secret).
- **Both** → equivalent to A4/A5. Do not claim otherwise.
- **Master key lost** → every DB-stored credential is unrecoverable: re-enter the provider keys and rotate every webhook secret; the DB rows are garbage.
- **DB lost, master key kept** → restore the dump, keep the same keyring, start the app; credentials work, no re-encryption is required (RUNBOOK).

The keyring lives in `.env` and therefore in the **config** repository — deliberately: one encrypted backup with a different password is more recoverable than a key that exists on exactly one disk; the offline copy in the password manager covers the "config repo is gone" case.

## 4. Registered residual risks

| Risk                                                                                                     | Why it remains                                                         | Trigger / follow-up                                                                                                                                                                                                            |
| -------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Plaintext in process memory                                                                              | unavoidable while the app uses the key                                 | host-root model (A4)                                                                                                                                                                                                           |
| `webhooks.payload_url` is plaintext                                                                      | it is configuration, not a credential; needed for display and delivery | none                                                                                                                                                                                                                           |
| Hints (`sk-…Abcd`, `whsec_…Abcd`) reveal a prefix/suffix                                                 | needed to identify a key without revealing it                          | shorten the hint if a vendor's prefix is itself sensitive                                                                                                                                                                      |
| Env fallback for AI keys (`api_key_env`) and for storage / Bark keys (`STORAGE_S3_*`, `BARK_DEVICE_KEY`) | bootstrap compatibility; the UI shows `source: env`                    | retire after one release cycle                                                                                                                                                                                                 |
| Legacy `webhooks.secret` column during the migration window                                              | old rows and a rollback must keep verifying                            | after `db migrate-webhook-secrets --apply` the old column is NULL and an image rollback would break every delivery: roll forward or restore the pre-backfill dump (RUNBOOK rollback window); drop the column in a later window |
| Alert delivery is best-effort                                                                            | `ALERT_WEBHOOK_URL` is a systemd hook, not a durable queue             | the outbox is the durable path                                                                                                                                                                                                 |
| A second webhook rotation inside the 24 h grace window                                                   | the table holds one previous value, not a history                      | rotate once per window, or accept that the first previous value stops verifying; a multi-generation history would need a separate table                                                                                        |
| Multi-replica keyring distribution                                                                       | one `.env` today                                                       | KMS / existingSecret when the deployment grows                                                                                                                                                                                 |

## 5. Keyring and rotation

### 5.1 Format

```
SECRETS_KEYS="2:<base64 32B>,1:<base64 32B>"   # newest/active first
SECRETS_KEY_ACTIVE="2"                          # must name a version above
SECRETS_KEY="<base64 32B>"                      # legacy single key -> version 1
```

- `SECRETS_KEYS` is the map. `SECRETS_KEY_ACTIVE` must be present and must name a version in the map, otherwise the first secret read or write fails with a configuration error (fail-closed, no implicit "first key" guess). There is no boot-time probe: a bad keyring surfaces on the first operation, not at `up -d`, so run `node bin/lair secrets verify-keys` (or the smoke test) as a deploy gate.
- `SECRETS_KEY` alone is accepted as version 1 for a single-key deployment and for legacy compatibility. When both are set, the legacy key is merged as version 1 if the map has no version 1; a conflict (same version, different bytes) is a configuration error rather than a silent preference.
- Keys are exactly 32 bytes, base64 or hex. Anything else is a configuration error, not a fallback.
- The keyring must **never** be derived from `BETTER_AUTH_SECRET`: rotating the auth secret would destroy every stored credential.

### 5.2 Three-phase rotation

1. **Distribute**: add the new version to every replica's `SECRETS_KEYS` (keep the old one), restart. No writes use it yet; every replica can now read it.
2. **Activate**: set `SECRETS_KEY_ACTIVE=<new>`, restart. New writes use the new version; old ciphertext stays readable through the keyring.
3. **Retire**: after the backup retention window + one release cycle, remove the old version and restart. Before removing it run `node bin/lair secrets verify-keys --retire <n>` (on the box: `deploy/compose-prod.sh run --rm app node bin/lair secrets verify-keys --retire <n>`): it decrypts every live row (both webhook slots, skipping expired grace values) and exits 1 while any row is still encrypted under `<n>`. A plain run without `--retire` only proves that listed versions exist; it cannot fail at this step because the version is still in `SECRETS_KEYS`.

A `current + previous` pair is not enough: a rolling deploy lets a new replica write v2 while an old replica cannot read it, and a dump from two rotations ago references a version that a two-slot scheme already dropped.

### 5.3 Failure modes

| Code                  | Meaning                                  | Behaviour                                                            |
| --------------------- | ---------------------------------------- | -------------------------------------------------------------------- |
| `missing`             | no DB row and no env fallback            | env fallback may answer (`source: env`); audited as `ai.key_missing` |
| `decrypt_failed`      | ciphertext present, tag/AAD/key wrong    | terminal; `ai.key_decrypt_failed`; alert                             |
| `unknown_key_version` | row names a version the keyring lacks    | terminal; same alert as decrypt failure                              |
| `store_unavailable`   | table/schema missing                     | terminal 503; do not boot-loop the feature                           |
| `denied`              | caller is not owner / write path refused | `ai.key_denied`; alert after 3 in 10 min                             |

Only `missing` may fall back. Every other code fails closed.

### 5.4 Stores on this keyring

| Store                  | Protects                        | Env fallback, used only when there is no row               |
| ---------------------- | ------------------------------- | ---------------------------------------------------------- |
| `ai_provider_secrets`  | AI provider keys                | the provider's `api_key_env` variable                      |
| `webhook_secrets`      | webhook signing secrets         | none (the legacy `webhooks.secret` column, until migrated) |
| `storage_secrets`      | external S3 access + secret key | `STORAGE_S3_ACCESS_KEY`, `STORAGE_S3_SECRET_KEY`           |
| `notification_secrets` | Bark device key                 | `BARK_DEVICE_KEY`                                          |

A row that exists but cannot be decrypted is terminal in every store: a wrong
master key must surface, never be hidden behind a stale env value that still
works.

## 6. Alerts

Reuses `ALERT_WEBHOOK_URL` (the same systemd `OnFailure` target). Three rules:

1. `ai.key_decrypt_failed` — any occurrence in 5 minutes.
2. `ai.key_missing` — at least 3 for the same provider in 10 minutes with zero successful calls for that provider in the window.
3. `ai.key_denied` — at least 3 for the same actor in 10 minutes.

Delivery is best-effort and throttled per rule (one POST per rule per 5 minutes); the audit row is the durable record. An empty URL disables delivery without disabling the audit.

The rules cover the AI and webhook stores only. A decrypt failure in `storage_secrets`
or `notification_secrets` emits no dedicated audit event: it surfaces through the
failing operation — the storage request, or a `failed` notification delivery row
with the sanitized error — so a red delivery log is the signal there.

## 7. Verification checklist

Items that need a live deployment stay open on purpose; re-check them at every review.

|     | Check                                                                                                      | Evidence / status                                                                                                                                                                                |
| --- | ---------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| [x] | Data repository contains no `.env`                                                                         | backup.sh mounts only the dump dir, `$DATA_DIR`, RustFS volume                                                                                                                                   |
| [x] | A row written under one keyring fails closed                                                               | wrong key → `decrypt_failed`, absent version → `unknown_key_version`, no env consulted (local DB probe, 3/3); a full restic restore drill is still required before production sign-off (RUNBOOK) |
| [ ] | Restore **with** the keyring proves credentials work with no re-entry                                      | needs the production repository and a scratch database                                                                                                                                           |
| [x] | Three-phase rotation is pinned by unit tests                                                               | old rows stay readable, new writes use the active version, a retired version fails with `unknown_key_version`; a live rotation follows RUNBOOK                                                   |
| [ ] | `grep` page HTML / network responses / live server logs for a plaintext key                                | the write-only UI and resolver tests cover the code path, but no live deployment was searched in this session                                                                                    |
| [x] | `ai.key_*` rows for set / rotate / clear / decrypt_failed / missing / denied carry no value in the payload | action and reporter tests; `deliver: false` keeps them off the webhook plane                                                                                                                     |
| [ ] | Alert rules fire against a real receiver (`ALERT_WEBHOOK_URL`)                                             | only the dry-run evaluation was exercised here                                                                                                                                                   |

## 8. Related documents

- `deploy/RUNBOOK.md` (required env; auth keyring; runtime keyring, rotation, restore matrix; backup split); `deploy/backup.env.example` (which credentials live outside `.env`); `src/lib/server/db/AUTH_SCHEMA.md` (generated schema guard, allowed options).
