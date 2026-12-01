//go:build unix

package probe

import (
	"context"
	"io"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"syscall"
	"time"
)

// RealHost wires the probe effects to the operating system (Linux/BSD).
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
		StatFS: func(path string) (uint64, uint64, error) {
			// DATA_DIR may not exist yet on a fresh host; statfs the nearest
			// existing ancestor so the free-space estimate stays honest.
			p := path
			for {
				var st syscall.Statfs_t
				err := syscall.Statfs(p, &st)
				if err == nil {
					return st.Blocks * uint64(st.Bsize), st.Bavail * uint64(st.Bsize), nil
				}
				if !os.IsNotExist(err) {
					return 0, 0, err
				}
				parent := filepath.Dir(p)
				if parent == p {
					return 0, 0, err
				}
				p = parent
			}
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
