package quadlet

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestWriteThenCheckClean(t *testing.T) {
	dir := t.TempDir()
	units := map[string]string{"app.container": "[Container]\nImage=x\n", "web-lair.network": "[Network]\n"}
	written, err := WriteUnits(dir, units)
	if err != nil || len(written) != 2 {
		t.Fatalf("write: %v %v", written, err)
	}
	diffs, err := CheckUnits(dir, units)
	if err != nil || len(diffs) != 0 {
		t.Fatalf("check: %v %v", diffs, err)
	}
}

func TestCheckDetectsChangeMissingExtra(t *testing.T) {
	dir := t.TempDir()
	units := map[string]string{"app.container": "v1\n", "web-lair.network": "[Network]\n"}
	if _, err := WriteUnits(dir, units); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "app.container"), []byte("v2\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "stale.container"), []byte("x"), 0o644); err != nil {
		t.Fatal(err)
	}
	diffs, err := CheckUnits(dir, map[string]string{"app.container": "v2\n", "web-lair.network": "[Network]\n"})
	if err != nil {
		t.Fatal(err)
	}
	joined := strings.Join(diffs, ";")
	if !strings.Contains(joined, "extra: stale.container") {
		t.Fatalf("want extra diff: %v", diffs)
	}
	if strings.Contains(joined, "changed: app.container") {
		t.Fatalf("v2 matches on-disk v2: %v", diffs)
	}
	if err := os.Remove(filepath.Join(dir, "stale.container")); err != nil {
		t.Fatal(err)
	}
	diffs2, _ := CheckUnits(dir, map[string]string{"app.container": "v3\n", "web-lair.network": "[Network]\n"})
	if len(diffs2) != 1 || !strings.Contains(diffs2[0], "changed") {
		t.Fatalf("changed diff: %v", diffs2)
	}
}
