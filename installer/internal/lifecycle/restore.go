package lifecycle

import (
	"fmt"

	"web-lair/installer/internal/api"
)

type RestoreOpts struct {
	Snapshot       string // backup snapshot reference (restic id / path)
	Force          bool   // overwrite a non-empty target
	TargetEmpty    bool
	CurrentSchema  string // schema axis of the running contract, e.g. 2026-11-30
	SnapshotSchema string // schema axis recorded in the snapshot
	SecretsMatch   bool   // SECRETS_KEYS of snapshot match this install
}

func (o RestoreOpts) validate() error {
	if o.Snapshot == "" {
		return fmt.Errorf("snapshot reference is required")
	}
	if !o.SecretsMatch {
		return fmt.Errorf("SECRETS_KEYS mismatch: snapshot cannot decrypt/verify on this install")
	}
	if err := RollbackAllowed(o.CurrentSchema, o.SnapshotSchema); err != nil {
		return fmt.Errorf("restore gate: %w", err)
	}
	if !o.TargetEmpty && !o.Force {
		return fmt.Errorf("target is not empty; pass force to overwrite (typed confirmation required)")
	}
	return nil
}

// Restore follows the restore-drill golden standard: scratch
// restore + checks first, live switch only after, then state rebind.
func (b *Builder) Restore(a api.Answers, o RestoreOpts) (api.Plan, []api.Step, error) {
	if err := o.validate(); err != nil {
		return api.Plan{}, nil, err
	}
	var steps []api.Step
	steps = append(steps, api.Step{ID: "T1", Title: "restore snapshot into scratch PG + checks (rows/orphans/media/RTO/RPO)", Kind: api.StepExec,
		Argv:             []string{"bash", "deploy/restore-drill.sh", o.Snapshot},
		EstimatedSeconds: 600})
	steps = append(steps, api.Step{ID: "T2", Title: "switch live stack to restored volumes", Kind: api.StepExec,
		Argv:             b.composeArgv(a, "up", "-d", "--no-build"),
		EstimatedSeconds: 120})
	steps = append(steps, api.Step{ID: "T3", Title: "rebind install_id/host_id in state (restore is a new identity)", Kind: api.StepWriteFile,
		WritePath: a.Paths.DataDir + "/installer/state.json", EstimatedSeconds: 1})
	steps = append(steps, api.Step{ID: "T4", Title: "install verify", Kind: api.StepVerify,
		Argv:             b.composeArgv(a, append([]string{"exec", "-T", "app"}, contract2argv(b.Contract.VerifyArgv())...)...),
		EstimatedSeconds: 30})
	return b.finish("restore", steps)
}
