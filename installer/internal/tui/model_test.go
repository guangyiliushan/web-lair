package tui

import (
	"context"
	"path/filepath"
	"strings"
	"testing"

	"github.com/charmbracelet/bubbles/textinput"
	tea "github.com/charmbracelet/bubbletea"

	"web-lair/installer/internal/api"
	"web-lair/installer/internal/contract"
	"web-lair/installer/internal/engine"
	"web-lair/installer/internal/exec"
	"web-lair/installer/internal/model"
	"web-lair/installer/internal/plan"
	"web-lair/installer/internal/probe"
	"web-lair/installer/internal/state"
)

func newWizard(t *testing.T, runner engine.Runner) Model {
	return newWizardAt(t, filepath.Join(t.TempDir(), "installer"), runner)
}

func newWizardAt(t *testing.T, storeDir string, runner engine.Runner) Model {
	t.Helper()
	cs, err := model.Load(filepath.Join("..", "model", "components.yaml"))
	if err != nil {
		t.Fatal(err)
	}
	c, err := contract.Load(
		filepath.Join("..", "..", "..", "deploy", "contract.schema.json"),
		filepath.Join("..", "..", "..", "deploy", "contract.json"))
	if err != nil {
		t.Fatal(err)
	}
	tr := &engine.Transport{
		Builder: plan.Builder{Components: cs, Contract: c, ImageTag: "v0.0.1"},
		Store:   state.Store{Dir: storeDir},
		Runner:  runner,
	}
	comps := make([]CompDef, 0, len(cs.Components))
	for _, cc := range cs.Components {
		comps = append(comps, CompDef{ID: cc.ID})
	}
	return New(tr, comps, "zh")
}

func fillWizard(m Model) Model {
	m.inputs[0].SetValue("/proj")
	m.inputs[1].SetValue("/data")
	m.inputs[2].SetValue("/backups")
	m.inputs[3].SetValue("lair.example.com")
	m.origin.SetValue("https://lair.example.com")
	m.acme.SetValue("ops@example.com")
	m.topology.SetValue("direct")
	return m
}

func key(s string) tea.Msg { return tea.KeyMsg{Type: tea.KeyRunes, Runes: []rune(s)} }
func enter() tea.Msg       { return tea.KeyMsg{Type: tea.KeyEnter} }
func tab() tea.Msg         { return tea.KeyMsg{Type: tea.KeyTab} }

func typeInto(m Model, s string) Model {
	for _, r := range s {
		m2, _ := m.Update(tea.KeyMsg{Type: tea.KeyRunes, Runes: []rune{r}})
		m = m2.(Model)
	}
	return m
}

func TestNavigateToPlan(t *testing.T) {
	m := newWizard(t, func(ctx context.Context, p api.Plan, emit func(api.Event)) int { return 0 })
	if m.step != stepPreflight {
		t.Fatalf("start step: %d", m.step)
	}
	m2, _ := m.Update(enter())
	m = m2.(Model)
	if m.step != stepPaths {
		t.Fatalf("want paths, got %d", m.step)
	}
	// empty paths block
	m3, _ := m.Update(enter())
	m = m3.(Model)
	if m.step != stepPaths || m.errMsg == "" {
		t.Fatalf("empty paths must block: step=%d err=%q", m.step, m.errMsg)
	}
	m = typeInto(m, "/proj") // appDir focused
	m2, _ = m.Update(tab())
	m = m2.(Model)
	m = typeInto(m, "/data")
	m2, _ = m.Update(tab())
	m = m2.(Model)
	m = typeInto(m, "/backups")
	m2, _ = m.Update(enter())
	m = m2.(Model)
	if m.step != stepComponents {
		t.Fatalf("want components, got %d err=%q app=%q data=%q", m.step, m.errMsg, m.inputs[0].Value(), m.inputs[1].Value())
	}
	// toggle whisper on (navigate down to it)
	for i := 0; i < 5; i++ {
		m2, _ = m.Update(tea.KeyMsg{Type: tea.KeyDown})
		m = m2.(Model)
	}
	m2, _ = m.Update(tea.KeyMsg{Type: tea.KeySpace})
	m = m2.(Model)
	m2, _ = m.Update(enter())
	m = m2.(Model)
	if m.step != stepExternal {
		t.Fatalf("want external, got %d", m.step)
	}
	m2, _ = m.Update(enter())
	m = m2.(Model)
	if m.step != stepIntegrations {
		t.Fatalf("want integrations, got %d", m.step)
	}
	m2, _ = m.Update(enter())
	m = m2.(Model)
	if m.step != stepDomain {
		t.Fatalf("want domain, got %d", m.step)
	}
	// empty domain blocks
	m3, _ = m.Update(enter())
	m = m3.(Model)
	if m.step != stepDomain {
		t.Fatalf("empty domain must block")
	}
	m.inputs[0].SetValue("/proj")
	m.inputs[1].SetValue("/data")
	m.inputs[2].SetValue("/backups")
	m.inputs[3].SetValue("lair.example.com")
	m.origin.SetValue("https://lair.example.com")
	m.acme.SetValue("ops@example.com")
	m.topology.SetValue("existing")
	m2, _ = m.Update(enter())
	m = m2.(Model)
	if m.step != stepPlan || !m.hasPlan {
		t.Fatalf("want plan: step=%d hasPlan=%v", m.step, m.hasPlan)
	}
	if !strings.Contains(m.View(), "planHash: sha256:") {
		t.Fatalf("view missing hash:\n%s", m.View())
	}
	// engine received the wizard answers with toggled components
	if !contains(trAns(m), "whisper") {
		t.Fatal("whisper toggle not propagated")
	}
}

