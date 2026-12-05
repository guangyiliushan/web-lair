# One-off procedures and rehearsals (archive)

> Scope: procedures that ran once against a specific generation of the schema,
> the backup repositories or the job-script store. They stay here because an
> old box or an old dump can still require them, and because they are the
> record of why the current rules in `deploy/RUNBOOK.md` read the way they do.
> Nothing on this page is part of a routine deploy; the runbook links to the
> section it needs.
>
> Counts, hashes and timings are the values measured at the time. The current
> gate is the `EXPECTED` block in `scripts/verify-baseline.ts` — never copy a
> number from this page into a procedure. Paths under `notes/` name
> operator-side artifacts kept outside this repository.

## Baseline rebuilds (runbook §2.1–2.4)

The schema ships as one frozen baseline folder (`drizzle/<timestamp>_baseline`).
The rebuilds below are the history of how earlier generations were folded into
it; the section numbers are the runbook numbers they had when they ran.

### 2.1 Consolidated baseline rebuild (one-off, 2026-10-18)

A consolidation pass regenerated the single `0000_baseline.sql` in place (49 tables) instead of
appending a migration, so `scripts/migrate.ts` **refuses to start** on a pre-consolidation
database (`[migrate] this database predates the consolidated baseline`). Upgrade such a
box by rebuilding the schema and restoring data. Run from the app directory
with the target image pinned in `.env` (`APP_IMAGE=web-lair-app:<sha>`):

