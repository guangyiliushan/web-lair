// Package tui is the headless-first wizard front-end.
// Pure bubbletea.Model over engine.Transport: Update logic is unit-testable
// without a terminal. Keys: Enter/→ next · ←/Esc back · Tab field ·
// Space toggle · l log · q quit · ? help. Terminals <70 columns degrade to a
// single-line step rail and a capped log.
package tui

import (
	"context"
	"fmt"
	"strings"
	"time"

	"github.com/charmbracelet/bubbles/textinput"
	tea "github.com/charmbracelet/bubbletea"

	"web-lair/installer/internal/api"
	"web-lair/installer/internal/exec"
	"web-lair/installer/internal/probe"
)

type Transport = api.Transport

const (
	stepPreflight = iota
	stepPaths
	stepComponents
	stepExternal
	stepIntegrations
	stepDomain
	stepPlan
	stepExecute
	stepVerifyCheck
	stepHandoff
	stepCount
)

type CompDef struct{ ID string }

type Model struct {
	tr        Transport
	step      int
	maxSeen   int
	quitting  bool
	help      bool
	errMsg    string
	log       []string
	lang      string
	width     int
	logHidden bool

	inputs        [4]textinput.Model // appDir, dataDir, backupDir, domain
	origin        textinput.Model
	acme          textinput.Model
	focus         int
	compOn        map[string]bool
	compIds       []string
	compCur       int
	smtpHost      textinput.Model
	smtpPort      textinput.Model
	integrations  textinput.Model
	topology      textinput.Model
	probeExternal func(api.External) []probe.Result
	probeResults  []probe.Result
	probing       bool

	plan    api.Plan
	hasPlan bool

	applying  bool
	done      bool
	resume    bool
	control   exec.ControlDir
	paused    bool
	aborting  bool
	preflight func() []probe.Result
}

func New(tr Transport, comps []CompDef, lang string) Model {
	m := Model{tr: tr, compOn: map[string]bool{}, compIds: make([]string, 0, len(comps)), lang: lang}
	if st, err := tr.State(); err == nil && st.State == api.StateApplying {
		m.resume = true
		m.errMsg = "interrupted install detected: review the configuration, then execute to resume"
	}
	for _, c := range comps {
		m.compIds = append(m.compIds, c.ID)
	}
	for _, id := range []string{"app", "db", "caddy"} {
		m.compOn[id] = true
	}
	for i := range m.inputs {
		m.inputs[i] = textinput.New()
	}
	m.inputs[0].Placeholder = "/opt/web-lair"
	m.inputs[1].Placeholder = "/srv/web-lair"
	m.inputs[2].Placeholder = "/srv/backups/web-lair"
	m.origin.Placeholder = "https://lair.example.com"
	m.acme.Placeholder = "ops@example.com"
	m.smtpHost = textinput.New()
	m.smtpHost.Placeholder = "smtp.example.com"
	m.smtpPort = textinput.New()
	m.smtpPort.Placeholder = "587"
	m.integrations = textinput.New()
	m.integrations.Placeholder = "BARK_SERVER_URL=https://…, AI_ALLOW_PRIVATE_HOSTS=true"
	m.topology = textinput.New()
	m.topology.Placeholder = "direct|cloudflare|nat|existing"
	m.inputs[0].Focus()
	return m
}

func (m Model) Init() tea.Cmd {
	return nil
}

// SetPreflight wires the step-0 host checks (injectable for tests).
// SetControlDir wires the user-owned pause/abort files used by apply.
func (m *Model) SetControlDir(dir exec.ControlDir) {
	m.control = dir
}

func (m *Model) SetPreflight(fn func() []probe.Result) {
	m.preflight = fn
}

// SetProbeExternal wires the step-3 service probes (injectable).
func (m *Model) SetProbeExternal(fn func(api.External) []probe.Result) {
	m.probeExternal = fn
}

type applyDoneMsg struct{ err error }
type progressMsg struct{ line string }
type probesDoneMsg struct{ results []probe.Result }

func (m Model) fields() []int {
	switch m.step {
	case stepPaths:
		return []int{0, 1, 2}
	case stepDomain:
		return []int{3, -1, -2, -6}
	case stepExternal:
		return []int{-3, -4}
	case stepIntegrations:
		return []int{-5}
	}
	return nil
}

