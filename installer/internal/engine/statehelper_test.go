package engine

import (
	"path/filepath"
	"testing"

	"web-lair/installer/internal/exec"
	"web-lair/installer/internal/state"
)

func stateStore(t *testing.T) state.Store {
	t.Helper()
	return state.Store{Dir: filepath.Join(t.TempDir(), "installer")}
}

func execControl() exec.ControlDir { return exec.ControlDir{} }
