// Package state persists the installer state (state.json), the journal
// (journal.jsonl) and the concurrency lock.
// Writes are atomic: temp file + fsync + rename; unchanged content stays
// byte-identical so re-running is a no-op.
package state

import (
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"time"

	"web-lair/installer/internal/api"
)

const staleAfter = 6 * time.Hour

// LockError: another install holds the lock. Carries holder PID + start time
// for operator diagnostics (independent error codes + PID/start time).
type LockError struct {
	Pid       int
	StartedAt time.Time
}

func (e *LockError) Error() string {
	return fmt.Sprintf("WL-LOCK-1: install in progress: pid %d started %s (stale locks auto-clear after %s)",
		e.Pid, e.StartedAt.Format(time.RFC3339), staleAfter)
}

func parseLock(b []byte) (int, time.Time, bool) {
	var pid int
	var started time.Time
	txt := strings.TrimSpace(string(b))
	i := strings.IndexByte(txt, ' ')
	if i < 0 {
		return pid, started, false
	}
	fmt.Sscanf(txt[:i], "%d", &pid)
	t, err := time.Parse(time.RFC3339, strings.TrimSpace(txt[i+1:]))
	if err != nil {
		return pid, started, false
	}
	return pid, t, true
}

// ponytail: mtime fallback kept for unparseable lock files; pid-liveness is the primary stale signal

type Store struct{ Dir string }

func (s Store) statePath() string   { return filepath.Join(s.Dir, "state.json") }
func (s Store) journalPath() string { return filepath.Join(s.Dir, "journal.jsonl") }

// Load returns nil, nil when no install exists (fresh host).
func (s Store) Load() (*api.State, error) {
	b, err := os.ReadFile(s.statePath())
	if errors.Is(err, fs.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var st api.State
	if err := json.Unmarshal(b, &st); err != nil {
		return nil, fmt.Errorf("state.json: %w", err)
	}
	return &st, nil
}

func (s Store) Save(st *api.State) error {
	if err := os.MkdirAll(s.Dir, 0o700); err != nil {
		return err
	}
	now := time.Now().UTC()
	st.UpdatedAt = now
	if st.CreatedAt.IsZero() {
		st.CreatedAt = now
	}
	b, err := json.MarshalIndent(st, "", "  ")
	if err != nil {
		return err
	}
	b = append(b, '\n')
	tmp := s.statePath() + ".tmp"
	f, err := os.OpenFile(tmp, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, 0o600)
	if err != nil {
		return err
	}
	if _, err := f.Write(b); err != nil {
		f.Close()
		return err
	}
	if err := f.Sync(); err != nil {
		f.Close()
		return err
	}
	if err := f.Close(); err != nil {
		return err
	}
	return os.Rename(tmp, s.statePath())
}

// RemoveState deletes state.json and journal.jsonl (uninstall terminal).
func (s Store) RemoveState() error {
	if err := os.Remove(s.statePath()); err != nil && !errors.Is(err, fs.ErrNotExist) {
		return err
	}
	if err := os.Remove(s.journalPath()); err != nil && !errors.Is(err, fs.ErrNotExist) {
		return err
	}
	return nil
}

// Journal returns every event recorded so far (nil when empty).
func (s Store) Journal() ([]api.Event, error) {
	b, err := os.ReadFile(s.journalPath())
	if errors.Is(err, fs.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var out []api.Event
	lines := strings.Split(strings.TrimRight(string(b), "\n"), "\n")
	for i, line := range lines {
		if line == "" {
			continue
		}
		var e api.Event
		if err := json.Unmarshal([]byte(line), &e); err != nil {
			if i == len(lines)-1 {
				// kill -9 mid-append: a torn final line is dropped, the
				// recovery path stays usable.
				break
			}
			return nil, err
		}
		out = append(out, e)
	}
	return out, nil
}

func (s Store) AppendJournal(e api.Event) error {
	if err := os.MkdirAll(s.Dir, 0o700); err != nil {
		return err
	}
	f, err := os.OpenFile(s.journalPath(), os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600)
	if err != nil {
		return err
	}
	defer f.Close()
	return api.WriteEventLine(f, e)
}

// Lock acquires the install lock. Returns a release func; safe to call twice.
func (s Store) Lock() (func() error, error) {
	if err := os.MkdirAll(s.Dir, 0o700); err != nil {
		return nil, err
	}
	lp := filepath.Join(s.Dir, "lock")
	f, err := os.OpenFile(lp, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
	if err != nil {
		// Crash recovery: a kill -9 leaves the O_EXCL lock file behind, which
		// would block the exact resume path this lock exists to protect. If
		// the recorded holder is dead, steal the lock; pid-liveness replaces
		// the 6h mtime guess (mtime stays as fallback for unparseable locks).
		steal := false
		if b, rerr := os.ReadFile(lp); rerr == nil {
			if pid, _, ok := parseLock(b); ok && !pidAlive(pid) {
				steal = true
			}
		}
		if info, statErr := os.Stat(lp); statErr == nil && time.Since(info.ModTime()) > staleAfter {
			steal = true
		}
		if steal {
			os.Remove(lp)
			f, err = os.OpenFile(lp, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
		}
		if err != nil {
			pid, started, _ := parseLock(mustRead(lp))
			return nil, &LockError{Pid: pid, StartedAt: started}
		}
	}
	fmt.Fprintf(f, "%d %s\n", os.Getpid(), time.Now().UTC().Format(time.RFC3339))
	released := false
	return func() error {
		if released {
			return nil
		}
		released = true
		f.Close()
		return os.Remove(lp)
	}, nil
}

func mustRead(path string) []byte {
	b, err := os.ReadFile(path)
	if err != nil {
		return nil
	}
	return b
}
