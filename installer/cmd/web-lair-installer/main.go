// web-lair-installer: core CLI. The TUI reuses these
// commands through internal/api; the GUI runs this binary via pkexec.
// Privileged apply re-derives every plan from the same flags and refuses on
// hash mismatch — preview files are display-only.
package main

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"time"

	tea "github.com/charmbracelet/bubbletea"
	"github.com/spf13/cobra"

	"web-lair/installer/internal/api"
	"web-lair/installer/internal/apply"
	"web-lair/installer/internal/collect"
	"web-lair/installer/internal/contract"
	"web-lair/installer/internal/doctor"
	"web-lair/installer/internal/engine"
	"web-lair/installer/internal/exec"
	"web-lair/installer/internal/lifecycle"
	"web-lair/installer/internal/model"
	"web-lair/installer/internal/plan"
	"web-lair/installer/internal/probe"
	"web-lair/installer/internal/quadlet"
	"web-lair/installer/internal/state"
	"web-lair/installer/internal/svcprobe"
	"web-lair/installer/internal/tui"
	"web-lair/installer/internal/verify"
)

var version = "0.1.0-dev"

// imageTag returns the tag used for contract-published app images: the
// build version by default, --image-tag to target an existing published
// tag (dev/test installs from source have no 0.1.0-dev image on ghcr).
func imageTag() string {
	if flagImageTag != "" {
		return flagImageTag
	}
	return version
}

var (
	flagYes         bool
	flagJSON        bool
	flagAppDir      string
	flagDataDir     string
	flagAnswers     string
	flagHash        string
	flagCtl         string
	flagOp          string
	flagTo          string
	flagCurSch      string
	flagTgtSch      string
	flagSnapshot    string
	flagCheck       string
	flagConfirm     bool
	flagSecrets     bool
	flagSecretsFile string
	flagEmpty       bool
	flagForce       bool
	flagOut         string
	flagLang        string
	flagRenderCheck bool
	flagImageTag    string
)

var exitCode = api.ExitOK

