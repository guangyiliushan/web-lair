// Package probe implements the host pre-flight checks (step 0). Every probe returns pass/warn/fail/skip + a fix hint; the Host
// struct carries injectable effects so probes are fully unit-testable on any
// dev OS. Real effects are wired in host_unix.go / host_windows.go.
package probe

import (
	"context"
	"errors"
	"fmt"
	"io"
	"runtime"
	"strings"
	"syscall"
	"time"
)

type Status string

const (
	Pass Status = "pass"
	Warn Status = "warn"
	Fail Status = "fail"
	Skip Status = "skip"
)

type Result struct {
	ID     string `json:"id"`
	Status Status `json:"status"`
	Code   string `json:"code,omitempty"` // WL-PF-<n>
	Detail string `json:"detail"`
	Fix    string `json:"fix,omitempty"`
}

// Host carries the effects probes need. Nil members fall back to "skip".
type Host struct {
	OS, Arch   string
	ReadFile   func(path string) (string, error)
	Run        func(ctx context.Context, name string, args ...string) (string, error)
	Listen     func(network, addr string) (io.Closer, error)
	Dial       func(network, addr string, timeout time.Duration) (io.Closer, error)
	LookupHost func(host string) ([]string, error)
	StatFS     func(path string) (totalBytes, freeBytes uint64, err error)
	HasState   func(appDir string) (bool, error)
}

type Opts struct {
	AppDir   string
	DataDir  string
	Domain   string
	Topology string // local|existing (existing = fronted by existing reverse proxy)
}

