// Package engine implements the install Transport: the
// single install state machine shared by CLI, TUI and GUI. Lives outside
// internal/api because it composes plan/state/exec (api must stay
// dependency-free for front-ends).
//
// The apply trust boundary lives here: Apply re-derives the plan from the submitted answers
// and refuses on hash mismatch; the CLI/GUI only carry the hash the user saw.
package engine

import (
	"context"
	"errors"
	"fmt"
	"strings"

	"web-lair/installer/internal/api"
	"web-lair/installer/internal/exec"
	"web-lair/installer/internal/plan"
	"web-lair/installer/internal/state"
)

// Runner executes a plan and returns a CLI exit code. The CLI wires it to
// apply.Installer; tests use fakes.
type Runner func(ctx context.Context, p api.Plan, emit func(api.Event)) int

// isAbs: POSIX /x or Windows drive x:/ (dev machines).
func isAbs(p string) bool {
	return strings.HasPrefix(p, "/") || (len(p) >= 3 && p[1] == ':' && (p[2] == '/' || p[2] == 92))
}

// ConflictError: preview hash != derived hash.
type ConflictError struct{ Expected, Derived string }

func (e ConflictError) Error() string {
	return fmt.Sprintf("plan hash mismatch: preview %s != derived %s", e.Expected, e.Derived)
}

// ExecError: the runner reported failure/abort (exit 5 semantics).
type ExecError struct{ Code int }

func (e ExecError) Error() string { return fmt.Sprintf("apply failed with exit %d", e.Code) }

type Transport struct {
	Builder plan.Builder
	Store   state.Store
	Runner  Runner
	Control exec.ControlDir
	// Op selects the state gate: "install" (default) requires
	// planned/applying; "reconfigure" (same install_id, new planHash,
	// the front-end showed the diff) requires installed; lifecycle ops
	// (upgrade/rollback/repair/restore/uninstall) require installed/applying/degraded.
	Op string
	// Observe receives every journaled event (stdout print for the CLI,
	// rendering for TUI/GUI). Journaling stays inside the engine.
	Observe func(api.Event)
	// Build derives the plan for the selected operation (install default;
	// lifecycle ops inject their builder so preview/apply hash one derivation).
	Build func(a api.Answers) (api.Plan, error)

	answers   *api.Answers
	preview   api.Plan
	hasAnswer bool
	planSet   bool
}

// State returns the current state or an absent placeholder.
func (t *Transport) State() (api.State, error) {
	st, err := t.Store.Load()
	if err != nil {
		return api.State{}, err
	}
	if st == nil {
		return api.State{SchemaVersion: api.SchemaState, State: api.StateAbsent}, nil
	}
	return *st, nil
}

// Submit validates and stores the wizard answers (step 0–5 of the 10-step flow).
func (t *Transport) Submit(a api.Answers) error {
	if a.SchemaVersion != api.SchemaAnswers {
		return fmt.Errorf("answers schemaVersion %d != %d", a.SchemaVersion, api.SchemaAnswers)
	}
	for _, c := range a.Components {
		if _, ok := t.Builder.Components.Get(c); !ok {
			return fmt.Errorf("unknown component %q", c)
		}
	}
	for _, p := range []struct{ name, path string }{
		{"appDir", a.Paths.AppDir}, {"dataDir", a.Paths.DataDir}, {"backupDir", a.Paths.BackupDir},
	} {
		if !isAbs(p.path) {
			return fmt.Errorf("%s must be an absolute path, got %q", p.name, p.path)
		}
	}
	if a.Domain.Domain == "" || a.Domain.Origin == "" {
		return fmt.Errorf("domain and origin are required")
	}
	a.SchemaVersion = api.SchemaAnswers
	t.answers = &a
	t.hasAnswer = true
	return nil
}

// SetPlan injects a pre-built plan (lifecycle ops); Apply still enforces
// the hash commitment against it.
func (t *Transport) SetPlan(p api.Plan) {
	t.preview = p
	t.hasAnswer = true
	t.planSet = true
}