func main() {
	root := &cobra.Command{
		Use:     "web-lair-installer",
		Short:   "web-lair installer core (" + version + ")",
		Version: version,
	}
	root.PersistentFlags().BoolVar(&flagJSON, "json", false, "machine-readable output")
	root.PersistentFlags().StringVar(&flagImageTag, "image-tag", "", "tag for contract-published app images (default: build version)")

	pf := &cobra.Command{
		Use:   "preflight",
		Short: "host pre-flight checks (exit 4 when a required check fails)",
		Run:   func(cmd *cobra.Command, args []string) { runPreflight() },
	}
	pf.Flags().StringVar(&flagAppDir, "app-dir", ".", "repository root (contains deploy/)")
	pf.Flags().StringVar(&flagDataDir, "data-dir", "", "DATA_DIR for the disk probe")
	pf.Flags().StringVar(&flagAnswers, "answers", "", "answers.json (derives domain/data dir)")
	pf.Flags().StringVar(&flagSecretsFile, "secrets-file", "", "user-owned 0600 KEY=VALUE file for external/integration secrets")
	root.AddCommand(pf)

	pl := &cobra.Command{
		Use:   "plan",
		Short: "derive the install Plan from answers (display-only; apply re-derives)",
		Run:   func(cmd *cobra.Command, args []string) { runInstallPlan() },
	}
	pl.Flags().StringVar(&flagAppDir, "app-dir", ".", "repository root (contains deploy/)")
	pl.Flags().StringVar(&flagAnswers, "answers", "", "answers.json (required)")
	pl.Flags().StringVar(&flagOut, "out", "", "write plan.json to file")
	_ = pl.MarkFlagRequired("answers")
	root.AddCommand(pl)

	up := &cobra.Command{
		Use: "upgrade", Short: "preview the upgrade plan",
		Run: func(cmd *cobra.Command, args []string) { runLifecycle("upgrade") },
	}
	up.Flags().StringVar(&flagAppDir, "app-dir", ".", "")
	up.Flags().StringVar(&flagAnswers, "answers", "", "answers.json")
	up.Flags().StringVar(&flagDataDir, "data-dir", "", "DATA_DIR")
	up.Flags().StringVar(&flagTo, "to", "", "target image name@sha256:… or tag")
	up.Flags().StringVar(&flagCurSch, "schema-current", "", "current schema axis (YYYY-MM-DD)")
	up.Flags().StringVar(&flagTgtSch, "schema-target", "", "target schema axis (YYYY-MM-DD)")
	_ = up.MarkFlagRequired("to")
	root.AddCommand(up)
	rb := &cobra.Command{
		Use: "rollback", Short: "preview the rollback plan (no schema downgrade)",
		Run: func(cmd *cobra.Command, args []string) { runLifecycle("rollback") },
	}
	rb.Flags().StringVar(&flagAppDir, "app-dir", ".", "")
	rb.Flags().StringVar(&flagAnswers, "answers", "", "answers.json")
	rb.Flags().StringVar(&flagDataDir, "data-dir", "", "DATA_DIR")
	rb.Flags().StringVar(&flagTo, "to", "", "target image name@sha256:… or tag")
	rb.Flags().StringVar(&flagCurSch, "schema-current", "", "current schema axis")
	rb.Flags().StringVar(&flagTgtSch, "schema-target", "", "target schema axis")
	_ = rb.MarkFlagRequired("to")
	root.AddCommand(rb)
	rp := &cobra.Command{
		Use: "repair", Short: "preview the repair plan for a doctor check (dry-run default)",
		Run: func(cmd *cobra.Command, args []string) { runLifecycle("repair") },
	}
	rp.Flags().StringVar(&flagAppDir, "app-dir", ".", "")
	rp.Flags().StringVar(&flagAnswers, "answers", "", "answers.json")
	rp.Flags().StringVar(&flagCheck, "check", "", "check code, e.g. app-not-ready")
	rp.Flags().BoolVar(&flagConfirm, "confirm", false, "confirm destructive fixes")
	_ = rp.MarkFlagRequired("check")
	root.AddCommand(rp)
	rs := &cobra.Command{
		Use: "restore", Short: "preview the restore plan",
		Run: func(cmd *cobra.Command, args []string) { runLifecycle("restore") },
	}
	rs.Flags().StringVar(&flagAppDir, "app-dir", ".", "")
	rs.Flags().StringVar(&flagAnswers, "answers", "", "answers.json")
	rs.Flags().StringVar(&flagSnapshot, "snapshot", "", "backup snapshot reference")
	rs.Flags().StringVar(&flagCurSch, "schema-current", "", "current schema axis")
	rs.Flags().StringVar(&flagTgtSch, "schema-target", "", "snapshot schema axis")
	rs.Flags().BoolVar(&flagSecrets, "secrets-match", false, "snapshot SECRETS_KEYS match this install")
	rs.Flags().BoolVar(&flagEmpty, "target-empty", false, "target is empty")
	rs.Flags().BoolVar(&flagForce, "force", false, "overwrite a non-empty target")
	_ = rs.MarkFlagRequired("snapshot")
	root.AddCommand(rs)
	un := &cobra.Command{
		Use: "uninstall", Short: "preview the uninstall plan (data kept by default)",
		Run: func(cmd *cobra.Command, args []string) { runLifecycle("uninstall") },
	}
	un.Flags().StringVar(&flagAppDir, "app-dir", ".", "")
	un.Flags().StringVar(&flagAnswers, "answers", "", "answers.json")
	un.Flags().BoolVar(&flagConfirm, "confirm", false, "confirm removal")
	root.AddCommand(un)

	tc := &cobra.Command{
		Use:   "tui",
		Short: "10-step wizard TUI (privileged: sudo whole process)",
		Run:   func(cmd *cobra.Command, args []string) { runTUI() },
	}
	tc.Flags().StringVar(&flagAppDir, "app-dir", ".", "repository root")
	tc.Flags().StringVar(&flagDataDir, "data-dir", "", "DATA_DIR (required)")
	tc.Flags().StringVar(&flagCtl, "control-dir", "", "control dir for pause/abort")
	tc.Flags().StringVar(&flagLang, "lang", "zh", "wizard language (zh/en)")
	tc.Flags().StringVar(&flagSecretsFile, "secrets-file", "", "user-owned 0600 KEY=VALUE file for external/integration secrets")
	_ = tc.MarkFlagRequired("data-dir")
	root.AddCommand(tc)

	vc := &cobra.Command{
		Use:   "verify",
		Short: "run install verify inside the app container (exit 6 when a required check fails)",
		Run:   func(cmd *cobra.Command, args []string) { runVerify() },
	}
	vc.Flags().StringVar(&flagAppDir, "app-dir", ".", "repository root (contains deploy/)")
	vc.Flags().StringVar(&flagAnswers, "answers", "", "answers.json (required: selects compose files)")
	vc.Flags().StringVar(&flagDataDir, "data-dir", "", "DATA_DIR (required: state gate)")
	_ = vc.MarkFlagRequired("data-dir")
	root.AddCommand(vc)
	qc := &cobra.Command{
		Use:   "quadlet",
		Short: "render Podman Quadlet units from the compose files; --check is the CI gate",
		Run:   func(cmd *cobra.Command, args []string) { runQuadlet() },
	}
	qc.Flags().StringVar(&flagAppDir, "app-dir", ".", "repository root")
	qc.Flags().StringVar(&flagAnswers, "answers", "", "answers.json (required: selects compose files)")
	qc.Flags().StringVar(&flagOut, "out", "", "output dir (default <app-dir>/deploy/quadlet)")
	qc.Flags().BoolVar(&flagRenderCheck, "check", false, "compare rendered units with on-disk files; exit 6 on drift")
	_ = qc.MarkFlagRequired("answers")
	root.AddCommand(qc)
	rc := &cobra.Command{
		Use:   "receipt",
		Short: "print install-report/v1 (read-only; privileged: sudo)",
		Run:   func(cmd *cobra.Command, args []string) { runReceipt() },
	}
	rc.Flags().StringVar(&flagDataDir, "data-dir", "", "DATA_DIR (required)")
	_ = rc.MarkFlagRequired("data-dir")
	root.AddCommand(rc)

	stc := &cobra.Command{
		Use:   "status",
		Short: "print the install state",
		Run:   func(cmd *cobra.Command, args []string) { runStatus() },
	}
	stc.Flags().StringVar(&flagDataDir, "data-dir", "", "DATA_DIR (state lives under <data-dir>/installer)")
	root.AddCommand(stc)

	doc := &cobra.Command{
		Use:   "doctor",
		Short: "host checks + env consistency + state summary (repair codes map to repair --check)",
		Run:   func(cmd *cobra.Command, args []string) { runDoctor() },
	}
	doc.Flags().StringVar(&flagAppDir, "app-dir", ".", "repository root (contains deploy/)")
	doc.Flags().StringVar(&flagDataDir, "data-dir", "", "DATA_DIR")
	doc.Flags().StringVar(&flagAnswers, "answers", "", "answers.json (derives domain/data dir)")
	doc.Flags().StringVar(&flagSecretsFile, "secrets-file", "", "user-owned 0600 KEY=VALUE file for external/integration secrets")
	root.AddCommand(doc)
	co := &cobra.Command{
		Use:   "collect",
		Short: "write the secret-free support bundle (state/receipt/journal tail/env fingerprint)",
		Run:   func(cmd *cobra.Command, args []string) { runCollect() },
	}
	co.Flags().StringVar(&flagAppDir, "app-dir", ".", "repository root")
	co.Flags().StringVar(&flagDataDir, "data-dir", "", "DATA_DIR (required)")
	co.Flags().StringVar(&flagOut, "out", "", "bundle path (required)")
	_ = co.MarkFlagRequired("data-dir")
	_ = co.MarkFlagRequired("out")
	root.AddCommand(co)
	ap := &cobra.Command{
		Use:   "apply",
		Short: "execute a derived plan (privileged: pkexec/sudo; verifies --expect-plan-hash)",
		Run:   func(cmd *cobra.Command, args []string) { runApply() },
	}
	ap.Flags().StringVar(&flagOp, "op", "install", "install|reconfigure|upgrade|rollback|repair|restore|uninstall")
	ap.Flags().StringVar(&flagAppDir, "app-dir", ".", "repository root (contains deploy/)")
	ap.Flags().StringVar(&flagAnswers, "answers", "", "answers.json (required)")
	ap.Flags().StringVar(&flagHash, "expect-plan-hash", "", "planHash shown in the preview (required)")
	ap.Flags().StringVar(&flagCtl, "control-dir", "", "user-owned pause/abort control dir")
	ap.Flags().StringVar(&flagDataDir, "data-dir", "", "DATA_DIR for state/journal (required)")
	ap.Flags().StringVar(&flagTo, "to", "", "lifecycle: target image")
	ap.Flags().StringVar(&flagCurSch, "schema-current", "", "lifecycle: current schema axis")
	ap.Flags().StringVar(&flagTgtSch, "schema-target", "", "lifecycle: target/snapshot schema axis")
	ap.Flags().StringVar(&flagSnapshot, "snapshot", "", "restore: snapshot reference")
	ap.Flags().StringVar(&flagCheck, "check", "", "repair: check code")
	ap.Flags().BoolVar(&flagConfirm, "confirm", false, "repair/uninstall: confirm")
	ap.Flags().BoolVar(&flagYes, "yes", false, "skip typed confirmation (GUI dialog already confirmed)")
	ap.Flags().BoolVar(&flagSecrets, "secrets-match", false, "restore: secrets match")
	ap.Flags().StringVar(&flagSecretsFile, "secrets-file", "", "user-owned 0600 KEY=VALUE file for external/integration secrets")
	ap.Flags().BoolVar(&flagEmpty, "target-empty", false, "restore: target empty")
	ap.Flags().BoolVar(&flagForce, "force", false, "restore: overwrite non-empty target")
	_ = ap.MarkFlagRequired("answers")
	_ = ap.MarkFlagRequired("expect-plan-hash")
	root.AddCommand(ap)

	if err := root.Execute(); err != nil {
		os.Exit(api.ExitConfig)
	}
	os.Exit(exitCode)
}

