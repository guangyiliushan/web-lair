package apply

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"web-lair/installer/internal/api"
	"web-lair/installer/internal/exec"
	"web-lair/installer/internal/model"
	"web-lair/installer/internal/plan"
	"web-lair/installer/internal/state"
)

type fakeFS struct {
	files  map[string]string
	delete []string
	errs   map[string]error
}

func newFakeFS() *fakeFS {
	return &fakeFS{files: map[string]string{}, errs: map[string]error{}}
}

func (f *fakeFS) ReadFile(p string) (string, error) {
	p = filepath.ToSlash(p)
	if v, ok := f.files[p]; ok {
		return v, nil
	}
	return "", os.ErrNotExist
}

func (f *fakeFS) WriteFile(p, content string) error {
	p = filepath.ToSlash(p)
	if e, ok := f.errs[p]; ok {
		return e
	}
	f.files[p] = content
	return nil
}

func (f *fakeFS) RemoveAll(p string) error {
	p = filepath.ToSlash(p)
	f.delete = append(f.delete, p)
	delete(f.files, p)
	return nil
}

func (f *fakeFS) adapters() FS {
	return FS{ReadFile: f.ReadFile, WriteFile: f.WriteFile, RemoveAll: f.RemoveAll, Stat: f.Stat}
}

func (f *fakeFS) Stat(p string) (bool, error) {
	_, ok := f.files[p]
	return ok, nil
}

type errNotExist struct{}

func (errNotExist) Error() string        { return "not exist" }
func (errNotExist) Is(target error) bool { return true }

func newTestInstaller(t *testing.T, appDir, dataDir string, fs *fakeFS) (*Installer, plan.Builder, api.Answers) {
	t.Helper()
	cs, err := model.Load(filepath.Join("..", "model", "components.yaml"))
	if err != nil {
		t.Fatal(err)
	}
	c := loadContract(t)
	a := api.Answers{
		SchemaVersion: api.SchemaAnswers,
		Components:    []string{},
		Paths:         api.Paths{AppDir: appDir, DataDir: dataDir, BackupDir: dataDir + "/backups"},
		Domain:        api.Domain{Domain: "lair.example.com", ACMEEmail: "ops@example.com", Origin: "https://lair.example.com"},
	}
	ex := exec.New()
	ex.Register("docker", "compose", "pull")
	ex.Register("install", "-d")
	ex.Register("chown", "-R")
	ex.Register("systemctl", "daemon-reload", "enable")
	ex.Register("chmod", "0644")
	for _, u := range plan.SystemdUnits() {
		fs.files["/proj/deploy/systemd/"+u] = "ExecStart=/srv/web-lair/app/run\n"
	}
	ex.Runner = func(ctx context.Context, argv []string) (string, error) {
		if len(argv) > 4 && argv[1] == "image" {
			return "ghcr.io/guangyiliushan/web-lair@sha256:" + strings.Repeat("a", 64), nil
		}
		return "ok", nil
	}
	in := &Installer{
		AppDir: appDir, DataDir: dataDir,
		Contract: c, ContractVersion: c.ContractVersion, Answers: a, ImageTag: "v0.0.1-alpha.1", MachineIDPath: filepath.Join(t.TempDir(), "machine-id"),
		Ex: ex, FS: fs.adapters(),
		Store: state.Store{Dir: filepath.Join(t.TempDir(), "installer")},
	}
	return in, plan.Builder{Components: cs, Contract: c, ImageTag: "v0.0.1-alpha.1"}, a
}

func TestInstallFlowWritesEnvStateReceipt(t *testing.T) {
	fs := newFakeFS()
	in, b, a := newTestInstaller(t, "/proj", "/data", fs)
	p, err := b.Build(a, "apply")
	if err != nil {
		t.Fatal(err)
	}
	var events []api.Event
	in.Emit = func(ev api.Event) { events = append(events, ev) }
	code := in.RunInstall(context.Background(), p, exec.ControlDir{})
	if code != api.ExitOK {
		for _, ev := range events {
			t.Logf("event %s %s %s %s", ev.Step, ev.Phase, ev.Level, ev.Msg)
		}
		t.Fatalf("exit %d", code)
	}
	env := fs.files["/proj/.env"]
	if !strings.Contains(env, "DOMAIN=lair.example.com") || len(strings.Split(strings.Split(env, "POSTGRES_PASSWORD=")[1], "\n")[0]) != 64 {
		t.Logf("files: %v", fs.files)
		t.Fatalf(".env wrong:\n%s", env)
	}
	if strings.Contains(env, "DATABASE_URL=${") {
		t.Fatalf("derived template not rendered:\n%s", env)
	}
	st, err := in.Store.Load()
	if err != nil || st == nil || st.State != api.StateInstalled {
		t.Fatalf("state: %+v %v", st, err)
	}
	if st.ImageDigest == "" || !strings.Contains(st.ImageDigest, "ghcr.io/guangyiliushan/web-lair@sha256:") {
		t.Fatalf("image digest not recorded: %+v", st)
	}
	receiptBody := fs.files["/data/installer/install-report.json"]
	if !strings.Contains(receiptBody, "installId") {
		t.Fatal("receipt missing")
	}
	if !strings.Contains(receiptBody, "\"name\": \"ADMIN_SETUP_TOKEN\"") || !strings.Contains(receiptBody, "\"path\": \"/proj/.env\"") {
		t.Fatalf("secret recovery missing:\n%s", receiptBody)
	}
	if strings.Count(receiptBody, "\"name\": \"POSTGRES_PASSWORD\"") != 1 {
		t.Fatalf("secret recovery not deduplicated:\n%s", receiptBody)
	}
	if !strings.Contains(receiptBody, "\"path\": \"/proj/deploy/backup.env\"") {
		t.Fatalf("backup secret location missing:\n%s", receiptBody)
	}

	// idempotent: same answers again → identical .env bytes
	p2, _ := b.Build(a, "apply")
	in2, _, _ := newTestInstaller(t, "/proj", "/data", fs)
	if code := in2.RunInstall(context.Background(), p2, exec.ControlDir{}); code != api.ExitOK {
		t.Fatalf("second run exit %d", code)
	}
	if fs.files["/proj/.env"] != env {
		t.Fatal(".env not byte-stable across runs")
	}
	if in2.envSHA != in.envSHA {
		t.Fatal("env hash changed without content change")
	}
}

