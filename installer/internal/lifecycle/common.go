package lifecycle

import (
	"web-lair/installer/internal/api"
)

// finish hashes the plan via the same commitment algorithm as install.
func (b *Builder) finish(id string, steps []api.Step) (api.Plan, []api.Step, error) {
	est := 0
	for _, s := range steps {
		est += s.EstimatedSeconds
	}
	a := api.Answers{} // lifecycle steps derive from explicit args, not wizard answers
	hash, err := api.PlanHashOf(a, steps)
	if err != nil {
		return api.Plan{}, nil, err
	}
	return api.Plan{SchemaVersion: api.SchemaPlan, InstallID: id, PlanHash: hash, Steps: steps, EstimatedSeconds: est}, steps, nil
}

// contract2argv spreads contract argv slices into variadic form.
func contract2argv(v []string) []string { return v }