func out(v any) {
	b, _ := json.Marshal(v)
	fmt.Println(string(b))
}

func fatalf(code int, format string, a ...any) {
	msg := fmt.Sprintf(format, a...)
	if flagJSON {
		out(map[string]any{"error": msg, "exitCode": code})
	} else {
		fmt.Fprintln(os.Stderr, "error:", msg)
	}
	exitCode = code
}

// typedConfirm is the human gate for destructive repairs: the operator must
// type YES; empty/other answers abort, and a non-terminal stdin refuses
// outright so scripted runs cannot skip the confirmation.
func typedConfirm(act lifecycle.RepairAction) bool {
	if fi, err := os.Stdin.Stat(); err != nil || fi.Mode()&os.ModeCharDevice == 0 {
		fmt.Fprintln(os.Stderr, "destructive repair requires a terminal for typed confirmation")
		return false
	}
	fmt.Printf("destructive repair %q (risk %s):\n", act.Check, act.Risk)
	for _, s := range act.Steps {
		fmt.Printf("  - %s\n", s.Title)
	}
	fmt.Print("type YES to continue: ")
	line, _ := bufio.NewReader(os.Stdin).ReadString('\n')
	return strings.TrimSpace(line) == "YES"
}

func loadContext() (*model.Components, *contract.Contract, error) {
	cs, err := model.LoadEmbedded()
	if err != nil {
		return nil, nil, err
	}
	c, err := contract.Load(
		filepath.Join(flagAppDir, "deploy", "contract.schema.json"),
		filepath.Join(flagAppDir, "deploy", "contract.json"))
	if err != nil {
		return nil, nil, err
	}
	return cs, c, nil
}

