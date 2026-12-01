package quadlet

import (
	"fmt"
	"os"
	"path/filepath"
	"sort"
)

// WriteUnits writes rendered units into outDir; returns sorted written names.
func WriteUnits(outDir string, units map[string]string) ([]string, error) {
	if err := os.MkdirAll(outDir, 0o755); err != nil {
		return nil, err
	}
	names := make([]string, 0, len(units))
	for name := range units {
		names = append(names, name)
	}
	sort.Strings(names)
	for _, name := range names {
		if err := os.WriteFile(filepath.Join(outDir, name), []byte(units[name]), 0o644); err != nil {
			return nil, err
		}
	}
	return names, nil
}

// CheckUnits compares rendered units against outDir and returns a diff list
// (missing / changed / extra). Empty slice = drift-free.
func CheckUnits(outDir string, units map[string]string) ([]string, error) {
	var diffs []string
	names := make([]string, 0, len(units))
	for name := range units {
		names = append(names, name)
	}
	sort.Strings(names)
	for _, name := range names {
		want := units[name]
		got, err := os.ReadFile(filepath.Join(outDir, name))
		if err != nil {
			diffs = append(diffs, fmt.Sprintf("missing: %s", name))
			continue
		}
		if string(got) != want {
			diffs = append(diffs, fmt.Sprintf("changed: %s", name))
		}
	}
	entries, err := os.ReadDir(outDir)
	if err == nil {
		for _, e := range entries {
			if _, ok := units[e.Name()]; !ok {
				diffs = append(diffs, fmt.Sprintf("extra: %s", e.Name()))
			}
		}
	}
	return diffs, nil
}
