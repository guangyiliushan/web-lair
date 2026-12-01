package apply

import (
	"context"
	"strings"
	"testing"

	"web-lair/installer/internal/api"
	"web-lair/installer/internal/exec"
	"web-lair/installer/internal/lifecycle"
)

func testExecutor() *exec.Executor {
	e := exec.New()
	e.Register("systemctl", "stop", "start")
	e.Register("bash", "deploy/backup/backup.sh")
	e.Runner = func(ctx context.Context, argv []string) (string, error) { return "ok", nil }
	return e
}

func installedState() *api.State {
	return &api.State{SchemaVersion: api.SchemaState, InstallID: "x", State: api.StateInstalled}
}

// Upgrade apply records the TARGET image (pull step) in state + receipt.
func TestUpgradeRecordsTargetImage(t *testing.T) {
	fs := newFakeFS()
	in, b, a := newTestInstaller(t, "/proj", "/data", fs)
	lb := lifecycle.Builder{Components: b.Components, Contract: b.Contract, ImageTag: "v"}
	p, _, err := lb.Upgrade(a, installedState(), "2026-11-01", "2026-11-30", "ghcr.io/guangyiliushan/web-lair/app:v0.0.2@sha256:bb")
	if err != nil {
		t.Fatal(err)
	}
	in.Ex = testExecutor()
	code := in.RunInstall(context.Background(), p, exec.ControlDir{})
	if code != api.ExitOK {
		t.Fatalf("exit %d", code)
	}
	if got, want := in.Pulled(), "ghcr.io/guangyiliushan/web-lair/app:v0.0.2@sha256:bb"; got != want {
		t.Fatalf("pulled: %q", got)
	}
	if !strings.Contains(fs.files["/data/installer/install-report.json"], "v0.0.2@sha256:bb") {
		t.Fatal("receipt missing target image")
	}
}

func TestUpgradePausesAndResumesDrainTimer(t *testing.T) {
	_, b, a := newTestInstaller(t, "/proj", "/data", newFakeFS())
	lb := lifecycle.Builder{Components: b.Components, Contract: b.Contract, ImageTag: "v"}
	p, _, err := lb.Upgrade(a, installedState(), "2026-11-01", "2026-11-30", "app@sha256:aa")
	if err != nil {
		t.Fatal(err)
	}
	var pause, resume *api.Step
	for i := range p.Steps {
		switch p.Steps[i].ID {
		case "U2":
			pause = &p.Steps[i]
		case "U8":
			resume = &p.Steps[i]
		}
	}
	if pause == nil || !pause.Optional {
		t.Fatalf("U2 pause must be optional: %+v", pause)
	}
	if resume == nil || !strings.Contains(strings.Join(resume.Argv, " "), "start") {
		t.Fatalf("U8 resume missing: %+v", resume)
	}
}
