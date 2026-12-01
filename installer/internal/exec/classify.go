package exec

import (
	"strings"
)

// Classify maps a raw exec failure to a stable WL-EXEC-* code.
func Classify(errMsg string) string {
	l := strings.ToLower(errMsg)
	switch {
	case strings.Contains(l, "no space left") || strings.Contains(l, "enospc"):
		return "WL-EXEC-DISK"
	case strings.Contains(l, "manifest unknown") || strings.Contains(l, "pull access") ||
		strings.Contains(l, "not found: manifest") || strings.Contains(l, "denied:"):
		return "WL-EXEC-PULL"
	case strings.Contains(l, "advisory lock") || strings.Contains(l, "duplicate key"):
		return "WL-EXEC-MIGLOCK"
	case strings.Contains(l, "port is already allocated") || strings.Contains(l, "address already in use"):
		return "WL-EXEC-PORT"
	}
	return "WL-EXEC-1"
}
