package engine

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"web-lair/installer/internal/api"
	"web-lair/installer/internal/contract"
	"web-lair/installer/internal/exec"
	"web-lair/installer/internal/model"
	"web-lair/installer/internal/plan"
	"web-lair/installer/internal/state"
)

func newTransport(t *testing.T, runner Runner) *Transport {
	t.Helper()
	cs, err := model.Load(filepath.Join("..", "model", "components.yaml"))
	if err != nil {
		t.Fatal(err)
	}
	c, err := contract.Load(
		filepath.Join("..", "..", "..", "deploy", "contract.schema.json"),
		filepath.Join("..", "..", "..", "deploy", "contract.json"))
	if err != nil {
		t.Fatal(err)
	}
	store := state.Store{Dir: filepath.Join(t.TempDir(), "installer")}
	return &Transport{
		Builder: plan.Builder{Components: cs, Contract: c, ImageTag: "v0.0.1"},
		Store:   store,
		Runner:  runner,
		Control: exec.ControlDir{},
	}
}

func answers() api.Answers {
	return api.Answers{
		SchemaVersion: api.SchemaAnswers,
		Components:    []string{"gatus"},
		Paths:         api.Paths{AppDir: "/proj", DataDir: "/data", BackupDir: "/data/backups"},
		Domain:        api.Domain{Domain: "x.example", ACMEEmail: "a@b.c", Origin: "https://x.example"},
	}
}

func okRunner(events *[]api.Event) Runner {
	return func(ctx context.Context, p api.Plan, emit func(api.Event)) int {
		for _, s := range p.Steps {
			emit(api.Event{SchemaVersion: api.SchemaEvent, Step: s.ID, Phase: "post", Level: "info"})
			*events = append(*events, api.Event{Step: s.ID})
		}
		return api.ExitOK
	}
}

func TestSubmitValidation(t *testing.T) {
	tr := newTransport(t, nil)
	if err := tr.Submit(answers()); err != nil {
		t.Fatal(err)
	}
	bad := answers()
	bad.Components = append(bad.Components, "nope")
	if err := tr.Submit(bad); err == nil || !strings.Contains(err.Error(), "unknown component") {
		t.Fatalf("unknown component: %v", err)
	}
	rel := answers()
	rel.Paths.AppDir = "proj/rel"
	if err := tr.Submit(rel); err == nil || !strings.Contains(err.Error(), "absolute") {
		t.Fatalf("relative path: %v", err)
	}
	if _, err := newTransport(t, nil).Preview(); err == nil {
		t.Fatal("preview before submit must fail")
	}
}

func TestApplyStateMachineAndJournal(t *testing.T) {
	var events []api.Event
	tr := newTransport(t, okRunner(&events))
	if err := tr.Submit(answers()); err != nil {
		t.Fatal(err)
	}
	p, err := tr.Preview()
	if err != nil {
		t.Fatal(err)
	}
	st, err := tr.Apply(context.Background(), p.PlanHash, "uuid-1")
	if err != nil {
		t.Fatal(err)
	}
	if st.State != api.StateInstalled || st.InstallID != "uuid-1" {
		t.Fatalf("final state: %+v", st)
	}
	if len(events) == 0 {
		t.Fatal("no step events")
	}
	// journal must contain every event with installId attached
	j, err := tr.Store.Journal()
	if err != nil {
		t.Fatal(err)
	}
	if len(j) != len(events) {
		t.Fatalf("journal %d events, want %d", len(j), len(events))
	}
	if j[0].InstallID != "uuid-1" {
		t.Fatalf("journal installId: %q", j[0].InstallID)
	}
}

func TestApplyForwardsObservedEvents(t *testing.T) {
	var observed []api.Event
	tr := newTransport(t, okRunner(&[]api.Event{}))
	tr.Observe = func(ev api.Event) { observed = append(observed, ev) }
	if err := tr.Submit(answers()); err != nil {
		t.Fatal(err)
	}
	p, err := tr.Preview()
	if err != nil {
		t.Fatal(err)
	}
	if _, err := tr.Apply(context.Background(), p.PlanHash, "observe-id"); err != nil {
		t.Fatal(err)
	}
	if len(observed) == 0 {
		t.Fatal("Observe received no events")
	}
	for _, ev := range observed {
		if ev.InstallID != "observe-id" {
			t.Fatalf("observed event missing install id: %+v", ev)
		}
	}
}

func TestApplyConflictAndExecError(t *testing.T) {
	tr := newTransport(t, okRunner(&[]api.Event{}))
	_ = tr.Submit(answers())
	p, _ := tr.Preview()
	_, err := tr.Apply(context.Background(), "sha256:wrong", "u")
	var ce ConflictError
	if !errors.As(err, &ce) || ce.Derived != p.PlanHash {
		t.Fatalf("conflict: %v", err)
	}

	fail := func(ctx context.Context, p api.Plan, emit func(api.Event)) int { return api.ExitExec }
	tr2 := newTransport(t, fail)
	_ = tr2.Submit(answers())
	p2, _ := tr2.Preview()
	st, err := tr2.Apply(context.Background(), p2.PlanHash, "u2")
	var ee ExecError
	if !errors.As(err, &ee) || ee.Code != api.ExitExec {
		t.Fatalf("exec error: %v", err)
	}
	if st.State != api.StateApplying {
		t.Fatalf("failure must leave applying: %+v", st)
	}
	// resume: runner now succeeds
	tr2.Runner = okRunner(&[]api.Event{})
	st2, err := tr2.Apply(context.Background(), p2.PlanHash, "u2")
	if err != nil || st2.State != api.StateInstalled {
		t.Fatalf("resume: %+v %v", st2, err)
	}
}

func TestApplyRejectsWrongState(t *testing.T) {
	tr := newTransport(t, okRunner(&[]api.Event{}))
	_ = tr.Submit(answers())
	p, _ := tr.Preview()
	_ = tr.Store.Save(&api.State{SchemaVersion: api.SchemaState, InstallID: "x", State: api.StateInstalled})
	if _, err := tr.Apply(context.Background(), p.PlanHash, "x"); err == nil || !strings.Contains(err.Error(), "does not accept apply") {
		t.Fatalf("state gate: %v", err)
	}
}

func TestApplyLockConflict(t *testing.T) {
	tr := newTransport(t, okRunner(&[]api.Event{}))
	if err := tr.Submit(answers()); err != nil {
		t.Fatal(err)
	}
	p, err := tr.Preview()
	if err != nil {
		t.Fatal(err)
	}
	release, err := tr.Store.Lock()
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = release() }()
	_, err = tr.Apply(context.Background(), p.PlanHash, "locked")
	var lockErr *state.LockError
	if !errors.As(err, &lockErr) || lockErr.Pid != os.Getpid() {
		t.Fatalf("typed lock error expected: %v", err)
	}
}
