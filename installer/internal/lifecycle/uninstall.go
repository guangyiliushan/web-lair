package lifecycle

import (
	"fmt"

	"web-lair/installer/internal/api"
	"web-lair/installer/internal/plan"
)

// Uninstall defaults to keep-data: containers/units/rendered
// files/state are removed; PG volume, DATA_DIR and backups stay.
// confirm=false refuses (typed confirmation required).
func (b *Builder) Uninstall(a api.Answers, confirm bool) (api.Plan, []api.Step, error) {
	if !confirm {
		return api.Plan{}, nil, fmt.Errorf("uninstall removes containers and installer state; re-run with confirmation (data is kept by default)")
	}
	var steps []api.Step
	steps = append(steps, api.Step{ID: "X1", Title: "compose down (volumes kept)", Kind: api.StepExec,
		Argv:             b.composeArgv(a, "down", "--remove-orphans"),
		EstimatedSeconds: 60})
	steps = append(steps, api.Step{ID: "X2", Title: "disable installer systemd timers", Kind: api.StepExec,
		Argv:             []string{"systemctl", "disable", "--now", "web-lair-drain.timer", "web-lair-deadman.timer"},
		Optional:         true, // installs older than host-unit support have none
		EstimatedSeconds: 5})
	steps = append(steps, api.Step{ID: "X3", Title: "remove installed systemd units", Kind: api.StepExec,
		Argv:             append([]string{"rm", "-f"}, plan.SystemdUnitDests()...),
		EstimatedSeconds: 1})
	steps = append(steps, api.Step{ID: "X4", Title: "systemctl daemon-reload", Kind: api.StepExec,
		Argv:             []string{"systemctl", "daemon-reload"},
		EstimatedSeconds: 2})
	steps = append(steps, api.Step{ID: "X5", Title: "remove installer state/journal", Kind: api.StepDeleteFile,
		WritePath: a.Paths.DataDir + "/installer", EstimatedSeconds: 1})
	steps = append(steps, api.Step{ID: "X6", Title: "leftover diff report (expected-empty set)", Kind: api.StepVerify,
		Argv:             b.composeArgv(a, "ps", "--format", "json"),
		EstimatedSeconds: 5})
	return b.finish("uninstall", steps)
}
