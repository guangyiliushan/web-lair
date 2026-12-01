package gui

import (
	"fmt"
	"strconv"
	"strings"
	"time"

	"web-lair/installer/internal/api"
	"web-lair/installer/internal/probe"
)

// StepCount mirrors the signed prototype IA shared with the TUI.
const StepCount = 10

// CompDef is the minimal component metadata needed by the wizard.
type CompDef struct {
	ID      string
	Default bool
}

// Options wires the GUI to the core binary without granting the GUI root.
type Options struct {
	CorePath    string
	AppDir      string
	DataDir     string
	BackupDir   string
	ControlDir  string
	SecretsFile string
	Theme       string // light | dark | system (default)
	Lang        string
	ImageTag    string // override for contract-published app image tag (dev/test)
}

// State is the pure 10-step wizard state; Fyne widgets stay in gui.go.
type State struct {
	Opts       Options
	Version    string
	Step       int
	MaxStep    int    // furthest step reached via Next; sidebar jumps stay ≤ MaxStep
	Done       []bool // steps validated and passed through Next
	Components []CompDef
	Selected   map[string]bool
	Log        []string

	AppDir        string
	DataDir       string
	BackupDir     string
	Domain        string
	Origin        string
	ACMEEmail     string
	EdgeTopology  string
	SMTPHost      string
	SMTPPort      string
	SMTPMode      string // external | disabled
	SMTPFrom      string
	DKIMDomain    string
	DKIMSelector  string
	SMTPSecretRef string

	PGMode      string // internal | external
	PGHost      string
	PGPort      string
	PGDatabase  string
	PGUser      string
	PGSecretRef string

	S3Mode      string // internal | external
	S3Endpoint  string
	S3Bucket    string
	S3SecretRef string

	Integrations string

	Plan          api.Plan
	HasPlan       bool
	Probe         []probe.Result
	ProbeAt       time.Time
	WarningsAcked bool
	Applying      bool
	VerifyText    string
	ReceiptText   string
	ApplyOK       bool // apply stream completed successfully; gates step 7-8
	VerifyOK      bool // verify passed; gates step 8-9
}

func NewState(o Options, version string, comps []CompDef) *State {
	if o.Lang == "" {
		o.Lang = "en" // headless/test default; the GUI command passes zh
	}
	s := &State{
		Opts: o, Version: version, Components: comps,
		Selected: map[string]bool{}, EdgeTopology: "direct",
		Done:   make([]bool, StepCount),
		PGMode: "internal", S3Mode: "internal", SMTPMode: "disabled",
		PGSecretRef: "POSTGRES_PASSWORD", S3SecretRef: "RUSTFS_SECRET_KEY", SMTPSecretRef: "SMTP_PASSWORD",
		AppDir:    firstNonEmpty(o.AppDir, "/opt/web-lair"),
		DataDir:   firstNonEmpty(o.DataDir, "/srv/web-lair"),
		BackupDir: firstNonEmpty(o.BackupDir, "/srv/backups/web-lair"),
	}
	for _, c := range comps {
		s.Selected[c.ID] = c.Default
	}
	return s
}

func (s *State) Title(i int) string {
	if i < 0 || i >= StepCount {
		return ""
	}
	return api.S(s.Opts.Lang, fmt.Sprintf("step.%d.title", i))
}

// tr resolves a frozen zh/en string for the wizard language.
func (s *State) tr(key string) string { return api.S(s.Opts.Lang, key) }

// MgmtPreviewArgs builds the argv for a lifecycle plan preview (--json).
func MgmtPreviewArgs(corePath, appDir, answers, dataDir string, extra []string) []string {
	args := []string{corePath, "--app-dir", appDir, "--answers", answers,
		"--data-dir", dataDir, "--json"}
	return append(args, extra...)
}

