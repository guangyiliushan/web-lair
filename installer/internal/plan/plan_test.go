package plan

import (
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"strings"
	"testing"

	"web-lair/installer/internal/api"
	"web-lair/installer/internal/contract"
	"web-lair/installer/internal/model"
)

func newBuilder(t *testing.T) *Builder {
	t.Helper()
	cs, err := model.Load(filepathJoin("..", "..", "internal", "model", "components.yaml"))
	if err != nil {
		t.Fatal(err)
	}
	c, err := contract.Load(
		filepathJoin("..", "..", "..", "deploy", "contract.schema.json"),
		filepathJoin("..", "..", "..", "deploy", "contract.json"))
	if err != nil {
		t.Fatal(err)
	}
	return &Builder{Components: cs, Contract: c, ImageTag: "v0.0.1-alpha.1"}
}

func TestBuildOrderAndKinds(t *testing.T) {
	b := newBuilder(t)
	p, err := b.Build(api.Answers{
		SchemaVersion: api.SchemaAnswers,
		Components:    []string{"gatus", "sentinel"},
		Paths:         api.Paths{AppDir: "/opt/web-lair", DataDir: "/srv/d", BackupDir: "/srv/b"},
		Domain:        api.Domain{Domain: "x.example", ACMEEmail: "a@b.c", Origin: "https://x.example"},
		External:      api.External{SMTP: api.ExternalService{Mode: "external", Host: "smtp.x", Port: 587, SecretRef: "SMTP_PASSWORD"}},
	}, "iid")
	if err != nil {
		t.Fatal(err)
	}
	if p.InstallID != "iid" || p.PlanHash == "" || len(p.Steps) < 12 {
		t.Fatalf("plan skeleton wrong: %+v", p)
	}
	if p.Steps[0].Kind != api.StepWriteFile {
		t.Fatalf("first step: %+v", p.Steps[0])
	}
	localBuilds := map[string]bool{}
	for _, s := range p.Steps {
		if s.Kind == api.StepExec && s.ID == "S2-whisper" {
			localBuilds[s.ID] = true
		}
		if s.Kind == api.StepPullImage && s.ID == "S2-whisper" {
			t.Fatalf("local-build image must not pull: %+v", s)
		}
	}
	if !localBuilds["S2-whisper"] {
		t.Fatal("local-build image missing")
	}
	if step := p.Steps[indexOf(p.Steps, "S3")]; !strings.Contains(strings.Join(step.Argv, " "), "/srv/d") {
		t.Fatalf("data directory not prepared: %+v", step)
	}
	app := p.Steps[indexOf(p.Steps, "S2-app")]
	if app.Image != "ghcr.io/guangyiliushan/web-lair:v0.0.1-alpha.1" {
		t.Fatalf("app image mismatch: %+v", app)
	}
	db := p.Steps[indexOf(p.Steps, "S2-db")]
	if db.Image != "postgres:18" {
		t.Fatalf("db image mismatch: %+v", db)
	}
	// gatus+sentinel pull after baseline deps; sentinel must follow gatus
	if indexOf(p.Steps, "S2-gatus") > indexOf(p.Steps, "S2-sentinel") {
		t.Fatal("sentinel must be pulled after gatus")
	}
	// compose -f includes the monitoring file exactly once and up targets only selected services.
	up := p.Steps[indexOf(p.Steps, "S5")]
	if n := strings.Count(strings.Join(up.Argv, " "), "compose.monitoring.yaml"); n != 1 {
		t.Fatalf("monitoring file count = %d: %v", n, up.Argv)
	}
	if n := strings.Count(strings.Join(up.Argv, " "), "compose.prod.yaml"); n != 1 {
		t.Fatalf("prod file count = %d: %v", n, up.Argv)
	}
	for _, id := range []string{"app", "db", "caddy", "valkey", "rustfs", "whisper", "gatus", "sentinel"} {
		found := false
		for _, arg := range up.Argv {
			if arg == id {
				found = true
			}
		}
		if !found {
			t.Fatalf("compose up missing %s: %v", id, up.Argv)
		}
	}
}