// Preview derives the plan (step 5). Requires Submit first.
func (t *Transport) Preview() (api.Plan, error) {
	if t.planSet {
		return t.preview, nil
	}
	if !t.hasAnswer {
		return api.Plan{}, errors.New("submit answers before preview")
	}
	var p api.Plan
	var err error
	if t.Build != nil {
		p, err = t.Build(*t.answers)
	} else {
		p, err = t.Builder.Build(*t.answers, "preview")
	}
	if err != nil {
		return api.Plan{}, err
	}
	t.preview = p
	return p, nil
}

// Apply re-derives the plan, compares the hash commitment, acquires the
// lock and drives the state machine: planned → applying → installed
// (failure/abort leaves applying; the journal resumes).
func (t *Transport) Apply(ctx context.Context, expectHash, installID string) (api.State, error) {
	if !t.hasAnswer {
		return api.State{}, errors.New("submit answers before apply")
	}
	var p api.Plan
	if t.planSet {
		p = t.preview
	} else {
		var perr error
		p, perr = t.Preview()
		if perr != nil {
			return api.State{}, perr
		}
	}
	if !strings.EqualFold(p.PlanHash, expectHash) {
		return api.State{}, ConflictError{Expected: expectHash, Derived: p.PlanHash}
	}
	release, err := t.Store.Lock()
	if err != nil {
		var lockErr *state.LockError
		if errors.As(err, &lockErr) {
			return api.State{}, lockErr
		}
		return api.State{}, ExecError{Code: api.ExitExec}
	}
	defer release()

	st, err := t.Store.Load()
	if err != nil {
		return api.State{}, err
	}
	if st == nil {
		st = &api.State{
			SchemaVersion:   api.SchemaState,
			InstallID:       installID,
			ContractVersion: t.Builder.Contract.ContractVersion,
			State:           api.StatePlanned,
		}
	}
	op := t.Op
	if op == "" {
		op = "install"
	}
	installOK := st.State == api.StatePlanned || st.State == api.StateApplying
	lifecycleOK := st.State == api.StateInstalled || st.State == api.StateApplying || st.State == api.StateDegraded
	reconfigureOK := st.State == api.StateInstalled
	if op == "restore" {
		// the real restore gate lives in RestoreOpts (secrets/schema/target empty or force)
	} else if (op == "install" && !installOK) || (op == "reconfigure" && !reconfigureOK) || (op != "install" && op != "reconfigure" && !lifecycleOK) {
		return *st, fmt.Errorf("op %s: state %s does not accept apply", op, st.State)
	}
	p.InstallID = st.InstallID
	st.State = api.StateApplying
	st.PlanHash = p.PlanHash
	if err := t.Store.Save(st); err != nil {
		return api.State{}, err
	}
	// The runner owns step emission; every event is journaled and forwarded
	// to the CLI/TUI/GUI observer exactly once.
	emit := func(ev api.Event) {
		ev.InstallID = st.InstallID
		if t.Observe != nil {
			t.Observe(ev)
		}
		_ = t.Store.AppendJournal(ev)
	}
	exit := t.Runner(ctx, p, emit)
	if exit != api.ExitOK {
		st.State = api.StateApplying
		_ = t.Store.Save(st)
		return *st, ExecError{Code: exit}
	}
	if op == "uninstall" {
		if err := t.Store.RemoveState(); err != nil {
			return api.State{}, err
		}
		return api.State{SchemaVersion: api.SchemaState, InstallID: st.InstallID, State: api.StateAbsent}, nil
	}
	// Reload before the terminal save: RunInstall (the runner) already wrote
	// the final state including ImageDigest — saving the copy loaded before
	// the run would silently revert it (real-machine regression).
	fresh, err := t.Store.Load()
	if err != nil {
		return api.State{}, err
	}
	if fresh == nil {
		fresh = st
	}
	fresh.State = api.StateInstalled
	if err := t.Store.Save(fresh); err != nil {
		return api.State{}, err
	}
	return *fresh, nil
}
