package gui

import (
	"errors"
	"fmt"
	"path/filepath"
	"strings"
	"testing"

	"web-lair/installer/internal/api"
	"web-lair/installer/internal/contract"
	"web-lair/installer/internal/model"
	"web-lair/installer/internal/plan"
	"web-lair/installer/internal/probe"
)

func newState(t *testing.T) *State {
	t.Helper()
	cs, err := model.Load(filepath.Join("..", "model", "components.yaml"))
	if err != nil {
		t.Fatal(err)
	}
	comps := make([]CompDef, 0, len(cs.Components))
	for _, c := range cs.Components {
		comps = append(comps, CompDef{ID: c.ID, Default: c.ID == "app" || c.ID == "db" || c.ID == "caddy"})
	}
	return NewState(Options{AppDir: "/opt/web-lair", DataDir: "/srv/web-lair", BackupDir: "/srv/backups"}, "vG", comps)
}

func TestGUIStateTenStepsAndAnswers(t *testing.T) {
	s := newState(t)
	if s.Title(0) != "Pre-flight" || s.Title(StepCount-1) != "Handoff" {
		t.Fatalf("default lang must be en: %q %q", s.Title(0), s.Title(StepCount-1))
	}
	zh := NewState(Options{AppDir: "/x", DataDir: "/y", BackupDir: "/z", Lang: "zh"}, "vG", nil)
	if zh.Title(0) != "体检" || zh.Title(StepCount-1) != "交接" {
		t.Fatalf("zh titles missing: %q %q", zh.Title(0), zh.Title(StepCount-1))
	}
	s.Domain = "lair.example.com"
	s.Origin = "https://lair.example.com"
	s.ACMEEmail = "ops@example.com"
	s.EdgeTopology = "existing"
	s.Integrations = "BARK_SERVER_URL=https://bark.example"
	s.SMTPMode = "external"
	s.SMTPHost = "smtp.example.com"
	s.SMTPPort = "587"
	s.Opts.SecretsFile = "/home/u/secrets"
	s.Probe = []probe.Result{{ID: "PF-01", Status: probe.Pass}}
	s.ApplyOK = true
	s.VerifyOK = true
	for i := 0; i < StepCount; i++ {
		if err := s.ValidateStep(i); err != nil {
			t.Fatalf("step %d: %v", i, err)
		}
	}
	a := s.Answers()
	if a.Domain.Topology != "existing" || a.Integrations["BARK_SERVER_URL"] != "https://bark.example" {
		t.Fatalf("answers lost: %+v", a)
	}
	if a.External.Postgres.Mode != "internal" || a.External.S3.Mode != "internal" {
		t.Fatalf("defaults must be internal: %+v", a.External)
	}
	if a.External.SMTP.Mode != "external" || a.External.SMTP.Host != "smtp.example.com" || a.External.SMTP.SecretRef != "SMTP_PASSWORD" {
		t.Fatalf("external smtp must carry ref only: %+v", a.External.SMTP)
	}

}

func TestGUIStateValidation(t *testing.T) {
	s := newState(t)
	s.AppDir = "relative"
	if err := s.ValidateStep(1); err == nil || !strings.Contains(err.Error(), "absolute") {
		t.Fatalf("relative path must fail: %v", err)
	}
	s.AppDir = "/opt/web-lair"
	s.Integrations = "BAD KEY=x"
	if err := s.ValidateStep(4); err == nil {
		t.Fatal("invalid integration must fail")
	}
	s.EdgeTopology = "bad"
	s.Domain = "x.example"
	if err := s.ValidateStep(5); err == nil || !strings.Contains(err.Error(), "topology") {
		t.Fatalf("bad topology must fail: %v", err)
	}
}

func TestGUIStateProducesPlan(t *testing.T) {
	s := newState(t)
	s.Domain = "lair.example.com"
	s.Origin = "https://lair.example.com"
	s.ACMEEmail = "ops@example.com"
	s.EdgeTopology = "existing"
	cs, err := model.Load(filepath.Join("..", "model", "components.yaml"))
	if err != nil {
		t.Fatal(err)
	}
	c, err := contract.Load(filepath.Join("..", "..", "..", "deploy", "contract.schema.json"), filepath.Join("..", "..", "..", "deploy", "contract.json"))
	if err != nil {
		t.Fatal(err)
	}
	b := plan.Builder{Components: cs, Contract: c, ImageTag: "vG"}
	p, err := b.Build(s.Answers(), "gui")
	if err != nil {
		t.Fatal(err)
	}
	if p.PlanHash == "" {
		t.Fatal("plan hash missing")
	}
	for _, id := range p.Steps {
		if id.ID == "S2-caddy" {
			t.Fatal("existing topology must not deploy caddy")
		}
	}
	app := p.Steps[2]
	_ = app
	_ = api.SchemaPlan
}

