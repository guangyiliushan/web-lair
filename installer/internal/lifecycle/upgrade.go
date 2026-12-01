package lifecycle

import (
	"fmt"

	"web-lair/installer/internal/api"
)

// Upgrade builds the upgrade plan: compatibility matrix -> forced backup -> drain paused ->
// pull digest -> expand migrations -> restart -> verify.
// targetImage must be name@sha256:… (or a tag; digest pinning happens at pull).
func (b *Builder) Upgrade(a api.Answers, st *api.State, currentSchema, targetSchema, targetImage string) (api.Plan, []api.Step, error) {
	if err := b.installedGate(st); err != nil {
		return api.Plan{}, nil, err
	}
	if err := UpgradeAllowed(currentSchema, targetSchema); err != nil {
		return api.Plan{}, nil, err
	}
	if targetImage == "" {
		return api.Plan{}, nil, fmt.Errorf("--to target image is required")
	}
	if b.SnapshotCheck != nil {
		ok, err := b.SnapshotCheck()
		if err != nil {
			return api.Plan{}, nil, fmt.Errorf("snapshot gate: %w", err)
		}
		if !ok {
			return api.Plan{}, nil, fmt.Errorf("snapshot gate: no non-empty restic snapshot; run a backup first")
		}
	}
	var steps []api.Step
	// S1 backup gate: fails → abort, nothing else runs.
	steps = append(steps, api.Step{
		ID: "U1", Title: "forced backup (pg_dump + restic, non-empty check)", Kind: api.StepExec,
		Argv:             []string{"bash", "deploy/backup/backup.sh"}, // repo-owned script; fingerprinted by receipt
		EstimatedSeconds: 300,
	})
	// S2 pause the drain timer (optional: installs older than host-unit
	// support never created it).
	steps = append(steps, api.Step{
		ID: "U2", Title: "pause drain timer", Kind: api.StepExec,
		Argv:             []string{"systemctl", "stop", "web-lair-drain.timer"},
		Optional:         true,
		EstimatedSeconds: 2,
	})
	// S3 pull the pinned target.
	steps = append(steps, api.Step{
		ID: "U3", Title: "pull " + targetImage, Kind: api.StepPullImage, Image: targetImage,
		Argv:             []string{"docker", "pull", targetImage},
		EstimatedSeconds: 60,
	})
	// S4 recreate app on the new digest.
	steps = append(steps, api.Step{
		ID: "U4", Title: "recreate app", Kind: api.StepExec,
		Argv:             b.composeArgv(a, "up", "-d", "--no-build", "app"),
		EstimatedSeconds: 60,
	})
	// S5 expand migrations.
	steps = append(steps, api.Step{
		ID: "U5", Title: "expand migrations (advisory lock)", Kind: api.StepMigrate,
		Argv:             b.composeArgv(a, append([]string{"exec", "-T", "app"}, contract2argv(b.Contract.MigrateArgv())...)...),
		EstimatedSeconds: 120,
	})
	// S6 restart + S7 verify.
	steps = append(steps, api.Step{ID: "U6", Title: "restart app", Kind: api.StepRestart,
		Argv:             b.composeArgv(a, "restart", "app"),
		EstimatedSeconds: 30})
	steps = append(steps, api.Step{ID: "U7", Title: "install verify", Kind: api.StepVerify,
		Argv:             b.composeArgv(a, append([]string{"exec", "-T", "app"}, contract2argv(b.Contract.VerifyArgv())...)...),
		EstimatedSeconds: 30})
	// Resume the timer U2 paused; optional mirrors U2 for old installs.
	steps = append(steps, api.Step{ID: "U8", Title: "resume drain timer", Kind: api.StepExec,
		Argv:             []string{"systemctl", "start", "web-lair-drain.timer"},
		Optional:         true,
		EstimatedSeconds: 2})
	return b.finish("upgrade", steps)
}

// Rollback mirrors upgrade without migrations and refuses newer schemas.
func (b *Builder) Rollback(a api.Answers, st *api.State, currentSchema, targetSchema, targetImage string) (api.Plan, []api.Step, error) {
	if err := b.installedGate(st); err != nil {
		return api.Plan{}, nil, err
	}
	if err := RollbackAllowed(currentSchema, targetSchema); err != nil {
		return api.Plan{}, nil, err
	}
	if targetImage == "" {
		return api.Plan{}, nil, fmt.Errorf("--to target image is required")
	}
	var steps []api.Step
	steps = append(steps, api.Step{ID: "R1", Title: "forced backup before rollback", Kind: api.StepExec,
		Argv:             []string{"bash", "deploy/backup/backup.sh"},
		EstimatedSeconds: 300})
	steps = append(steps, api.Step{ID: "R2", Title: "pause drain timer", Kind: api.StepExec,
		Argv:             []string{"systemctl", "stop", "web-lair-drain.timer"},
		Optional:         true,
		EstimatedSeconds: 2})
	steps = append(steps, api.Step{ID: "R3", Title: "pull " + targetImage, Kind: api.StepPullImage, Image: targetImage,
		Argv:             []string{"docker", "pull", targetImage},
		EstimatedSeconds: 60})
	steps = append(steps, api.Step{ID: "R4", Title: "recreate app on previous digest (no schema downgrade)", Kind: api.StepExec,
		Argv:             b.composeArgv(a, "up", "-d", "--no-build", "app"),
		EstimatedSeconds: 60})
	steps = append(steps, api.Step{ID: "R5", Title: "restart app", Kind: api.StepRestart,
		Argv:             b.composeArgv(a, "restart", "app"),
		EstimatedSeconds: 30})
	steps = append(steps, api.Step{ID: "R6", Title: "install verify", Kind: api.StepVerify,
		Argv:             b.composeArgv(a, append([]string{"exec", "-T", "app"}, contract2argv(b.Contract.VerifyArgv())...)...),
		EstimatedSeconds: 30})
	steps = append(steps, api.Step{ID: "R7", Title: "resume drain timer", Kind: api.StepExec,
		Argv:             []string{"systemctl", "start", "web-lair-drain.timer"},
		Optional:         true,
		EstimatedSeconds: 2})
	return b.finish("rollback", steps)
}
