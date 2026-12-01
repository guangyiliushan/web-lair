package quadlet

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// realComposeVars: every ${VAR} the four real compose files interpolate
// (keep in sync with deploy/compose*.yaml). APP_IMAGE / BACKREST_IMAGE must
// be real-looking refs or the renderer skips those services.
var realComposeVars = []string{
	"ACME_EMAIL", "ADDRESS_HEADER", "APP_IMAGE", "BACKREST_BUILD_PROXY",
	"BACKREST_CHECK_CRON", "BACKREST_CONFIG_CHECK_CRON", "BACKREST_CONFIG_CRON",
	"BACKREST_DATA_CRON", "BACKREST_IMAGE", "BACKREST_INSTANCE",
	"BACKREST_PRUNE_CRON", "BACKREST_RENDER_CONFIG", "BACKREST_TZ",
	"BACKUP_DIR", "BARK_URL", "BODY_SIZE_LIMIT", "DATA_DIR",
	"DRAIN_HEARTBEAT_TOKEN", "GATUS_LOG_LEVEL", "MONITOR_APP_ADDR",
	"MONITOR_FAILURE_THRESHOLD", "MONITOR_INTERVAL", "MONITOR_PG_ADDR",
	"MONITOR_RUSTFS_ADDR", "MONITOR_SUCCESS_THRESHOLD", "ORIGIN",
	"POSTGRES_DB", "POSTGRES_PASSWORD", "POSTGRES_USER", "READY_TOKEN",
	"RUSTFS_ACCESS_KEY", "RUSTFS_SECRET_KEY", "SENTINEL_TOKEN",
	"SITE_DOMAIN", "WHISPER_BUILD_PROXY", "WHISPER_MODEL", "XFF_DEPTH",
}

func envValue(name string) string {
	switch name {
	case "APP_IMAGE":
		return "ghcr.io/guangyiliushan/web-lair/app:vG"
	case "BACKREST_IMAGE":
		return "ghcr.io/guangyiliushan/web-lair/backrest:vG"
	case "DATA_DIR":
		return "/srv/web-lair"
	case "BACKUP_DIR":
		return "/srv/web-lair/backup"
	default:
		return "golden-" + strings.ToLower(name)
	}
}

// TestGoldenRealCompose renders the ACTUAL repository compose files (acceptance) in a temp dir whose `.env` is a fixture — the real `.env` with
// secret values is never read. Regenerate: UPDATE_GOLDEN=1.
func TestGoldenRealCompose(t *testing.T) {
	root, err := filepath.Abs(filepath.Join("..", "..", ".."))
	if err != nil {
		t.Fatal(err)
	}
	src := []string{"compose.yaml", "compose.prod.yaml", filepath.Join("deploy", "monitoring", "compose.monitoring.yaml"), filepath.Join("deploy", "monitoring", "compose.sentinel.yaml")}
	tmp := t.TempDir()
	for _, f := range src {
		b, err := os.ReadFile(filepath.Join(root, f))
		if err != nil {
			t.Skipf("repo file missing: %v", err)
		}
		dst := filepath.Join(tmp, filepath.FromSlash(f))
		if err := os.MkdirAll(filepath.Dir(dst), 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(dst, b, 0o600); err != nil {
			t.Fatal(err)
		}
	}
	var env []string
	for _, name := range realComposeVars {
		env = append(env, name+"="+envValue(name))
	}
	// compose requires env_file entries to exist. Keep this file minimal so
	// deterministic interpolation comes only from the explicit environment.
	envFile := "DOMAIN=golden.example\nPOSTGRES_PASSWORD=golden\n"
	if err := os.WriteFile(filepath.Join(tmp, ".env"), []byte(envFile), 0o600); err != nil {
		t.Fatal(err)
	}
	abs := []string{}
	for _, f := range src {
		af, _ := filepath.Abs(filepath.Join(tmp, filepath.FromSlash(f)))
		abs = append(abs, af)
	}
	p, err := LoadWithEnv(context.Background(), abs, tmp, "web-lair", env)
	if err != nil {
		t.Fatal(err)
	}
	units := Render(p, tmp)

	goldenDir := filepath.Join("testdata", "golden", "real")
	if os.Getenv("UPDATE_GOLDEN") == "1" {
		if err := os.MkdirAll(goldenDir, 0o700); err != nil {
			t.Fatal(err)
		}
		for name, content := range units {
			if err := os.WriteFile(filepath.Join(goldenDir, name), []byte(content), 0o600); err != nil {
				t.Fatal(err)
			}
		}
		return
	}
	if len(units) == 0 {
		t.Fatal("no units rendered")
	}
	for name, want := range units {
		got, err := os.ReadFile(filepath.Join(goldenDir, name))
		if err != nil {
			t.Fatalf("golden missing %s (UPDATE_GOLDEN=1 to refresh): %v", name, err)
		}
		if string(got) != want {
			t.Errorf("%s: golden mismatch", name)
			for i := 0; i < len(want) && i < len(string(got)); i++ {
				if want[i] != string(got)[i] {
					t.Errorf("  first diff at %d: golden %q vs got %q", i, want[max(0, i-20):min(len(want), i+20)], string(got)[max(0, i-20):min(len(got), i+20)])
					break
				}
			}
		}
	}
}