func TestExistingTopologyOmitsCaddy(t *testing.T) {
	b := newBuilder(t)
	a := api.Answers{
		SchemaVersion: api.SchemaAnswers,
		Components:    []string{},
		Paths:         api.Paths{AppDir: "/opt/web-lair", DataDir: "/srv/d", BackupDir: "/srv/b"},
		Domain:        api.Domain{Domain: "x.example", Topology: "existing"},
	}
	selected := b.SelectedComponents(a)
	for _, id := range selected {
		if id == "caddy" {
			t.Fatalf("existing topology must omit caddy: %v", selected)
		}
	}
	p, err := b.Build(a, "iid")
	if err != nil {
		t.Fatal(err)
	}
	up := p.Steps[indexOf(p.Steps, "S5")]
	if n := strings.Count(strings.Join(up.Argv, " "), "compose.existing.yaml"); n != 1 {
		t.Fatalf("existing overlay count = %d: %v", n, up.Argv)
	}
	for _, id := range []string{"S6", "S8"} {
		step := p.Steps[indexOf(p.Steps, id)]
		joined := strings.Join(step.Argv, " ")
		if !strings.Contains(joined, "exec -T app") {
			t.Fatalf("%s must run in app container: %v", id, step.Argv)
		}
	}
	init := p.Steps[indexOf(p.Steps, "S6")]
	script := init.Argv[len(init.Argv)-1]
	for _, marker := range []string{"node:crypto", "process.env.RUSTFS_BUCKET", "CreateBucket"} {
		if !strings.Contains(script, marker) {
			t.Fatalf("object init missing %q: %s", marker, script)
		}
	}
	if strings.Contains(script, "src/lib/server/storage") {
		t.Fatal("object init must not import extensionless runtime TS")
	}
	for _, arg := range up.Argv {
		if arg == "caddy" {
			t.Fatalf("existing topology plan starts caddy: %v", up.Argv)
		}
	}
}

func TestObjectInitScriptCreatesBucketWithSigV4(t *testing.T) {
	var sawMethod, sawPath, sawAuth, sawSHA string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		sawMethod, sawPath = r.Method, r.URL.EscapedPath()
		sawAuth = r.Header.Get("authorization")
		sawSHA = r.Header.Get("x-amz-content-sha256")
		w.WriteHeader(http.StatusOK)
	}))
	defer srv.Close()

	cmd := exec.Command("node", "--input-type=module", "-e", objectInitScript)
	cmd.Env = append(os.Environ(),
		"RUSTFS_ENDPOINT="+srv.URL,
		"RUSTFS_BUCKET=web-lair",
		"RUSTFS_ACCESS_KEY=AKIDEXAMPLE",
		"RUSTFS_SECRET_KEY=secret",
	)
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("object init failed: %v\n%s", err, out)
	}
	if sawMethod != http.MethodPut || sawPath != "/web-lair" {
		t.Fatalf("CreateBucket request wrong: method=%q path=%q", sawMethod, sawPath)
	}
	for _, marker := range []string{"AWS4-HMAC-SHA256", "AKIDEXAMPLE"} {
		if !strings.Contains(sawAuth, marker) {
			t.Fatalf("authorization missing %q: %s", marker, sawAuth)
		}
	}
	if len(sawSHA) != 64 {
		t.Fatalf("payload hash invalid: %q", sawSHA)
	}
	if !strings.Contains(string(out), "bucket ready: web-lair") {
		t.Fatalf("success output missing: %s", out)
	}
}

func TestObjectInitScriptParsesAndFailsClosed(t *testing.T) {
	cmd := exec.Command("node", "--input-type=module", "-e", objectInitScript)
	out, err := cmd.CombinedOutput()
	if err != nil && (strings.Contains(string(out), "SyntaxError") || strings.Contains(string(out), "ERR_MODULE_NOT_FOUND")) {
		t.Fatalf("object init script invalid: %v\n%s", err, out)
	}
	if !strings.Contains(string(out), "RustFS endpoint") {
		t.Fatalf("missing credentials fail-closed error, got: %s", out)
	}
}

func TestExistingTopologyPublishesLoopbackApp(t *testing.T) {
	b := newBuilder(t)
	a := api.Answers{
		SchemaVersion: api.SchemaAnswers,
		Components:    []string{},
		Paths:         api.Paths{AppDir: "/opt/web-lair", DataDir: "/srv/d", BackupDir: "/srv/b"},
		Domain:        api.Domain{Domain: "x.example", Topology: "existing"},
	}
	files := b.ComposeFiles(a)
	found := false
	for _, f := range files {
		if f == "compose.existing.yaml" {
			found = true
		}
	}
	if !found {
		t.Fatalf("existing topology files missing overlay: %v", files)
	}
}

func TestPlanHashCommitment(t *testing.T) {
	b := newBuilder(t)
	a := api.Answers{SchemaVersion: api.SchemaAnswers, Components: []string{},
		Paths:  api.Paths{AppDir: "/o", DataDir: "/d", BackupDir: "/b"},
		Domain: api.Domain{Domain: "x", ACMEEmail: "e@m", Origin: "https://x"}}
	p1, err := b.Build(a, "iid")
	if err != nil {
		t.Fatal(err)
	}
	p2, _ := b.Build(a, "iid")
	if p1.PlanHash != p2.PlanHash {
		t.Fatal("hash unstable")
	}
	a.Domain.Domain = "y"
	p3, _ := b.Build(a, "iid")
	if p3.PlanHash == p1.PlanHash {
		t.Fatal("hash did not change with answers")
	}
}

