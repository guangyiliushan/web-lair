// Package lifecycle builds the upgrade/rollback/repair/restore/uninstall
// plans. Pure planning + gates: execution goes through internal/exec
// with the same whitelist and control-dir rules as install.
package lifecycle

import (
	"fmt"
	"time"

	"web-lair/installer/internal/api"
	"web-lair/installer/internal/contract"
	"web-lair/installer/internal/model"
	"web-lair/installer/internal/plan"
)

type SnapshotCheckFunc func() (bool, error)

type Builder struct {
	Components    *model.Components
	Contract      *contract.Contract
	ImageTag      string
	SnapshotCheck SnapshotCheckFunc
	SetupDone     SetupDone
	// SnapshotCheck: true = a non-empty restic snapshot exists (upgrade pre-flight gate).
	// SetupDone reports whether admin.setup_complete has permanently closed first-run setup.
}

// ParseSchemaDate parses the schema version axis ("2006-01-02").
func ParseSchemaDate(s string) (time.Time, error) {
	t, err := time.Parse("2006-01-02", s)
	if err != nil {
		return time.Time{}, fmt.Errorf("schema version %q is not a date: %w", s, err)
	}
	return t, nil
}

// RollbackAllowed refuses schema downgrades: rollback may only re-apply a
// schema that is equal or older than the current one never crossed migrations.
// (schema never auto-downgrades — the target must not be NEWER than current.)
func RollbackAllowed(current, target string) error {
	c, err := ParseSchemaDate(current)
	if err != nil {
		return err
	}
	t, err := ParseSchemaDate(target)
	if err != nil {
		return err
	}
	if t.After(c) {
		return fmt.Errorf("rollback target schema %s is newer than current %s; forward-fix only", target, current)
	}
	return nil
}

// UpgradeAllowed requires forward (or equal) movement.
func UpgradeAllowed(current, target string) error {
	c, err := ParseSchemaDate(current)
	if err != nil {
		return err
	}
	t, err := ParseSchemaDate(target)
	if err != nil {
		return err
	}
	if t.Before(c) {
		return fmt.Errorf("upgrade target schema %s is older than current %s; use rollback", target, current)
	}
	return nil
}

func (b *Builder) composeArgv(a api.Answers, args ...string) []string {
	bp := plan.Builder{Components: b.Components, Contract: b.Contract, ImageTag: b.ImageTag}
	return bp.ComposeArgv(a, args...)
}

func (b *Builder) installedGate(st *api.State) error {
	if st == nil {
		return fmt.Errorf("no installation found (state absent)")
	}
	if st.State != api.StateInstalled {
		return fmt.Errorf("state is %s, not installed; run doctor/repair first", st.State)
	}
	return nil
}

var _ = api.ExitOK // keep api in scope for future step builders