```bash
set -euo pipefail
cd /srv/web-lair/app
grep -Eq '^APP_IMAGE="?web-lair-app:' .env || { echo 'pin APP_IMAGE first' >&2; exit 1; }
export APP_IMAGE=$(grep -E '^APP_IMAGE=' .env | cut -d= -f2- | tr -d '"')
case "$APP_IMAGE" in *:local) echo 'APP_IMAGE=:local is overwritten per build; pin a SHA tag' >&2; exit 1;; esac
docker image inspect "$APP_IMAGE" > /dev/null
docker run --rm --entrypoint node "$APP_IMAGE" -e \
  "const fs=require('node:fs'); if(!fs.readFileSync('drizzle/0000_baseline.sql','utf8').includes('CREATE TABLE \"email_suppressions\"')){console.error('image predates the consolidated baseline');process.exit(1)}"
STAMP=$(date +%F_%H%M%S)
BK=/srv/web-lair/pre-migrate
mkdir -p "$BK"
sudo systemctl stop web-lair-drain.timer || true
sudo systemctl stop web-lair-drain.service || true
# Pause Backrest (§4): no snapshot may capture a dropped/half-restored database.
deploy/compose-prod.sh stop backrest || true
docker rm -f web-lair-drain >/dev/null 2>&1 || true
deploy/compose-prod.sh stop app
deploy/compose-prod.sh up -d db
for i in $(seq 1 30); do deploy/compose-prod.sh exec -T db pg_isready -h 127.0.0.1 -q && break; [ "$i" = 30 ] && { echo 'db not ready' >&2; exit 1; }; sleep 2; done

# Refuse to rebuild an empty/unknown database: record the critical row count.
USERS=$(deploy/compose-prod.sh exec -T db sh -c \
  'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -tAc "select count(*) from \"user\""')
[ "${USERS:-0}" -gt 0 ] || { echo 'no user rows before rebuild; aborting' >&2; exit 1; }
echo "pre-rebuild user rows=$USERS" | tee "$BK/pre-counts-$STAMP.txt"

# Full backup first; no -t (a TTY merges pg_dump warnings into stdout).
deploy/compose-prod.sh exec -T db sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc' \
  > "$BK/pre-consolidation-$STAMP.dump"
deploy/compose-prod.sh exec -T db pg_restore -l < "$BK/pre-consolidation-$STAMP.dump" > /dev/null
# TOC presence is not data: an empty dump still lists every table. Count the
# user rows inside the archive before dropping anything.
DUMP_USERS=$(docker exec -i db pg_restore -a -f - < "$BK/pre-consolidation-$STAMP.dump" 2>/dev/null | \
  bash deploy/backup/count-user-rows.sh)
[ "$DUMP_USERS" = "$USERS" ] || { echo "dump has $DUMP_USERS user rows, expected $USERS; aborting" >&2; exit 1; }

# Data-only file: column lists + FK triggers disabled inside the transaction.
{ echo 'BEGIN;'; echo 'SET LOCAL session_replication_role = replica;'; \
  deploy/compose-prod.sh exec -T db sh -c \
  'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" --data-only --column-inserts --no-owner --no-privileges -n public'; \
  echo 'COMMIT;'; } > "$BK/pre-consolidation-data-$STAMP.sql"
test -s "$BK/pre-consolidation-data-$STAMP.sql"
grep -q '^INSERT INTO' "$BK/pre-consolidation-data-$STAMP.sql" || { echo 'data dump has no rows; aborting' >&2; exit 1; }

# The suppression backfill runs after the drop; a bad key here would leave the
# app stopped with an empty schema. Check it while the old database is intact.
deploy/compose-prod.sh run --rm app node -e \
  "const s=(process.env.SUPPRESSION_HMAC_KEY??'').trim(); if(!/^[A-Za-z0-9+/_-]+={0,2}$/.test(s)||![43,44].includes(s.length)||Buffer.from(s,'base64').length!==32){console.error('SUPPRESSION_HMAC_KEY invalid');process.exit(1)}"

# Empty schema, fresh baseline, restore data. All psql runs inside the container
# so $POSTGRES_USER/$POSTGRES_DB are expanded there, never on the host.
deploy/compose-prod.sh exec -T db sh -c \
  'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1 -c "drop schema if exists drizzle cascade;" -c "drop schema if exists public cascade;" -c "create schema public;"'
deploy/compose-prod.sh run --rm app node bin/lair db migrate-prod
deploy/compose-prod.sh exec -T db sh -c \
  'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1' \
  < "$BK/pre-consolidation-data-$STAMP.sql"
RESTORED=$(deploy/compose-prod.sh exec -T db sh -c \
  'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -tAc "select count(*) from \"user\""')
[ "$RESTORED" = "$USERS" ] || { echo "restored user rows=$RESTORED, expected $USERS; aborting" >&2; exit 1; }

# Seed the fallback category only after the restore: running it before would
# insert a row the dumped categories data may already carry.
deploy/compose-prod.sh run --rm app node bin/lair site ensure-categories

# Backfills + verification run inside the image (host has no pnpm/tsx).
deploy/compose-prod.sh run --rm app node bin/lair db backfill-consent --apply
deploy/compose-prod.sh run --rm app node bin/lair db backfill-suppressions --apply
deploy/compose-prod.sh run --rm app node bin/lair db verify-suppression-version
deploy/compose-prod.sh run --rm app node bin/lair site ensure-schedules
deploy/compose-prod.sh run --rm app node bin/lair db verify-baseline
deploy/compose-prod.sh up -d
sudo systemctl start web-lair-drain.timer
deploy/compose-prod.sh start backrest || true
```

Requirements/notes:

- The backrest image must exist locally: `deploy/compose-prod.sh up` builds it
  when missing (registry + Alpine repo access), so build it explicitly after
  every deploy and after any `docker image prune`: `deploy/compose-prod.sh build backrest`.
- `SUPPRESSION_HMAC_KEY` must be present in `.env` before the backfills (they
  refuse unkeyed hashes; production boot checks it too).
- `SET LOCAL session_replication_role = replica` requires the compose Postgres
  superuser (the default `POSTGRES_USER` here). It disables FK triggers for the
  restore only; `--column-inserts` makes the dump immune to the two consolidation columns.
- The data-only restore never touches `drizzle.__drizzle_migrations`: the fresh
  ledger written by `migrate.ts` must remain the only row.
- **tags are ASCII-only since 2026-10-23.** Before restoring a pre-taxonomy
  dump, audit the old rows (`select name, slug from tags where name !~ '^[A-Za-z0-9 .,+#&''()/_-]+$' or slug !~ '^[a-z0-9][a-z0-9._+~-]*$'`);
  a legacy CJK tag name aborts the data restore _after_ the schema drop (CHECKs
  are not disabled by `session_replication_role = replica`). Rename/drop those
  rows in the source dump first, or the restore will fail with `23514`.