// MgmtApplyArgs builds the privileged apply argv for a lifecycle operation.
// Argument order is stable for tests: base flags, extras, then confirmation
// and the optional secrets channel.
func MgmtApplyArgs(corePath, appDir, answers, dataDir, controlDir, secretsFile, op string,
	plan api.Plan, extra []string, confirm, yes bool) []string {
	args := []string{corePath, "apply", "--op", op,
		"--app-dir", appDir, "--answers", answers,
		"--expect-plan-hash", plan.PlanHash,
		"--data-dir", dataDir, "--control-dir", controlDir, "--json"}
	args = append(args, extra...)
	if confirm {
		args = append(args, "--confirm")
	}
	if yes {
		args = append(args, "--yes")
	}
	if secretsFile != "" {
		args = append(args, "--secrets-file", secretsFile)
	}
	return args
}

func (s *State) probeByID(id string) *probe.Result {
	for i := range s.Probe {
		if s.Probe[i].ID == id {
			return &s.Probe[i]
		}
	}
	return nil
}

// StatusMark renders check status as text+symbol so warnings never rely on
// color alone (WCAG 1.4.1).
func StatusMark(status string) string {
	switch status {
	case "pass":
		return "✓"
	case "warn":
		return "⚠"
	case "fail":
		return "✗"
	default:
		return "–"
	}
}

// ProbeCounts tallies pre-flight results for the summary line.
func ProbeCounts(rs []probe.Result) (pass, warn, fail int) {
	for _, r := range rs {
		switch r.Status {
		case probe.Pass:
			pass++
		case probe.Warn:
			warn++
		case probe.Fail:
			fail++
		}
	}
	return
}

// RenderVerify formats the 10-item verify report with status marks and
// required/optional words; the raw JSON stays in the log for support.
func (s *State) RenderVerify(v api.Verify) string {
	passed := 0
	lines := make([]string, 0, len(v.Items)+1)
	for _, it := range v.Items {
		if it.Status == "pass" {
			passed++
		}
		req := s.tr("verify.optional")
		if it.Required {
			req = s.tr("verify.required")
		}
		lines = append(lines, fmt.Sprintf("%s %s [%s] %s %s",
			StatusMark(it.Status), it.ID, req, it.Name, it.Detail))
	}
	reqState := s.tr("status.fail")
	if v.PassedRequired {
		reqState = s.tr("status.pass")
	}
	lines = append(lines, fmt.Sprintf("%d/%d %s；%s %s",
		passed, len(v.Items), s.tr("status.pass"), s.tr("verify.required"), reqState))
	return strings.Join(lines, "\n")
}

// FriendlyError maps frequent core failures to a localized one-liner for
// the error card (plan G: batch 1 = port/disk/lock/state/pull/hash). The
// original text stays in the log for support bundles.
func (s *State) FriendlyError(err error) string {
	msg := strings.ToLower(err.Error())
	for _, m := range []struct{ marker, key string }{
		{"address already in use", "err.port.busy"},
		{"wl-exec-port", "err.port.busy"},
		{"no space left", "err.disk.full"},
		{"wl-exec-disk", "err.disk.full"},
		{"wl-lock", "err.lock"},
		{"another process", "err.lock"},
		{"no installation", "err.notInstalled"},
		{"no installed instance", "err.notInstalled"},
		{"failed to authorize", "err.pull"},
		{"pull access denied", "err.pull"},
		{"manifest unknown", "err.pull"},
		{"plan hash mismatch", "plan.hash.mismatch"},
		{"advisory lock", "err.miglock"},
		{"migration lock", "err.miglock"},
		{"missing required env keys", "err.envMissing"},
		{"x509", "err.cert"},
		{"certificate", "err.cert"},
		{"no non-empty restic snapshot", "err.backup"},
	} {
		if strings.Contains(msg, m.marker) {
			return api.S(s.Opts.Lang, m.key)
		}
	}
	return err.Error()
}

// PolkitHint explains pkexec failures on window managers without a polkit
// agent and points at the sudo/TUI fallback.
func (s *State) PolkitHint(err error) error {
	msg := strings.ToLower(err.Error())
	for _, marker := range []string{"polkit", "not authorized", "interactive authentication", "executable file not found"} {
		if strings.Contains(msg, marker) {
			return fmt.Errorf("%w\n%s", err, api.S(s.Opts.Lang, "err.noPolkit"))
		}
	}
	return err
}

