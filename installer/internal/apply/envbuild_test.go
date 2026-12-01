package apply

import (
	"path/filepath"
	"strings"
	"testing"

	"web-lair/installer/internal/api"
	"web-lair/installer/internal/contract"
)

func loadContract(t *testing.T) *contract.Contract {
	t.Helper()
	c, err := contract.Load(
		filepath.Join("..", "..", "..", "deploy", "contract.schema.json"),
		filepath.Join("..", "..", "..", "deploy", "contract.json"))
	if err != nil {
		t.Fatal(err)
	}
	return c
}

func answers() api.Answers {
	return api.Answers{
		SchemaVersion: api.SchemaAnswers,
		Paths:         api.Paths{DataDir: "/srv/web-lair", BackupDir: "/srv/backups/web-lair"},
		Domain:        api.Domain{Domain: "lair.example.com", ACMEEmail: "ops@example.com", Origin: "https://lair.example.com"},
	}
}

func TestEnvValuesRealContract(t *testing.T) {
	c := loadContract(t)
	vals, generated, err := EnvValues(c, answers(), "", nil, "v0")
	if err != nil {
		t.Fatal(err)
	}
	if vals["DOMAIN"] != "lair.example.com" || vals["ACME_EMAIL"] != "ops@example.com" {
		t.Fatalf("answers not mapped: %v", vals)
	}
	if vals["POSTGRES_USER"] != "web_lair" || vals["POSTGRES_DB"] != "web_lair" {
		t.Fatalf("defaults missing: %v", vals)
	}
	if vals["APP_IMAGE"] != "ghcr.io/guangyiliushan/web-lair:v0" || vals["BACKREST_IMAGE"] != "web-lair-backrest:v0" {
		t.Fatalf("compose images not pinned to installer tag: %q %q", vals["APP_IMAGE"], vals["BACKREST_IMAGE"])
	}
	if vals["DATA_DIR"] != "/srv/web-lair" || vals["BACKUP_DIR"] != "/srv/backups/web-lair" {
		t.Fatalf("paths not mapped into compose interpolation: %q %q", vals["DATA_DIR"], vals["BACKUP_DIR"])
	}
	if len(vals["POSTGRES_PASSWORD"]) != 64 {
		t.Fatalf("POSTGRES_PASSWORD must be hex-32: %q", vals["POSTGRES_PASSWORD"])
	}
	foundPG := false
	for _, g := range generated {
		if g == "POSTGRES_PASSWORD" {
			foundPG = true
		}
	}
	if !foundPG {
		t.Fatalf("POSTGRES_PASSWORD not in generated: %v", generated)
	}
	// derived DATABASE_URL template rendered with the final values
	if !strings.HasPrefix(vals["SECRETS_KEYS"], "1:") || len(vals["SECRETS_KEYS"]) != 46 {
		t.Fatalf("SECRETS_KEYS must be keyring-v1: %q", vals["SECRETS_KEYS"])
	}
	if vals["SECRETS_KEY_ACTIVE"] != "1" {
		t.Fatalf("SECRETS_KEY_ACTIVE: %q", vals["SECRETS_KEY_ACTIVE"])
	}
	if len(vals["ADMIN_SETUP_TOKEN"]) != 44 {
		t.Fatal("ADMIN_SETUP_TOKEN must be generated (optional but promised)")
	}
	if !strings.HasPrefix(vals["DATABASE_URL"], "postgres://web_lair:") || !strings.Contains(vals["DATABASE_URL"], "@db:5432/web_lair") {
		t.Fatalf("DATABASE_URL not derived: %q", vals["DATABASE_URL"])
	}
	// optional keys stay unset unless required by an enabled internal service
	if _, ok := vals["OWNER_EMAIL"]; ok {
		t.Fatalf("optional key must stay unset on fresh install: %v", vals)
	}
	if vals["RUSTFS_ACCESS_KEY"] == "" || vals["RUSTFS_SECRET_KEY"] == "" || vals["RUSTFS_BUCKET"] != "web-lair" {
		t.Fatalf("internal RustFS credentials missing: %v", vals)
	}
	// SigV4 Credential scope embeds the access key before "/<date>/": the
	// key itself must not contain "/", "+" or "=" (RustFS 403 regression).
	ak := vals["RUSTFS_ACCESS_KEY"]
	if strings.ContainsAny(ak, "/+=") || len(ak) != 64 {
		t.Fatalf("RUSTFS_ACCESS_KEY must be 64-char hex (SigV4-safe): %q", ak)
	}
}