- Verify output must match the baseline generation the image carries: the
  single-baseline images of that era printed **60 tables / 138 indexes / 131
  checks / 62 FKs / 41 uuidv7** (§2.3), and the gate compares against the
  `EXPECTED` counts pinned in the image's own `scripts/verify-baseline.ts`. If
  anything fails after the
  drop, **do not re-run §2.1**; restore the full `pre-consolidation-<stamp>.dump` per §3
  and ask for review.

### 2.2 Provenance baseline rebuild (one-off, 2026-10-20)

The provenance window regenerated the single `0000_baseline.sql` again (six AI
provenance columns, three CHECKs, one FK, one partial FK index). The journal
timestamp is intentionally unchanged, so `scripts/migrate.ts` now exits 1 on a
pre-provenance database with the `[migrate] this database predates the provenance
baseline` message. Rebuild; do **not** hand-apply the baseline over a live schema.

Use the §2.1 sequence unchanged — stop timers/drain, pre-count users, full dump,
validate the dump, data-only dump, drop `public`/`drizzle`, `migrate.ts`, restore,
then verify — with these differences:

```bash
# 1. The image must already contain the provenance baseline.
docker run --rm --entrypoint node "$APP_IMAGE" -e \
  "const fs=require('node:fs'); if(!fs.readFileSync('drizzle/0000_baseline.sql','utf8').includes('\\\"writing_origin\\\"')){console.error('image predates provenance');process.exit(1)}"

# 2. After the data restore, re-apply the two test disclosures (idempotent).
#    Replace with an authoritative backfill list before the next restore.
psql ... -v ON_ERROR_STOP=1 -c "
  update posts set writing_origin='none', provenance_source='author', provenance_updated_at=now()
    where slug='welcome-to-lair' and writing_origin is distinct from 'none';
  update posts set writing_origin='mostly_ai', provenance_source='author', provenance_updated_at=now()
    where slug='real-data-ui' and writing_origin is distinct from 'mostly_ai';"

# 3. The post-provenance gate.
node bin/lair db verify-baseline   # the image's generation (§2.3: 60 / 138 / 131 / 62 / 41)
```

A pre-provenance full dump is a **different generation**: §3 detects it by the
absence of `posts.writing_origin` and skips `verify-baseline`; restore it with
the image tag that matches that dump.

### 2.3 Single-baseline rebuild (one-off, 2026-11-21)

This rebuild regenerated `drizzle/0000_baseline.sql` from the live schema, folding every
migration through `0009` (the `job_scripts` table included) into one file: 60
tables, sha256
`f240bab8c71d627f48f5ce2d20ee57f99ab516d426eaf3ab2ecdb36b63031dea`. The journal
keeps a single entry (`0000_baseline`) with a **new** `when` (`1795190891655`),
and the `0000`–`0008` files are gone from `drizzle/`. The pre-regen tree — whose
journal has **ten** entries (`0000`–`0009`) and still ships
`0009_job_scripts.sql` — stays in git at the `pre-baseline-regen` tag
(`a95bd462`, the last commit before the regeneration). The tag deliberately
does **not** point at `8cb780fe`: that commit predates `0009`, so its
nine-entry journal cannot be paired with the ten-row pre-stamp ledger (the gate
goes red on A1 because that baseline has no `job_scripts`).

Existing databases are upgraded by **stamping** the new ledger row (A′), not by
replaying the baseline. An unstamped pre-rebuild database usually fails `migrate`
on the first `CREATE TABLE` (relation already exists), and that is expected: do
not drop the schema by hand and do not retry. It is not a reliable signal,
though. The migrator compares only the newest ledger row's `created_at` with
the journal `when`, so a database whose `0009` landed after the regeneration
skips the baseline silently with a correct schema. `db verify-baseline` is the
discriminator (§4.7 maps each shape to its restore path).