func (m *Model) updateFocused(msg tea.Msg) tea.Cmd {
	var cmd tea.Cmd
	switch f := m.focusField(); f {
	case 0:
		m.inputs[0], cmd = m.inputs[0].Update(msg)
	case 1:
		m.inputs[1], cmd = m.inputs[1].Update(msg)
	case 2:
		m.inputs[2], cmd = m.inputs[2].Update(msg)
	case 3:
		m.inputs[3], cmd = m.inputs[3].Update(msg)
	case -1:
		m.origin, cmd = m.origin.Update(msg)
	case -2:
		m.acme, cmd = m.acme.Update(msg)
	case -3:
		m.smtpHost, cmd = m.smtpHost.Update(msg)
	case -4:
		m.smtpPort, cmd = m.smtpPort.Update(msg)
	case -5:
		m.integrations, cmd = m.integrations.Update(msg)
	case -6:
		m.topology, cmd = m.topology.Update(msg)
	}
	return cmd
}

func (m Model) focusField() int {
	flds := m.fields()
	if len(flds) == 0 {
		return -9
	}
	return flds[m.focus%len(flds)]
}

func (m *Model) setFocus() {
	for i := range m.inputs {
		m.inputs[i].Blur()
	}
	m.origin.Blur()
	m.acme.Blur()
	switch f := m.focusField(); f {
	case 0:
		m.inputs[0].Focus()
	case 1:
		m.inputs[1].Focus()
	case 2:
		m.inputs[2].Focus()
	case 3:
		m.inputs[3].Focus()
	case -1:
		m.origin.Focus()
	case -2:
		m.acme.Focus()
	case -3:
		m.smtpHost.Focus()
	case -4:
		m.smtpPort.Focus()
	case -5:
		m.integrations.Focus()
	case -6:
		m.topology.Focus()
	}
}

func (m Model) answers() api.Answers {
	var a api.Answers
	a.SchemaVersion = api.SchemaAnswers
	a.Paths = api.Paths{AppDir: m.inputs[0].Value(), DataDir: m.inputs[1].Value(), BackupDir: m.inputs[2].Value()}
	a.Domain = api.Domain{Domain: m.inputs[3].Value(), Origin: m.origin.Value(), ACMEEmail: m.acme.Value(), Topology: normalizeTopology(m.topology.Value())}
	a.Integrations, _ = parseIntegrationEnv(m.integrations.Value())
	if m.smtpHost.Value() != "" {
		port := 0
		for _, c := range m.smtpPort.Value() {
			if c >= 48 && c <= 57 {
				port = port*10 + int(c-'0')
			}
		}
		a.External.SMTP = api.ExternalService{Mode: "external", Host: m.smtpHost.Value(), Port: port, SecretRef: "SMTP_PASSWORD"}
	}
	a.Components = nil
	for _, id := range m.compIds {
		if m.compOn[id] {
			a.Components = append(a.Components, id)
		}
	}
	return a
}

func normalizeTopology(v string) string {
	v = strings.ToLower(strings.TrimSpace(v))
	switch v {
	case "", "direct", "cloudflare", "nat", "existing":
		if v == "" {
			return "direct"
		}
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
			alphanumeric := (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9')
			if !alphanumeric && !(c == '_' && i > 0) {
				return nil, fmt.Errorf("integration key %q must use A-Z, 0-9, and _ after the first letter", key)
			}
		}
		out[key] = value
	}
	return out, nil
}

// Answers exposes the current wizard payload to host-probe wiring.
func (m Model) Answers() api.Answers { return m.answers() }

func (m Model) canLeave() string {
	if m.step == stepPreflight && m.preflight != nil {
		if probe.Blocked(m.preflight()) {
			return "a required pre-flight check failed (see list above)"
		}
	}
	switch m.step {
	case stepPaths:
		for i, name := range []string{"appDir", "dataDir", "backupDir"} {
			if !strings.HasPrefix(m.inputs[i].Value(), "/") {
				return name + " must be an absolute path"
			}
		}
	case stepIntegrations:
		if _, err := parseIntegrationEnv(m.integrations.Value()); err != nil {
			return err.Error()
		}
	case stepDomain:
		if m.inputs[3].Value() == "" {
			return "domain is required"
		}
		if normalizeTopology(m.topology.Value()) == "" {
			return "topology must be direct, cloudflare, nat, or existing"
		}
	}
	return ""
}

