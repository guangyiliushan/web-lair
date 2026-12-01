//go:build !unix

package probe

import (
	"context"
	"errors"
	"io"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"time"
)

// RealHost wires the probe effects on Windows dev machines; Linux-only
// probes (cgroup, uid1000, LSM, clock, statfs) report skip via errors.
func RealHost(appDir string) Host {
	return Host{
		ReadFile: func(p string) (string, error) {
			b, err := os.ReadFile(p)
			return string(b), err
		},
		Run: func(ctx context.Context, name string, args ...string) (string, error) {
			b, err := exec.CommandContext(ctx, name, args...).CombinedOutput()
			return string(b), err
		},
		Listen: func(network, addr string) (io.Closer, error) {
			l, err := net.Listen(network, addr)
			return l, err
		},
		LookupHost: func(host string) ([]string, error) { return net.LookupHost(host) },
		StatFS: func(string) (uint64, uint64, error) {
			return 0, 0, errors.New("statfs not available on this platform")
		},
		Dial: func(network, addr string, timeout time.Duration) (io.Closer, error) {
			c, err := net.DialTimeout(network, addr, timeout)
			if err != nil {
				return nil, err
			}
			return c, nil
		}, HasState: func(dir string) (bool, error) {
			_, err := os.Stat(filepath.Join(dir, "installer", "state.json"))
			if os.IsNotExist(err) {
				return false, nil
			}
			return err == nil, err
		},
	}
}