func TestRenderInstallEnvIdempotent(t *testing.T) {
	c := loadContract(t)
	first, backup1, g1, err := RenderInstallEnv(c, answers(), "", "", nil, "v0")
	if err != nil {
		t.Fatal(err)
	}
	second, _, g2, err := RenderInstallEnv(c, answers(), first, backup1, nil, "v0")
	if err != nil {
		t.Fatal(err)
	}
	if first != second {
		t.Fatalf("not idempotent")
	}
	if len(g1) == 0 {
		t.Fatal("first render must generate secrets")
	}
	if len(g2) != 0 {
		t.Fatalf("second render must not regenerate: %v %v", g1, g2)
	}
	if !strings.Contains(first, "# >>> web-lair installer") || !strings.Contains(first, "DOMAIN=lair.example.com") || !strings.Contains(first, "APP_IMAGE=ghcr.io/guangyiliushan/web-lair:v0") {
		t.Fatalf("managed block wrong:\n%s", first)
	}
}

func TestIntegrationsUseContractedSecretChannel(t *testing.T) {
	c := loadContract(t)
	a := answers()
	a.Integrations = map[string]string{
		"BARK_SERVER_URL": "https://bark.example",
		"BARK_DEVICE_KEY": "inline-secret-forbidden",
	}
	if _, _, err := EnvValues(c, a, "", nil, "v0"); err == nil || !strings.Contains(err.Error(), "sensitive") {
		t.Fatalf("sensitive integration value must be rejected: %v", err)
	}
	a.Integrations["BARK_DEVICE_KEY"] = ""
	secrets := map[string]string{
		"BARK_DEVICE_KEY":   "device-secret",
		"ADMIN_SETUP_TOKEN": "user-admin-secret",
	}
	vals, generated, err := EnvValues(c, a, "", secrets, "v0")
	if err != nil {
		t.Fatal(err)
	}
	if vals["BARK_SERVER_URL"] != "https://bark.example" {
		t.Fatalf("non-sensitive integration lost: %q", vals["BARK_SERVER_URL"])
	}
	if vals["BARK_DEVICE_KEY"] != "device-secret" {
		t.Fatalf("sensitive integration secret not read from channel: %q", vals["BARK_DEVICE_KEY"])
	}
	if vals["ADMIN_SETUP_TOKEN"] != "user-admin-secret" {
		t.Fatalf("user secret not preferred over generation: %q", vals["ADMIN_SETUP_TOKEN"])
	}
	for _, name := range generated {
		if name == "ADMIN_SETUP_TOKEN" {
			t.Fatal("user-provided secret must not be reported as generated")
		}
	}
}

func TestEnvPreservesUserKeys(t *testing.T) {
	c := loadContract(t)
	out, _, _, err := RenderInstallEnv(c, answers(), "MY_KEY=keep\n", "", nil, "v0")
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(out, "MY_KEY=keep") {
		t.Fatalf("user key lost:\n%s", out)
	}
}

func TestBackupValuesUsesSecretChannel(t *testing.T) {
	c := loadContract(t)
	vals, _, err := EnvValues(c, answers(), "", map[string]string{"POSTGRES_PASSWORD": "pg-secret"}, "v0")
	if err != nil {
		t.Fatal(err)
	}
	backup, generated, err := BackupValues(vals, answers(), "", map[string]string{"RESTIC_PASSWORD": "restic-secret"})
	if err != nil {
		t.Fatal(err)
	}
	if backup["POSTGRES_PASSWORD"] != "pg-secret" || backup["RESTIC_PASSWORD"] != "restic-secret" {
		t.Fatalf("user secrets not applied: %+v", backup)
	}
	for _, name := range generated {
		if name == "RESTIC_PASSWORD" {
			t.Fatal("user-provided backup secret reported as generated")
		}
	}
}
