package lifecycle

import (
	"fmt"

	"web-lair/installer/internal/api"
)

// RepairAction is the doctor→repair mapping. Manual actions are
// reported, never executed.
type RepairAction struct {
	Check      string     `json:"check"`
	Risk       string     `json:"risk"`   // low|medium
	Manual     bool       `json:"manual"` // true → instructions only
	Steps      []api.Step `json:"steps"`
	Confirm    bool       `json:"confirm"` // user must type confirmation before apply
	AppliedDry bool       `json:"appliedDry"`
}

func repairTable(b *Builder, a api.Answers) map[string]RepairAction {
	compose := func(svc string) []string { return b.composeArgv(a, "restart", svc) }
	migrate := b.composeArgv(a, append([]string{"exec", "-T", "app"}, contract2argv(b.Contract.MigrateArgv())...)...)
	verify := b.composeArgv(a, append([]string{"exec", "-T", "app"}, contract2argv(b.Contract.VerifyArgv())...)...)
	return map[string]RepairAction{
		"app-not-ready": {Check: "app-not-ready", Risk: "low",
			Steps: []api.Step{{ID: "F1", Title: "restart app", Kind: api.StepRestart, Argv: compose("app"), EstimatedSeconds: 30}}},
		"migration-missing": {Check: "migration-missing", Risk: "medium",
			Steps: []api.Step{{ID: "F1", Title: "run migrations (advisory lock)", Kind: api.StepMigrate, Argv: migrate, EstimatedSeconds: 120}}},
		"storage-probe-fail": {Check: "storage-probe-fail", Risk: "medium",
			Steps: []api.Step{{ID: "F1", Title: "verify/restart RustFS", Kind: api.StepRestart, Argv: compose("rustfs"), EstimatedSeconds: 30}}},
		"mail-unavailable": {Check: "mail-unavailable", Risk: "low", Manual: true},
		"valkey-unreachable": {Check: "valkey-unreachable", Risk: "low",
			Steps: []api.Step{{ID: "F1", Title: "restart valkey", Kind: api.StepRestart, Argv: compose("valkey"), EstimatedSeconds: 20}}},
		"data-dir-not-writable": {Check: "data-dir-not-writable", Risk: "medium", Confirm: true, // typed confirmation required
			Steps: []api.Step{{ID: "F1", Title: "chown 1000:1000 " + a.Paths.DataDir, Kind: api.StepExec,
				Argv: []string{"chown", "-R", "1000:1000", a.Paths.DataDir}, Destructive: true, EstimatedSeconds: 10}}},
		"docker-ce-conflict": {Check: "docker-ce-conflict", Risk: "medium", Confirm: true, // typed confirmation required
			Steps: []api.Step{
				{ID: "F1", Title: "stop Docker CE (docker + docker.socket)", Kind: api.StepExec,
					Argv: []string{"systemctl", "stop", "docker", "docker.socket"}, Destructive: true, EstimatedSeconds: 10},
				{ID: "F2", Title: "disable Docker CE (docker + docker.socket)", Kind: api.StepExec,
					Argv: []string{"systemctl", "disable", "docker", "docker.socket"}, Destructive: true, EstimatedSeconds: 5},
			}},
		"env-missing-key": {Check: "env-missing-key", Risk: "low",
			Steps: []api.Step{{ID: "F1", Title: "re-render .env managed block", Kind: api.StepWriteFile,
				WritePath: a.Paths.AppDir + "/.env", EstimatedSeconds: 1}}},
		"caddy-cert-fail": {Check: "caddy-cert-fail", Risk: "low",
			Steps: []api.Step{{ID: "F1", Title: "caddy reload", Kind: api.StepExec,
				Argv:             b.composeArgv(a, "exec", "-T", "caddy", "caddy", "reload", "--config", "/etc/caddy/Caddyfile"),
				EstimatedSeconds: 10}}},
		"backup-stale": {Check: "backup-stale", Risk: "medium",
			Steps: []api.Step{{ID: "F1", Title: "trigger backup", Kind: api.StepExec,
				Argv: []string{"bash", "deploy/backup/backup.sh"}, EstimatedSeconds: 300}}},
		"verify-fail": {Check: "verify-fail", Risk: "low",
			Steps: []api.Step{{ID: "F1", Title: "install verify", Kind: api.StepVerify, Argv: verify, EstimatedSeconds: 30}}},
		"disk-almost-full": {Check: "disk-almost-full", Risk: "low", Manual: true}, // report only, no fix
	}
}

// Repair returns the fix for a doctor check code. Dry-run by default:
// with confirm=false destructive fixes are refused; manual actions are
// reported without steps.
// SetupDone: true = /admin/setup has completed (admin.setup_complete is set).
// regen-setup-token is allowed only while incomplete. nil = treated as incomplete (install-time default).
type SetupDone func() (bool, error)

func (b *Builder) Repair(code string, a api.Answers, confirm bool) (RepairAction, error) {
	return b.RepairWithGate(code, a, confirm, nil)
}

func (b *Builder) RepairWithGate(code string, a api.Answers, confirm bool, setupDone SetupDone) (RepairAction, error) {
	table := repairTable(b, a)
	if code == "regen-setup-token" {
		done := false
		if setupDone != nil {
			d, derr := setupDone()
			if derr != nil {
				d = true // conservatively refuse when state cannot be confirmed
			}
			done = d
		}
		if done {
			return RepairAction{}, fmt.Errorf("admin.setup_complete is set: token closed, cannot regenerate")
		}
		return RepairAction{Check: code, Risk: "low", Steps: []api.Step{{
			ID: "F1", Title: "regen ADMIN_SETUP_TOKEN (write to .env managed block)", Kind: api.StepWriteFile,
			WritePath: a.Paths.AppDir + "/.env", EstimatedSeconds: 1,
		}}}, nil
	}
	act, ok := table[code]
	if !ok {
		return RepairAction{}, fmt.Errorf("unknown check %q", code)
	}
	if act.Manual {
		return act, nil
	}
	if act.Confirm && !confirm {
		return RepairAction{}, fmt.Errorf("check %q is destructive (risk %s); re-run with confirmation to apply", code, act.Risk)
	}
	return act, nil
}

// RepairPlan wraps Repair with the standard plan commitment.
func (b *Builder) RepairPlan(code string, a api.Answers, confirm bool) (api.Plan, []api.Step, error) {
	return b.RepairPlanWithGate(code, a, confirm, b.SetupDone)
}

// RepairPlanWithGate lets callers inject the durable setup-complete probe.
func (b *Builder) RepairPlanWithGate(code string, a api.Answers, confirm bool, setupDone SetupDone) (api.Plan, []api.Step, error) {
	act, err := b.RepairWithGate(code, a, confirm, setupDone)
	if err != nil {
		return api.Plan{}, nil, err
	}
	if act.Manual {
		return api.Plan{}, nil, fmt.Errorf("check %q is manual; nothing to apply", code)
	}
	return b.finish("repair", act.Steps)
}