func readAnswers() (api.Answers, error) {
	var a api.Answers
	b, err := os.ReadFile(flagAnswers)
	if err != nil {
		return a, err
	}
	if err := json.Unmarshal(b, &a); err != nil {
		return a, err
	}
	return a, nil
}

func printPlan(p api.Plan) {
	if flagJSON {
		out(p)
		return
	}
	fmt.Printf("planHash %s\n", p.PlanHash)
	for _, s := range p.Steps {
		destr := ""
		if s.Destructive {
			destr = " [destructive]"
		}
		fmt.Printf("  %-8s %-10s %s%s\n", s.ID, s.Kind, s.Title, destr)
	}
}

func runPreflight() {
	a, err := readAnswers()
	domain := ""
	dataDir := flagDataDir
	if err == nil {
		domain = a.Domain.Domain
		if dataDir == "" {
			dataDir = a.Paths.DataDir
		}
	}
	h := probe.RealHost(flagAppDir)
	rs := probe.RunAll(context.Background(), h, probe.Opts{AppDir: flagAppDir, DataDir: dataDir, Domain: domain, Topology: a.Domain.Topology})
	if flagJSON {
		out(rs)
	} else {
		for _, r := range rs {
			fmt.Printf("%-6s %-5s %s %s %s\n", r.ID, r.Status, r.Code, r.Detail, r.Fix)
		}
	}
	if !probe.Blocked(rs) {
		// Wizard step 3: real external-service probes — only when
		// the mode is external; credentials come from OS env / .env, never from
		// answers.json.
		if err == nil {
			secrets, serr := svcprobe.ReadSecrets(flagSecretsFile)
			if serr != nil {
				fatalf(api.ExitConfig, "secrets-file: %v", serr)
				return
			}
			for _, pr := range svcprobe.For(a.External, os.Getenv, func(p string) (string, error) {
				b, err := os.ReadFile(p)
				if err != nil {
					return "", err
				}
				return string(b), nil
			}, secrets) {
				rs = append(rs, probe.Result{ID: pr.Probe, Status: probeStatus(string(pr.Status)), Code: pr.Code, Detail: pr.Detail})
			}
		}
	}
	if probe.Blocked(rs) {
		exitCode = api.ExitProbe
	}
}

func probeStatus(s string) probe.Status {
	if s == string(probe.Pass) {
		return probe.Pass
	}
	return probe.Fail
}

func runInstallPlan() {
	cs, c, err := loadContext()
	if err != nil {
		fatalf(api.ExitConfig, "%v", err)
		return
	}
	a := api.Answers{SchemaVersion: api.SchemaAnswers}
	if flagAnswers != "" {
		var rerr error
		a, rerr = readAnswers()
		if rerr != nil {
			fatalf(api.ExitConfig, "answers: %v", rerr)
			return
		}
	}
	b := plan.Builder{Components: cs, Contract: c, ImageTag: imageTag()}
	p, err := b.Build(a, "preview")
	if err != nil {
		fatalf(api.ExitConfig, "%v", err)
		return
	}
	if flagOut != "" {
		pb, _ := json.MarshalIndent(p, "", "  ")
		os.WriteFile(flagOut, pb, 0o644)
		fmt.Fprintln(os.Stderr, "written: "+flagOut)
		return
	}
	printPlan(p)
}

// snapshotCheckProbe asks the backup service for the latest restic snapshot.
// It accepts only a non-empty JSON array; command or parse failures fail closed.
func snapshotCheckProbe(a api.Answers) lifecycle.SnapshotCheckFunc {
	return func() (bool, error) {
		cs, c, err := loadContext()
		if err != nil {
			return false, err
		}
		b := plan.Builder{Components: cs, Contract: c}
		argv := b.ComposeArgv(a, "exec", "-T", "backrest", "restic", "snapshots", "--latest", "1", "--json")
		ex := exec.New()
		ex.Dir = flagAppDir
		ex.Register("docker", "compose", "exec", "-T", "backrest", "restic", "snapshots", "--latest", "--json")
		out, err := ex.Run(context.Background(), argv)
		if err != nil {
			return false, err
		}
		var snapshots []map[string]any
		if err := json.Unmarshal([]byte(strings.TrimSpace(out)), &snapshots); err != nil {
			return false, fmt.Errorf("restic snapshot output is not JSON: %w", err)
		}
		return len(snapshots) > 0, nil
	}
}

