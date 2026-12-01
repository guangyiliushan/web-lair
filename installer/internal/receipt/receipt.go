// Package receipt builds install-report/v1.
package receipt

import (
	"web-lair/installer/internal/api"
)

type StepExit struct {
	ID       string
	ExitCode int
	Duration int64 // ms
}

// Input collects everything the apply run produced.
type Input struct {
	InstallID      string
	Versions       api.Versions
	ImageRef       string
	PlanHash       string
	Decisions      map[string]string
	StepExits      []StepExit
	Verify         api.Verify
	Files          []api.FileFingerprint
	SecretRefs     []string             // names only; never values
	SecretRecovery []api.SecretRecovery // names and managed paths only; never values
}

func Build(in Input) api.Receipt {
	r := api.Receipt{
		SchemaVersion:  api.SchemaReceipt,
		InstallID:      in.InstallID,
		Versions:       in.Versions,
		ImageDigest:    in.ImageRef,
		PlanHash:       in.PlanHash,
		Decisions:      in.Decisions,
		Verify:         in.Verify,
		Files:          in.Files,
		SecretRefs:     in.SecretRefs,
		SecretRecovery: in.SecretRecovery,
	}
	for _, s := range in.StepExits {
		r.Steps = append(r.Steps, api.StepResult{ID: s.ID, ExitCode: s.ExitCode, Durations: s.Duration})
	}
	return r
}
