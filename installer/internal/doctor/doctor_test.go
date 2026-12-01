package doctor

import (
	"context"
	"path/filepath"
	"strings"
	"testing"

	"web-lair/installer/internal/api"
	"web-lair/installer/internal/contract"
	"web-lair/installer/internal/probe"
	"web-lair/installer/internal/state"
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

func TestDoctorEnvMissingKeyFails(t *testing.T) {
	c := loadContract(t)
	var reads []string
	in := Input{
		Host:     probe.Host{OS: "linux", Arch: "amd64"},
		Opts:     probe.Opts{AppDir: "/proj", DataDir: "/data"},
		Contract: c,
		AppDir:   "/proj",
		DataDir:  "/data",
		ReadFile: func(p string) (string, error) {
			if p == "/proj/.env" {
				return "# >>> web-lair installer\nACME_EMAIL=ops@example.com\nDOMAIN=x.example\nORIGIN=https://x\n# <<< web-lair installer\n", nil
			}
			reads = append(reads, p)
			return "", errNotFound{}
		},
	}
	rs := Run(context.Background(), in)
	if !Blocked(rs) {
		t.Fatalf("missing required keys must fail: %+v", rs)
	}
	found := false
	for _, r := range rs {
		if r.ID == "DR-1" && strings.Contains(r.Detail, "POSTGRES_PASSWORD") && strings.Contains(r.Fix, "env-missing-key") {
			found = true
		}
	}
	if !found {
		t.Fatal("DR-1 must name the missing key and the repair code")
	}
	_ = reads
}

type errNotFound struct{}

func (errNotFound) Error() string { return "not found" }

func TestDoctorCompleteEnvPasses(t *testing.T) {
	c := loadContract(t)
	var block strings.Builder
	block.WriteString("# >>> web-lair installer\n")
	for _, e := range c.AllEnv() {
		if e.Required {
			block.WriteString(e.Name + "=x\n")
		}
	}
	block.WriteString("# <<< web-lair installer\n")
	envContent := block.String()

	store := state.Store{Dir: filepath.Join(t.TempDir(), "installer")}
	if err := store.Save(&api.State{SchemaVersion: api.SchemaState, InstallID: "i", State: api.StateInstalled}); err != nil {
		t.Fatal(err)
	}
	dataDir := store.Dir
	dataDir = filepath.Dir(dataDir)

	in := Input{
		Host:     probe.Host{OS: "linux", Arch: "amd64"},
		Opts:     probe.Opts{AppDir: "/proj", DataDir: dataDir},
		Contract: c,
		AppDir:   "/proj",
		DataDir:  dataDir,
		ReadFile: func(p string) (string, error) {
			if p == "/proj/.env" {
				return envContent, nil
			}
			return "", errNotFound{}
		},
	}
	rs := Run(context.Background(), in)
	for _, r := range rs {
		if r.ID == "DR-1" && r.Status != probe.Pass {
			t.Fatalf("DR-1 should pass: %+v", r)
		}
	}
	if Blocked(rs) {
		t.Fatalf("no fail expected: %+v", rs)
	}
}

func TestDoctorInterruptedInstallWarns(t *testing.T) {
	c := loadContract(t)
	store := state.Store{Dir: filepath.Join(t.TempDir(), "installer")}
	if err := store.Save(&api.State{SchemaVersion: api.SchemaState, InstallID: "i", State: api.StateApplying, StepIndex: 2}); err != nil {
		t.Fatal(err)
	}
	dataDir := filepath.Dir(store.Dir)
	in := Input{
		Host:     probe.Host{OS: "windows", Arch: "amd64"},
		Opts:     probe.Opts{AppDir: "/proj", DataDir: dataDir},
		Contract: c,
		AppDir:   "/proj",
		DataDir:  dataDir,
	}
	rs := Run(context.Background(), in)
	for _, r := range rs {
		if r.ID == "DR-2" && r.Status != probe.Warn {
			t.Fatalf("DR-2 must warn on applying: %+v", r)
		}
	}
}