func (m Model) Update(msg tea.Msg) (tea.Model, tea.Cmd) {
	switch msg := msg.(type) {
	case tea.WindowSizeMsg:
		m.width = msg.Width
		return m, nil
	case tea.KeyMsg:
		switch msg.String() {
		case "ctrl+c", "q":
			m.quitting = true
			return m, tea.Quit
		case "?":
			if len(m.fields()) == 0 || msg.String() != "?" {
				m.help = !m.help
				return m, nil
			}
		case "l":
			if len(m.fields()) == 0 {
				m.logHidden = !m.logHidden
				return m, nil
			}
		case "esc", "left", "shift+tab":
			if m.done && (m.step == stepVerifyCheck || m.step == stepHandoff) {
				return m, nil // installed: cannot go back to re-run execute
			}
			if m.step > 0 && !m.applying && m.focus == 0 {
				m.step--
				m.errMsg = ""
				m.setFocus()
				return m, nil
			}
		case "tab":
			if len(m.fields()) > 0 {
				m.focus++
				m.setFocus()
				return m, nil
			}
		case "up", "down":
			if m.step == stepComponents {
				if msg.String() == "down" && m.compCur < len(m.compIds)-1 {
					m.compCur++
				}
				if msg.String() == "up" && m.compCur > 0 {
					m.compCur--
				}
				return m, nil
			}
		case "ctrl+s":
			if m.step == stepExecute && m.applying && m.control.Dir != "" {
				if m.paused {
					err := m.control.Clear("pause")
					m.paused = err != nil
					if err != nil {
						m.errMsg = err.Error()
					}
				} else if err := m.control.Set("pause"); err != nil {
					m.errMsg = err.Error()
				} else {
					m.paused = true
				}
				return m, nil
			}
		case "ctrl+x":
			if m.step == stepExecute && m.applying && m.control.Dir != "" {
				if err := m.control.Set("abort"); err != nil {
					m.errMsg = err.Error()
				} else {
					m.aborting = true
				}
				return m, nil
			}
		case "ctrl+p":
			if m.step == stepExternal && m.probeExternal != nil && !m.probing {
				m.probing = true
				return m, m.runProbes()
			}
		case " ":
			if m.step == stepComponents {
				id := m.compIds[m.compCur]
				m.compOn[id] = !m.compOn[id]
				return m, nil
			}
		case "enter", "right":
			return m, m.advance()
		}
		if len(m.fields()) > 0 {
			return m, m.updateFocused(msg)
		}
		return m, nil
	case applyDoneMsg:
		if m.control.Dir != "" {
			_ = m.control.Clear("pause")
			_ = m.control.Clear("abort")
		}
		m.paused = false
		m.aborting = false
		if msg.err != nil {
			m.errMsg = msg.err.Error()
		} else {
			m.done = true
			m.step = stepHandoff
			if m.maxSeen < stepHandoff {
				m.maxSeen = stepHandoff
			}
			m.log = append(m.log, api.S(m.lang, "handoff.receipt")+" ✓")
		}
		m.applying = false
		return m, nil
	case progressMsg:
		m.log = append(m.log, msg.line)
		return m, nil
	case probesDoneMsg:
		m.probeResults = msg.results
		m.probing = false
		return m, nil
	}
	return m, nil
}

func (m *Model) advance() tea.Cmd {
	if m.step >= stepHandoff || m.applying {
		return nil
	}
	if msg := m.canLeave(); msg != "" {
		m.errMsg = msg
		return nil
	}
	m.errMsg = ""
	next := m.step + 1
	switch next {
	case stepPlan:
		a := m.answers()
		if err := m.tr.Submit(a); err != nil {
			m.errMsg = err.Error()
			return nil
		}
		p, err := m.tr.Preview()
		if err != nil {
			m.errMsg = err.Error()
			return nil
		}
		m.plan = p
		m.hasPlan = true
	case stepExecute:
		if !m.hasPlan {
			m.errMsg = "generate the plan first"
			return nil
		}
		m.applying = true
		m.focus = 0
		m.step = stepExecute
		if m.step > m.maxSeen {
			m.maxSeen = m.step
		}
		return m.startApply()
	case stepVerifyCheck:
		if !m.done {
			m.errMsg = "execution not completed"
			return nil
		}
	}
	if next > m.maxSeen {
		m.maxSeen = next
	}
	m.step = next
	m.focus = 0
	m.setFocus()
	return nil
}

func (m Model) runProbes() tea.Cmd {
	return func() tea.Msg {
		return probesDoneMsg{results: m.probeExternal(m.answers().External)}
	}
}

func (m Model) startApply() tea.Cmd {
	return func() tea.Msg {
		p, err := m.tr.Preview()
		if err != nil {
			return applyDoneMsg{err}
		}
		_, err = m.tr.Apply(context.Background(), p.PlanHash, fmt.Sprintf("tui-%d", time.Now().UnixNano()))
		return applyDoneMsg{err}
	}
}

func (m Model) stepTitle(i int) string {
	return api.S(m.lang, fmt.Sprintf("step.%d.title", i))
}