func TestAdvanceAndSidebarGuards(t *testing.T) {
	s := newState(t)
	s.Probe = []probe.Result{{ID: "PF-01", Status: probe.Pass}}
	if s.CanGoto(3) {
		t.Fatal("must not jump to an unvisited step")
	}
	if err := s.Advance(); err != nil {
		t.Fatalf("step 0 advance: %v", err)
	}
	if s.Step != 1 || s.MaxStep != 1 || !s.Done[0] {
		t.Fatalf("advance state: step=%d max=%d done=%v", s.Step, s.MaxStep, s.Done[0])
	}
	s.AppDir = "relative"
	if err := s.Advance(); err == nil || s.Step != 1 || s.MaxStep != 1 {
		t.Fatalf("invalid step must block advance: %v", err)
	}
	s.AppDir = "/opt/web-lair"
	if err := s.Advance(); err != nil {
		t.Fatalf("valid advance: %v", err)
	}
	if err := s.Goto(0); err != nil || s.Step != 0 {
		t.Fatalf("back to visited step: %v", err)
	}
	if err := s.Goto(5); err == nil {
		t.Fatal("forward sidebar jump must fail")
	}
	_ = s.Answers()
}

func TestPolkitHint(t *testing.T) {
	s := newState(t)
	err := fmt.Errorf("exec: \"pkexec\": executable file not found in $PATH")
	hinted := s.PolkitHint(err)
	if !errors.Is(hinted, err) || !strings.Contains(hinted.Error(), "sudo") {
		t.Fatalf("hint: %v", hinted)
	}
	other := fmt.Errorf("exit status 1: boom")
	if other.Error() != s.PolkitHint(other).Error() {
		t.Fatal("unrelated errors must pass through unchanged")
	}
}

func TestExternalSMTPRequiresSecretsFile(t *testing.T) {
	s := newState(t)
	s.SMTPMode = "external"
	s.SMTPHost = "smtp.example.com"
	s.SMTPPort = "587"
	if err := s.ValidateStep(3); err == nil || !strings.Contains(err.Error(), "secrets") {
		t.Fatalf("external smtp without secrets file must fail: %v", err)
	}
	s.Opts.SecretsFile = "/home/u/secrets"
	if err := s.ValidateStep(3); err != nil {
		t.Fatalf("with secrets file: %v", err)
	}
}

func TestExternalPGValidation(t *testing.T) {
	s := newState(t)
	s.PGMode = "external"
	s.PGPort = "5432"
	s.PGDatabase = "web_lair"
	s.PGUser = "web_lair"
	s.PGSecretRef = "POSTGRES_PASSWORD"
	s.Opts.SecretsFile = "/home/u/secrets"
	if err := s.ValidateStep(3); err == nil || !strings.Contains(err.Error(), "PG host") {
		t.Fatalf("missing PG host must fail: %v", err)
	}
	s.PGHost = "pg.example.com"
	if err := s.ValidateStep(3); err != nil {
		t.Fatalf("complete external PG must pass: %v", err)
	}
	s.Opts.SecretsFile = ""
	if err := s.ValidateStep(3); err == nil || !strings.Contains(err.Error(), "secrets") {
		t.Fatalf("external PG without secrets file must fail: %v", err)
	}
}

func TestStatusMarkCoversStates(t *testing.T) {
	for st, want := range map[string]string{"pass": "✓", "warn": "⚠", "fail": "✗", "skip": "–"} {
		if got := StatusMark(st); got != want {
			t.Fatalf("StatusMark(%s)=%q want %q", st, got, want)
		}
	}
}

func TestMgmtArgBuilders(t *testing.T) {
	plan := api.Plan{PlanHash: "sha256:ab"}
	preview := MgmtPreviewArgs("/core", "/app", "/a.json", "/data", []string{"--check", "verify-fail", "--confirm"})
	want := []string{"/core", "--app-dir", "/app", "--answers", "/a.json", "--data-dir", "/data", "--json",
		"--check", "verify-fail", "--confirm"}
	if strings.Join(preview, "\u0000") != strings.Join(want, "\u0000") {
		t.Fatalf("preview args: %v", preview)
	}
	apply := MgmtApplyArgs("/core", "/app", "/a.json", "/data", "/ctl", "/home/u/secrets",
		"uninstall", plan, nil, true, true)
	want2 := []string{"/core", "apply", "--op", "uninstall",
		"--app-dir", "/app", "--answers", "/a.json", "--expect-plan-hash", "sha256:ab",
		"--data-dir", "/data", "--control-dir", "/ctl", "--json",
		"--confirm", "--yes", "--secrets-file", "/home/u/secrets"}
	if strings.Join(apply, "\u0000") != strings.Join(want2, "\u0000") {
		t.Fatalf("apply args: %v", apply)
	}
	noSecret := MgmtApplyArgs("/core", "/app", "/a", "/d", "/c", "", "repair", plan,
		[]string{"--check", "app-not-ready"}, false, false)
	if strings.Join(noSecret, " ") != "/core apply --op repair --app-dir /app --answers /a --expect-plan-hash sha256:ab --data-dir /d --control-dir /c --json --check app-not-ready" {
		t.Fatalf("repair args: %v", noSecret)
	}
}

