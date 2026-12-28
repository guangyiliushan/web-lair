# web-lair installer

Installer for the target Linux hosts — Ubuntu 24.04 / Debian 12 on Docker, Rocky 9
on Podman/Quadlet, kind, Helm (external services only). One command to the home
page, full lifecycle (install / verify / upgrade / rollback / repair / uninstall /
restore / status / plan / doctor / collect), with a CLI, a TUI and a standalone
GUI sharing one core.

Architecture decisions are not written up as a document: they are expressed only
as code, tests and schema constraints (no IR / no Web UI / two binaries /
three-source state / pkexec + planHash / Fyne).

## Status

Known gaps at this point: CI runs, the full crash matrix, the VM matrix
(Ubuntu/Rocky/Debian), measured upgrade paths, a second-operator blind install,
SUS testing.

## Development

```bash
cd installer
go test ./...        # all unit tests (no Docker needed)
go run ./cmd/web-lair-installer --help
```

Dependencies: Go 1.26+. Only three third-party dependencies (`cobra` /
`yaml.v3` / `jsonschema`); the core binary has no GUI library.

## CLI (headless, everything supports --json)

```text
web-lair-installer preflight [--secrets-file F] [--json]  # host preflight + external probes; exit 4 = a required item failed
web-lair-installer plan --answers a.json [--json]    # preview only: prints the plan + planHash
web-lair-installer apply --answers a.json --expect-plan-hash H --data-dir D [--control-dir C] [--secrets-file F] [--json]
                                                      # privileged: pkexec/sudo; the plan is re-derived as root, a hash mismatch exits 3
sudo web-lair-installer status --data-dir D [--json] # state.json is root 0600
web-lair-installer verify --answers a.json --app-dir A [--json]   # the 10 in-container self-checks; exit 6 = failed
sudo web-lair-installer doctor [--answers a.json] [--secrets-file F] [--app-dir A] [--data-dir D] [--json]
sudo web-lair-installer upgrade --to <tag|digest> --schema-current X --schema-target Y …   # preview
sudo web-lair-installer rollback --to <tag|digest> …      # refuses a schema downgrade (fix forward only)
sudo web-lair-installer repair --check <code> [--confirm] # dry-run by default; destructive steps need the confirmation
sudo web-lair-installer restore --snapshot S --secrets-match --target-empty --schema-current X --schema-target Y …
sudo web-lair-installer uninstall [--confirm]             # keeps data by default
sudo web-lair-installer collect --data-dir D --out bundle.zip   # support bundle (no secrets)
web-lair-installer tui [--secrets-file F] [--control-dir C]  # 10-step TUI; the whole TUI runs as root under sudo
```

Exit codes: `0` ok · `1` unexpected · `2` configuration · `3` conflict (including
a planHash mismatch) · `4` probe / preflight failure · `5` execution failure
(including after an abort) · `6` verification failure · `7` lock conflict.

## Security model

- `apply` does not read the preview file: the privileged process re-derives the
  plan from `--answers` and compares it with the `--expect-plan-hash` the user
  saw; a mismatch is refused (exit 3).
- Event stream: the privileged process writes `installer.event/v1` JSONL to
  stdout (passed through by pkexec).
- Pause / abort: user-owned `pause` / `abort` marker files in the control
  directory (`--control-dir`), polled between steps by the root process; abort =
  stop after the current atomic step, and the journal resumes from there.
- Privileged actions are an allowlist plus argv, no shell; secrets are written,
  never read; receipts and support bundles carry no secret value.
- Offline images: `offlineImages` in Answers names `component/tar/digest`;
  `apply` runs `docker load` and then verifies the digest.

## Layout

```
cmd/web-lair-installer/     CLI (cobra)
cmd/web-lair-installer-gui/ Fyne GUI (calls the core through Linux pkexec)
internal/gui/               10-step wizard / management UI (Icon.png = src/lib/assets/mix.svg rasterised; window icon + header mark)
internal/api/               versioned contract (State/Answers/Plan/Event/Receipt/Verify + schema.json + zh/en string tables)
internal/model/             component table (the compose files are the service-graph truth)
internal/contract/          deploy/contract.json loader + schema / cross checks
internal/probe/             host preflight (PF-01..10, effects injectable)
internal/plan/              plan construction + the managed .env block (idempotent)
internal/exec/              argv-allowlisted executor + stepper (control-dir)
internal/state/             state.json / journal.jsonl / lock (atomic writes)
internal/lifecycle/         upgrade/rollback/repair/restore/uninstall plans + gates
internal/apply/             privileged layer: env/secrets rendering, write/delete steps, state machine, receipt
internal/verify/            install-verify/v1 parsing (the app's 10 self-checks)
internal/engine/            install state machine transport (shared by CLI/TUI/GUI)
internal/svcprobe/          real probes for external services (PG/S3/SMTP)
internal/doctor/            doctor composite view
internal/receipt/           install-report/v1
internal/collect/           support bundle (zip, zero secrets)
testdata/answers.json       example answers (placeholder paths); local answers-*.json files stay out of git
packaging/                  nFPM config, AppImage AppRun/.desktop, tar helper
```

## Error codes → RUNBOOK anchors

| Check                                     | Anchor                                  |
| ----------------------------------------- | --------------------------------------- |
| Container runtime                         | `deploy/RUNBOOK.md` §9 `install/docker`  |
| cgroup v2                                 | `install/cgroup`                       |
| uid/gid 1000                              | `install/user`                         |
| DNS                                       | `install/dns`                          |
| Disk                                      | `install/disk`                         |
| Clock                                     | `install/clock`                        |
| Keyring mismatch (restore / upgrade)      | `install/keys`                         |
| Manual deployment path                    | `install/first-deploy`                 |

Installation guide (desktop + CLI/TUI): `docs/INSTALL.md`.
