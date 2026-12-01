package contract

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

var (
	realSchema   = filepath.Join("..", "..", "..", "deploy", "contract.schema.json")
	realContract = filepath.Join("..", "..", "..", "deploy", "contract.json")
)

func TestRealContractValidates(t *testing.T) {
	c, err := Load(realSchema, realContract)
	if err != nil {
		t.Fatal(err)
	}
	if c.SchemaVersion != 1 || c.ContractVersion != "1.0.0" {
		t.Fatalf("version mismatch: %+v", c)
	}
	if c.Image.Port != 3000 || c.Image.User != "1000:1000" || !c.Image.DigestPinned {
		t.Fatalf("image spec mismatch: %+v", c.Image)
	}
	if c.Migrations.Entry != "node bin/lair db migrate-prod" {
		t.Fatalf("migrations entry changed: %q", c.Migrations.Entry)
	}
	if got, want := c.MigrateArgv(), []string{"node", "bin/lair", "db", "migrate-prod"}; strings.Join(got, " ") != strings.Join(want, " ") {
		t.Fatalf("migrate argv: %v", got)
	}
	if got := c.VerifyArgv(); len(got) != 5 || got[0] != "node" {
		t.Fatalf("verify argv: %v", got)
	}
	if c.Installer.Registry != "ghcr.io" || c.Installer.DigestSource != "image-label" {
		t.Fatalf("installer spec mismatch: %+v", c.Installer)
	}
	if len(c.AllEnv()) < 50 {
		t.Fatalf("expected the full env inventory, got %d", len(c.AllEnv()))
	}
}

func TestSchemaRejectsBrokenContract(t *testing.T) {
	broken := `{"schemaVersion": 1, "contractVersion": "1.0.0", "env": {"compose": [{"name": "X"}]}, "installer": {"registry": "ghcr.io"}, "probes": {}, "signals": {}, "storage": {}, "migrations": {}, "logs": {}, "verify": {}}`
	path := filepath.Join(t.TempDir(), "contract.json")
	if err := os.WriteFile(path, []byte(broken), 0o600); err != nil {
		t.Fatal(err)
	}
	_, err := Load(realSchema, path)
	if err == nil || !strings.Contains(err.Error(), "contract schema") {
		t.Fatalf("want schema rejection, got %v", err)
	}
}

func TestCrossValidationDuplicateEnv(t *testing.T) {
	c, err := Load(realSchema, realContract)
	if err != nil {
		t.Fatal(err)
	}
	c.Env.App = append(c.Env.App, c.Env.Compose[0])
	if err := c.validateCross(); err == nil || !strings.Contains(err.Error(), "both") {
		t.Fatalf("want duplicate rejection, got %v", err)
	}
}

func TestCrossValidationUnknownDerivedTo(t *testing.T) {
	c, err := Load(realSchema, realContract)
	if err != nil {
		t.Fatal(err)
	}
	c.Env.Compose[0].DerivedTo = []string{"NOT_THERE"}
	if err := c.validateCross(); err == nil || !strings.Contains(err.Error(), "unknown target") {
		t.Fatalf("want unknown target rejection, got %v", err)
	}
}
