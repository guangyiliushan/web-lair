package receipt

import (
	"encoding/json"
	"strings"
	"testing"

	"web-lair/installer/internal/api"
)

func TestBuildSanitizesSecrets(t *testing.T) {
	r := Build(Input{
		InstallID:  "id",
		Versions:   api.Versions{Installer: "0.1.0", AppImage: "app@sha256:aa", Contract: "1.0.0", Schema: "2026-11-30"},
		ImageRef:   "app@sha256:aa",
		PlanHash:   "sha256:bb",
		SecretRefs: []string{"PG_PASSWORD", "SMTP_PASSWORD"},
		SecretRecovery: []api.SecretRecovery{
			{Name: "PG_PASSWORD", Path: "/proj/.env"},
		},
	})
	b, err := json.Marshal(r)
	if err != nil {
		t.Fatal(err)
	}
	s := string(b)
	for _, forbidden := range []string{"PG_PASSWORD=", "smtp-password", "secret-value"} {
		if strings.Contains(strings.ToLower(s), strings.ToLower(forbidden)) && forbidden != "PG_PASSWORD" {
			t.Fatalf("possible secret leak: %s", s)
		}
	}
	// names are fine, values never travel
	if !strings.Contains(s, "PG_PASSWORD") || r.SchemaVersion != api.SchemaReceipt {
		t.Fatalf("receipt wrong: %s", s)
	}
	if len(r.SecretRecovery) != 1 || r.SecretRecovery[0].Path != "/proj/.env" {
		t.Fatalf("secret recovery missing: %+v", r.SecretRecovery)
	}
}
