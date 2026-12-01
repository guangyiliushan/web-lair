// Package contract loads deploy/contract.json (validated against
// deploy/contract.schema.json): the machine-readable promise the installer
// renders, probes and verifies.
package contract

import (
	"bytes"
	"encoding/json"
	"fmt"
	"os"
	"strings"

	"github.com/santhosh-tekuri/jsonschema/v6"
)

type Contract struct {
	SchemaVersion    int            `json:"schemaVersion"`
	ContractVersion  string         `json:"contractVersion"`
	HostRequirements string         `json:"hostRequirements,omitempty"`
	Image            ImageSpec      `json:"image"`
	Env              EnvSpec        `json:"env"`
	Installer        InstallerSpec  `json:"installer"`
	Probes           ProbesSpec     `json:"probes"`
	Signals          SignalsSpec    `json:"signals"`
	Storage          StorageSpec    `json:"storage"`
	Migrations       MigrationsSpec `json:"migrations"`
	Logs             LogsSpec       `json:"logs"`
	Verify           VerifySpec     `json:"verify"`
}

type ImageSpec struct {
	Repository   string   `json:"repository"`
	Platforms    []string `json:"platforms"`
	User         string   `json:"user"`
	Port         int      `json:"port"`
	DigestPinned bool     `json:"digestPinned"`
}

type EnvSpec struct {
	Compose []EnvEntry `json:"compose"`
	App     []EnvEntry `json:"app"`
}

type EnvEntry struct {
	Name        string       `json:"name"`
	Layer       string       `json:"layer"`
	Required    bool         `json:"required"`
	Sensitive   bool         `json:"sensitive"`
	Lifecycle   string       `json:"lifecycle"`
	EnforcedBy  string       `json:"enforcedBy"`
	DerivedFrom *DerivedFrom `json:"derivedFrom,omitempty"`
	DerivedTo   []string     `json:"derivedTo,omitempty"`
}

type DerivedFrom struct {
	By       string `json:"by"`
	Template string `json:"template"`
}

type InstallerSpec struct {
	Registry       string          `json:"registry"`
	PullCredential *PullCredential `json:"pullCredential,omitempty"`
	DigestSource   string          `json:"digestSource"`
}

type PullCredential struct {
	Env               string `json:"env"`
	Scope             string `json:"scope"`
	Sensitive         bool   `json:"sensitive"`
	Lifecycle         string `json:"lifecycle"`
	CredentialSession string `json:"credentialSession"`
}

type ProbesSpec struct {
	Liveness           string `json:"liveness"`
	Readiness          string `json:"readiness"`
	ReadyAuth          string `json:"readyAuth"`
	ReadyNoTokenStatus int    `json:"readyNoTokenStatus"`
}

type SignalsSpec struct {
	Sigterm                bool `json:"sigterm"`
	ShutdownTimeoutSeconds int  `json:"shutdownTimeoutSeconds"`
}

type StorageSpec struct {
	PostgresMin int      `json:"postgresMin"`
	S3Style     string   `json:"s3Style"`
	S3Ops       []string `json:"s3Ops"`
}

type MigrationsSpec struct {
	Entry string `json:"entry"`
	Mode  string `json:"mode"`
}

type LogsSpec struct {
	Destination     string `json:"destination"`
	RequestIdHeader string `json:"requestIdHeader"`
}

type VerifySpec struct {
	Entry  string `json:"entry"`
	Schema string `json:"schema"`
}

// AllEnv returns compose + app entries.
func (c *Contract) AllEnv() []EnvEntry {
	return append(append([]EnvEntry{}, c.Env.Compose...), c.Env.App...)
}

// MigrateArgv splits migrations.entry into argv. The frozen entry
// ("node bin/lair db migrate-prod") is whitespace-separated with no quoting;
// ponytail: naive split — switch to a shell-words parser if the contract ever
// grows quoted arguments.
func (c *Contract) MigrateArgv() []string {
	return strings.Fields(c.Migrations.Entry)
}

func (c *Contract) VerifyArgv() []string {
	return strings.Fields(c.Verify.Entry)
}

// Load validates the contract document against its schema, then applies
// structural rules JSON Schema cannot express: env names unique across
// layers, derivedTo targets exist.
func Load(schemaPath, contractPath string) (*Contract, error) {
	schemaBytes, err := os.ReadFile(schemaPath)
	if err != nil {
		return nil, fmt.Errorf("contract schema: %w", err)
	}
	contractBytes, err := os.ReadFile(contractPath)
	if err != nil {
		return nil, fmt.Errorf("contract: %w", err)
	}
	doc, err := jsonschema.UnmarshalJSON(bytes.NewReader(contractBytes))
	if err != nil {
		return nil, fmt.Errorf("contract parse: %w", err)
	}
	schemaDoc, err := jsonschema.UnmarshalJSON(bytes.NewReader(schemaBytes))
	if err != nil {
		return nil, fmt.Errorf("contract schema parse: %w", err)
	}
	comp := jsonschema.NewCompiler()
	if err := comp.AddResource("contract.schema.json", schemaDoc); err != nil {
		return nil, fmt.Errorf("contract schema load: %w", err)
	}
	sch, err := comp.Compile("contract.schema.json")
	if err != nil {
		return nil, fmt.Errorf("contract schema compile: %w", err)
	}
	if err := sch.Validate(doc); err != nil {
		return nil, fmt.Errorf("contract schema: %w", err)
	}
	var c Contract
	if err := json.Unmarshal(contractBytes, &c); err != nil {
		return nil, fmt.Errorf("contract decode: %w", err)
	}
	if err := c.validateCross(); err != nil {
		return nil, err
	}
	return &c, nil
}

func (c *Contract) validateCross() error {
	seen := map[string]string{} // name -> layer
	for _, e := range c.AllEnv() {
		if layer, dup := seen[e.Name]; dup {
			return fmt.Errorf("env %q declared in both %s and %s", e.Name, layer, e.Layer)
		}
		seen[e.Name] = e.Layer
	}
	for _, e := range c.AllEnv() {
		for _, to := range e.DerivedTo {
			if _, ok := seen[to]; !ok {
				return fmt.Errorf("env %q derivedTo unknown target %q", e.Name, to)
			}
		}
	}
	return nil
}