func TestRunInstallBackfillsIdentityAndImage(t *testing.T) {
	fs := newFakeFS()
	in, b, a := newTestInstaller(t, "/proj", "/data", fs)
	in.MachineIDPath = filepath.Join(t.TempDir(), "machine-id")
	if err := os.WriteFile(in.MachineIDPath, []byte("machine-id\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	p, err := b.Build(a, "preview")
	if err != nil {
		t.Fatal(err)
	}
	st0, err := in.Store.Load()
	if err != nil || st0 != nil {
		t.Fatalf("fresh store: %+v %v", st0, err)
	}
	code := in.RunInstall(context.Background(), p, exec.ControlDir{})
	if code != api.ExitOK {
		t.Fatalf("install exit %d", code)
	}
	st, err := in.Store.Load()
	if err != nil || st == nil {
		t.Fatalf("state: %+v %v", st, err)
	}
	if st.HostID == "" || len(st.MachineIDHash) != 64 || st.ImageDigest == "" {
		t.Fatalf("identity/image not backfilled: %+v", st)
	}
	if st.ImageDigest != "ghcr.io/guangyiliushan/web-lair@sha256:"+strings.Repeat("a", 64) {
		t.Fatalf("image mismatch: %q", st.ImageDigest)
	}
}

func TestPullWithRetryRecoversTransientFailure(t *testing.T) {
	fs := newFakeFS()
	in, _, _ := newTestInstaller(t, "/proj", "/data", fs)
	calls := 0
	in.Ex.Runner = func(ctx context.Context, argv []string) (string, error) {
		calls++
		if argv[1] == "image" {
			return "app@sha256:" + strings.Repeat("a", 64), nil
		}
		if calls < 3 {
			return "", fmt.Errorf("failed to do request: EOF")
		}
		return "", nil
	}
	step := api.Step{ID: "S2-app", Kind: api.StepPullImage, Image: "app:tag",
		Argv: []string{"docker", "pull", "app:tag"}}
	if err := in.handle(context.Background(), step); err != nil {
		t.Fatal(err)
	}
	want := "app@sha256:" + strings.Repeat("a", 64)
	if calls != 4 || in.Pulled() != want {
		t.Fatalf("calls=%d pulled=%q want=%q", calls, in.Pulled(), want)
	}
}

func TestDeleteGuardRefusesOutsideStateDir(t *testing.T) {
	fs := newFakeFS()
	in, _, _ := newTestInstaller(t, "/proj", "/data", fs)
	if err := in.deleteOwned("/etc"); err == nil || !strings.Contains(err.Error(), "refusing") {
		t.Fatalf("guard: %v", err)
	}
	if err := in.deleteOwned("/data/installer"); err != nil {
		t.Fatalf("owned path must be allowed: %v", err)
	}
	if len(fs.delete) != 1 || fs.delete[0] != "/data/installer" {
		t.Fatalf("delete calls: %v", fs.delete)
	}
}

func TestRebindStateWritesFreshIdentity(t *testing.T) {
	fs := newFakeFS()
	in, _, _ := newTestInstaller(t, "/proj", "/data", fs)
	in.Store.Save(&api.State{SchemaVersion: api.SchemaState, InstallID: "old", HostID: "oldh",
		MachineIDHash: "mh", ContractVersion: "1.0.0", State: api.StateInstalled})
	if err := in.rebindState(); err != nil {
		t.Fatal(err)
	}
	st, _ := in.Store.Load()
	if st.InstallID == "old" || st.HostID == "oldh" || st.MachineIDHash != "mh" {
		t.Fatalf("rebind wrong: %+v", st)
	}
	b, _ := json.Marshal(st)
	if !strings.Contains(string(b), "installed") {
		t.Fatalf("state: %s", b)
	}
}

func TestLoadImageVerifiesDigest(t *testing.T) {
	fs := newFakeFS()
	in, _, _ := newTestInstaller(t, "/proj", "/data", fs)
	in.Ex.RegisterLoad()
	var commands [][]string
	in.Ex.Runner = func(ctx context.Context, argv []string) (string, error) {
		commands = append(commands, argv)
		if argv[1] == "image" {
			return "ghcr.io/guangyiliushan/web-lair@sha256:" + strings.Repeat("a", 64), nil
		}
		return "", nil
	}
	step := api.Step{ID: "S2-app", Kind: api.StepLoadImage, Image: "ghcr.io/guangyiliushan/web-lair:vG",
		Digest: "sha256:" + strings.Repeat("a", 64), Argv: []string{"docker", "load", "-i", "/images/app.tar"}}
	if err := in.handle(context.Background(), step); err != nil {
		t.Fatal(err)
	}
	// Pulled must be the digest-backed reference (bytes identity), not the tag.
	wantPulled := step.Image + "@" + step.Digest
	if in.Pulled() != wantPulled || len(commands) != 2 {
		t.Fatalf("pulled=%q want=%q commands=%v", in.Pulled(), wantPulled, commands)
	}
	step.Digest = "sha256:" + strings.Repeat("b", 64)
	if err := in.handle(context.Background(), step); err == nil || !strings.Contains(err.Error(), "digest mismatch") {
		t.Fatalf("digest mismatch must fail: %v", err)
	}
}

func TestInstallWritesRenderedSystemdUnits(t *testing.T) {
	fs := newFakeFS()
	in, b, a := newTestInstaller(t, "/proj", "/data", fs)
	p, err := b.Build(a, "apply")
	if err != nil {
		t.Fatal(err)
	}
	var reload, enable bool
	for _, st := range p.Steps {
		switch st.ID {
		case "S10reload":
			reload = true
		case "S10enable":
			enable = strings.Contains(strings.Join(st.Argv, " "), "web-lair-drain.timer")
		}
	}
	if !reload || !enable {
		t.Fatalf("systemd steps missing: reload=%v enable=%v", reload, enable)
	}
	in.Ex.Runner = func(ctx context.Context, argv []string) (string, error) {
		if len(argv) > 4 && argv[1] == "image" {
			return "ghcr.io/guangyiliushan/web-lair@sha256:" + strings.Repeat("a", 64), nil
		}
		return "ok", nil
	}
	var events []api.Event
	in.Emit = func(ev api.Event) { events = append(events, ev) }
	if code := in.RunInstall(context.Background(), p, exec.ControlDir{}); code != api.ExitOK {
		for _, ev := range events {
			t.Logf("event %s %s %s %s", ev.Step, ev.Phase, ev.Level, ev.Msg)
		}
		t.Fatalf("exit %d", code)
	}
	unit := fs.files["/etc/systemd/system/web-lair-drain.service"]
	if !strings.Contains(unit, "/proj") || strings.Contains(unit, "/srv/web-lair/app") {
		t.Fatalf("unit not rendered to app dir:\n%s", unit)
	}
	if len(in.unitFiles) != len(plan.SystemdUnits()) {
		t.Fatalf("unit fingerprints: %d want %d", len(in.unitFiles), len(plan.SystemdUnits()))
	}
}

func TestWriteSystemdUnitGuards(t *testing.T) {
	fs := newFakeFS()
	in, _, _ := newTestInstaller(t, "/proj", "/data", fs)
	st := api.Step{Kind: api.StepWriteFile, WritePath: "/etc/systemd/system/evil.service"}
	if err := in.handle(context.Background(), st); err == nil {
		t.Fatal("non-installer unit must be refused")
	}
	st = api.Step{Kind: api.StepWriteFile, WritePath: "/tmp/web-lair-drain.timer"}
	if err := in.handle(context.Background(), st); err == nil {
		t.Fatal("unit outside /etc/systemd/system must be refused")
	}
	if err := in.writeSystemdUnit("/etc/systemd/system/web-lair-drain.timer", "missing.timer"); err == nil {
		t.Fatal("missing template must fail")
	}
}

func TestOptionalStepToleratesFailure(t *testing.T) {
	fs := newFakeFS()
	in, _, _ := newTestInstaller(t, "/proj", "/data", fs)
	in.Ex.Runner = func(ctx context.Context, argv []string) (string, error) {
		return "", fmt.Errorf("unit not loaded")
	}
	st := api.Step{ID: "X2", Kind: api.StepExec,
		Argv:     []string{"systemctl", "disable", "--now", "web-lair-drain.timer"},
		Optional: true}
	var warned bool
	in.Emit = func(ev api.Event) {
		if ev.Level == "warn" && ev.Code == "WL-EXEC-OPTIONAL" {
			warned = true
		}
	}
	if err := in.handle(context.Background(), st); err != nil {
		t.Fatalf("optional step must tolerate failure: %v", err)
	}
	if !warned {
		t.Fatal("optional failure must emit warning event")
	}
	st.Optional = false
	if err := in.handle(context.Background(), st); err == nil {
		t.Fatal("non-optional step must fail")
	}
}
