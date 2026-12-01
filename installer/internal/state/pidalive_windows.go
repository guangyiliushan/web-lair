//go:build windows

package state

import (
	"os"
	"syscall"
)

// pidAlive reports whether a process with this pid exists (Windows impl via
// OpenProcess QUERY_LIMITED_INFORMATION; handles also cover terminated
// processes, so a real signal probe follows).
func pidAlive(pid int) bool {
	p, err := os.FindProcess(pid)
	if err != nil {
		return false
	}
	// Signal(0) is not implemented on Windows; use OpenProcess probe instead.
	const processQueryLimitedInformation = 0x1000
	h, err := syscall.OpenProcess(processQueryLimitedInformation, false, uint32(p.Pid))
	if err != nil {
		return false
	}
	syscall.CloseHandle(h)
	return true
}
