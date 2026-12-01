package lifecycle

import (
	"errors"
	"path/filepath"
	"strings"
	"testing"

	"web-lair/installer/internal/api"
	"web-lair/installer/internal/contract"
	"web-lair/installer/internal/model"
)

func newBuilder(t *testing.T) *Builder {
	t.Helper()
	cs, err := model.Load(filepath.Join("..", "..", "internal", "model", "components.yaml"))
	if err != nil {
		t.Fatal(err)
	}
	c, err := contract.Load(
		filepath.Join("..", "..", "..", "deploy", "contract.schema.json"),
		filepath.Join("..", "..", "..", "deploy", "contract.json"))
	if err != nil {
		t.Fatal(err)
	}
	return &Builder{Components: cs, Contract: c, ImageTag: "v0.0.1-alpha.1"}
}

func testAnswers() api.Answers {
	return api.Answers{
		SchemaVersion: api.SchemaAnswers,
		Components:    []string{"gatus"},
		Paths:         api.Paths{AppDir: "/opt/web-lair", DataDir: "/srv/web-lair", BackupDir: "/srv/b"},
		Domain:        api.Domain{Domain: "x.example", ACMEEmail: "a@b.c", Origin: "https://x.example"},
	}
}

func installed() *api.State {
	return &api.State{State: api.StateInstalled}
}

func stepIDs(steps []api.Step) []string {
	ids := make([]string, 0, len(steps))
	for _, s := range steps {
		ids = append(ids, s.ID)
	}
	return ids
}

func TestUpgradeGateOrder(t *testing.T) {
	b := newBuilder(t)
	b.SnapshotCheck = func() (bool, error) { return false, nil }
	if _, _, err := b.Upgrade(testAnswers(), installed(), "2026-11-01", "2026-11-30", "app@sha256:aa"); err == nil || !strings.Contains(err.Error(), "no non-empty restic snapshot") {
		t.Fatalf("empty snapshot gate: %v", err)
	}
	probeErr := errors.New("restic unavailable")
	b.SnapshotCheck = func() (bool, error) { return false, probeErr }
	if _, _, err := b.Upgrade(testAnswers(), installed(), "2026-11-01", "2026-11-30", "app@sha256:aa"); err == nil || !errors.Is(err, probeErr) {
		t.Fatalf("snapshot probe failure must fail closed: %v", err)
	}
	b.SnapshotCheck = func() (bool, error) { return true, nil }
	p, steps, err := b.Upgrade(testAnswers(), installed(), "2026-11-01", "2026-11-30", "app@sha256:aa")
	if err != nil {
		t.Fatal(err)
	}
	if stepIDs(steps)[0] != "U1" || !strings.Contains(steps[0].Title, "backup") {
		t.Fatalf("backup gate must be first: %v", stepIDs(steps))
	}
	if p.PlanHash == "" || len(steps) != 8 {
		t.Fatalf("plan: %+v", p)
	}
	// no schema downgrade
	if _, _, err := b.Upgrade(testAnswers(), installed(), "2026-11-30", "2026-11-01", "app@sha256:aa"); err == nil || !strings.Contains(err.Error(), "use rollback") {
		t.Fatalf("upgrade gate: %v", err)
	}
	// must be installed
	if _, _, err := b.Upgrade(testAnswers(), nil, "2026-11-01", "2026-11-30", "x"); err == nil {
		t.Fatal("absent state must refuse upgrade")
	}
}

func TestRollbackRefusesNewerSchema(t *testing.T) {
	b := newBuilder(t)
	if _, _, err := b.Rollback(testAnswers(), installed(), "2026-11-01", "2026-11-30", "app@sha256:aa"); err == nil || !strings.Contains(err.Error(), "forward-fix only") {
		t.Fatalf("rollback gate: %v", err)
	}
	p, steps, err := b.Rollback(testAnswers(), installed(), "2026-11-30", "2026-11-01", "app@sha256:bb")
	if err != nil {
		t.Fatal(err)
	}
	for _, s := range steps {
		if s.Kind == api.StepMigrate {
			t.Fatal("rollback must not run migrations (no schema downgrade)")
		}
	}
	if p.PlanHash == "" {
		t.Fatal("hash missing")
	}
}

func TestRepairTable(t *testing.T) {
	b := newBuilder(t)
	a := testAnswers()
	// known low-risk check
	act, err := b.Repair("app-not-ready", a, false)
	if err != nil || act.Manual || len(act.Steps) != 1 {
		t.Fatalf("app-not-ready: %+v %v", act, err)
	}
	// destructive needs confirmation
	if _, err := b.Repair("data-dir-not-writable", a, false); err == nil || !strings.Contains(err.Error(), "confirmation") {
		t.Fatalf("destructive without confirm: %v", err)
	}
	act, err = b.Repair("data-dir-not-writable", a, true)
	if err != nil || !act.Steps[0].Destructive {
		t.Fatalf("destructive with confirm: %+v %v", act, err)
	}
	// manual actions
	for _, code := range []string{"mail-unavailable", "disk-almost-full"} {
		act, err := b.Repair(code, a, false)
		if err != nil || !act.Manual || len(act.Steps) != 0 {
			t.Fatalf("%s must be manual: %+v %v", code, act, err)
		}
	}
	// unknown check
	if _, err := b.Repair("nope", a, false); err == nil {
		t.Fatal("unknown check must fail")
	}
}

