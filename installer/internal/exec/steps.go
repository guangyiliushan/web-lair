package exec

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"time"

	"web-lair/installer/internal/api"
)

// ControlDir is the user-owned pause/abort channel: the privileged
// apply polls it between steps; signals to the pkexec child are not relied on.
type ControlDir struct{ Dir string }

func (c ControlDir) path(name string) string { return filepath.Join(c.Dir, name) }
func (c ControlDir) Has(name string) bool {
	_, err := os.Stat(c.path(name))
	return err == nil
}
func (c ControlDir) Set(name string) error {
	if err := os.MkdirAll(c.Dir, 0o700); err != nil {
		return err
	}
	return os.WriteFile(c.path(name), []byte("1"), 0o600)
}
func (c ControlDir) Clear(name string) error { return os.Remove(c.path(name)) }

// RunSteps executes the plan steps through the whitelist executor with
// cooperative pause/abort. It returns the CLI exit code (0 ok / 5 aborted or
// failed). emit receives the installer.event/v1 stream.
func RunSteps(ctx context.Context, steps []api.Step, ctl ControlDir, emit func(api.Event), run func(context.Context, api.Step) error) int {
	return RunStepsFrom(1, ctx, steps, ctl, emit, run)
}

// RunStepsFrom resumes numbering after the last journaled event so repeated
// recovery runs keep installer.event/v1 sequences unique.
func RunStepsFrom(startSeq int64, ctx context.Context, steps []api.Step, ctl ControlDir,
	emit func(api.Event), run func(context.Context, api.Step) error) int {
	seq := startSeq - 1
	event := func(step, phase, level, msg string) {
		if emit == nil {
			return
		}
		seq++
		emit(api.Event{SchemaVersion: api.SchemaEvent, Seq: seq, TS: time.Now().UTC(), Step: step, Phase: phase, Level: level, Msg: msg})
	}
	event("apply", "start", "info", "")
	for _, st := range steps {
		for ctl.Has("pause") {
			event(st.ID, "pause", "warn", "paused at step boundary")
			select {
			case <-ctx.Done():
				event(st.ID, "abort", "warn", "context cancelled")
				return ExitAborted
			case <-time.After(250 * time.Millisecond):
			}
		}
		if ctl.Has("abort") {
			event(st.ID, "abort", "warn", "abort before start; journal resumable")
			return ExitAborted
		}
		event(st.ID, "start", "info", "")
		// write-file steps carry no argv: the privileged apply layer performs
		// the write itself (env managed block / rendered artifacts).
		if err := run(ctx, st); err != nil {
			event(st.ID, "post", "error", Classify(err.Error())+" "+fmt.Sprintf("%v", err))
			return ExitAborted
		}
		event(st.ID, "post", "info", "")
		if ctl.Has("abort") {
			event(st.ID, "abort", "warn", "abort after current atomic step")
			return ExitAborted
		}
	}
	event("apply", "done", "info", "")
	return 0
}

// Exit codes mirrored from api to keep this package self-contained.
const (
	ExitOK      = 0
	ExitAborted = 5
)