```bash
# A stamped database: migrate does nothing, the gate passes.
deploy/compose-prod.sh run --rm app node bin/lair db migrate-prod   # no-op
deploy/compose-prod.sh run --rm app node bin/lair db verify-baseline
# → 60 tables / 138 indexes / 131 checks / 62 FKs / 41 uuidv7
```

- Stamp = one row in `drizzle.__drizzle_migrations` carrying the baseline sha256
  and the journal `when`. Back up the old rows first; the rebuild kept its
  pre-stamp rows in `ledger-before-*.txt` beside the backups. A copy drill and
  the live stamp both ended with `migrate` a no-op and this gate green.
- The baseline is frozen once stamped: editing the SQL without bumping the
  journal `when` is silently skipped by the migrator (it compares timestamps
  only).
- A box whose ledger shape is unknown: rebuild with the §2.1/§2.2 sequence (full
  dump → empty `public`/`drizzle` → `migrate-prod` → data-only restore →
  verify). Never hand-apply the baseline over a live schema.
- `scripts/migrate.ts` keeps its historical preflights (pre-consolidation, pre-provenance,
  …). Decision: keep the old names for now — they still name the rebuild procedure
  for old boxes; revisit when the 0009b cleanup ships.

### 2.4 Append squash + rebuild, generic baseline name (one-off, 2026-11-28)

Three v1 migration folders appended after the previous baseline
(`20261126045112_notification_secrets`, `20261126173344_abc_night`,
`20261128091100_note_cover`) were folded into **one** baseline folder named
`20261129014437_baseline`. The name part is exactly `baseline` — no
branch/task/design words. The 14-digit UTC prefix is a **v1 migrator
requirement**, not a label: `readMigrationFiles` slices `created_at` out of
`name.slice(0, 14)` and inserts it into a `bigint`; a folder named just
`baseline` makes that `NaN` and `migrate` dies with `invalid input syntax for
type bigint` (verified). Generate with `drizzle-kit generate --name baseline`
and keep the generated prefix.

Generation after the squash: **60 tables / 138 indexes / 138 checks / 63 FKs /
40 uuidv7**, sha256
`38f936d52f6ba3c46de31169c889575d04dc2be2a0ad738e45e0dcf20e379abb`
(1182 lines). Counts quoted in §2.2/§2.3 are historical generations. The
pre-squash folders are archived at
`notes/backups/db-baseline-20261128/drizzle-pre-squash/`.

**How a stale box fails.** drizzle v1 decides what to run by **ledger name**
(`getMigrationsToRun`: local migrations whose `name` is absent from
`__drizzle_migrations`), not by timestamp. A database stamped with an old
baseline name does not match the new folder, so the migrator replays the
CREATE-only baseline and fails loudly on the first `CREATE TABLE` —
`migrate.ts` catches that and prints the rebuild pointer. The `noteCover`
preflight (notes/drafts `cover_image` + `cover_alt`) additionally catches a box
whose ledger was hand-stamped to the new name but whose schema predates the
columns (42703 would otherwise only surface on the first read). Rebuild such a
box with the §2.1 sequence; never hand-apply the baseline.

Live dev rebuild (`local`): full dump + data-only dump → drop
`public`/`drizzle` → `migrate` (ledger = 1 row, hash = baseline sha256) →
data restore (90 rows across 16 tables at dump time, `--column-inserts`) →
`ensure-categories` / `ensure-org` / `ensure-pages` / `ensure-schedules` →
`db verify-baseline` phase A green, plus phase A+B on a throwaway database.
Every public table's row count is identical before and after the restore;
backups, row-count snapshots and the probe logs live in
`notes/backups/db-baseline-20261128/`.

`local_e2e` was rebuilt with the same sequence: ledger = 1 row, 60 tables,
109 rows preserved (per-table identical). Its `job_schedules` stays empty (the
specs seed and clean their own rows), `qa-seed --status` still reports the
fixture set, and phase A + `site verify-pages` are green there too.

## Backup split and generation restores (runbook §4.1, §4.4, §4.7)

### 4.1 Migrating a pre-split repository (one-off)

A repository created by the old `backup.sh` holds snapshots whose path set includes
`/config` (`.env` in the data repository). `--group-by paths` gives that path set
its own forget group, so the new nightly snapshots never age those old ones out —
the historical `.env` copies would stay readable with the data-repository password.

