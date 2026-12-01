package apply

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"web-lair/installer/internal/api"
	"web-lair/installer/internal/contract"
	"web-lair/installer/internal/exec"
	"web-lair/installer/internal/receipt"
	"web-lair/installer/internal/state"
	"web-lair/installer/internal/svcprobe"
)

// Installer executes a derived plan with privileges: write-file steps
// (.env managed block / state rebind), guarded delete-file steps, and argv
// steps through the whitelist executor. State transitions and the receipt
// are written here.
type Installer struct {
	AppDir          string
	DataDir         string
	Contract        *contract.Contract
	UserSecretsFile string // user-dir 0600 secrets file channel (pkexec clears env, so pass via file)
	ImageTag        string // pinned into APP_IMAGE / BACKREST_IMAGE
	MachineIDPath   string // Linux identity source, default /etc/machine-id
	ContractVersion string
	Answers         api.Answers
	Ex              *exec.Executor
	FS              FS
	Emit            func(api.Event)
	Store           state.Store

	envSHA       string
	backupEnvSHA string
	generated    []string
	pulled       string
	unitFiles    []api.FileFingerprint
}

// handle runs one plan step. Optional steps tolerate failure with a warning
// event — e.g. pausing a drain timer an install predating host-unit support
// never created.
func (in *Installer) handle(ctx context.Context, st api.Step) error {
	err := in.handleStep(ctx, st)
	if err != nil && st.Optional {
		if in.Emit != nil {
			in.Emit(api.Event{SchemaVersion: api.SchemaEvent, Step: st.ID, Phase: "post",
				Level: "warn", Code: "WL-EXEC-OPTIONAL", Msg: err.Error()})
		}
		return nil
	}
	return err
}

func (in *Installer) handleStep(ctx context.Context, st api.Step) error {
	switch st.Kind {
	case api.StepWriteFile:
		base := filepath.Base(st.WritePath)
		switch {
		case base == ".env":
			return in.writeEnv()
		case base == "state.json":
			return in.rebindState()
		case isInstallerUnit(base):
			return in.writeSystemdUnit(st.WritePath, base)
		default:
			return fmt.Errorf("unsupported write-file target %q (installer-owned paths only)", st.WritePath)
		}
	case api.StepDeleteFile:
		return in.deleteOwned(st.WritePath)
	case api.StepLoadImage:
		if len(st.Argv) > 0 {
			if _, err := in.Ex.Run(ctx, st.Argv); err != nil {
				return err
			}
		}
		if st.Digest != "" {
			if err := exec.VerifyImageDigest(ctx, in.Ex.Run, st.Image, st.Digest); err != nil {
				return err
			}
		}
		if st.ID == "S2-app" {
			// state/receipt identify BYTES: an offline load must record the
			// digest-backed reference, not the tag (tag alone is unpinned).
			if st.Digest != "" {
				in.pulled = st.Image + "@" + st.Digest
			} else {
				in.pulled = st.Image
			}
		}
		return nil
	case api.StepPullImage:
		if st.ID == "S2-app" || strings.Contains(st.Image, "/app:") { // the app image is the receipt/state axis
			in.pulled = st.Image
		}
		if len(st.Argv) == 0 {
			return nil
		}
		if err := in.pullWithRetry(ctx, st); err != nil {
			return err
		}
		if st.ID != "S2-app" {
			return nil
		}
		digest, err := in.resolveRepoDigest(ctx, st.Image)
		if err != nil {
			return err
		}
		in.pulled = digest
		return nil
	default:
		if len(st.Argv) == 0 {
			return nil
		}
		_, err := in.Ex.Run(ctx, st.Argv)
		return err
	}
}

