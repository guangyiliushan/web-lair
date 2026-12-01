package svcprobe

import (
	"fmt"
	"os"
	"strings"
)

// ReadSecrets parses the optional user-owned 0600 KEY=VALUE channel. A
// configured file must be private and readable; failures are config errors.
func ReadSecrets(path string) (map[string]string, error) {
	out := map[string]string{}
	if path == "" {
		return out, nil
	}
	info, err := os.Stat(path)
	if err != nil {
		return nil, err
	}
	if info.Mode().Perm()&0o077 != 0 {
		return nil, fmt.Errorf("%s must be mode 0600 (got %o)", path, info.Mode().Perm())
	}
	b, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	for _, line := range strings.Split(string(b), "\n") {
		line = strings.TrimSpace(line)
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		i := strings.Index(line, "=")
		if i <= 0 {
			return nil, fmt.Errorf("invalid secrets line %q: expected KEY=VALUE", line)
		}
		key, value := line[:i], line[i+1:]
		if strings.ContainsAny(key, " \t") {
			return nil, fmt.Errorf("invalid secrets key %q", key)
		}
		out[key] = value
	}
	return out, nil
}