// Advance validates the current step, marks it done and moves forward.
// It is the only forward navigation; the sidebar cannot skip ahead.
func (s *State) Advance() error {
	if s.Step >= StepCount-1 {
		return fmt.Errorf("%s", s.tr("nav.locked"))
	}
	if err := s.ValidateStep(s.Step); err != nil {
		return err
	}
	s.Done[s.Step] = true
	if s.Step+1 > s.MaxStep {
		s.MaxStep = s.Step + 1
	}
	s.Step++
	return nil
}

// CanGoto reports whether the sidebar may switch to step i: only steps the
// operator already reached (≤ MaxStep) and not the current one.
func (s *State) CanGoto(i int) bool {
	return i >= 0 && i <= s.MaxStep && i != s.Step
}

func (s *State) Goto(i int) error {
	if !s.CanGoto(i) {
		return fmt.Errorf("%s", s.tr("nav.locked"))
	}
	s.Step = i
	return nil
}

func (s *State) AppendLog(line string) {
	line = strings.TrimSpace(line)
	if line == "" {
		return
	}
	s.Log = append(s.Log, line)
	if len(s.Log) > 500 {
		s.Log = s.Log[len(s.Log)-500:]
	}
}

func (s *State) ValidateStep(i int) error {
	switch i {
	case 0:
		if len(s.Probe) == 0 {
			return fmt.Errorf("%s", s.tr("pf.needRun"))
		}
		_, warns, fails := ProbeCounts(s.Probe)
		if fails > 0 {
			return fmt.Errorf("%s", s.tr("pf.failBlock"))
		}
		if warns > 0 && !s.WarningsAcked {
			return fmt.Errorf("%s", s.tr("pf.warnAckRequired"))
		}
	case 1:
		for name, value := range map[string]string{"APP_DIR": s.AppDir, "DATA_DIR": s.DataDir, "BACKUP_DIR": s.BackupDir} {
			if !strings.HasPrefix(value, "/") {
				return fmt.Errorf("%s %s", name, s.tr("err.pathAbs"))
			}
		}
	case 3:
		needSecrets := false
		if s.PGMode == "external" {
			needSecrets = true
			for name, value := range map[string]string{
				s.tr("field.pgHost"): s.PGHost, s.tr("field.pgDatabase"): s.PGDatabase,
				s.tr("field.pgUser"): s.PGUser, s.tr("field.pgSecretRef"): s.PGSecretRef,
			} {
				if value == "" {
					return fmt.Errorf("PostgreSQL %s %s", name, s.tr("err.required"))
				}
			}
			if _, err := strconv.Atoi(s.PGPort); err != nil {
				return fmt.Errorf("%s", s.tr("err.pgPort"))
			}
		}
		if s.S3Mode == "external" {
			needSecrets = true
			for name, value := range map[string]string{
				s.tr("field.s3Endpoint"): s.S3Endpoint, s.tr("field.s3Bucket"): s.S3Bucket,
				s.tr("field.s3SecretRef"): s.S3SecretRef,
			} {
				if value == "" {
					return fmt.Errorf("S3 %s %s", name, s.tr("err.required"))
				}
			}
		}
		if s.SMTPMode == "external" {
			needSecrets = true
			if s.SMTPHost == "" {
				return fmt.Errorf("SMTP %s %s", s.tr("field.smtpHost"), s.tr("err.required"))
			}
			if _, err := strconv.Atoi(s.SMTPPort); err != nil {
				return fmt.Errorf("%s", s.tr("err.smtpPort"))
			}
		}
		if needSecrets && s.Opts.SecretsFile == "" {
			return fmt.Errorf("%s", s.tr("err.secretsRequired"))
		}
	case 4:
		if _, err := parseIntegrationEnv(s.Integrations); err != nil {
			return err
		}
	case 5:
		if s.Domain == "" {
			return fmt.Errorf("%s", s.tr("err.domainRequired"))
		}
		if normalizeTopology(s.EdgeTopology) == "" {
			return fmt.Errorf("%s", s.tr("err.topologyInvalid"))
		}
		if s.Origin == "" {
			return fmt.Errorf("%s", s.tr("err.originRequired"))
		}
		// Ports 80/443 only block non-existing topologies (caddy binds them);
		// with an existing reverse proxy the holder is expected.
		if normalizeTopology(s.EdgeTopology) != "existing" {
			if r := s.probeByID("PF-05"); r == nil {
				return fmt.Errorf("%s", s.tr("pf.rerun"))
			} else if r.Status != probe.Pass && r.Status != probe.Skip {
				return fmt.Errorf("%s", s.tr("pf.portBusyDirect"))
			}
		}
	case 7:
		if !s.ApplyOK {
			return fmt.Errorf("%s", s.tr("exec.applyRequired"))
		}
	case 8:
		if !s.VerifyOK {
			return fmt.Errorf("%s", s.tr("verify.passRequired"))
		}
	}
	return nil
}

