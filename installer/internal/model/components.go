// Package model holds the component table: the only installer-owned mapping
// between wizard components and the handwritten compose files.
// There is no IR; compose stays the source of truth.
package model

import (
	_ "embed"
	"fmt"
	"os"

	"gopkg.in/yaml.v3"
)

//go:embed components.yaml
var embedded []byte

// LoadEmbedded parses the table compiled into the binary (self-contained
// release artifact).
func LoadEmbedded() (*Components, error) {
	var cs Components
	if err := yaml.Unmarshal(embedded, &cs); err != nil {
		return nil, err
	}
	if err := cs.Validate(); err != nil {
		return nil, err
	}
	return &cs, nil
}

type Component struct {
	ID          string   `yaml:"id"`
	ComposeFile string   `yaml:"composeFile"`
	Services    []string `yaml:"services"`
	Image       string   `yaml:"image,omitempty"`
	LocalBuild  bool     `yaml:"localBuild,omitempty"`
	Required    bool     `yaml:"required,omitempty"`
	DependsOn   []string `yaml:"dependsOn,omitempty"`
}

type Components struct {
	SchemaVersion int         `yaml:"schemaVersion"`
	Components    []Component `yaml:"components"`
}

// Load reads and validates the component table from disk (tests / overrides).
// Structural rules: unique ids, every dependsOn target exists, the required
// baseline (app, db, caddy) is declared.
func Load(path string) (*Components, error) {
	b, err := os.ReadFile(path)
	if err != nil {
		return nil, fmt.Errorf("component table: %w", err)
	}
	var cs Components
	if err := yaml.Unmarshal(b, &cs); err != nil {
		return nil, fmt.Errorf("component table %s: %w", path, err)
	}
	if err := cs.Validate(); err != nil {
		return nil, fmt.Errorf("component table %s: %w", path, err)
	}
	return &cs, nil
}

func (cs *Components) Validate() error {
	if cs.SchemaVersion != 1 {
		return fmt.Errorf("unsupported schemaVersion %d", cs.SchemaVersion)
	}
	seen := map[string]bool{}
	for _, c := range cs.Components {
		if c.ID == "" || c.ComposeFile == "" || len(c.Services) == 0 {
			return fmt.Errorf("component %q: id, composeFile and services are required", c.ID)
		}
		if seen[c.ID] {
			return fmt.Errorf("duplicate component id %q", c.ID)
		}
		seen[c.ID] = true
	}
	for _, c := range cs.Components {
		for _, d := range c.DependsOn {
			if !seen[d] {
				return fmt.Errorf("component %q depends on unknown %q", c.ID, d)
			}
		}
	}
	for _, req := range []string{"app", "db", "caddy"} {
		if !seen[req] {
			return fmt.Errorf("required component %q missing", req)
		}
	}
	return nil
}

// Get returns the component with id.
func (cs *Components) Get(id string) (Component, bool) {
	for _, c := range cs.Components {
		if c.ID == id {
			return c, true
		}
	}
	return Component{}, false
}

// ResolveDeps returns ids in dependency order (deps before dependents) for
// the selected set; required components always lead.
func (cs *Components) ResolveDeps(selected []string) []string {
	sel := map[string]bool{}
	for _, req := range []string{"app", "db", "caddy"} {
		sel[req] = true
	}
	for _, id := range selected {
		sel[id] = true
	}
	var out []string
	var add func(string)
	add = func(id string) {
		if !sel[id] {
			return
		}
		c, ok := cs.Get(id)
		if !ok {
			return
		}
		for _, d := range c.DependsOn {
			sel[d] = true
			add(d)
		}
		for _, o := range out {
			if o == id {
				return
			}
		}
		out = append(out, id)
	}
	for _, c := range cs.Components {
		add(c.ID)
	}
	return out
}
