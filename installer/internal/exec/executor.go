// Package exec runs whitelisted argv commands. There is no
// shell anywhere: argv goes straight to the OS. The whitelist is per binary
// and (optionally) per first verb, e.g. docker may only be driven through
// its "compose"/"pull"/"image" surfaces.
package exec

import (
	"context"
	"fmt"
	osexec "os/exec"
	"time"
)

type Runner func(ctx context.Context, argv []string) (string, error)

type Executor struct {
	allowed map[string]map[string]bool
	Runner  Runner
	Dir     string
	Timeout time.Duration // default 10m
}

func New() *Executor {
	e := &Executor{allowed: map[string]map[string]bool{}, Timeout: 10 * time.Minute}
	e.Register("docker", "compose", "pull", "image")
	e.Register("podman", "compose")
	// Host lifecycle commands used by install/lifecycle plans (root-only
	// apply is the only caller; verbs stay narrow).
	e.Register("systemctl", "daemon-reload", "enable", "disable", "start", "stop", "restart")
	e.Register("chmod", "0644")
	e.Register("rm", "-f")
	return e
}

func (e *Executor) Register(binary string, verbs ...string) {
	set, ok := e.allowed[binary]
	if !ok {
		set = map[string]bool{}
		e.allowed[binary] = set
	}
	for _, v := range verbs {
		set[v] = true
	}
}

func (e *Executor) runner() Runner {
	if e.Runner != nil {
		return e.Runner
	}
	return func(ctx context.Context, argv []string) (string, error) {
		cctx, cancel := context.WithTimeout(ctx, e.Timeout)
		defer cancel()
		cmd := osexec.CommandContext(cctx, argv[0], argv[1:]...)
		if e.Dir != "" {
			cmd.Dir = e.Dir
		}
		out, err := cmd.CombinedOutput()
		if err != nil {
			return string(out), fmt.Errorf("%s: %w: %s", argv[0], err, string(out))
		}
		return string(out), nil
	}
}

// Run executes argv after whitelist checks. argv[1] must be a registered
// verb when the binary was registered with any.
func (e *Executor) Run(ctx context.Context, argv []string) (string, error) {
	if len(argv) == 0 {
		return "", fmt.Errorf("empty argv")
	}
	verbs, ok := e.allowed[argv[0]]
	if !ok {
		return "", fmt.Errorf("binary %q is not whitelisted", argv[0])
	}
	if len(verbs) > 0 && (len(argv) < 2 || !verbs[argv[1]]) {
		verb := ""
		if len(argv) > 1 {
			verb = argv[1]
		}
		return "", fmt.Errorf("verb %q is not whitelisted for %s", verb, argv[0])
	}
	return e.runner()(ctx, argv)
}
