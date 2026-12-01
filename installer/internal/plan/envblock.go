package plan

import (
	"fmt"
	"sort"
	"strings"
)

const (
	EnvBlockBegin = "# >>> web-lair installer"
	EnvBlockEnd   = "# <<< web-lair installer"
)

// RenderEnvBlock returns .env content with the installer-managed block set to
// kv (sorted for byte-stability). Keys outside the block are preserved.
// Rendering the same kv twice yields byte-identical output.
func RenderEnvBlock(existing string, kv map[string]string) string {
	keys := make([]string, 0, len(kv))
	for k := range kv {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	var b strings.Builder
	b.WriteString(EnvBlockBegin + "\n")
	for _, k := range keys {
		fmt.Fprintf(&b, "%s=%s\n", k, kv[k])
	}
	b.WriteString(EnvBlockEnd + "\n")

	// Drop any previous managed block from existing content.
	var kept strings.Builder
	inBlock := false
	for _, line := range strings.Split(existing, "\n") {
		switch strings.TrimSpace(line) {
		case EnvBlockBegin:
			inBlock = true
			continue
		case EnvBlockEnd:
			inBlock = false
			continue
		}
		if !inBlock {
			kept.WriteString(line + "\n")
		}
	}
	out := kept.String()
	out = strings.TrimRight(out, "\n")
	if out != "" {
		out += "\n"
	}
	return out + b.String()
}

// ParseEnvBlock returns the kv currently inside the managed block.
func ParseEnvBlock(existing string) map[string]string {
	kv := map[string]string{}
	inBlock := false
	for _, line := range strings.Split(existing, "\n") {
		switch strings.TrimSpace(line) {
		case EnvBlockBegin:
			inBlock = true
			continue
		case EnvBlockEnd:
			inBlock = false
			continue
		}
		if !inBlock {
			continue
		}
		if i := strings.Index(line, "="); i > 0 {
			kv[line[:i]] = line[i+1:]
		}
	}
	return kv
}