// RunAll executes every probe; never panics on nil effects.
func RunAll(ctx context.Context, h Host, o Opts) []Result {
	if h.OS == "" {
		h.OS = runtime.GOOS
	}
	if h.Arch == "" {
		h.Arch = runtime.GOARCH
	}
	linux := h.OS == "linux"
	var out []Result
	add := func(r Result) { out = append(out, r) }

	// PF-01 OS / arch (informational).
	add(Result{ID: "PF-01", Status: Pass, Code: "WL-PF-01",
		Detail: fmt.Sprintf("%s/%s", h.OS, h.Arch)})

	// PF-02 container runtime.
	if h.Run == nil {
		add(Result{ID: "PF-02", Status: Skip, Detail: "runtime check unavailable"})
	} else {
		if v, err := h.Run(ctx, "docker", "version", "--format", "{{.Server.Version}}"); err == nil {
			add(Result{ID: "PF-02", Status: Pass, Detail: "docker " + strings.TrimSpace(v)})
		} else if v, err := h.Run(ctx, "podman", "--version"); err == nil {
			add(Result{ID: "PF-02", Status: Warn, Code: "WL-PF-02",
				Detail: "podman " + strings.TrimSpace(v) + " (rootful/Quadlet path, Rocky 9)",
				Fix:    "Docker path is the v1 default on Ubuntu/Debian"})
		} else {
			add(Result{ID: "PF-02", Status: Fail, Code: "WL-PF-02",
				Detail: "no container runtime found",
				Fix:    "install Docker CE (Ubuntu 24.04/Debian 12) — RUNBOOK:install/docker"})
		}
	}

	// PF-11 Docker CE × Podman conflict (destructive pre-flight):
	// installing/upgrading Docker CE can replace Podman packages on Rocky.
	if h.Run != nil {
		_, derr := h.Run(ctx, "docker", "--version")
		_, perr := h.Run(ctx, "podman", "--version")
		if derr == nil && perr == nil {
			add(Result{ID: "PF-11", Status: Warn, Code: "WL-DOCKER-CE",
				Detail: "Docker CE is installed alongside Podman; installing/upgrading Docker CE can remove Podman packages",
				Fix:    "keep Podman or remove Docker CE — destructive: installer repair --check docker-ce-conflict (typed confirmation)"})
		}
	}

	// PF-03 cgroup v2.
	if !linux || h.ReadFile == nil {
		add(Result{ID: "PF-03", Status: Skip, Detail: "cgroup v2 check is Linux-only"})
	} else {
		if b, err := h.ReadFile("/sys/fs/cgroup/cgroup.controllers"); err == nil && strings.TrimSpace(b) != "" {
			add(Result{ID: "PF-03", Status: Pass, Detail: "cgroup v2 enabled"})
		} else {
			add(Result{ID: "PF-03", Status: Fail, Code: "WL-PF-03",
				Detail: "cgroup v2 controllers not found",
				Fix:    "boot with unified cgroup v2 hierarchy — RUNBOOK:install/cgroup"})
		}
	}

	// PF-04 uid/gid 1000.
	if !linux || h.Run == nil {
		add(Result{ID: "PF-04", Status: Skip, Detail: "uid 1000 check is Linux-only"})
	} else {
		if out1, err := h.Run(ctx, "getent", "passwd", "1000"); err == nil && strings.TrimSpace(out1) != "" {
			add(Result{ID: "PF-04", Status: Pass, Detail: strings.TrimSpace(out1)})
		} else {
			add(Result{ID: "PF-04", Status: Fail, Code: "WL-PF-04",
				Detail: "no user with uid 1000",
				Fix:    "create the deploy user (uid/gid 1000) — RUNBOOK:install/user"})
		}
	}

	// PF-05 ports 80/443. Occupancy is topology-dependent, not an
	// unconditional blocker: caddy (direct/cloudflare/nat) needs 80/443, but
	// an existing reverse proxy (nginx etc.) holding them is expected. So the
	// probe reports Warn and the wizard blocks at the topology step instead.
	if o.Topology == "existing" {
		out = append(out, Result{ID: "PF-05", Status: Skip, Detail: "existing topology: ports managed by existing reverse proxy"})
	} else if h.Dial != nil {
		// Loopback connect check: a bind() on 80/443 as non-root fails with
		// EACCES, which the legacy Listen path misread as "in use". Connecting
		// needs no privileges: refused = free, accepted = occupied.
		for _, p := range []string{"80", "443"} {
			c, err := h.Dial("tcp", "127.0.0.1:"+p, 750*time.Millisecond)
			if err == nil && c != nil {
				c.Close()
				add(Result{ID: "PF-05", Status: Warn, Code: "WL-PF-05",
					Detail: "port " + p + " in use — blocks caddy (direct/cloudflare/nat); fine for existing topology",
					Fix:    "free the port / stop the conflicting service, or choose existing topology"})
				break
			}
			if errors.Is(err, syscall.ECONNREFUSED) {
				add(Result{ID: "PF-05", Status: Pass, Detail: "port " + p + " free (loopback connect check)"})
				continue
			}
			add(Result{ID: "PF-05", Status: Skip, Detail: "port " + p + " occupancy unverifiable: " + err.Error()})
		}
	} else if h.Listen != nil {
		for _, p := range []string{"80", "443"} {
			c, err := h.Listen("tcp", ":"+p)
			if err != nil {
				add(Result{ID: "PF-05", Status: Warn, Code: "WL-PF-05",
					Detail: "port " + p + " in use — blocks caddy (direct/cloudflare/nat); fine for existing topology",
					Fix:    "free the port / stop the conflicting service, or choose existing topology"})
				break
			}
			if c != nil {
				c.Close()
			}
			add(Result{ID: "PF-05", Status: Pass, Detail: "port " + p + " free"})
		}
	} else {
		add(Result{ID: "PF-05", Status: Skip, Detail: "port check unavailable"})
	}

	// PF-06 DNS (existing topology: DNS/certs are owned by the existing reverse proxy — skipped).
	if o.Topology == "existing" {
		out = append(out, Result{ID: "PF-06", Status: Skip, Detail: "existing topology: DNS/TLS managed by existing reverse proxy"})
	} else if o.Domain == "" || h.LookupHost == nil {
		add(Result{ID: "PF-06", Status: Skip, Detail: "no domain to check"})
	} else {
		if addrs, err := h.LookupHost(o.Domain); err == nil && len(addrs) > 0 {
			add(Result{ID: "PF-06", Status: Pass, Detail: fmt.Sprintf("%s -> %s", o.Domain, strings.Join(addrs, ","))})
		} else {
			add(Result{ID: "PF-06", Status: Fail, Code: "WL-PF-06",
				Detail: "domain does not resolve: " + o.Domain,
				Fix:    "create the A/AAAA record — RUNBOOK:install/dns"})
		}
	}

	// PF-07 disk (>= 20 GiB free under DATA_DIR).
	if h.StatFS == nil {
		add(Result{ID: "PF-07", Status: Skip, Detail: "disk check unavailable"})
	} else {
		_, free, err := h.StatFS(o.DataDir)
		switch {
		case err != nil:
			add(Result{ID: "PF-07", Status: Skip, Detail: "statfs failed: " + err.Error()})
		case free < 20<<30:
			add(Result{ID: "PF-07", Status: Fail, Code: "WL-PF-07",
				Detail: fmt.Sprintf("only %.1f GiB free under %s", float64(free)/(1<<30), o.DataDir),
				Fix:    "free at least 20 GiB — RUNBOOK:install/disk"})
		default:
			add(Result{ID: "PF-07", Status: Pass, Detail: fmt.Sprintf("%.1f GiB free", float64(free)/(1<<30))})
		}
	}

	// PF-08 SELinux/AppArmor.
	if !linux || h.ReadFile == nil {
		add(Result{ID: "PF-08", Status: Skip, Detail: "LSM check is Linux-only"})
	} else {
		if aa, err := h.ReadFile("/sys/module/apparmor/parameters/enabled"); err == nil && strings.TrimSpace(aa) == "Y" {
			add(Result{ID: "PF-08", Status: Pass, Detail: "AppArmor enabled (no conflicting profile expected)"})
		} else {
			add(Result{ID: "PF-08", Status: Warn, Code: "WL-PF-08", Detail: "AppArmor/SELinux state unknown"})
		}
	}

	// PF-09 existing install (duplicate detection input).
	if h.HasState == nil {
		add(Result{ID: "PF-09", Status: Skip, Detail: "existing-install check unavailable"})
	} else {
		// state.json lives under DATA_DIR (<DATA_DIR>/installer/state.json): apply's gate.
		found, err := h.HasState(o.DataDir)
		if err != nil {
			add(Result{ID: "PF-09", Status: Skip, Detail: err.Error()})
		} else if found {
			add(Result{ID: "PF-09", Status: Fail, Code: "WL-PF-09",
				Detail: "existing installation detected",
				Fix:    "use status/upgrade/repair — the install wizard never re-runs"})
		} else {
			add(Result{ID: "PF-09", Status: Pass, Detail: "no previous installation"})
		}
	}

	// PF-10 clock sync.
	if !linux || h.Run == nil {
		add(Result{ID: "PF-10", Status: Skip, Detail: "clock check is Linux-only"})
	} else {
		if out1, err := h.Run(ctx, "timedatectl", "show", "--property=NTPSynchronized", "--value"); err == nil && strings.TrimSpace(out1) == "yes" {
			add(Result{ID: "PF-10", Status: Pass, Detail: "NTP synchronized"})
		} else {
			add(Result{ID: "PF-10", Status: Warn, Code: "WL-PF-10",
				Detail: "NTP not synchronized",
				Fix:    "enable systemd-timesyncd — RUNBOOK:install/clock"})
		}
	}
	return out
}

// Blocked reports whether any required fail exists (exit code 4).
func Blocked(rs []Result) bool {
	for _, r := range rs {
		if r.Status == Fail {
			return true
		}
	}
	return false
}
