//go:build !windows

package state

import "syscall"

// pidAlive reports whether a process with this pid exists. A zombie counts
// as dead for lock-stealing purposes because it will never release work.
func pidAlive(pid int) bool {
	return syscall.Kill(pid, 0) == nil
}