func trAns(m Model) []string {
	return m.answers().Components
}

func contains(list []string, v string) bool {
	for _, x := range list {
		if x == v {
			return true
		}
	}
	return false
}

func TestApplyCompletesToHandoff(t *testing.T) {
	m := newWizard(t, func(ctx context.Context, p api.Plan, emit func(api.Event)) int {
		return api.ExitOK
	})
	m.inputs[0].SetValue("/proj")
	m.inputs[1].SetValue("/data")
	m.inputs[2].SetValue("/backups")
	m.inputs[0].SetValue("/proj")
	m.inputs[1].SetValue("/data")
	m.inputs[2].SetValue("/backups")
	m.inputs[3].SetValue("lair.example.com")
	m.origin.SetValue("https://lair.example.com")
	m.acme.SetValue("ops@example.com")
	m.topology.SetValue("direct")
	for i := 0; i < 6; i++ {
		m2, _ := m.Update(enter())
		m = m2.(Model)
	}
	if m.step != stepPlan {
		t.Fatalf("step: %d", m.step)
	}
	m2, _ := m.Update(enter())
	m = m2.(Model)
	if m.step != stepExecute || !m.applying {
		t.Fatalf("executing: step=%d applying=%v", m.step, m.applying)
	}
	// execute the startApply cmd returned by the transition (fake runner: exit 0)
	msg := m.startApply()()
	if _, ok := msg.(applyDoneMsg); !ok {
		t.Fatalf("want applyDoneMsg, got %T", msg)
	}
	m2, _ = m.Update(msg)
	m = m2.(Model)
	if !m.done || m.step != stepHandoff {
		t.Fatalf("handoff: done=%v step=%d err=%q", m.done, m.step, m.errMsg)
	}
	if !strings.Contains(m.View(), "交接") || !strings.Contains(m.View(), "✓") {
		t.Fatal("log missing installed")
	}
	st, err := m.tr.State()
	if err != nil || st.State != "installed" {
		t.Fatalf("state: %+v %v", st, err)
	}
}

