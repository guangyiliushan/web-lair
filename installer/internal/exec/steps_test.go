package exec

import (
	"context"
	"testing"
	"time"

	"web-lair/installer/internal/api"
)

func TestRunStepsAbortMidway(t *testing.T) {
	e := New()
	e.Register("true")
	e.Runner = func(ctx context.Context, argv []string) (string, error) { return "", nil }
	ctl := ControlDir{Dir: t.TempDir()}
	_ = ctl.Set("abort")
	steps := []api.Step{{ID: "S1", Kind: api.StepExec, Argv: []string{"true"}}}
	code := RunSteps(context.Background(), steps, ctl, nil, argvRun(e))
	if code != ExitAborted {
		t.Fatalf("want 5, got %d", code)
	}
}

func TestRunStepsCompletes(t *testing.T) {
	e := New()
	e.Register("true")
	e.Runner = func(ctx context.Context, argv []string) (string, error) { return "", nil }
	ctl := ControlDir{Dir: t.TempDir()}
	steps := []api.Step{
		{ID: "S1", Kind: api.StepExec, Argv: []string{"true"}},
		{ID: "S2", Kind: api.StepExec, Argv: []string{"true"}},
	}
	var phases []string
	code := RunSteps(context.Background(), steps, ctl, func(ev api.Event) { phases = append(phases, ev.Phase) }, argvRun(e))
	if code != 0 {
		t.Fatalf("want 0, got %d", code)
	}
	if len(phases) < 5 {
		t.Fatalf("too few events: %v", phases)
	}
}

func TestPauseBlocksThenProceeds(t *testing.T) {
	e := New()
	e.Register("true")
	e.Runner = func(ctx context.Context, argv []string) (string, error) { return "", nil }
	ctl := ControlDir{Dir: t.TempDir()}
	_ = ctl.Set("pause")
	go func() { time.Sleep(80 * time.Millisecond); _ = ctl.Clear("pause") }()
	code := RunSteps(context.Background(), []api.Step{{ID: "S1", Kind: api.StepExec, Argv: []string{"true"}}}, ctl, nil, argvRun(e))
	if code != 0 {
		t.Fatalf("want 0, got %d", code)
	}
}

func TestRunStepsFromResumesSequence(t *testing.T) {
	e := New()
	e.Register("true")
	e.Runner = func(ctx context.Context, argv []string) (string, error) { return "", nil }
	var events []api.Event
	steps := []api.Step{{ID: "S1", Kind: api.StepExec, Argv: []string{"true"}}}
	code := RunStepsFrom(7, context.Background(), steps, ControlDir{},
		func(ev api.Event) { events = append(events, ev) }, argvRun(e))
	if code != 0 || len(events) != 4 || events[0].Seq != 7 || events[len(events)-1].Seq != 10 {
		t.Fatalf("code=%d events=%+v", code, events)
	}
}

func argvRun(e *Executor) func(context.Context, api.Step) error {
	return func(ctx context.Context, st api.Step) error {
		_, err := e.Run(ctx, st.Argv)
		return err
	}
}