// resolveRepoDigest reads the registry-backed digest after a tag pull. An
// unpinned local image fails because state and receipt must identify bytes.
func (in *Installer) resolveRepoDigest(ctx context.Context, image string) (string, error) {
	out, err := in.Ex.Run(ctx, []string{
		"docker", "image", "inspect", "--format", "{{join .RepoDigests \",\"}}", image,
	})
	if err != nil {
		return "", err
	}
	for _, entry := range strings.Split(strings.TrimSpace(out), ",") {
		entry = strings.TrimSpace(entry)
		at := strings.Index(entry, "@sha256:")
		if at < 0 {
			continue
		}
		return entry, nil
	}
	return "", fmt.Errorf("pulled image %q has no registry digest", image)
}

// isInstallerUnit accepts only repo-owned unit names; anything else is a
// plan-generation bug and must be refused, not written to /etc.
func isInstallerUnit(name string) bool {
	if !strings.HasPrefix(name, "web-lair-") {
		return false
	}
	return strings.HasSuffix(name, ".service") || strings.HasSuffix(name, ".timer")
}

// writeSystemdUnit renders deploy/systemd/<unit> with the app dir substituted
// for the /srv/web-lair/app paths baked into the repo-owned units, then
// installs it under /etc/systemd/system (deploy/RUNBOOK.md).
func (in *Installer) writeSystemdUnit(dest, unit string) error {
	if dir := filepath.ToSlash(filepath.Dir(dest)); dir != "/etc/systemd/system" {
		return fmt.Errorf("refusing unit install outside /etc/systemd/system: %s", dest)
	}
	tpl, err := in.FS.ReadFile(filepath.Join(in.AppDir, "deploy", "systemd", unit))
	if err != nil {
		return fmt.Errorf("read unit template %s: %w", unit, err)
	}
	content := strings.ReplaceAll(tpl, "/srv/web-lair/app", filepath.ToSlash(in.AppDir))
	if err := in.FS.WriteFile(dest, content); err != nil {
		return err
	}
	sum := sha256.Sum256([]byte(content))
	in.unitFiles = append(in.unitFiles, api.FileFingerprint{
		Path: filepath.ToSlash(dest), SHA256: hex.EncodeToString(sum[:]),
	})
	return nil
}

// pullWithRetry absorbs short registry/network failures. Permanent errors
// (denied, manifest unknown) still fail immediately so credentials and refs
// get fixed rather than silently retried.
func (in *Installer) pullWithRetry(ctx context.Context, st api.Step) error {
	var lastErr error
	for attempt := 1; attempt <= 3; attempt++ {
		_, lastErr = in.Ex.Run(ctx, st.Argv)
		if lastErr == nil || !transientPullError(lastErr.Error()) {
			return lastErr
		}
		if attempt < 3 {
			time.Sleep(time.Duration(attempt) * 3 * time.Second)
		}
	}
	return fmt.Errorf("%w (after 3 attempts)", lastErr)
}

func transientPullError(msg string) bool {
	msg = strings.ToLower(msg)
	for _, marker := range []string{
		"eof", "connection reset", "failed to do request", "timeout",
		"temporary failure", "unexpected end of json",
	} {
		if strings.Contains(msg, marker) {
			return true
		}
	}
	return false
}

func (in *Installer) writeEnv() error {
	envPath := filepath.Join(in.Answers.Paths.AppDir, ".env")
	backupPath := filepath.Join(in.Answers.Paths.AppDir, "deploy", "backup.env")
	existing, err := in.FS.ReadFile(envPath)
	if err != nil && !os.IsNotExist(err) {
		return fmt.Errorf("read .env: %w", err)
	}
	existingBackup, err := in.FS.ReadFile(backupPath)
	if err != nil && !os.IsNotExist(err) {
		return fmt.Errorf("read backup.env: %w", err)
	}
	userSecrets, err := in.readUserSecrets()
	if err != nil {
		return fmt.Errorf("read user secrets: %w", err)
	}
	envOut, backupOut, generated, err := RenderInstallEnv(in.Contract, in.Answers, existing, existingBackup, userSecrets, in.ImageTag)
	if err != nil {
		return err
	}
	if err := in.FS.WriteFile(envPath, envOut); err != nil {
		return err
	}
	if err := in.FS.WriteFile(backupPath, backupOut); err != nil {
		return err
	}
	sum := sha256.Sum256([]byte(envOut))
	in.envSHA = hex.EncodeToString(sum[:])
	sumB := sha256.Sum256([]byte(backupOut))
	in.backupEnvSHA = hex.EncodeToString(sumB[:])
	in.generated = generated
	return nil
}