// setupDoneProbe reads the durable first-run audit marker through the
// database service. It returns false only after an explicit successful query;
// any probe failure refuses token regeneration.
func setupDoneProbe(a api.Answers) lifecycle.SetupDone {
	return func() (bool, error) {
		cs, c, err := loadContext()
		if err != nil {
			return false, err
		}
		b := plan.Builder{Components: cs, Contract: c}
		argv := b.ComposeArgv(a, "exec", "-T", "db", "psql", "-U", "web_lair", "-d", "web_lair", "-Atc",
			"select exists(select 1 from activities where event = 'admin.setup_complete')")
		ex := exec.New()
		ex.Dir = flagAppDir
		ex.Register("docker", "compose", "exec", "-T", "db", "psql", "-U", "web_lair", "-d", "web_lair", "-Atc")
		out, err := ex.Run(context.Background(), argv)
		if err != nil {
			return false, err
		}
		return strings.TrimSpace(out) == "t", nil
	}
}

// buildLifecycle derives lifecycle plans from flags — the same derivation the
// privileged apply performs.
func buildLifecycle(op string, cs *model.Components, c *contract.Contract, a api.Answers) (api.Plan, []api.Step, error) {
	lb := lifecycle.Builder{Components: cs, Contract: c, ImageTag: imageTag(), SetupDone: setupDoneProbe(a), SnapshotCheck: snapshotCheckProbe(a)}
	st := loadState()
	switch op {
	case "reconfigure":
		b := plan.Builder{Components: cs, Contract: c, ImageTag: imageTag()}
		p, err := b.Build(a, "apply")
		return p, nil, err
	case "upgrade":
		return lb.Upgrade(a, st, flagCurSch, flagTgtSch, flagTo)
	case "rollback":
		return lb.Rollback(a, st, flagCurSch, flagTgtSch, flagTo)
	case "repair":
		return lb.RepairPlan(flagCheck, a, flagConfirm)
	case "restore":
		return lb.Restore(a, lifecycle.RestoreOpts{
			Snapshot: flagSnapshot, Force: flagForce, TargetEmpty: flagEmpty,
			CurrentSchema: flagCurSch, SnapshotSchema: flagTgtSch, SecretsMatch: flagSecrets,
		})
	case "uninstall":
		return lb.Uninstall(a, flagConfirm)
	}
	return api.Plan{}, nil, fmt.Errorf("unknown op %q", op)
}

func loadState() *api.State {
	if flagDataDir == "" {
		return nil
	}
	st, err := (state.Store{Dir: filepath.Join(flagDataDir, "installer")}).Load()
	if err != nil {
		return nil
	}
	return st
}

func runLifecycle(op string) {
	cs, c, err := loadContext()
	if err != nil {
		fatalf(api.ExitConfig, "%v", err)
		return
	}
	a, err := readAnswers()
	if err != nil {
		fatalf(api.ExitConfig, "answers: %v", err)
		return
	}
	p, steps, err := buildLifecycle(op, cs, c, a)
	if err != nil {
		fatalf(api.ExitConfig, "%v", err)
		return
	}
	_ = steps
	printPlan(p)
}

// runReceipt prints the install receipt (no secret values) for the handoff
// page and support bundles; --json emits the file verbatim.
func runReceipt() {
	if flagDataDir == "" {
		fatalf(api.ExitConfig, "--data-dir is required")
		return
	}
	path := filepath.Join(flagDataDir, "installer", "install-report.json")
	b, err := os.ReadFile(path)
	if err != nil {
		fatalf(api.ExitConfig, "receipt: %v", err)
		return
	}
	var r map[string]any
	if err := json.Unmarshal(b, &r); err != nil {
		fatalf(api.ExitUnexpected, "receipt parse: %v", err)
		return
	}
	if flagJSON {
		out(r)
		return
	}
	fmt.Printf("image=%v\nplanHash=%v\n", r["imageDigest"], r["planHash"])
	for _, sr := range r["secretRecovery"].([]any) {
		m, _ := sr.(map[string]any)
		fmt.Printf("secret %v -> %v\n", m["name"], m["path"])
	}
}

func runStatus() {
	if flagDataDir == "" {
		fatalf(api.ExitConfig, "--data-dir is required")
		return
	}
	st, err := (state.Store{Dir: filepath.Join(flagDataDir, "installer")}).Load()
	if err != nil {
		fatalf(api.ExitConfig, "%v", err)
		return
	}
	if st == nil {
		if flagJSON {
			out(map[string]string{"state": string(api.StateAbsent)})
		} else {
			fmt.Println("absent")
		}
		return
	}
	if flagJSON {
		out(st)
	} else {
		fmt.Printf("%s install=%s host=%s image=%s\n", st.State, st.InstallID, st.HostID, st.ImageDigest)
	}
}

