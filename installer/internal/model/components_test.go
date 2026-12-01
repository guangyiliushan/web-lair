package model

import (
	"os"
	"strings"
	"testing"

	yaml "gopkg.in/yaml.v3"
)

func realTable(t *testing.T) *Components {
	t.Helper()
	b, err := os.ReadFile("components.yaml")
	if err != nil {
		t.Skipf("table not found from this cwd: %v", err)
	}
	var cs Components
	if err := yaml.Unmarshal(b, &cs); err != nil {
		t.Fatal(err)
	}
	if err := cs.Validate(); err != nil {
		t.Fatal(err)
	}
	return &cs
}

func TestRealTable(t *testing.T) {
	cs := realTable(t)
	if len(cs.Components) != 10 {
		t.Fatalf("want 10 components, got %d", len(cs.Components))
	}
	if _, ok := cs.Get("sentinel"); !ok {
		t.Fatal("sentinel missing")
	}
}

func TestValidateErrors(t *testing.T) {
	cases := []struct {
		name string
		yaml string
		want string
	}{
		{"dup id", "schemaVersion: 1\ncomponents:\n  - {id: app, composeFile: a, services: [app]}\n  - {id: app, composeFile: a, services: [app]}\n", "duplicate"},
		{"unknown dep", "schemaVersion: 1\ncomponents:\n  - {id: app, composeFile: a, services: [app], dependsOn: [nope]}\n  - {id: db, composeFile: a, services: [db]}\n  - {id: caddy, composeFile: a, services: [caddy]}\n", "unknown"},
		{"missing baseline", "schemaVersion: 1\ncomponents:\n  - {id: app, composeFile: a, services: [app]}\n", "required component"},
		{"bad version", "schemaVersion: 9\ncomponents: []\n", "schemaVersion"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			var cs Components
			if err := yaml.Unmarshal([]byte(tc.yaml), &cs); err != nil {
				t.Fatal(err)
			}
			err := cs.Validate()
			if err == nil || !strings.Contains(err.Error(), tc.want) {
				t.Fatalf("want error containing %q, got %v", tc.want, err)
			}
		})
	}
}

func TestResolveDepsOrdersSentinelAfterGatus(t *testing.T) {
	cs := realTable(t)
	out := cs.ResolveDeps([]string{"sentinel", "whisper"})
	sent, gat := -1, -1
	whi, rus := -1, -1
	for i, id := range out {
		switch id {
		case "sentinel":
			sent = i
		case "gatus":
			gat = i
		case "whisper":
			whi = i
		case "rustfs":
			rus = i
		}
	}
	if sent < 0 || gat < 0 || sent < gat {
		t.Fatalf("sentinel must come after gatus: %v", out)
	}
	if whi < 0 || rus < 0 || whi < rus {
		t.Fatalf("whisper must come after rustfs: %v", out)
	}
	pos := map[string]int{}
	for i, id := range out {
		pos[id] = i
	}
	for _, dep := range []string{"db", "valkey", "rustfs", "whisper"} {
		if pos[dep] > pos["app"] {
			t.Fatalf("%s must resolve before app: %v", dep, out)
		}
	}
	if pos["sentinel"] < pos["gatus"] || pos["whisper"] < pos["rustfs"] {
		t.Fatalf("dependency order broken: %v", out)
	}
}