func TestInterruptedInstallStartsAtStepZero(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "installer")
	failing := newWizardAt(t, dir, func(ctx context.Context, p api.Plan, emit func(api.Event)) int {
		return api.ExitExec
	})
	failing = fillWizard(failing)
	if err := failing.tr.Submit(failing.answers()); err != nil {
		t.Fatal(err)
	}
	p, err := failing.tr.Preview()
	if err != nil {
		t.Fatal(err)
	}
	if _, err := failing.tr.Apply(context.Background(), p.PlanHash, "resume-id"); err == nil {
		t.Fatal("failing apply must fail")
	}
	st, err := failing.tr.State()
	if err != nil || st.State != api.StateApplying {
		t.Fatalf("want applying: %+v %v", st, err)
	}

	m := newWizardAt(t, dir, func(ctx context.Context, p api.Plan, emit func(api.Event)) int {
		return api.ExitOK
	})
	if !m.resume || m.step != stepPreflight || m.maxSeen != stepPreflight {
		t.Fatalf("resume entry wrong: resume=%v step=%d max=%d", m.resume, m.step, m.maxSeen)
	}
	if !strings.Contains(m.View(), "interrupted install detected") {
		t.Fatalf("step 0 must show resume entry:\n%s", m.View())
	}
	// The operator still reviews the same answers; execute submits them and the
	// engine accepts state=applying as a resume.
	m = fillWizard(m)
	for i := 0; i < 7; i++ {
		m2, _ := m.Update(enter())
		m = m2.(Model)
	}
	if m.step != stepExecute || !m.applying {
		t.Fatalf("resume execution: step=%d applying=%v err=%q", m.step, m.applying, m.errMsg)
	}
	msg := m.startApply()()
	m2, _ := m.Update(msg)
	m = m2.(Model)
	if !m.done || m.step != stepHandoff {
		t.Fatalf("resume handoff: done=%v step=%d err=%q", m.done, m.step, m.errMsg)
	}
}

func TestExecutePauseAndAbortControls(t *testing.T) {
	control := filepath.Join(t.TempDir(), "control")
	m := newWizard(t, func(ctx context.Context, p api.Plan, emit func(api.Event)) int {
		return api.ExitOK
	})
	m.SetControlDir(exec.ControlDir{Dir: control})
	m = fillWizard(m)
	for i := 0; i < 7; i++ {
		m2, _ := m.Update(enter())
		m = m2.(Model)
	}
	if !m.applying {
		t.Fatalf("execute not active: step=%d", m.step)
	}
	m2, _ := m.Update(tea.KeyMsg{Type: tea.KeyCtrlS})
	m = m2.(Model)
	if !m.paused || !m.control.Has("pause") {
		t.Fatalf("pause control failed: paused=%v control=%q applying=%v err=%q", m.paused, m.control.Dir, m.applying, m.errMsg)
	}
	m2, _ = m.Update(tea.KeyMsg{Type: tea.KeyCtrlS})
	m = m2.(Model)
	if m.paused || m.control.Has("pause") {
		t.Fatal("pause toggle failed")
	}
	m2, _ = m.Update(tea.KeyMsg{Type: tea.KeyCtrlX})
	m = m2.(Model)
	if !m.aborting || !m.control.Has("abort") {
		t.Fatalf("abort control failed: aborting=%v", m.aborting)
	}
	msg := m.startApply()()
	m2, _ = m.Update(msg)
	m = m2.(Model)
	if m.aborting || m.control.Has("abort") {
		t.Fatal("completion must clear abort control")
	}
}

func TestQuitAndHelp(t *testing.T) {
	m := newWizard(t, nil)
	m2, cmd := m.Update(tea.KeyMsg{Type: tea.KeyRunes, Runes: []rune("q")})
	m = m2.(Model)
	if !m.quitting || cmd == nil {
		t.Fatal("q must quit")
	}
	m = newWizard(t, nil)
	m2, _ = m.Update(tea.KeyMsg{Type: tea.KeyRunes, Runes: []rune("?")})
	m = m2.(Model)
	if !m.help || !strings.Contains(m.View(), "help") {
		t.Fatal("? must toggle help")
	}
	_ = textinput.New // keep import used
	_ = tea.Quit
}

func TestNarrowAndLogToggle(t *testing.T) {
	m := newWizard(t, func(ctx context.Context, p api.Plan, emit func(api.Event)) int { return api.ExitOK })
	// narrow terminal: step rail collapses to one joined line
	m2, _ := m.Update(tea.WindowSizeMsg{Width: 60, Height: 24})
	m = m2.(Model)
	if strings.Contains(m.View(), "0. ") {
		t.Fatal("narrow view must not render the vertical rail")
	}
	if !strings.Contains(m.View(), " › ") {
		t.Fatal("narrow view must show the joined rail")
	}
	// l toggles the log in the execute step
	m.inputs[0].SetValue("/proj")
	m.inputs[1].SetValue("/data")
	m.inputs[2].SetValue("/backups")
	m.inputs[0].SetValue("/proj")
	m.inputs[1].SetValue("/data")
	m.inputs[2].SetValue("/backups")
	m.inputs[3].SetValue("lair.example.com")
	m.origin.SetValue("https://lair.example.com")
	m.acme.SetValue("ops@example.com")
	m.topology.SetValue("direct")
	for i := 0; i < 7; i++ {
		m2, _ = m.Update(enter())
		m = m2.(Model)
	}
	m2, _ = m.Update(tea.KeyMsg{Type: tea.KeyRunes, Runes: []rune("l")})
	m = m2.(Model)
	if !m.logHidden {
		t.Fatal("l must hide the log")
	}
}