func runQuadlet() {
	cs, c, err := loadContext()
	if err != nil {
		fatalf(api.ExitConfig, "%v", err)
		return
	}
	a := api.Answers{SchemaVersion: api.SchemaAnswers}
	if flagAnswers != "" {
		var rerr error
		a, rerr = readAnswers()
		if rerr != nil {
			fatalf(api.ExitConfig, "answers: %v", rerr)
			return
		}
	}
	b := plan.Builder{Components: cs, Contract: c, ImageTag: imageTag()}
	filesAbs := make([]string, 0, 4)
	for _, f := range b.ComposeFiles(a) {
		af, err := filepath.Abs(filepath.Join(flagAppDir, f))
		if err != nil {
			fatalf(api.ExitConfig, "%v", err)
			return
		}
		filesAbs = append(filesAbs, af)
	}
	files := filesAbs
	appDir, err := filepath.Abs(flagAppDir)
	if err != nil {
		fatalf(api.ExitConfig, "%v", err)
		return
	}
	p, err := quadlet.Load(context.Background(), files, appDir, "web-lair")
	if err != nil {
		fatalf(api.ExitConfig, "%v", err)
		return
	}
	units := quadlet.Render(p, appDir)
	outDir := flagOut
	if outDir == "" {
		outDir = filepath.Join(flagAppDir, "deploy", "quadlet")
	}
	if flagRenderCheck {
		diffs, err := quadlet.CheckUnits(outDir, units)
		if err != nil {
			fatalf(api.ExitExec, "check: %v", err)
			return
		}
		if len(diffs) > 0 {
			if flagJSON {
				out(map[string]any{"drift": diffs, "exitCode": api.ExitVerify})
			} else {
				for _, d := range diffs {
					fmt.Println(d)
				}
			}
			exitCode = api.ExitVerify
			return
		}
		fmt.Println("quadlet units drift-free")
		return
	}
	written, err := quadlet.WriteUnits(outDir, units)
	if err != nil {
		fatalf(api.ExitExec, "write: %v", err)
		return
	}
	if flagJSON {
		out(map[string]any{"written": written, "dir": outDir})
	} else {
		fmt.Printf("wrote %d units to %s\n", len(written), outDir)
	}
}

func runTUI() {
	if !isElevated() {
		fatalf(api.ExitConfig, "tui performs privileged apply: run with sudo")
		return
	}
	cs, c, err := loadContext()
	if err != nil {
		fatalf(api.ExitConfig, "%v", err)
		return
	}
	if flagDataDir == "" {
		fatalf(api.ExitConfig, "--data-dir is required")
		return
	}
	ex := exec.New()
	ex.Dir = flagAppDir
	ex.RegisterLoad()
	ex.Register("install", "-d")
	ex.Register("chown", "-R")
	ex.Register("systemctl", "stop", "start", "restart")
	ex.Register("bash", "deploy/backup/backup.sh", "deploy/restore-drill.sh")
	store := state.Store{Dir: filepath.Join(flagDataDir, "installer")}
	inst := apply.Installer{
		AppDir: flagAppDir, DataDir: flagDataDir, Contract: c, ContractVersion: c.ContractVersion,
		UserSecretsFile: flagSecretsFile, ImageTag: imageTag(), Ex: ex, FS: apply.OSFS(), Store: store,
	}
	tr := &engine.Transport{
		Builder: plan.Builder{Components: cs, Contract: c, ImageTag: imageTag()},
		Store:   store,
		Control: exec.ControlDir{Dir: flagCtl},
		Observe: func(ev api.Event) {
			fmt.Printf("[%s] %s %s\\n", ev.Step, ev.Phase, ev.Msg)
		},
		Runner: func(ctx context.Context, p api.Plan, emit func(api.Event)) int {
			inst.Emit = emit
			return inst.RunInstall(ctx, p, exec.ControlDir{Dir: flagCtl})
		},
	}
	comps := make([]tui.CompDef, 0, len(cs.Components))
	for _, cc := range cs.Components {
		comps = append(comps, tui.CompDef{ID: cc.ID})
	}
	wizard := tui.New(tr, comps, flagLang)
	wizard.SetControlDir(exec.ControlDir{Dir: flagCtl})
	wizard.SetPreflight(func() []probe.Result {
		return doctor.Run(context.Background(), doctor.Input{
			Host:     probe.RealHost(flagAppDir),
			Opts:     probe.Opts{AppDir: flagAppDir, DataDir: flagDataDir, Topology: wizard.Answers().Domain.Topology},
			Contract: c,
			AppDir:   flagAppDir,
			DataDir:  flagDataDir,
			Secrets:  doctorSecrets(),
			ReadFile: func(p string) (string, error) {
				b, err := os.ReadFile(p)
				return string(b), err
			},
		})
	})
	if _, err := tea.NewProgram(wizard, tea.WithAltScreen()).Run(); err != nil {
		fatalf(api.ExitUnexpected, "%v", err)
	}
}