func (s *State) Answers() api.Answers {
	a := api.Answers{SchemaVersion: api.SchemaAnswers}
	a.Paths = api.Paths{AppDir: s.AppDir, DataDir: s.DataDir, BackupDir: s.BackupDir}
	a.Domain = api.Domain{Domain: s.Domain, ACMEEmail: s.ACMEEmail, Origin: s.Origin, Topology: normalizeTopology(s.EdgeTopology)}
	a.Integrations, _ = parseIntegrationEnv(s.Integrations)
	port := func(v string) int { n, _ := strconv.Atoi(v); return n }
	switch s.PGMode {
	case "external":
		a.External.Postgres = api.ExternalService{Mode: "external", Host: s.PGHost,
			Port: port(s.PGPort), Database: s.PGDatabase, User: s.PGUser, SecretRef: s.PGSecretRef}
	default:
		a.External.Postgres = api.ExternalService{Mode: "internal"}
	}
	switch s.S3Mode {
	case "external":
		a.External.S3 = api.ExternalService{Mode: "external", Host: s.S3Endpoint,
			Bucket: s.S3Bucket, SecretRef: s.S3SecretRef}
	default:
		a.External.S3 = api.ExternalService{Mode: "internal"}
	}
	switch s.SMTPMode {
	case "external":
		a.External.SMTP = api.ExternalService{Mode: "external", Host: s.SMTPHost,
			Port: port(s.SMTPPort), From: s.SMTPFrom, DKIMDomain: s.DKIMDomain,
			DKIMSelector: s.DKIMSelector, SecretRef: s.SMTPSecretRef}
	default:
		a.External.SMTP = api.ExternalService{Mode: "disabled"}
	}
	for _, c := range s.Components {
		if s.Selected[c.ID] {
			a.Components = append(a.Components, c.ID)
		}
	}
	return a
}

func normalizeTopology(v string) string {
	v = strings.ToLower(strings.TrimSpace(v))
	switch v {
	case "":
		return "direct"
	case "direct", "cloudflare", "nat", "existing":
		return v
	default:
		return ""
	}
}

func parseIntegrationEnv(v string) (map[string]string, error) {
	v = strings.TrimSpace(v)
	if v == "" {
		return nil, nil
	}
	out := map[string]string{}
	for _, item := range strings.Split(v, ",") {
		item = strings.TrimSpace(item)
		if item == "" {
			continue
		}
		key, value, found := strings.Cut(item, "=")
		key = strings.ToUpper(strings.TrimSpace(key))
		value = strings.TrimSpace(value)
		if !found || key == "" || value == "" {
			return nil, fmt.Errorf("integration %q must be KEY=VALUE", item)
		}
		for i, c := range key {
			ok := (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9')
			if !ok && !(c == '_' && i > 0) {
				return nil, fmt.Errorf("integration key %q must use env-name characters", key)
			}
		}
		out[key] = value
	}
	return out, nil
}

func firstNonEmpty(a, b string) string {
	if a != "" {
		return a
	}
	return b
}