func TestPreflightGating(t *testing.T) {
	s := newState(t)
	if err := s.ValidateStep(0); err == nil || !strings.Contains(err.Error(), "doctor") {
		t.Fatalf("no probe must demand doctor: %v", err)
	}
	s.Probe = []probe.Result{{ID: "PF-01", Status: probe.Warn}}
	if err := s.ValidateStep(0); err == nil || !strings.Contains(err.Error(), "warnings") {
		t.Fatalf("unacked warnings must block: %v", err)
	}
	s.WarningsAcked = true
	if err := s.ValidateStep(0); err != nil {
		t.Fatalf("acked warnings must pass: %v", err)
	}
	s.Probe = append(s.Probe, probe.Result{ID: "PF-05", Status: probe.Fail})
	if err := s.ValidateStep(0); err == nil || !strings.Contains(err.Error(), "required check failed") {
		t.Fatalf("fail must block even when acked: %v", err)
	}
	if _, w, f := ProbeCounts(s.Probe); w != 1 || f != 1 {
		t.Fatalf("counts: %d/%d", w, f)
	}
}

func TestRenderVerifyStructured(t *testing.T) {
	s := newState(t)
	v := api.Verify{Items: []api.VerifyItem{
		{ID: "VL-01", Name: "health", Required: true, Status: "pass"},
		{ID: "VL-07", Name: "mail", Required: false, Status: "skipped", Detail: "no smtp"},
	}, PassedRequired: true}
	out := s.RenderVerify(v)
	if !strings.Contains(out, "✓ VL-01 [required] health") ||
		!strings.Contains(out, "– VL-07 [optional] mail no smtp") ||
		!strings.Contains(out, "1/2 pass") || !strings.Contains(out, "required pass") {
		t.Fatalf("render: %s", out)
	}
}

func TestFriendlyErrorMapping(t *testing.T) {
	s := newState(t)
	cases := map[string]string{
		"docker: Error response: address already in use": "Port already in use",
		"write /data/.env: no space left on device":      "Disk full",
		"WL-LOCK-1: another process holds the lock":      "Another installer",
		"no installed instance (state=absent)":           "Not installed",
		"pull access denied for repo":                    "Image pull failed",
		"plan hash mismatch: refused":                    "Plan hash mismatch",
		"migration failed: advisory lock exists":         "concurrent lock",
		".env: missing required env keys A,B":            "missing required keys",
		"caddy reload: x509 certificate unknown":         "Certificate or reverse",
		"upgrade gate: no non-empty restic snapshot":     "Backrest backup",
		"some unrelated boom":                            "some unrelated boom",
	}
	for in, want := range cases {
		got := s.FriendlyError(fmt.Errorf("%s", in))
		if !strings.Contains(got, want) {
			t.Fatalf("FriendlyError(%q)=%q want contains %q", in, got, want)
		}
	}
}

func TestValidateStep5PortGate(t *testing.T) {
	s := newState(t)
	s.Domain = "lair.example.com"
	s.Origin = "https://lair.example.com"
	s.ACMEEmail = "ops@example.com"
	s.EdgeTopology = "direct"
	// no doctor results yet → must demand re-run
	if err := s.ValidateStep(5); err == nil || !strings.Contains(err.Error(), "doctor") {
		t.Fatalf("no probe must demand re-run: %v", err)
	}
	// doctor shows port busy → direct blocks
	s.Probe = []probe.Result{{ID: "PF-05", Status: probe.Warn}}
	if err := s.ValidateStep(5); err == nil || !strings.Contains(err.Error(), "80/443") {
		t.Fatalf("busy port must block direct: %v", err)
	}
	// existing topology: port occupant expected → passes
	s.EdgeTopology = "existing"
	if err := s.ValidateStep(5); err != nil {
		t.Fatalf("existing topology must pass with busy port: %v", err)
	}
}

func TestApplyVerifyAdvanceGates(t *testing.T) {
	s := newState(t)
	// Step 7 (Execute) must not pass until apply succeeded.
	if err := s.ValidateStep(7); err == nil || !strings.Contains(err.Error(), "Apply") {
		t.Fatalf("unapplied step 7 must block: %v", err)
	}
	s.ApplyOK = true
	if err := s.ValidateStep(7); err != nil {
		t.Fatalf("applied step 7 must pass: %v", err)
	}
	// Step 8 (Verify) must not pass until verify passed.
	if err := s.ValidateStep(8); err == nil || !strings.Contains(err.Error(), "Verify") {
		t.Fatalf("unverified step 8 must block: %v", err)
	}
	s.VerifyOK = true
	if err := s.ValidateStep(8); err != nil {
		t.Fatalf("verified step 8 must pass: %v", err)
	}
	// A new plan invalidates the gates (hash-pinned lifecycle).
	s.ApplyOK = false
	s.VerifyOK = false
	if err := s.ValidateStep(7); err == nil {
		t.Fatal("new plan must re-gate step 7")
	}
}
