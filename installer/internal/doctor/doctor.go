// Package doctor composes the doctor view: host pre-flight +
// .env consistency + state summary. Repair suggestions reuse the lifecycle
// check codes so `repair --check` applies directly.
package doctor

import (
	"context"
	"fmt"
	"os"
	"strings"

	"web-lair/installer/internal/api"
	"web-lair/installer/internal/contract"
	"web-lair/installer/internal/plan"
	"web-lair/installer/internal/probe"
	"web-lair/installer/internal/state"
	"web-lair/installer/internal/svcprobe"
)

type Input struct {
	Host     probe.Host
	Opts     probe.Opts
	Contract *contract.Contract
	AppDir   string
	DataDir  string
	ReadFile func(path string) (string, error)
	External api.External
	Secrets  map[string]string
}

// Run returns the combined doctor checks (probe.Result reuse).
func Run(ctx context.Context, in Input) []probe.Result {
	var out []probe.Result
	out = append(out, probe.RunAll(ctx, in.Host, in.Opts)...)

	// DR-1: required env keys present and non-empty in the managed block.
	envPath := in.Opts.AppDir + "/.env"
	existing := ""
	if in.ReadFile != nil {
		if b, err := in.ReadFile(envPath); err == nil {
			existing = b
		}
	}
	kv := plan.ParseEnvBlock(existing)
	missing := []string{}
	for _, e := range in.Contract.AllEnv() {
		if e.Required && kv[e.Name] == "" {
			missing = append(missing, e.Name)
		}
	}
	if len(missing) > 0 {
		out = append(out, probe.Result{ID: "DR-1", Status: probe.Fail, Code: "WL-DR-1",
			Detail: "missing required env keys: " + strings.Join(missing, ", "),
			Fix:    "installer repair --check env-missing-key"})
	} else if in.ReadFile != nil {
		out = append(out, probe.Result{ID: "DR-1", Status: probe.Pass, Detail: "all required env keys present"})
	} else {
		out = append(out, probe.Result{ID: "DR-1", Status: probe.Skip, Detail: "env check unavailable"})
	}

	// DR-3: external-service probes (step 3).
	for _, pr := range svcprobe.For(in.External, os.Getenv, in.ReadFile, in.Secrets) {
		st2 := probe.Status(pr.Status)
		out = append(out, probe.Result{ID: strings.ToUpper(pr.Probe[:3]) + "-SVC", Status: st2, Code: pr.Code, Detail: pr.Probe + ": " + pr.Detail})

	}
	// DR-2: state summary / interrupted install.
	st, err := (state.Store{Dir: in.DataDir + "/installer"}).Load()
	if err != nil {
		out = append(out, probe.Result{ID: "DR-2", Status: probe.Warn, Code: "WL-DR-2", Detail: "state unreadable: " + err.Error()})
	} else if st == nil {
		out = append(out, probe.Result{ID: "DR-2", Status: probe.Pass, Detail: "no installation (absent)"})
	} else if st.State == api.StateApplying {
		out = append(out, probe.Result{ID: "DR-2", Status: probe.Warn, Code: "WL-DR-2",
			Detail: fmt.Sprintf("install interrupted in state %s (step %d); resume with apply", st.State, st.StepIndex),
			Fix:    "re-run apply with the same answers + hash; journal resumes"})
	} else {
		out = append(out, probe.Result{ID: "DR-2", Status: probe.Pass, Detail: fmt.Sprintf("state=%s install=%s", st.State, st.InstallID)})
	}
	return out
}

// Blocked mirrors probe.Blocked.
func Blocked(rs []probe.Result) bool {
	for _, r := range rs {
		if r.Status == probe.Fail {
			return true
		}
	}
	return false
}