// rebindState writes a fresh identity after a restore.
func (in *Installer) rebindState() error {
	old, _ := in.Store.Load()
	st := api.State{
		SchemaVersion:   api.SchemaState,
		InstallID:       NewUUID(),
		HostID:          NewUUID(),
		ContractVersion: in.ContractVersion,
		State:           api.StateInstalled,
	}
	if old != nil {
		st.MachineIDHash = old.MachineIDHash
		st.ContractVersion = old.ContractVersion
		st.ImageDigest = old.ImageDigest
	}
	return in.Store.Save(&st)
}

// deleteOwned refuses any path outside <dataDir>/installer (
// uninstall never touches data volumes/DATA_DIR contents beyond installer state).
func (in *Installer) deleteOwned(path string) error {
	allowed := filepath.ToSlash(filepath.Join(in.DataDir, "installer"))
	p := filepath.ToSlash(path)
	if p != allowed && !strings.HasPrefix(p, allowed+"/") {
		return fmt.Errorf("refusing delete outside %s: %s", allowed, path)
	}
	return in.FS.RemoveAll(path)
}

// RunInstall executes the plan and manages state transitions + receipt.
// Returns the CLI exit code (0 ok / 5 aborted-failed).
func (in *Installer) RunInstall(ctx context.Context, p api.Plan, ctl exec.ControlDir) int {
	st, err := in.Store.Load()
	if err != nil {
		return in.fail("load state: %v", err)
	}
	if st == nil {
		st = &api.State{SchemaVersion: api.SchemaState, InstallID: NewUUID(), HostID: NewUUID(),
			ContractVersion: in.ContractVersion, State: api.StatePlanned}
	}
	// Older applying states were created before identity/image fields landed.
	// Backfill them in place so status, restore gates and receipts stay usable.
	if st.HostID == "" {
		st.HostID = NewUUID()
	}
	if st.MachineIDHash == "" {
		st.MachineIDHash = in.machineIDHash(st.HostID)
	}
	if st.ContractVersion == "" {
		st.ContractVersion = in.ContractVersion
	}
	p.InstallID = st.InstallID
	st.State = api.StateApplying
	if err := in.Store.Save(st); err != nil {
		return in.fail("save state: %v", err)
	}
	var nextSeq int64 = 1
	if journal, jerr := in.Store.Journal(); jerr == nil {
		for _, ev := range journal {
			if ev.Seq >= nextSeq {
				nextSeq = ev.Seq + 1
			}
		}
	}
	emit := func(ev api.Event) {
		ev.InstallID = st.InstallID
		if in.Emit != nil {
			in.Emit(ev)
		}
	}
	code := exec.RunStepsFrom(nextSeq, ctx, p.Steps, ctl, emit, in.handle)
	if code != exec.ExitOK {
		exit := api.ExitExec
		st.State = api.StateApplying // journal is the recovery source
		_ = in.Store.Save(st)
		emit(api.Event{SchemaVersion: api.SchemaEvent, Step: "apply", Phase: "abort", Level: "error",
			Code: "WL-EXEC-1", Msg: fmt.Sprintf("apply failed with exit %d; state left applying", exit)})
		_ = exit
		return exit
	}
	st.State = api.StateInstalled
	if in.pulled == "" {
		in.pulled = planAppImage(p)
	}
	st.ImageDigest = in.pulled
	if err := in.Store.Save(st); err != nil {
		return in.fail("save state: %v", err)
	}
	rec := receipt.Build(receipt.Input{
		InstallID: st.InstallID,
		Versions: api.Versions{
			Installer: "web-lair-installer",
			AppImage:  st.ImageDigest,
			Contract:  in.ContractVersion,
			Schema:    "contract-v" + in.ContractVersion,
		},
		ImageRef:       in.pulled,
		PlanHash:       p.PlanHash,
		Files:          in.fileFingerprints(),
		SecretRefs:     in.generated,
		SecretRecovery: in.secretRecovery(),
	})
	b, err := json.MarshalIndent(rec, "", "  ")
	if err == nil {
		_ = in.FS.WriteFile(filepath.Join(in.DataDir, "installer", "install-report.json"), string(b)+"\n")
	}
	return api.ExitOK
}