func runVerify() {
	if flagDataDir == "" {
		fatalf(api.ExitConfig, "--data-dir is required")
		return
	}
	if st, err := (state.Store{Dir: filepath.Join(flagDataDir, "installer")}).Load(); err == nil && (st == nil || st.State != api.StateInstalled && st.State != api.StateDegraded) {
		fatalf(api.ExitConfig, "no installed instance (state=%s); run install first", stateNameOr(st))
		return
	}
	cs, c, err := loadContext()
	if err != nil {
		fatalf(api.ExitConfig, "%v", err)
		return
	}
	a := api.Answers{SchemaVersion: api.SchemaAnswers}
	if flagAnswers != "" {
		var rerr error
		a, rerr = readAnswers()
		if rerr != nil {
			fatalf(api.ExitConfig, "answers: %v", rerr)
			return
		}
	}
	b := plan.Builder{Components: cs, Contract: c, ImageTag: imageTag()}
	argv := b.ComposeArgv(a, append([]string{"exec", "-T", "app"}, c.VerifyArgv()...)...)
	ex := exec.New()
	ex.Dir = flagAppDir
	v, raw, err := verify.Run(context.Background(), func(ctx context.Context, argv []string) (string, error) {
		return ex.Run(ctx, argv)
	}, argv)
	if err != nil {
		fatalf(api.ExitExec, "%v", err)
		return
	}
	// The in-app verify cannot see sibling containers: every selected
	// component's compose services must be running, checked from the host.
	if a.Components != nil {
		psArgv := b.ComposeArgv(a, "ps", "--format", "{{.Service}} {{.State}}")
		if psOut, psErr := ex.Run(context.Background(), psArgv); psErr == nil {
			svcState := map[string]string{}
			for _, line := range strings.Split(strings.TrimSpace(psOut), "\n") {
				fields := strings.Fields(line)
				if len(fields) == 2 {
					svcState[fields[0]] = fields[1]
				}
			}
			for _, id := range b.SelectedComponents(a) {
				comp, ok := cs.Get(id)
				if !ok {
					continue
				}
				for _, svc := range comp.Services {
					status := "pass"
					detail := "compose state=running"
					if svcState[svc] != "running" {
						status = "fail"
						detail = "compose state=" + svcState[svc]
						v.PassedRequired = false
					}
					v.Items = append(v.Items, api.VerifyItem{ID: "svc-" + svc, Name: svc + " running",
						Required: true, Status: status, Detail: detail})
				}
			}
		}
	}
	if flagJSON {
		out(v)
	} else {
		for _, it := range v.Items {
			fmt.Printf("%-18s %-5s %-8s %s %s\n", it.ID, it.Status, map[bool]string{true: "required", false: "optional"}[it.Required], it.Code, it.Detail)
		}
	}
	if !v.PassedRequired {
		exitCode = api.ExitVerify
	}
	_ = raw
}

func runDoctor() {
	_, c, err := loadContext()
	if err != nil {
		fatalf(api.ExitConfig, "%v", err)
		return
	}
	a, err := readAnswers()
	domain := ""
	dataDir := flagDataDir
	if err == nil {
		domain = a.Domain.Domain
		if dataDir == "" {
			dataDir = a.Paths.DataDir
		}
	}
	extFromAnswers := api.External{}
	if err == nil {
		extFromAnswers = a.External
	}
	h := probe.RealHost(flagAppDir)
	rs := doctor.Run(context.Background(), doctor.Input{
		Host:     h,
		Opts:     probe.Opts{AppDir: flagAppDir, DataDir: dataDir, Domain: domain, Topology: a.Domain.Topology},
		Contract: c,
		AppDir:   flagAppDir,
		DataDir:  dataDir,
		External: extFromAnswers,
		Secrets:  doctorSecrets(),
		ReadFile: func(p string) (string, error) {
			b, err := os.ReadFile(p)
			return string(b), err
		},
	})
	if flagJSON {
		out(rs)
	} else {
		for _, r := range rs {
			fmt.Printf("%-6s %-5s %s %s %s\n", r.ID, r.Status, r.Code, r.Detail, r.Fix)
		}
	}
	if doctor.Blocked(rs) {
		exitCode = api.ExitProbe
	}
}

// doctorSecrets loads the optional secrets channel; explicit CLI config
// failures are fatal rather than silently disabling service probes.
func doctorSecrets() map[string]string {
	secrets, err := svcprobe.ReadSecrets(flagSecretsFile)
	if err != nil {
		fatalf(api.ExitConfig, "secrets-file: %v", err)
		return nil
	}
	return secrets
}

func runCollect() {
	outF, err := os.Create(flagOut)
	if err != nil {
		fatalf(api.ExitConfig, "create %s: %v", flagOut, err)
		return
	}
	defer outF.Close()
	in := collect.Input{
		DataDir: flagDataDir, AppDir: flagAppDir,
		Version: version, OS: runtime.GOOS, Arch: runtime.GOARCH,
		ReadFile: func(p string) (string, error) {
			b, err := os.ReadFile(p)
			if err != nil {
				return "", err
			}
			return string(b), nil
		},
		Now:             time.Now,
		FingerprintDirs: []string{filepath.Join(flagAppDir), filepath.Join(flagAppDir, "deploy", "quadlet")},
		List: func(dir string) ([]string, error) {
			var out []string
			err := filepath.WalkDir(dir, func(p string, d os.DirEntry, err error) error {
				if err == nil && !d.IsDir() {
					out = append(out, p)
				}
				return nil
			})
			return out, err
		},
	}
	if err := collect.Run(in, outF); err != nil {
		fatalf(api.ExitExec, "collect: %v", err)
		return
	}
	if st, err := os.Stat(flagOut); err == nil {
		fmt.Printf("support bundle written: %s (%d bytes)\n", flagOut, st.Size())
	}
}