func TestRestoreGates(t *testing.T) {
	b := newBuilder(t)
	a := testAnswers()
	base := RestoreOpts{Snapshot: "snap-1", TargetEmpty: true, CurrentSchema: "2026-11-30", SnapshotSchema: "2026-11-30"}
	// secrets gate
	o := base
	if _, _, err := b.Restore(a, o); err == nil || !strings.Contains(err.Error(), "SECRETS_KEYS") {
		t.Fatalf("secrets gate: %v", err)
	}
	o.SecretsMatch = true
	// schema gate
	bad := o
	bad.SnapshotSchema = "2026-12-30"
	if _, _, err := b.Restore(a, bad); err == nil || !strings.Contains(err.Error(), "restore gate") {
		t.Fatalf("schema gate: %v", err)
	}
	// non-empty target needs force
	ne := o
	ne.TargetEmpty = false
	if _, _, err := b.Restore(a, ne); err == nil || !strings.Contains(err.Error(), "force") {
		t.Fatalf("empty-target gate: %v", err)
	}
	// happy path: scratch drill first, rebind step present
	p, steps, err := b.Restore(a, o)
	if err != nil {
		t.Fatal(err)
	}
	if stepIDs(steps)[0] != "T1" || !strings.Contains(steps[0].Title, "scratch") {
		t.Fatalf("scratch drill must be first: %v", stepIDs(steps))
	}
	found := false
	for _, s := range steps {
		if s.Kind == api.StepWriteFile && strings.Contains(s.Title, "rebind") {
			found = true
		}
	}
	if !found || p.PlanHash == "" {
		t.Fatalf("rebind step / hash missing: %v", stepIDs(steps))
	}
}

func TestUninstallKeepsData(t *testing.T) {
	b := newBuilder(t)
	a := testAnswers()
	if _, _, err := b.Uninstall(a, false); err == nil {
		t.Fatal("uninstall must require confirmation")
	}
	p, steps, err := b.Uninstall(a, true)
	if err != nil {
		t.Fatal(err)
	}
	down := steps[0]
	if strings.Contains(strings.Join(down.Argv, " "), "-v") {
		t.Fatalf("volumes must be kept (no -v): %v", down.Argv)
	}
	hasDelete := false
	for _, s := range steps {
		if s.Kind == api.StepDeleteFile {
			hasDelete = true
		}
	}
	if !hasDelete || p.PlanHash == "" {
		t.Fatal("state removal step / hash missing")
	}
}

func TestSchemaGates(t *testing.T) {
	if err := RollbackAllowed("2026-11-30", "2026-11-30"); err != nil {
		t.Fatalf("equal schema rollback ok: %v", err)
	}
	if err := UpgradeAllowed("2026-11-30", "2026-11-30"); err != nil {
		t.Fatalf("equal schema upgrade ok: %v", err)
	}
	if err := RollbackAllowed("bad", "2026-11-30"); err == nil {
		t.Fatal("bad schema must fail closed")
	}
}

func TestRepairSetupTokenGate(t *testing.T) {
	b := newBuilder(t)
	a := testAnswers()
	closed := func() (bool, error) { return true, nil }
	if _, err := b.RepairWithGate("regen-setup-token", a, false, closed); err == nil || !strings.Contains(err.Error(), "admin.setup_complete") {
		t.Fatalf("completed setup must refuse token regeneration: %v", err)
	}
	open := func() (bool, error) { return false, nil }
	act, err := b.RepairWithGate("regen-setup-token", a, false, open)
	if err != nil || len(act.Steps) != 1 || act.Steps[0].Kind != api.StepWriteFile {
		t.Fatalf("incomplete setup must allow regeneration: %+v %v", act, err)
	}
	failing := func() (bool, error) { return false, errors.New("probe unavailable") }
	if _, err := b.RepairWithGate("regen-setup-token", a, false, failing); err == nil || !strings.Contains(err.Error(), "admin.setup_complete") {
		t.Fatalf("probe failure must fail closed: %v", err)
	}
}

func TestDockerCEConflictRepairGate(t *testing.T) {
	b := newBuilder(t)
	a := testAnswers()
	if _, err := b.RepairWithGate("docker-ce-conflict", a, false, nil); err == nil {
		t.Fatal("destructive docker-ce repair must refuse without confirm")
	}
	act, err := b.RepairWithGate("docker-ce-conflict", a, true, nil)
	if err != nil || !act.Confirm || len(act.Steps) == 0 {
		t.Fatalf("confirm gate: %+v %v", act, err)
	}
}