func indexOf(steps []api.Step, id string) int {
	for i, s := range steps {
		if s.ID == id {
			return i
		}
	}
	return -1
}

func TestOfflineImagesReplacePullAndValidate(t *testing.T) {
	b := newBuilder(t)
	a := api.Answers{
		SchemaVersion: api.SchemaAnswers,
		Components:    []string{},
		Paths:         api.Paths{AppDir: "/opt/web-lair", DataDir: "/srv/d", BackupDir: "/srv/b"},
		Domain:        api.Domain{Domain: "x.example", ACMEEmail: "a@b.c", Origin: "https://x.example"},
		OfflineImages: []api.OfflineImage{{
			Component: "app",
			Tar:       "/images/app.tar",
			Digest:    "sha256:" + strings.Repeat("a", 64),
		}},
	}
	p, err := b.Build(a, "iid")
	if err != nil {
		t.Fatal(err)
	}
	step := p.Steps[indexOf(p.Steps, "S2-app")]
	if step.Kind != api.StepLoadImage || step.Digest != a.OfflineImages[0].Digest {
		t.Fatalf("offline app step wrong: %+v", step)
	}
	if strings.Join(step.Argv, " ") != "docker load -i /images/app.tar" {
		t.Fatalf("load argv wrong: %v", step.Argv)
	}
	bad := a
	bad.OfflineImages = append([]api.OfflineImage(nil), a.OfflineImages...)
	bad.OfflineImages[0].Component = "nope"
	if _, err := b.Build(bad, "iid"); err == nil || !strings.Contains(err.Error(), "unknown component") {
		t.Fatalf("unknown offline component must fail: %v", err)
	}
}

func TestRestartIsFollowedByReadinessWait(t *testing.T) {
	b := newBuilder(t)
	a := api.Answers{SchemaVersion: api.SchemaAnswers, Components: []string{},
		Paths:  api.Paths{AppDir: "/o", DataDir: "/d", BackupDir: "/b"},
		Domain: api.Domain{Domain: "x", Origin: "https://x"}}
	p, err := b.Build(a, "iid")
	if err != nil {
		t.Fatal(err)
	}
	if idx := indexOf(p.Steps, "S10"); idx != indexOf(p.Steps, "S9")+1 {
		t.Fatalf("readiness must follow restart: s9=%d s10=%d", indexOf(p.Steps, "S9"), idx)
	}
	wait := p.Steps[indexOf(p.Steps, "S10")]
	waitScript := wait.Argv[len(wait.Argv)-1]
	for _, marker := range []string{"http://127.0.0.1:3000/api/health", "readiness timed out"} {
		if !strings.Contains(waitScript, marker) {
			t.Fatalf("readiness script missing %q: %s", marker, waitScript)
		}
	}
	verify := p.Steps[indexOf(p.Steps, "S11")]
	if verify.Kind != api.StepVerify || indexOf(p.Steps, "S11") < indexOf(p.Steps, "S10") {
		t.Fatalf("verify must follow readiness: %+v", verify)
	}
}

func TestInstallPlanInstallsSystemdUnits(t *testing.T) {
	b := newBuilder(t)
	p, err := b.Build(api.Answers{
		SchemaVersion: api.SchemaAnswers,
		Components:    []string{"app"},
		Paths:         api.Paths{AppDir: "/opt/web-lair", DataDir: "/srv/d", BackupDir: "/srv/b"},
		Domain:        api.Domain{Domain: "x.example", ACMEEmail: "a@b.c", Origin: "https://x.example"},
	}, "iid")
	if err != nil {
		t.Fatal(err)
	}
	want := map[string]bool{}
	for _, u := range SystemdUnits() {
		want[SystemdUnitDest(u)] = false
	}
	var chmod, reload, enable int
	for _, st := range p.Steps {
		if st.Kind == api.StepWriteFile {
			if _, ok := want[st.WritePath]; ok {
				want[st.WritePath] = true
			}
		}
		switch st.ID {
		case "S10chmod":
			chmod++
		case "S10reload":
			reload++
		case "S10enable":
			enable++
		}
	}
	for path, seen := range want {
		if !seen {
			t.Fatalf("unit step missing for %s", path)
		}
	}
	if chmod != 1 || reload != 1 || enable != 1 {
		t.Fatalf("systemd exec steps: chmod=%d reload=%d enable=%d", chmod, reload, enable)
	}
	// units must be installed before verify closes the flow
	if indexOf(p.Steps, "S10enable") > indexOf(p.Steps, "S11") {
		t.Fatal("enable must precede verify")
	}
}