```bash
set -a; . deploy/backup.env; set +a
# list the path set of every snapshot; old ones show "/config"
docker run --rm -e RESTIC_PASSWORD -e AWS_ACCESS_KEY_ID -e AWS_SECRET_ACCESS_KEY \
  restic/restic:0.19.1 --repo "$RESTIC_REPOSITORY" snapshots --json \
  | grep -o '"paths":\[[^]]*\]'
# after checking each id (destructive: prunes the data those snapshots own)
docker run --rm -e RESTIC_PASSWORD -e AWS_ACCESS_KEY_ID -e AWS_SECRET_ACCESS_KEY \
  restic/restic:0.19.1 --repo "$RESTIC_REPOSITORY" forget <ids> --prune
```

The runbook drill asserts "no `.env` in **any** data snapshot", so before this
migration it fails by design — that failure is the confirmation that old snapshots
exist, and the list above tells you which ids to forget.

### 4.4 Switch away from the systemd backup timers (one-off)

**Switch procedure (one-off, on the target host):**

```bash
cd /srv/web-lair/app
# The derived image is built locally (runbook §4.4); a bare `up` would build it too,
# which needs registry + Alpine repo access. Do it explicitly while the old
# schedule is still running, so a failed build changes nothing.
deploy/compose-prod.sh build backrest
sudo systemctl disable --now web-lair-backup.timer web-lair-backup-check.timer
# the unit files stay in /etc/systemd/system (history); their [Timer] sections
# are gone in the repo, so re-copying them cannot re-arm a second schedule
deploy/compose-prod.sh up -d backrest
deploy/compose-prod.sh logs --tail 30 backrest      # expect "rendered /config/config.json"
curl -fsS http://127.0.0.1:9898/ > /dev/null && echo ui-ok
# one real run, then confirm the dedicated check went green:
curl -fsS -X POST 127.0.0.1:9898/v1.Backrest/Backup \
  -H 'Content-Type: application/json' --data '{"value":"lair-nightly"}'
```

### 4.7 Restoring across the baseline split

A dump is not only row data. `deploy/backup/backup.sh` runs `pg_dump -Fc`
against the whole database, so every `pg.dump` carries the `public` schema
**and** the migration ledger `drizzle.__drizzle_migrations`. The dump comes
from Backrest's snapshot-start hook, in the same run that snapshots
`$DATA_DIR`, so one snapshot is one consistent tuple. What the dump cannot
carry is the image generation that wrote it, and since the single-baseline rebuild (§2.3) the ledger
no longer matches images built before the regeneration. A restore is therefore
a triple — dump, ledger rows, image generation — and all three must agree.

Classify the restored shape with the gate, before `up` and before `migrate`:

```bash
deploy/compose-prod.sh run --rm app node bin/lair db verify-baseline
# green                       → current shape: start the pre-rebuild image
# A8 red, job_scripts present → 0009-era, not stamped: stamp per §2.3, then
#                               migrate (no-op) and re-run this gate
# job_scripts missing         → pre-0009: rebuild per the §2.3 bullet
```

A8 is what makes this reliable: it requires one ledger row per journal entry
and the baseline hash in the ledger, so it rejects both pre-rebuild shapes.
`migrate` alone does not, because it compares only the newest ledger row's
`created_at` with the journal `when`; "migrate did not complain" proves nothing
here. On the stamp itself, back up the old rows first (the §2.3 procedure).

Undoing the stamp — putting a stamped box back on the 0009-era ledger so a
pre-rebuild image can run on it — is the mirror image, and it is drill-verified
(the receipt is kept outside this repo):

1. back up the current rows (`id`, `hash`, `created_at`, ordered by `id`);
   the single-baseline rebuild kept its pre-stamp rows in
   `ledger-before-*.txt` (operator-side copy);
2. restore those ten rows (`0000`–`0009`) into `drizzle.__drizzle_migrations`;
3. check out the matching drizzle tree —
   `git worktree add ../pre-regen pre-baseline-regen` — and run **that**
   generation's `node bin/lair db verify-baseline`; green means the ten-row
   ledger and the ten-entry journal agree;