func (m Model) View() string {
	if m.quitting {
		return "Goodbye.\n"
	}
	var b strings.Builder
	b.WriteString(api.S(m.lang, "app.name"))
	if m.help {
		b.WriteString("  [Enter next · Esc back · Tab field · Space toggle · l log · ctrl+s pause · ctrl+x abort · ? help · q quit]")
	}
	b.WriteString("\n")

	narrow := m.width > 0 && m.width < 70
	if narrow {
		titles := make([]string, 0, stepCount)
		for i := 0; i < stepCount; i++ {
			titles = append(titles, m.stepTitle(i))
		}
		b.WriteString(strings.Join(titles, " › ") + "\n\n")
	} else {
		for i := 0; i < stepCount; i++ {
			mark := " "
			if i < m.step || (m.done && i <= stepHandoff) {
				mark = "✓"
			}
			if i == m.step && !m.done {
				mark = "›"
			}
			fmt.Fprintf(&b, "%s %d. %s\n", mark, i, m.stepTitle(i))
		}
		b.WriteString("\n")
	}

	if m.errMsg != "" {
		fmt.Fprintf(&b, "error: %s\n\n", m.errMsg)
	}
	switch m.step {
	case stepPreflight:
		if m.resume {
			b.WriteString("interrupted install detected (DR-2). Review the configuration; execute resumes from the journal.\n")
		} else {
			b.WriteString("host pre-flight (see CLI: doctor). Enter to continue.\n")
		}
	case stepPaths:
		labels := []string{"APP_DIR:    ", "DATA_DIR:   ", "BACKUP_DIR: "}
		for i, l := range labels {
			focusMark := ""
			if m.focusField() == i {
				focusMark = "> "
			}
			b.WriteString(l + focusMark + m.inputs[i].View() + "\n")
		}
	case stepComponents:
		for i, id := range m.compIds {
			mark := "[ ]"
			if m.compOn[id] {
				mark = "[x]"
			}
			cur := " "
			if i == m.compCur {
				cur = ">"
			}
			b.WriteString(cur + mark + " " + id + "\n")
		}
	case stepExternal:
		b.WriteString("SMTP (external) host: " + m.smtpHost.View() + "  port: " + m.smtpPort.View() + "\n")
		if m.probing {
			b.WriteString("probing…\n")
		}
		for _, r := range m.probeResults {
			fmt.Fprintf(&b, "%s %s: %s\n", r.Status, r.ID, r.Detail)
		}
		b.WriteString("ctrl+p run probes · Enter to continue.\n")
	case stepIntegrations:
		b.WriteString(api.S(m.lang, "integration.hint") + "\n")
		if m.focusField() == -5 {
			b.WriteString("> ")
		}
		b.WriteString(m.integrations.View() + "\n")
		b.WriteString(api.S(m.lang, "integration.secrets") + "\n")
	case stepDomain:
		focus := m.focusField()
		rows := []struct {
			label string
			idx   int
			v     textinput.Model
		}{{"domain: ", 3, m.inputs[3]}, {"ORIGIN: ", -1, m.origin}, {"ACME_EMAIL: ", -2, m.acme}, {api.S(m.lang, "domain.topology") + ": ", -6, m.topology}}
		for _, r := range rows {
			focusMark := ""
			if focus == r.idx {
				focusMark = "> "
			}
			b.WriteString(r.label + focusMark + r.v.View() + "\n")
		}
	case stepPlan:
		if m.hasPlan {
			fmt.Fprintf(&b, "planHash: %s\nsteps: %d\nEnter to confirm apply.\n", m.plan.PlanHash, len(m.plan.Steps))
		} else {
			b.WriteString("plan not generated yet\n")
		}
	case stepExecute:
		if m.applying {
			b.WriteString("applying…\n")
			if m.paused {
				b.WriteString("pause requested after the current atomic step; ctrl+s cancels pause\n")
			}
			if m.aborting {
				b.WriteString("abort requested after the current atomic step; exit 5, journal resumable\n")
			}
			b.WriteString("ctrl+s pause · ctrl+x abort\n")
		} else if m.errMsg != "" {
			b.WriteString("stopped (journal resumable)\n")
		} else {
			b.WriteString("press Enter to start apply\n")
		}
	case stepVerifyCheck:
		b.WriteString("verify: 10 in-container checks (CLI: verify).\n")
	case stepHandoff:
		b.WriteString("handoff: open /admin/setup to create admin; collect for support bundle.\n")
	}
	if !m.logHidden && (m.step == stepExecute || m.step == stepHandoff) {
		log := m.log
		if narrow && len(log) > 3 {
			log = log[len(log)-3:]
		}
		for _, l := range log {
			b.WriteString("  " + l + "\n")
		}
	}
	b.WriteString("\nEnter next · Esc back · ? help · q quit\n")
	return b.String()
}
