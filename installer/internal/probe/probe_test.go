package probe

import (
	"context"
	"errors"
	"io"
	"strings"
	"syscall"
	"testing"
	"time"
)

func fakeHost() Host {
	return Host{OS: "linux", Arch: "amd64"}
}

func status(rs []Result, id string) Result {
	for _, r := range rs {
		if r.ID == id {
			return r
		}
	}
	return Result{ID: id, Status: "MISSING"}
}

func TestRuntimeDockerPass(t *testing.T) {
	h := fakeHost()
	h.Run = func(ctx context.Context, name string, args ...string) (string, error) {
		if name == "docker" {
			return "27.3.1\n", nil
		}
		return "", errors.New("not found")
	}
	rs := RunAll(context.Background(), h, Opts{})
	if r := status(rs, "PF-02"); r.Status != Pass || !strings.Contains(r.Detail, "27.3.1") {
		t.Fatalf("PF-02: %+v", r)
	}
}

func TestRuntimeMissingFailsWithFix(t *testing.T) {
	h := fakeHost()
	h.Run = func(ctx context.Context, name string, args ...string) (string, error) {
		return "", errors.New("exec not found")
	}
	rs := RunAll(context.Background(), h, Opts{})
	r := status(rs, "PF-02")
	if r.Status != Fail || r.Fix == "" {
		t.Fatalf("PF-02: %+v", r)
	}
	if !Blocked(rs) {
		t.Fatal("blocked must be true on runtime fail")
	}
}

func TestPortBusyWarnsAndExistingSkips(t *testing.T) {
	h := fakeHost()
	h.Run = func(ctx context.Context, name string, args ...string) (string, error) {
		return "", errors.New("no docker")
	}
	h.Listen = func(network, addr string) (io.Closer, error) {
		return nil, errors.New("address already in use")
	}
	rs := RunAll(context.Background(), h, Opts{})
	if r := status(rs, "PF-05"); r.Status != Warn || !strings.Contains(r.Detail, "in use") {
		t.Fatalf("busy port must warn (topology-dependent): %+v", r)
	}
	// existing topology: holder expected, skip entirely
	rs = RunAll(context.Background(), h, Opts{Topology: "existing"})
	if r := status(rs, "PF-05"); r.Status != Skip {
		t.Fatalf("existing topology must skip PF-05: %+v", r)
	}
}

func TestExistingTopologySkipsEdgeProbes(t *testing.T) {
	h := fakeHost()
	h.Listen = func(network, addr string) (io.Closer, error) {
		return nil, errors.New("address already in use")
	}
	h.LookupHost = func(string) ([]string, error) { return nil, errors.New("must not dial") }
	rs := RunAll(context.Background(), h, Opts{Domain: "x.example", Topology: "existing"})
	for _, id := range []string{"PF-05", "PF-06"} {
		if r := status(rs, id); r.Status != Skip {
			t.Fatalf("%s must skip for existing topology: %+v", id, r)
		}
	}
}

func TestDiskLowFails(t *testing.T) {
	h := fakeHost()
	h.StatFS = func(path string) (uint64, uint64, error) { return 100 << 30, 5 << 30, nil }
	rs := RunAll(context.Background(), h, Opts{DataDir: "/srv/d"})
	r := status(rs, "PF-07")
	if r.Status != Fail || !strings.Contains(r.Detail, "GiB free") {
		t.Fatalf("PF-07: %+v", r)
	}
}

func TestExistingInstallFailsConflict(t *testing.T) {
	h := fakeHost()
	var checked string
	h.HasState = func(dir string) (bool, error) { checked = dir; return true, nil }
	rs := RunAll(context.Background(), h, Opts{AppDir: "/opt/x", DataDir: "/srv/d"})
	r := status(rs, "PF-09")
	if r.Status != Fail || !strings.Contains(r.Fix, "never re-runs") {
		t.Fatalf("PF-09: %+v", r)
	}
	if checked != "/srv/d" {
		t.Fatalf("PF-09 must read DATA_DIR state (apply gate), got %q", checked)
	}
}

func TestDNSFail(t *testing.T) {
	h := fakeHost()
	h.LookupHost = func(string) ([]string, error) { return nil, errors.New("nx") }
	rs := RunAll(context.Background(), h, Opts{Domain: "x.example"})
	if r := status(rs, "PF-06"); r.Status != Fail {
		t.Fatalf("PF-06: %+v", r)
	}
}

func TestLinuxOnlyProbesSkipOnWindows(t *testing.T) {
	h := Host{OS: "windows", Arch: "amd64"}
	rs := RunAll(context.Background(), h, Opts{})
	for _, id := range []string{"PF-03", "PF-04", "PF-08", "PF-10"} {
		if r := status(rs, id); r.Status != Skip {
			t.Fatalf("%s must skip on windows: %+v", id, r)
		}
	}
}

func TestPF11DockerCEConflictOnPodman(t *testing.T) {
	h := fakeHost()
	h.Run = func(ctx context.Context, name string, args ...string) (string, error) {
		switch name {
		case "podman", "docker":
			return "1.0\n", nil
		}
		return "", errors.New("not found")
	}
	rs := RunAll(context.Background(), h, Opts{})
	if r := status(rs, "PF-11"); r.Status != Warn || !strings.Contains(r.Fix, "docker-ce-conflict") {
		t.Fatalf("PF-11: %+v", r)
	}
	h.Run = func(ctx context.Context, name string, args ...string) (string, error) {
		if name == "podman" {
			return "1.0\n", nil
		}
		return "", errors.New("not found")
	}
	rs = RunAll(context.Background(), h, Opts{})
	if r := status(rs, "PF-11"); r.Status != "MISSING" {
		t.Fatalf("PF-11 must be absent without docker: %+v", r)
	}
}

func TestPortFreeWhenConnectRefused(t *testing.T) {
	// non-root bind() on low ports returns EACCES, not occupancy: the
	// loopback connect check must report free on ECONNREFUSED.
	h := fakeHost()
	h.Dial = func(network, addr string, d time.Duration) (io.Closer, error) {
		return nil, syscall.ECONNREFUSED
	}
	rs := RunAll(context.Background(), h, Opts{})
	if r := status(rs, "PF-05"); r.Status != Pass {
		t.Fatalf("refused must pass: %+v", r)
	}
}

func TestPortBusyDialConnectedWarns(t *testing.T) {
	h := fakeHost()
	h.Dial = func(network, addr string, d time.Duration) (io.Closer, error) {
		return io.NopCloser(strings.NewReader("")), nil
	}
	rs := RunAll(context.Background(), h, Opts{})
	if r := status(rs, "PF-05"); r.Status != Warn || !strings.Contains(r.Detail, "in use") {
		t.Fatalf("connected must warn: %+v", r)
	}
}