4. only then start the pre-rebuild image that matches the dump.

Neither half works on its own: a stamped ledger against the tag's tree fails A8
(ten rows, one journal entry), and `8cb780fe` against the ten-row ledger fails
A1 (that baseline predates `job_scripts`). Dump, ledger rows and image
generation still have to be one generation (§3).

Forbidden combinations, none of them "just for a few minutes":

- **Stamping a schema that is not the baseline.** The stamp rewrites the
  ledger only. Stamp a pre-0009 dump and `job_scripts` stays missing while the
  frozen baseline claims it: the table-set check refuses the box, and
  `migrate` will never create the table because the ledger says it already
  ran.
- **Rebuilding a pre-0009 dump and starting the app without the backfill.**
  The rebuild creates an empty `job_scripts` (it is in the baseline) and the
  old dump has no rows for it, while `$DATA_DIR/jobs` still holds every
  script. The image reads a script from the DB only when a row for it exists
  and falls back to the file otherwise (`reason=fallback`), but every save
  writes the DB, so the two copies diverge from the first edit and 0009b
  later deletes the files. Backfill before `up`:

  ```bash
  deploy/compose-prod.sh run --rm app node bin/lair jobs import-scripts --apply
  ```

  Dry-run first (no `--apply`): a name whose file and row hash differ is a
  conflict and aborts the whole import instead of guessing.

- **A current dump on a pre-rebuild image.** The image's journal is older than the
  ledger, so `migrate` no-ops and the app runs without touching
  `job_scripts`: edits land in `$DATA_DIR` only, the rows stay stale, and the
  next start on the older image reads the stale rows. Nothing errors.
- **A dump restored over live schemas.** `pg_restore` fails on existing
  objects; `--clean` leaves the tables the old dump does not contain. §3 drops
  `public` and `drizzle` first for this reason.
- **A dump paired with a different `$DATA_DIR`.** Mixing a hand-picked dump
  with yesterday's data tree gives scripts and rows from different moments.
  After a restore, dry-run the exporter against the live tree; it compares
  each row's `content_hash` with the file and writes nothing:

  ```bash
  deploy/compose-prod.sh run --rm app sh -c \
    'node bin/lair jobs export-scripts --out "$DATA_DIR/jobs"'
  ```

`deploy/restore-drill.sh` (§4.5) proves the dump's data, not its generation:
row counts and FK orphaning can pass on a dump that will fail A8. Keep the
gate output with the drill receipt.

## Monitoring handoff notes (runbook §5.1, §5.7)

### 5.1 healthchecks ownership — handoff note

**Handoff note:** the original monitoring task list said "deadman (5m), backup, optional external
HTTP" — the backup stack alone now owns four of these, and `CHECK_PING_URL`
changed owner (systemd weekly unit → Backrest `checkPolicy`). Do not copy the
old timer's period; use the runbook table.

### 5.7 Game day — local receipt

Local receipt (2026-11-16):
**pg detected 10 s / recovered 10 s · container detected 10 s / recovered 11 s**
(gatus v5.38.0, `postgres:18`, `nginx:alpine`).

## Drills (runbook §6.2)

### 6.2 Stop-write window drill (`job_scripts`)

Status: `0009b` was never shipped as a migration folder and the filesystem
fallback (`reason=fallback`) is still in place, so this is the rehearsal for a
cutover that has not happened; re-read it against the code before running it.

`0009b` makes `job_scripts` the only script source, so the cutover needs a
short **stop-write window**: stop the drain, migrate, export the table to the
filesystem layout as the rollback artifact, import it back, verify. Rehearse on
a copy — never on the database the app is serving.

**Expected**: no run is claimed while the window is open (the drain is the only
claimant and schedules live in the DB), the migration is idempotent, and every
row's `content_hash` survives export -> wipe -> import byte for byte. A second
import reports `0 insert, 0 replace, N unchanged`.

