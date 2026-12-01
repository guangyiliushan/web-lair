package state

import (
	"errors"
	"fmt"
	"os"
	"os/exec"
	"runtime"
	"strings"
	"testing"
	"time"

	"web-lair/installer/internal/api"
)

func newStore(t *testing.T) Store {
	t.Helper()
	return Store{Dir: t.TempDir()}
}

func TestLoadAbsentIsNil(t *testing.T) {
	st, err := newStore(t).Load()
	if err != nil || st != nil {
		t.Fatalf("want nil,nil, got %v,%v", st, err)
	}
}

func TestSaveLoadRoundTrip(t *testing.T) {
	s := newStore(t)
	st := &api.State{SchemaVersion: api.SchemaState, InstallID: "id", HostID: "h", MachineIDHash: "m",
		ContractVersion: "1.0.0", ImageDigest: "app@sha256:aa", State: api.StateApplying}
	if err := s.Save(st); err != nil {
		t.Fatal(err)
	}
	back, err := s.Load()
	if err != nil {
		t.Fatal(err)
	}
	if back.InstallID != "id" || back.State != api.StateApplying || back.SchemaVersion != 1 {
		t.Fatalf("round trip mismatch: %+v", back)
	}
	if back.CreatedAt.IsZero() || back.UpdatedAt.IsZero() {
		t.Fatal("timestamps not stamped")
	}
}

func TestJournalAppendValidJSONL(t *testing.T) {
	s := newStore(t)
	for i := 0; i < 3; i++ {
		if err := s.AppendJournal(api.Event{SchemaVersion: 1, InstallID: "id", Seq: int64(i + 1), Step: "S1", Phase: "start", Level: "info"}); err != nil {
			t.Fatal(err)
		}
	}
	b, err := os.ReadFile(s.journalPath())
	if err != nil {
		t.Fatal(err)
	}
	lines := strings.Split(strings.TrimRight(string(b), "\n"), "\n")
	if len(lines) != 3 {
		t.Fatalf("want 3 lines, got %d", len(lines))
	}
}

func TestLockExcludesAndReleases(t *testing.T) {
	s := newStore(t)
	release, err := s.Lock()
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.Lock(); err == nil {
		t.Fatal("second lock must fail")
	}
	if err := release(); err != nil {
		t.Fatal(err)
	}
	release2, err := s.Lock()
	if err != nil {
		t.Fatalf("lock after release: %v", err)
	}
	release2()
}

func TestStaleLockIsStolen(t *testing.T) {
	s := newStore(t)
	lp := s.Dir + "/lock"
	if err := os.WriteFile(lp, []byte("1"), 0o600); err != nil {
		t.Fatal(err)
	}
	old := time.Now().Add(-staleAfter - time.Minute)
	if err := os.Chtimes(lp, old, old); err != nil {
		t.Fatal(err)
	}
	release, err := s.Lock()
	if err != nil {
		t.Fatalf("stale lock should be stolen: %v", err)
	}
	release()
}

func TestFreshLockNotStolen(t *testing.T) {
	s := newStore(t)
	holder := fmt.Sprintf("%d %s", os.Getpid(), time.Now().UTC().Format(time.RFC3339))
	if err := os.WriteFile(s.Dir+"/lock", []byte(holder), 0o600); err != nil {
		t.Fatal(err)
	}
	_, err := s.Lock()
	var lockErr *LockError
	if !errors.As(err, &lockErr) || lockErr.Pid != os.Getpid() {
		t.Fatalf("live holder lock must return typed error: %v", err)
	}
	if !strings.HasPrefix(lockErr.Error(), "WL-LOCK-1:") || lockErr.StartedAt.IsZero() {
		t.Fatalf("lock error lacks stable code or start time: %q %v", lockErr.Error(), lockErr.StartedAt)
	}
}

func TestDeadPidLockStolen(t *testing.T) {
	s := newStore(t)
	var dead int
	if runtime.GOOS == "windows" {
		dead = 999999 // odd: cannot be a Windows pid (multiples of 4)
	} else {
		cmd := exec.Command("true")
		if err := cmd.Run(); err != nil {
			t.Fatal(err)
		}
		dead = cmd.Process.Pid
	}
	holder := fmt.Sprintf("%d %s", dead, time.Now().UTC().Format(time.RFC3339))
	if err := os.WriteFile(s.Dir+"/lock", []byte(holder), 0o600); err != nil {
		t.Fatal(err)
	}
	release, err := s.Lock()
	if err != nil {
		t.Fatalf("dead-pid lock must be stolen: %v", err)
	}
	release()
}