func TestExternalProbeStep(t *testing.T) {
	m := newWizard(t, nil)
	called := false
	m.SetProbeExternal(func(ext api.External) []probe.Result {
		called = true
		if ext.SMTP.Host != "smtp.example.com" {
			t.Fatalf("smtp host not propagated: %+v", ext)
		}
		return []probe.Result{{ID: "SVC", Status: probe.Fail, Code: "WL-SVC-3", Detail: "dial refused"}}
	})
	// jump to external step
	m.inputs[0].SetValue("/proj")
	m.inputs[1].SetValue("/data")
	m.inputs[2].SetValue("/backups")
	m.inputs[3].SetValue("lair.example.com")
	m2, _ := m.Update(enter()) // 0→1
	m = m2.(Model)
	m2, _ = m.Update(enter()) // 1→2
	m = m2.(Model)
	m2, _ = m.Update(enter()) // 2→3
	m = m2.(Model)
	// fill smtp host via typing into focused field (-3)
	m = typeInto(m, "smtp.example.com")
	t.Logf("before p: step=%d probing=%v fn=%v", m.step, m.probing, m.probeExternal != nil)
	m2, cmd := m.Update(tea.KeyMsg{Type: tea.KeyCtrlP})
	m = m2.(Model)
	if cmd == nil {
		t.Fatal("p must return probe cmd")
	}
	if !m.probing {
		t.Fatalf("p must start probes: probing=%v cmd=%v", m.probing, cmd)
	}
	msg := cmd()
	m2, _ = m.Update(msg)
	m = m2.(Model)
	if !called {
		t.Fatal("probe fn not called")
	}
	t.Logf("probeResults=%d", len(m.probeResults))
	if !strings.Contains(m.View(), "dial refused") {
		t.Fatalf("results not rendered:\n%s", m.View())
	}
	if m.probing {
		t.Fatal("probing flag must reset")
	}
}

func TestIntegrationsTopologyAndInstalledBackGate(t *testing.T) {
	m := newWizard(t, func(ctx context.Context, p api.Plan, emit func(api.Event)) int { return api.ExitOK })
	m.inputs[0].SetValue("/proj")
	m.inputs[1].SetValue("/data")
	m.inputs[2].SetValue("/backups")
	for i := 0; i < 4; i++ {
		m2, _ := m.Update(enter())
		m = m2.(Model)
	}
	m.integrations.SetValue("BARK_SERVER_URL=https://bark.example")
	m2, _ := m.Update(enter())
	m = m2.(Model)
	if m.step != stepDomain {
		t.Fatalf("want domain, got %d", m.step)
	}
	m.inputs[3].SetValue("lair.example.com")
	m.origin.SetValue("https://lair.example.com")
	m.acme.SetValue("ops@example.com")
	m.topology.SetValue("existing")
	for i := 0; i < 4; i++ {
		m2, _ := m.Update(enter())
		m = m2.(Model)
	}
	if m.step != stepExecute || !m.applying {
		t.Fatalf("execute: step=%d applying=%v", m.step, m.applying)
	}
	msg := m.startApply()()
	m2, _ = m.Update(msg)
	m = m2.(Model)
	if !m.done || m.step != stepHandoff {
		t.Fatalf("handoff: done=%v step=%d", m.done, m.step)
	}
	m2, _ = m.Update(tea.KeyMsg{Type: tea.KeyEsc})
	m = m2.(Model)
	if m.step != stepHandoff {
		t.Fatalf("installed back gate failed: step=%d", m.step)
	}
	a := m.answers()
	if a.Domain.Topology != "existing" || a.Integrations["BARK_SERVER_URL"] != "https://bark.example" {
		t.Fatalf("answers not propagated: %+v", a)
	}
	if _, err := parseIntegrationEnv("BAD KEY=x"); err == nil {
		t.Fatal("invalid integration must fail")
	}
}