// machineIDHash returns a stable host fingerprint. Missing machine-id uses a
// synthetic fallback so older resumed installs remain distinguishable.
func (in *Installer) machineIDHash(hostID string) string {
	machineIDPath := in.MachineIDPath
	if machineIDPath == "" {
		machineIDPath = "/etc/machine-id"
	}
	b, err := os.ReadFile(machineIDPath)
	if err != nil || len(strings.TrimSpace(string(b))) == 0 {
		b = []byte("web-lair-install:" + hostID)
	}
	sum := sha256.Sum256(bytes.TrimSpace(b))
	return hex.EncodeToString(sum[:])
}

// planAppImage finds the app image recorded by the plan.
func planAppImage(p api.Plan) string {
	for _, st := range p.Steps {
		if st.ID == "S2-app" && st.Image != "" {
			return st.Image
		}
	}
	return ""
}

// secretRecovery maps every installer-managed secret (and the restic
// repository locations) to its managed file. The list is the frozen contract
// inventory, NOT the names freshly generated by this run: a resumed/offline
// apply reuses secrets written by an earlier attempt and the recovery
// document must stay complete regardless. No values, no hashes.
func (in *Installer) secretRecovery() []api.SecretRecovery {
	envPath := filepath.ToSlash(filepath.Join(in.AppDir, ".env"))
	backupPath := filepath.ToSlash(filepath.Join(in.AppDir, "deploy", "backup.env"))
	type ref struct{ name, path string }
	refs := []ref{{"RESTIC_PASSWORD", backupPath}, {"RESTIC_CONFIG_PASSWORD", backupPath},
		{"RESTIC_REPOSITORY", backupPath}, {"RESTIC_CONFIG_REPOSITORY", backupPath}}
	var names []string
	for _, e := range in.Contract.AllEnv() {
		if (e.Required && e.Sensitive) || e.Name == "ADMIN_SETUP_TOKEN" ||
			e.Name == "RUSTFS_ACCESS_KEY" || e.Name == "RUSTFS_SECRET_KEY" {
			refs = append(refs, ref{e.Name, envPath})
			names = append(names, e.Name)
		}
	}
	sort.Strings(names)
	out := make([]api.SecretRecovery, 0, len(refs))
	for _, r := range refs {
		out = append(out, api.SecretRecovery{Name: r.name, Path: r.path})
	}
	return out
}

// Pulled returns the recorded app image (state/receipt axis).
func (in *Installer) Pulled() string {
	return in.pulled
}

// readUserSecrets parses the shared 0600 secrets-file channel.
func (in *Installer) readUserSecrets() (map[string]string, error) {
	return svcprobe.ReadSecrets(in.UserSecretsFile)
}

func (in *Installer) fileFingerprints() []api.FileFingerprint {
	var out []api.FileFingerprint
	out = append(out, in.unitFiles...)
	if in.envSHA != "" {
		out = append(out, api.FileFingerprint{Path: filepath.Join(in.AppDir, ".env"), SHA256: in.envSHA})
		out = append(out, api.FileFingerprint{Path: filepath.Join(in.AppDir, "deploy", "backup.env"), SHA256: in.backupEnvSHA})
	}
	return out
}

func (in *Installer) fail(format string, a ...any) int {
	fmt.Fprintf(os.Stderr, "apply: "+format+"\n", a...)
	return api.ExitExec
}