func runApply() {
	if !isElevated() {
		fatalf(api.ExitConfig, "apply must run with privileges: GUI uses `pkexec web-lair-installer apply …`; headless uses sudo")
		return
	}
	cs, c, err := loadContext()
	if err != nil {
		fatalf(api.ExitConfig, "%v", err)
		return
	}
	a, err := readAnswers()
	if err != nil {
		fatalf(api.ExitConfig, "answers: %v", err)
		return
	}
	if flagDataDir == "" {
		fatalf(api.ExitConfig, "--data-dir is required")
		return
	}
	// Destructive repairs demand typed confirmation at the terminal; the
	// flag alone is not enough, and the default answer is always "no".
	if flagOp == "repair" {
		lb := lifecycle.Builder{Components: cs, Contract: c, ImageTag: imageTag(),
			SetupDone: setupDoneProbe(a), SnapshotCheck: snapshotCheckProbe(a)}
		act, rerr := lb.RepairWithGate(flagCheck, a, flagConfirm, lb.SetupDone)
		if rerr != nil {
			fatalf(api.ExitConfig, "%v", rerr)
			return
		}
		if act.Confirm && !flagYes && !typedConfirm(act) {
			fatalf(api.ExitConfig, "typed confirmation failed; nothing was executed")
			return
		}
	}
	// the privileged process re-derives the plan from the same
	// flags/answers and refuses on hash mismatch.
	// engine re-derives the plan from answers and enforces the hash
	// commitment; op selection feeds the same derivation on both sides.
	store := state.Store{Dir: filepath.Join(flagDataDir, "installer")}
	ctl := exec.ControlDir{Dir: flagCtl}
	ex := exec.New()
	ex.Dir = flagAppDir
	ex.RegisterLoad()
	ex.Register("install", "-d")
	ex.Register("chown", "-R")
	// lifecycle steps need root-only binaries; the apply layer is the only
	// place allowed to widen the whitelist.
	if flagOp != "install" {
		ex.Register("systemctl", "stop", "start", "restart")
		ex.Register("bash", "deploy/backup/backup.sh", "deploy/restore-drill.sh")
	}
	// plan-authored monitoring render hook (bash -c); argv comes from the
	// plan derivation, never from user input.
	ex.Register("bash", "-c")
	inst := apply.Installer{
		AppDir:          flagAppDir,
		DataDir:         flagDataDir,
		Contract:        c,
		ContractVersion: c.ContractVersion,
		Answers:         a,
		UserSecretsFile: flagSecretsFile,
		ImageTag:        imageTag(),
		Ex:              ex,
		FS:              apply.OSFS(),
		Store:           store,
	}
	tr := engine.Transport{
		Op: flagOp,
		Build: func(answers api.Answers) (api.Plan, error) {
			if flagOp == "" || flagOp == "install" || flagOp == "reconfigure" {
				b := plan.Builder{Components: cs, Contract: c, ImageTag: imageTag()}
				return b.Build(answers, "apply")
			}
			p, _, err := buildLifecycle(flagOp, cs, c, answers)
			return p, err
		},
		Builder: plan.Builder{Components: cs, Contract: c, ImageTag: imageTag()},
		Store:   store,
		Control: ctl,
		Observe: func(ev api.Event) {
			if flagJSON {
				_ = api.WriteEventLine(os.Stdout, ev)
			} else {
				fmt.Printf("[%s] %s %s %s\n", ev.Step, ev.Phase, ev.Level, ev.Msg)
			}
		},
		Runner: func(ctx context.Context, p api.Plan, emit func(api.Event)) int {
			inst.Emit = emit
			return inst.RunInstall(ctx, p, ctl)
		},
	}
	if err := tr.Submit(a); err != nil {
		fatalf(api.ExitConfig, "%v", err)
		return
	}
	_, err = tr.Apply(context.Background(), flagHash, apply.NewUUID())
	if err != nil {
		var ce engine.ConflictError
		if errors.As(err, &ce) {
			if flagJSON {
				out(map[string]any{"error": ce.Error(), "expected": ce.Expected, "derived": ce.Derived, "exitCode": api.ExitConflict})
			} else {
				fmt.Fprintln(os.Stderr, ce.Error())
			}
			exitCode = api.ExitConflict
			return
		}
		var ee engine.ExecError
		if errors.As(err, &ee) {
			exitCode = api.ExitExec
			return
		}
		var lockErr *state.LockError
		if errors.As(err, &lockErr) {
			if flagJSON {
				out(map[string]any{"error": lockErr.Error(), "exitCode": api.ExitLock})
			} else {
				fmt.Fprintln(os.Stderr, lockErr.Error())
			}
			exitCode = api.ExitLock
			return
		}
		fatalf(api.ExitConfig, "%v", err)
		return
	}
	// Persist the answers so verify/re-apply can reuse the exact input
	// without re-entering the wizard (the GUI does the same in its control dir).
	if flagCtl != "" {
		if b, merr := json.MarshalIndent(a, "", "  "); merr == nil {
			_ = os.MkdirAll(flagCtl, 0o700)
			_ = os.WriteFile(filepath.Join(flagCtl, "answers.json"), append(b, '\n'), 0o600)
		}
	}
	if flagJSON {
		st, _ := tr.State()
		out(st)
	}
}

func stateNameOr(st *api.State) string {
	if st == nil {
		return string(api.StateAbsent)
	}
	return string(st.State)
}
