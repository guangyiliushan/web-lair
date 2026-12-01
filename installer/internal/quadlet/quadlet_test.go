package quadlet

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

const project = "web-lair"

func renderFixture(t *testing.T, fixture string) map[string]string {
	baseDir, err := filepath.Abs(filepath.Join("testdata", "fixtures"))
	if err != nil {
		t.Fatal(err)
	}
	t.Helper()
	// Compose requires env_file targets to exist; the repository ignores .env,
	// so the fixture creates its own deterministic file in the test workspace.
	env := "DOMAIN=golden.example\nPOSTGRES_PASSWORD=golden\n"
	if err := os.WriteFile(filepath.Join(baseDir, ".env"), []byte(env), 0o600); err != nil {
		t.Fatal(err)
	}
	files := []string{filepath.Join("testdata", "fixtures", fixture)}
	p, err := Load(context.Background(), files, filepath.Join("testdata", "fixtures"), project)
	if err != nil {
		t.Fatalf("%s: %v", fixture, err)
	}
	return Render(p, baseDir)
}

// Golden test: rendered units are committed; any compose change
// that shifts the output must be reviewed via the diff. Regenerate with
// UPDATE_GOLDEN=1 go test ./internal/quadlet/
func TestGoldenFixtures(t *testing.T) {
	for _, fixture := range []string{"prod.yaml", "monitoring.yaml", "sentinel.yaml", "whisper.yaml"} {
		t.Run(fixture, func(t *testing.T) {
			out := renderFixture(t, fixture)
			goldenDir := filepath.Join("testdata", "golden", strings.TrimSuffix(fixture, ".yaml"))
			if os.Getenv("UPDATE_GOLDEN") == "1" {
				if err := os.MkdirAll(goldenDir, 0o700); err != nil {
					t.Fatal(err)
				}
				for name, content := range out {
					if err := os.WriteFile(filepath.Join(goldenDir, name), []byte(content), 0o600); err != nil {
						t.Fatal(err)
					}
				}
				return
			}
			entries, err := os.ReadDir(goldenDir)
			if err != nil {
				t.Fatalf("golden dir missing (run with UPDATE_GOLDEN=1): %v", err)
			}
			got := map[string]bool{}
			for name := range out {
				got[name] = true
				want, err := os.ReadFile(filepath.Join(goldenDir, name))
				if err != nil {
					t.Fatalf("golden missing for %s: %v", name, err)
				}
				if string(want) != content(out, name) {
					t.Errorf("%s/%s: golden mismatch (UPDATE_GOLDEN=1 to refresh)", fixture, name)
				}
			}
			for _, e := range entries {
				if !got[e.Name()] {
					t.Errorf("%s: golden file %s no longer rendered", fixture, e.Name())
				}
			}
		})
	}
}

func content(m map[string]string, k string) string { return m[k] }

func TestRenderMapping(t *testing.T) {
	out := renderFixture(t, "prod.yaml")
	app := out["app.container"]
	for _, want := range []string{
		"Image=ghcr.io/guangyiliushan/web-lair/app:v0.0.1",
		"PublishPort=3000:3000",
		"Volume=/srv/web-lair/data:/data:Z",
		"HealthCmd=curl -f http://localhost:3000/api/health",
		"HealthInterval=30s",
		"HealthRetries=3",
		"After=db.service",
		"Requires=db.service",
		"Restart=always",
		"Network=web-lair.network",
	} {
		if !strings.Contains(app, want) {
			t.Errorf("app.container missing %q:\n%s", want, app)
		}
	}
	// environment sorted and interpolated (unset ${DOMAIN} → empty)
	domainLine := ""
	for _, line := range strings.Split(app, "\n") {
		if strings.HasPrefix(line, "Environment=DOMAIN=") {
			domainLine = line
		}
	}
	if domainLine != "Environment=DOMAIN=" {
		t.Errorf("DOMAIN interpolation unexpected: %q", domainLine)
	}
	if !strings.Contains(out["db.container"], "Restart=always") {
		t.Error("db restart")
	}
	mon := renderFixture(t, "monitoring.yaml")["gatus.container"]
	if !strings.Contains(mon, "Volume=/srv/web-lair/monitoring:/config:Z") {
		t.Errorf("ro bind must still get Z: %s", mon)
	}
	if !strings.Contains(renderFixture(t, "sentinel.yaml")["sentinel.container"], "Restart=on-failure") {
		t.Error("sentinel restart mapping")
	}
	if _, ok := out["web-lair.network"]; !ok {
		t.Error("network unit missing")
	}
}