```bash
# 0. stop writes (systemd box). The timer is the only claimant.
sudo systemctl stop web-lair-drain.timer
systemctl list-timers --all | grep web-lair-drain   # must print nothing
pgrep -af 'jobs/drain.ts'                          # must print nothing

# 1. copy the live database (read-only on the source)
deploy/compose-prod.sh exec db psql -U "$POSTGRES_USER" -d postgres \
  -c 'drop database if exists m7_drill with (force)' -c 'create database m7_drill'
deploy/compose-prod.sh exec db bash -c \
  'pg_dump -U "$POSTGRES_USER" -Fc "$POSTGRES_DB" | pg_restore -U "$POSTGRES_USER" -d m7_drill'

# 2. point the ops CLI at the copy and walk the window
export DATABASE_URL="postgres://...@db:5432/m7_drill"
node bin/lair db migrate-prod
OUT=/srv/web-lair/drills/job-scripts-$(date +%F)
node bin/lair jobs export-scripts --out "$OUT" --apply
psql "$DATABASE_URL" -c 'delete from job_scripts'            # the cutover moment
node bin/lair jobs import-scripts --dir "$OUT" --apply
psql "$DATABASE_URL" -c 'select name, content_hash from job_scripts order by name'
node bin/lair jobs import-scripts --dir "$OUT" --apply       # must be a no-op
```

`bin/lair` prints its `target:` banner from `.env`, not from a `DATABASE_URL`
override, so during a drill that banner can name the live database while the
command runs against the copy. Trust the `psql` counts (step 1 vs step 2), not
the banner; the drill script prints the child's resolution
(`child resolves: localhost:5432/m7_drill`) before migrating.

Measured 2026-11-22 on the local Windows host (`local` -> `m7_drill`, 60
tables, two seeded fixture rows — `local` ships `job_scripts` empty, so the
drill seeds two scripts or the round trip would "pass" on zero rows). Script and log are operator-side drill artifacts.

| Step                | Command                                        | Expected                                         | Measured   |
| ------------------- | ---------------------------------------------- | ------------------------------------------------ | ---------- |
| 0 stop drain        | no drain process alive (no systemd on Windows) | 0 processes, warning is the only thing stopping  | 0.95 s     |
| 1 copy              | `pg_dump -Fc local \| pg_restore -d m7_drill`  | 60 tables, `job_scripts` row count preserved     | 2.31 s     |
| 2 migrate           | `node bin/lair db migrate-prod`                | `[migrate] migrations applied`, ledger intact    | 1.70 s     |
| 3 seed (drill only) | `jobs import-scripts --dir <fixtures> --apply` | 2 inserts                                        | 1.04 s     |
| 4 export            | `jobs export-scripts --out <dir> --apply`      | every row verified, file sha256 = `content_hash` | 0.55 s     |
| 5 wipe              | `delete from job_scripts`                      | 0 rows (the cutover moment)                      | 0.81 s     |
| 6 import            | `jobs import-scripts --dir <dir> --apply`      | rows re-inserted                                 | 0.79 s     |
| 7 verify            | hash diff + second import                      | identical hashes; `0 insert, 0 replace`          | 0.82 s     |
| **total**           |                                                |                                                  | **9.79 s** |

A second run of the same script measured **10.39 s** end to end (copy 2.64 s,
migrate 1.77 s); per-step numbers drift by a few tenths of a second on this
host, which is why the window is budgeted as "seconds", not as the table.

On the production box the window is dominated by the dump/restore and by the
row count of `job_scripts` (each row is read, hashed and re-written twice); the
local copy above is the floor, not a promise. A 10 s window is enough for a
handful of scripts — do not extrapolate it to a table of thousands.

**Drill finding (fixed in this lane)**: the importer pre-serialized
`dismissed_hashes` with `JSON.stringify`, and postgres.js serializes a jsonb
parameter itself — the first insert of any row failed
`job_scripts_dismissed_shape_check`. `jobs import-scripts` therefore could not
write a single row on an older build; the fix is in `scripts/jobs-import-scripts.ts`
with a parameter-encoding regression test in
`src/lib/server/jobs-scripts-transfer.test.ts`. An operator running this drill
before that build must not treat a failed import as "0 rows, nothing to do".
