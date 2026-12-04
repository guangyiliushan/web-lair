//go:build cgo

// Package gui is the Fyne desktop front-end. The GUI stays unprivileged and
// invokes the core binary through pkexec for privileged work.
package gui

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"fyne.io/fyne/v2"
	"fyne.io/fyne/v2/app"
	"fyne.io/fyne/v2/canvas"
	"fyne.io/fyne/v2/container"
	"fyne.io/fyne/v2/dialog"
	"fyne.io/fyne/v2/layout"
	"fyne.io/fyne/v2/widget"

	"web-lair/installer/internal/api"
	"web-lair/installer/internal/contract"
	"web-lair/installer/internal/doctor"
	"web-lair/installer/internal/model"
	"web-lair/installer/internal/plan"
	"web-lair/installer/internal/probe"
	"web-lair/installer/internal/svcprobe"
)

type appUI struct {
	win      fyne.Window
	state    *State
	cs       *model.Components
	contract *contract.Contract
	views    *fyne.Container

	errorLabel      *widget.Label
	statusLabel     *widget.Label
	planLabel       *widget.Label
	verifyLabel     *widget.Label
	logEntry        *widget.Entry
	applyBtn        *widget.Button
	list            *widget.List
	backBtn         *widget.Button
	nextBtn         *widget.Button
	mgmtStatus      *widget.Label
	mgmtProgress    *widget.ProgressBar
	mgmtAction      *widget.Label
	mgmtRepair      *widget.Select
	mgmtTab         *container.TabItem
	mgmtReconf      bool
	mgmtPlan        api.Plan
	progress        *widget.ProgressBar
	actionLabel     *widget.Label
	etaLabel        *widget.Label
	stallLabel      *widget.Label
	svcResult       *widget.Label
	secretsEntry    *widget.Entry
	planStepsLabel  *widget.Label
	planSummaryText *widget.Label
	topoHint        *widget.Label
	receiptLabel    *widget.Label
	errorCard       *widget.Card
	reasonLabel     *widget.Label
	impactLabel     *widget.Label
	logToggle       *widget.Button
	logCard         *widget.Card
	retryFn         func()
	lastOp          string

	progMu      sync.Mutex
	applyTotal  int
	applyDone   int
	applyCur    string
	applyLast   time.Time
	answersPath string
	busy        atomic.Bool
}

// Run opens the native 10-step wizard plus a basic management surface.
func Run(version string, o Options) error {
	if o.CorePath == "" || !filepath.IsAbs(o.CorePath) {
		return errors.New("core binary path must be an absolute path")
	}
	cs, err := model.LoadEmbedded()
	if err != nil {
		return err
	}
	c, err := contract.Load(
		filepath.Join(o.AppDir, "deploy", "contract.schema.json"),
		filepath.Join(o.AppDir, "deploy", "contract.json"))
	if err != nil {
		return err
	}
	comps := make([]CompDef, 0, len(cs.Components))
	for _, cc := range cs.Components {
		comps = append(comps, CompDef{ID: cc.ID, Default: cc.ID == "app" || cc.ID == "db" || cc.ID == "caddy"})
	}
	g := &appUI{
		state: NewState(o, version, comps), cs: cs, contract: c,
		errorLabel: wrapLabel(""), statusLabel: widget.NewLabel("ready"),
		planLabel:   wrapLabel("no plan generated"),
		verifyLabel: wrapLabel("not run"),
	}
	a := app.New()
	a.Settings().SetTheme(NewInstallerTheme(o.Theme))
	a.SetIcon(installerIcon)
	g.statusLabel.SetText(g.tr("status.ready"))
	g.planLabel.SetText(g.tr("info.plan.empty"))
	g.verifyLabel.SetText(g.tr("info.verify.empty"))
	g.win = a.NewWindow(g.tr("app.name") + " " + version)
	g.win.SetIcon(installerIcon)
	// 370×270 operable floor: the root layout's MinSize is the window's
	// minimum (the glfw driver's fitContent pushes user resizes back up to
	// it). Verified by Xvfb experiment: sidebar (scrollable), content card
	// and all three footer controls stay reachable at this size.
	floor := &floorLayout{w: 370, h: 270, win: g.win}
	g.win.SetContent(container.New(floor, g.root()))
	// Closing mid-apply leaves the privileged core child running; make the
	// operator confirm (controllability beats convenience).
	g.win.SetCloseIntercept(func() {
		if g.busy.Load() {
			dialog.NewCustomConfirm(g.tr("close.title"), g.tr("btn.close"), g.tr("btn.cancel"),
				wrapLabel(g.tr("close.msg")), func(ok bool) {
					if ok {
						g.win.Close()
					}
				}, g.win).Show()
			return
		}
		g.win.Close()
	})
	// ponytail: canvas Enter/Esc shortcuts verified NOT to fire while the
	// sidebar List holds focus (Fyne consumes the key first; XTEST real-key
	// injection confirmed). Tab reaches every control; revisit if Fyne adds
	// window-level key handling.
	g.win.Resize(fyne.NewSize(1080, 720))
	floor.shown = true
	g.win.ShowAndRun()
	return nil
}

func (g *appUI) syncLog() {
	g.logEntry.SetText(strings.Join(g.state.Log, "\n"))
}

func (g *appUI) log(line string) {
	g.state.AppendLog(line)
	fyne.Do(func() { g.syncLog() })
}

func (g *appUI) async(fn func()) {
	if !g.busy.CompareAndSwap(false, true) {
		g.fail(errors.New(g.tr("err.busy")))
		return
	}
	go func() {
		defer g.busy.Store(false)
		fn()
	}()
}

func (g *appUI) fail(err error) {
	g.log("ERROR: " + err.Error())
	fyne.Do(func() {
		g.errorLabel.SetText(err.Error())
		g.statusLabel.SetText(g.tr("status.error"))
		if g.reasonLabel != nil {
			g.reasonLabel.SetText(g.state.FriendlyError(err))
			g.impactLabel.SetText(g.impactText())
			g.errorCard.Show()
		}
		g.showLog()
	})
}

func (g *appUI) ui(fn func()) {
	fyne.Do(fn)
}

func (g *appUI) done(msg string) {
	g.log(msg)
	fyne.Do(func() {
		g.errorLabel.SetText("")
		g.errorCard.Hide()
		g.statusLabel.SetText(msg)
		if g.stallLabel != nil {
			g.stallLabel.Hide()
		}
	})
}

func (g *appUI) root() fyne.CanvasObject {
	g.logEntry = widget.NewMultiLineEntry()
	g.logEntry.SetPlaceHolder(g.tr("log.placeholder"))
	g.logEntry.Disable()
	g.logEntry.Wrapping = fyne.TextWrapWord

	forms := make([]fyne.CanvasObject, 0, StepCount)
	for i := 0; i < StepCount; i++ {
		forms = append(forms, g.step(i))
	}
	g.views = container.NewStack(forms...)
	g.list = widget.NewList(
		func() int { return StepCount },
		func() fyne.CanvasObject { return widget.NewLabel("4. Integrations / secrets") },
		func(i widget.ListItemID, o fyne.CanvasObject) {
			o.(*widget.Label).SetText(g.stepLabel(int(i)))
		},
	)
	g.list.OnSelected = func(i widget.ListItemID) { g.onSelect(int(i)) }
	g.backBtn = widget.NewButton(g.tr("btn.back"), g.backStep)
	g.nextBtn = widget.NewButton(g.tr("btn.next"), g.nextStep)
	g.nextBtn.Importance = widget.HighImportance
	g.logToggle = widget.NewButton(g.tr("btn.showLog"), g.toggleLog)
	footer := container.NewHBox(g.backBtn, g.logToggle, layout.NewSpacer(), g.nextBtn)
	installTab := container.NewTabItem(g.tr("tab.install"),
		container.NewBorder(nil, footer, g.list, nil, container.NewScroll(g.views)))
	g.mgmtTab = container.NewTabItem(g.tr("tab.manage"), g.manage())
	tabs := container.NewAppTabs(installTab, g.mgmtTab)
	tabs.OnSelected = func(ti *container.TabItem) {
		if ti == g.mgmtTab {
			g.refreshStatus()
		}
	}
	logo := canvas.NewImageFromResource(installerIcon)
	logo.FillMode = canvas.ImageFillContain
	logo.SetMinSize(fyne.NewSize(24, 24))
	head := widget.NewCard("", "", container.NewHBox(logo, g.statusLabel, g.errorLabel))
	// Structured error card (title/reason/impact/actions): a failure must
	// always offer a next action, never only a code.
	g.reasonLabel = wrapLabel("")
	g.impactLabel = wrapLabel("")
	g.errorCard = widget.NewCard(g.tr("err.card.title"), "", container.NewVBox(g.reasonLabel, g.impactLabel,
		container.NewHBox(
			widget.NewButton(g.tr("btn.retry"), func() {
				g.hideError()
				if g.retryFn != nil {
					g.retryFn()
				}
			}),
			widget.NewButton(g.tr("btn.copyDiag"), g.copyDiagnostics))))
	g.errorCard.Hide()
	g.logCard = widget.NewCard("Log", "", g.logEntry)
	g.logCard.Hide()
	bottom := container.NewVBox(g.errorCard, g.logCard)
	// NewStack shows its last child, so the initial view must be set
	// explicitly: gotoStep(0) renders step 0 and syncs the sidebar.
	g.gotoStep(0)
	return container.NewBorder(head, bottom, nil, nil, tabs)
}

// stepLabel renders the sidebar row: progress check plus localized title.
func (g *appUI) stepLabel(i int) string {
	title := fmt.Sprintf("%d. %s", i, g.state.Title(i))
	if g.state.Done[i] {
		title += " ✓"
	}
	return title
}

// tr resolves a frozen zh/en string for the wizard language.
func (g *appUI) tr(key string) string { return api.S(g.state.Opts.Lang, key) }

// onSelect jumps only to already-reached steps; forward navigation goes
// through Next so validation stays on the happy path. A rejected jump is
// reported visibly and the sidebar snaps back to the current step.
func (g *appUI) onSelect(i int) {
	if g.busy.Load() {
		g.fail(errors.New(g.tr("err.busy")))
		return
	}
	if i == g.state.Step {
		return
	}
	if !g.state.CanGoto(i) {
		g.errorLabel.SetText(g.tr("nav.locked"))
		g.list.UnselectAll()
		g.list.Select(widget.ListItemID(g.state.Step))
		return
	}
	g.gotoStep(i)
}

func (g *appUI) gotoStep(i int) {
	g.state.Step = i
	g.views.Objects = []fyne.CanvasObject{g.step(i)}
	g.views.Refresh()
	g.statusLabel.SetText(g.state.Title(i))
	g.errorLabel.SetText("")
	if g.errorCard != nil {
		g.errorCard.Hide()
	}
	g.syncProgressUI()
	g.list.UnselectAll()
	g.list.Select(widget.ListItemID(i))
	g.updateNav()
}

// nextStep is the only forward navigation: validate → mark done → advance.
func (g *appUI) nextStep() {
	if g.busy.Load() {
		g.fail(errors.New(g.tr("err.busy")))
		return
	}
	if err := g.state.Advance(); err != nil {
		g.fail(err)
		return
	}
	g.list.Refresh()
	g.gotoStep(g.state.Step)
}

func (g *appUI) backStep() {
	if g.busy.Load() || g.state.Step == 0 {
		return
	}
	_ = g.state.Goto(g.state.Step - 1)
	g.gotoStep(g.state.Step)
}

func (g *appUI) updateNav() {
	if g.state.Step == 0 || g.busy.Load() {
		g.backBtn.Disable()
	} else {
		g.backBtn.Enable()
	}
	if g.state.Step >= StepCount-1 {
		g.nextBtn.Hide()
	} else {
		g.nextBtn.Show()
		g.nextBtn.Enable()
	}
}

// onApplyEvent folds apply events into the progress widgets. Called from the
// stream goroutine; every UI mutation goes through g.ui (fyne main thread).
func (g *appUI) onApplyEvent(ev api.Event) {
	if ev.Step == "" || ev.Step == "apply" {
		return
	}
	g.progMu.Lock()
	switch ev.Phase {
	case "start":
		g.applyCur = ev.Step
		g.applyLast = time.Now()
	case "post":
		if ev.Level != "error" {
			g.applyDone++
		}
		g.applyCur = ""
		g.applyLast = time.Now()
	}
	done, cur, eta := g.progSnapshotLocked()
	g.progMu.Unlock()
	g.ui(func() { g.syncProgress(done, cur, eta) })
}

// progSnapshotLocked derives (done, current, etaSeconds); caller holds progMu.
func (g *appUI) progSnapshotLocked() (int, string, int) {
	remaining := g.applyTotal - g.applyDone
	if remaining < 0 {
		remaining = 0
	}
	eta := 0
	if g.applyTotal > 0 {
		eta = g.state.Plan.EstimatedSeconds * remaining / g.applyTotal
	}
	return g.applyDone, g.applyCur, eta
}

func (g *appUI) etaRemaining() int {
	g.progMu.Lock()
	defer g.progMu.Unlock()
	remaining := g.applyTotal - g.applyDone
	if remaining < 0 {
		remaining = 0
	}
	if g.applyTotal == 0 {
		return 0
	}
	return g.state.Plan.EstimatedSeconds * remaining / g.applyTotal
}

func (g *appUI) planStepTitle(id string) string {
	for _, st := range g.state.Plan.Steps {
		if st.ID == id {
			return st.Title
		}
	}
	return id
}

// syncProgress pushes a progress snapshot into the execute-page widgets.
// Called with progMu released; widgets may not exist until step 7 is built.
func (g *appUI) syncProgress(done int, cur string, eta int) {
	if g.progress == nil {
		return
	}
	if g.applyTotal > 0 {
		g.progress.Max = float64(g.applyTotal)
		g.progress.Value = float64(done)
		g.progress.Refresh()
	}
	if g.mgmtProgress != nil {
		g.mgmtProgress.Max = g.progress.Max
		g.mgmtProgress.Value = g.progress.Value
		g.mgmtProgress.Refresh()
	}
	g.actionLabel.SetText(g.planStepTitle(cur))
	if g.mgmtAction != nil {
		g.mgmtAction.SetText(g.planStepTitle(cur))
	}
	if eta > 0 {
		g.etaLabel.SetText(fmt.Sprintf(g.tr("progress.eta"), eta))
	} else {
		g.etaLabel.SetText("")
	}
}

func (g *appUI) syncProgressUI() {
	g.progMu.Lock()
	done, cur, eta := g.progSnapshotLocked()
	g.progMu.Unlock()
	g.syncProgress(done, cur, eta)
}

// stallWatcher surfaces a "still working" note after 10s without events so
// the operator never stares at a silent bar (waiting psychology).
func (g *appUI) stallWatcher(stop <-chan struct{}) {
	t := time.NewTicker(5 * time.Second)
	defer t.Stop()
	for {
		select {
		case <-stop:
			return
		case <-t.C:
			g.progMu.Lock()
			cur := g.applyCur
			el := int(time.Since(g.applyLast).Seconds())
			g.progMu.Unlock()
			if el < 10 || cur == "" {
				continue
			}
			msg := fmt.Sprintf(g.tr("progress.stall"), g.planStepTitle(cur), el, g.etaRemaining())
			g.ui(func() {
				g.stallLabel.SetText(msg)
				g.stallLabel.Show()
			})
		}
	}
}

// showLog reveals the (disabled but readable) event log.
func (g *appUI) showLog() {
	g.logCard.Show()
	g.logToggle.SetText(g.tr("btn.hideLog"))
}

func (g *appUI) toggleLog() {
	if g.logCard.Visible() {
		g.logCard.Hide()
		g.logToggle.SetText(g.tr("btn.showLog"))
	} else {
		g.showLog()
	}
}

func (g *appUI) hideError() { g.errorCard.Hide() }

// impactText explains what a failure means for the current operation.
func (g *appUI) impactText() string {
	if g.lastOp == "apply" {
		return g.tr("impact.applying")
	}
	return g.tr("impact.generic")
}

// copyDiagnostics puts a support-ready snapshot on the clipboard: version,
// time, wizard step, planHash and the last 20 log lines. No secret values.
func (g *appUI) copyDiagnostics() {
	tail := g.state.Log
	if len(tail) > 20 {
		tail = tail[len(tail)-20:]
	}
	probes := make([]string, 0, len(g.state.Probe))
	for _, r := range g.state.Probe {
		probes = append(probes, fmt.Sprintf("%s %s %s %s", StatusMark(string(r.Status)), r.ID, r.Status, r.Detail))
	}
	diag := fmt.Sprintf("web-lair installer diagnostics\nversion=%s\ntime=%s\nstep=%d\nplanHash=%s\n\nprobes:\n%s\n\nlog (tail %d):\n%s",
		g.state.Version, time.Now().UTC().Format(time.RFC3339), g.state.Step, g.state.Plan.PlanHash,
		strings.Join(probes, "\n"), len(tail), strings.Join(tail, "\n"))
	g.win.Clipboard().SetContent(diag)
	g.done(g.tr("copy.done"))
}

// doctorSecrets reads the operator-owned 0600 secrets file for external
// probes; values stay in memory and never reach the log.
func (g *appUI) doctorSecrets() map[string]string {
	secrets, err := svcprobe.ReadSecrets(g.state.Opts.SecretsFile)
	if err != nil {
		g.log("secrets: " + err.Error())
		return nil
	}
	return secrets
}

// ponytail: primary buttons are ~36px (WCAG AA 24px passes; AAA 44px needs a
// themed button height Fyne 2.8 lacks) — revisit on a Fyne upgrade.

// modeLabel maps a canonical mode to its localized label.
func (g *appUI) modeLabel(v string) string {
	switch v {
	case "external":
		return g.tr("svc.external")
	case "disabled":
		return g.tr("svc.disabled")
	default:
		return g.tr("svc.internal")
	}
}

// modeValue maps a localized label back to the canonical mode value.
func (g *appUI) modeValue(label string) string {
	switch label {
	case g.tr("svc.external"):
		return "external"
	case g.tr("svc.disabled"):
		return "disabled"
	default:
		return "internal"
	}
}

// modeCard renders one external-service card: localized mode select plus
// mode-specific fields rebuilt on change (values persist in State).
func (g *appUI) modeCard(title string, modes []string, get func() string, set func(string),
	fieldsFor func() fyne.CanvasObject) fyne.CanvasObject {
	host := container.NewVBox(fieldsFor())
	// Composite literal, not NewSelect: the constructor seeds the placeholder
	// from Fyne's bundle and lang.L logs a missing-key error for
	// "(Select one)" under zh-Hans on every construction.
	sel := &widget.Select{Options: modes, Selected: get(), OnChanged: func(v string) {
		set(g.modeValue(v))
		host.Objects = []fyne.CanvasObject{fieldsFor()}
		host.Refresh()
	}, PlaceHolder: g.tr("select.placeholder")}
	return widget.NewCard(title, "", container.NewVBox(widget.NewLabel(g.tr("svc.mode")), sel, host))
}

func (g *appUI) pgFields() fyne.CanvasObject {
	s := g.state
	if s.PGMode != "external" {
		return wrapLabel(g.tr("svc.internal.pg"))
	}
	return container.NewVBox(
		textEntry(g.tr("field.pgHost"), s.PGHost, func(v string) { s.PGHost = v }),
		textEntry(g.tr("field.pgPort"), s.PGPort, func(v string) { s.PGPort = v }),
		textEntry(g.tr("field.pgDatabase"), s.PGDatabase, func(v string) { s.PGDatabase = v }),
		textEntry(g.tr("field.pgUser"), s.PGUser, func(v string) { s.PGUser = v }),
		textEntry(g.tr("field.pgSecretRef"), s.PGSecretRef, func(v string) { s.PGSecretRef = v }),
		wrapLabel(g.tr("svc.secretHint")))
}

func (g *appUI) s3Fields() fyne.CanvasObject {
	s := g.state
	if s.S3Mode != "external" {
		return wrapLabel(g.tr("svc.internal.s3"))
	}
	return container.NewVBox(
		textEntry(g.tr("field.s3Endpoint"), s.S3Endpoint, func(v string) { s.S3Endpoint = v }),
		textEntry(g.tr("field.s3Bucket"), s.S3Bucket, func(v string) { s.S3Bucket = v }),
		textEntry(g.tr("field.s3SecretRef"), s.S3SecretRef, func(v string) { s.S3SecretRef = v }),
		wrapLabel(g.tr("svc.secretHint")))
}

func (g *appUI) smtpFields() fyne.CanvasObject {
	s := g.state
	if s.SMTPMode != "external" {
		return wrapLabel(g.tr("svc.smtp.disabled"))
	}
	return container.NewVBox(
		textEntry(g.tr("field.smtpHost"), s.SMTPHost, func(v string) { s.SMTPHost = v }),
		textEntry(g.tr("field.smtpPort"), s.SMTPPort, func(v string) { s.SMTPPort = v }),
		textEntry(g.tr("field.smtpFrom"), s.SMTPFrom, func(v string) { s.SMTPFrom = v }),
		textEntry(g.tr("field.dkimDomain"), s.DKIMDomain, func(v string) { s.DKIMDomain = v }),
		textEntry(g.tr("field.dkimSelector"), s.DKIMSelector, func(v string) { s.DKIMSelector = v }),
		textEntry(g.tr("field.smtpSecretRef"), s.SMTPSecretRef, func(v string) { s.SMTPSecretRef = v }),
		wrapLabel(g.tr("svc.secretHint")))
}

// testExternal probes the services configured external in step 3 using the
// operator's secrets file; internal modes are exercised by install verify.
func (g *appUI) testExternal() {
	g.retryFn = g.testExternal
	g.lastOp = "svc-test"
	g.async(func() {
		if g.state.Opts.SecretsFile == "" {
			g.fail(errors.New(g.tr("err.secretsRequired")))
			return
		}
		g.ui(func() { g.statusLabel.SetText(g.tr("status.svcTest")) })
		secrets, err := svcprobe.ReadSecrets(g.state.Opts.SecretsFile)
		if err != nil {
			g.fail(err)
			return
		}
		rs := svcprobe.For(g.state.Answers().External, os.Getenv,
			func(path string) (string, error) {
				b, rerr := os.ReadFile(path)
				return string(b), rerr
			}, secrets)
		if len(rs) == 0 {
			g.done(g.tr("svc.test.none"))
			g.ui(func() { g.svcResult.SetText(g.tr("svc.test.none")); g.svcResult.Show() })
			return
		}
		lines := make([]string, 0, len(rs))
		failed := false
		for _, r := range rs {
			lines = append(lines, fmt.Sprintf("%s %s: %s", StatusMark(string(r.Status)), r.Probe, r.Detail))
			if r.Status == "fail" {
				failed = true
			}
		}
		out := strings.Join(lines, "\n")
		g.log(out)
		g.ui(func() {
			g.svcResult.SetText(out)
			g.svcResult.Show()
			if failed {
				g.errorCard.Show()
				g.reasonLabel.SetText(g.tr("svc.test.fail"))
				g.impactLabel.SetText(g.tr("impact.generic"))
			} else {
				g.errorCard.Hide()
			}
		})
		if failed {
			g.fail(errors.New(g.tr("svc.test.fail")))
		} else {
			g.done(g.tr("svc.test.pass"))
		}
	})
}

// topologyHintText explains what each edge topology does to ports/TLS so
// the choice is self-descriptive (ISO 9241-110 self-descriptiveness).
func (g *appUI) topologyHintText(mode string) string {
	switch mode {
	case "cloudflare":
		return g.tr("topo.hint.cloudflare")
	case "nat":
		return g.tr("topo.hint.nat")
	case "existing":
		return g.tr("topo.hint.existing")
	default:
		return g.tr("topo.hint.direct")
	}
}

// asyncReceipt loads install-report/v1 (names only) for the handoff page.
func (g *appUI) asyncReceipt() {
	g.retryFn = g.asyncReceipt
	g.lastOp = "receipt"
	g.async(func() {
		args := []string{g.state.Opts.CorePath, "receipt", "--data-dir", g.state.DataDir, "--json"}
		out, err := g.pkexecOutput(args)
		if err != nil && len(strings.TrimSpace(string(out))) == 0 {
			g.fail(g.state.PolkitHint(err))
			return
		}
		var r struct {
			ImageDigest    string               `json:"imageDigest"`
			PlanHash       string               `json:"planHash"`
			SecretRecovery []api.SecretRecovery `json:"secretRecovery"`
		}
		text := strings.TrimSpace(string(out))
		if jerr := json.Unmarshal([]byte(text), &r); jerr != nil {
			g.fail(fmt.Errorf("%s: %s", g.tr("status.error"), text))
			return
		}
		lines := []string{fmt.Sprintf("%s %s", g.tr("plan.image"), r.ImageDigest),
			fmt.Sprintf("planHash %s", r.PlanHash)}
		for _, sr := range r.SecretRecovery {
			lines = append(lines, fmt.Sprintf("%s %s -> %s", g.tr("handoff.secret"), sr.Name, sr.Path))
		}
		body := strings.Join(lines, "\n")
		g.log(body)
		g.ui(func() {
			g.receiptLabel.SetText(body)
			g.receiptLabel.Show()
			g.state.ReceiptText = body
			g.statusLabel.SetText(g.tr("status.receiptDone"))
		})
	})
}

// appImageOf finds the pulled app image reference recorded by the plan.
func appImageOf(p api.Plan) string {
	for _, st := range p.Steps {
		if st.ID == "S2-app" && st.Image != "" {
			return st.Image
		}
	}
	return ""
}

// pathEntry is a path field with a native folder picker on its right.
func (g *appUI) pathEntry(label, value string, setter func(string)) fyne.CanvasObject {
	e := widget.NewEntry()
	e.SetText(value)
	e.OnChanged = setter
	pick := widget.NewButton(g.tr("btn.browse"), func() {
		dialog.NewFolderOpen(func(u fyne.ListableURI, err error) {
			if err != nil || u == nil {
				return
			}
			path := u.Path()
			setter(path)
			e.SetText(path)
		}, g.win)
	})
	return container.NewVBox(widget.NewLabel(label),
		container.NewBorder(nil, nil, nil, pick, e))
}

// floorLayout keeps the window operable on tiny / low-resolution screens.
// Fyne takes the root content's MinSize as the window minimum, so returning
// the 370×270 floor here prevents a shrink that would clip the sidebar or
// footer; Layout just fills whatever the window actually gives us.
type floorLayout struct {
	w, h  float32
	win   fyne.Window
	shown bool // set right before ShowAndRun; avoids snapping during initial layout
}

func (f *floorLayout) MinSize(objects []fyne.CanvasObject) fyne.Size {
	s := fyne.NewSize(f.w, f.h)
	for _, o := range objects {
		s = s.Max(o.MinSize())
	}
	return s
}

// Layout fills the window and snaps it back to the floor when the operator
// drags below it. Fyne 2.8 only re-applies MinSize when it *changes* and
// sends no PMinSize hint to the WM, so this is the only in-app enforcement.
func (f *floorLayout) Layout(objects []fyne.CanvasObject, size fyne.Size) {
	if f.shown && f.win != nil && size.Width > 0 && size.Height > 0 &&
		(size.Width < f.w || size.Height < f.h) {
		fyne.Do(func() { f.win.Resize(fyne.NewSize(f.w, f.h)) })
	}
	for _, o := range objects {
		o.Resize(size)
	}
}

// wrapLabel returns a label that never expands the window: long text
// (plan hash, probe results, verify JSON) wraps at the available width.
func wrapLabel(text string) *widget.Label {
	l := widget.NewLabel(text)
	l.Wrapping = fyne.TextWrapWord
	return l
}

func textEntry(label, value string, setter func(string)) fyne.CanvasObject {
	e := widget.NewEntry()
	e.SetText(value)
	e.OnChanged = setter
	return container.NewVBox(widget.NewLabel(label), e)
}

func (g *appUI) step(i int) fyne.CanvasObject {
	s := g.state
	switch i {
	case 0:
		if len(s.Probe) == 0 {
			return widget.NewCard(g.state.Title(0), "", container.NewVBox(
				wrapLabel(g.tr("info.preflight.empty")),
				widget.NewButton(g.tr("btn.doctor"), g.asyncDoctor)))
		}
		p, w, f := ProbeCounts(s.Probe)
		summary := wrapLabel(fmt.Sprintf("%d %s / %d %s / %d %s",
			p, g.tr("status.pass"), w, g.tr("status.warn"), f, g.tr("status.fail")))
		box := container.NewVBox(summary)
		for _, r := range s.Probe {
			box.Add(wrapLabel(fmt.Sprintf("%s %s %s", StatusMark(string(r.Status)), r.ID, r.Detail)))
			if r.Fix != "" {
				box.Add(wrapLabel("  ↳ " + r.Fix))
			}
		}
		if w > 0 && f == 0 {
			ack := widget.NewCheck(g.tr("pf.ack"), func(v bool) { s.WarningsAcked = v })
			ack.SetChecked(s.WarningsAcked)
			box.Add(ack)
		}
		if f > 0 {
			box.Add(wrapLabel(g.tr("pf.failBlock")))
		}
		box.Add(widget.NewButton(g.tr("btn.doctor"), g.asyncDoctor))
		sub := ""
		if !s.ProbeAt.IsZero() {
			sub = g.tr("pf.lastRun") + " " + s.ProbeAt.Format("15:04:05")
		}
		return widget.NewCard(g.state.Title(0), sub, box)
	case 1:
		return widget.NewCard(g.state.Title(1), "", container.NewVBox(
			g.pathEntry(g.tr("field.appDir"), s.AppDir, func(v string) { s.AppDir = v }),
			g.pathEntry(g.tr("field.dataDir"), s.DataDir, func(v string) { s.DataDir = v }),
			g.pathEntry(g.tr("field.backupDir"), s.BackupDir, func(v string) { s.BackupDir = v })))
	case 2:
		box := container.NewVBox()
		for _, c := range s.Components {
			id := c.ID
			box.Add(widget.NewCheck(id, func(v bool) { s.Selected[id] = v }))
			box.Objects[len(box.Objects)-1].(*widget.Check).SetChecked(s.Selected[id])
		}
		return widget.NewCard(g.state.Title(2), g.tr("step2.hint"), box)
	case 3:
		svc := container.NewVBox(
			g.modeCard("PostgreSQL", []string{g.tr("svc.internal"), g.tr("svc.external")},
				func() string { return g.modeLabel(s.PGMode) },
				func(v string) { s.PGMode = g.modeValue(v) },
				func() fyne.CanvasObject { return g.pgFields() }),
			g.modeCard("S3 / RustFS", []string{g.tr("svc.internal"), g.tr("svc.external")},
				func() string { return g.modeLabel(s.S3Mode) },
				func(v string) { s.S3Mode = g.modeValue(v) },
				func() fyne.CanvasObject { return g.s3Fields() }),
			g.modeCard("SMTP", []string{g.tr("svc.external"), g.tr("svc.disabled")},
				func() string { return g.modeLabel(s.SMTPMode) },
				func(v string) { s.SMTPMode = g.modeValue(v) },
				func() fyne.CanvasObject { return g.smtpFields() }))
		g.svcResult = wrapLabel("")
		g.secretsEntry = widget.NewEntry()
		g.secretsEntry.SetText(s.Opts.SecretsFile)
		g.secretsEntry.OnChanged = func(v string) { s.Opts.SecretsFile = v }
		pick := widget.NewButton(g.tr("btn.browse"), func() {
			dialog.NewFileOpen(func(r fyne.URIReadCloser, err error) {
				if err != nil || r == nil {
					return
				}
				path := r.URI().Path()
				r.Close()
				s.Opts.SecretsFile = path
				g.secretsEntry.SetText(path)
			}, g.win)
		})
		secretsRow := container.NewVBox(widget.NewLabel(g.tr("field.secretsFile")),
			container.NewBorder(nil, nil, nil, pick, g.secretsEntry),
			wrapLabel(g.tr("svc.secretHint")))
		return widget.NewCard(g.state.Title(3), g.tr("step3.hint"), container.NewVBox(svc,
			secretsRow,
			widget.NewButton(g.tr("svc.test"), g.testExternal),
			g.svcResult))
	case 4:
		// Prototype-restored per-key cards: each Answers key gets a label,
		// usage hint and (when applicable) an actionable link; the flat
		// KEY=VALUE string stays the wire format. Sensitive keys never enter
		// this map - they travel via the 0600 secrets file (guide below).
		m, _ := parseIntegrationEnv(s.Integrations)
		set := func(key, v string) {
			cur, err := parseIntegrationEnv(s.Integrations)
			if err != nil {
				cur = map[string]string{}
			}
			if strings.TrimSpace(v) == "" {
				delete(cur, key)
			} else {
				cur[key] = v
			}
			keys := make([]string, 0, len(cur))
			for k := range cur {
				keys = append(keys, k)
			}
			sort.Strings(keys)
			parts := make([]string, 0, len(cur))
			for _, k := range keys {
				parts = append(parts, k+"="+cur[k])
			}
			s.Integrations = strings.Join(parts, ", ")
		}
		field := func(key string) *widget.Entry {
			e := widget.NewEntry()
			e.SetText(m[key])
			e.SetPlaceHolder(g.tr("integration.placeholder"))
			e.OnChanged = func(v string) { set(key, v) }
			return e
		}
		link := func(text, raw string) fyne.CanvasObject {
			u, err := url.Parse(raw)
			if err != nil {
				return widget.NewLabel(raw)
			}
			return widget.NewHyperlink(text, u)
		}
		card := func(label string, body ...fyne.CanvasObject) fyne.CanvasObject {
			return container.NewVBox(append([]fyne.CanvasObject{widget.NewLabel(label)}, body...)...)
		}
		box := container.NewVBox(
			card(g.tr("integ.github.label"), field("GITHUB_CLIENT_ID"),
				wrapLabel(g.tr("integ.github.hint")),
				link(g.tr("integ.getLink"), "https://github.com/settings/developers")),
			card(g.tr("integ.tailscale.label"), field("TAILSCALE_OWNER_LOGINS"),
				wrapLabel(g.tr("integ.tailscale.hint"))),
			card(g.tr("integ.ai.label"), field("AI_ALLOW_PRIVATE_HOSTS"),
				wrapLabel(g.tr("integ.ai.hint"))),
			card(g.tr("integ.bark.label"), field("BARK_SERVER_URL"),
				wrapLabel(g.tr("integ.bark.hint")),
				link(g.tr("integ.getLink"), "https://bark.day.app")),
			wrapLabel(g.tr("integration.secrets")),
			wrapLabel(g.tr("integ.secretsGuide")))
		return widget.NewCard(g.state.Title(4), g.tr("integration.hint"), box)
	case 5:
		top := &widget.Select{Options: []string{"direct", "cloudflare", "nat", "existing"},
			OnChanged: func(v string) {
				s.EdgeTopology = v
				if g.topoHint != nil {
					g.topoHint.SetText(g.topologyHintText(v))
				}
			}, PlaceHolder: g.tr("select.placeholder")}
		top.SetSelected(s.EdgeTopology)
		g.topoHint = wrapLabel(g.topologyHintText(s.EdgeTopology))
		check := widget.NewButton(g.tr("btn.checkNet"), func() { g.asyncDoctor() })
		return widget.NewCard(g.state.Title(5), g.tr("step5.hint"), container.NewVBox(
			textEntry(g.tr("field.domain"), s.Domain, func(v string) { s.Domain = v }),
			textEntry(g.tr("field.acmeEmail"), s.ACMEEmail, func(v string) { s.ACMEEmail = v }),
			textEntry(g.tr("field.origin"), s.Origin, func(v string) { s.Origin = v }),
			container.NewVBox(widget.NewLabel(g.tr("domain.topology")), top),
			g.topoHint, check))
	case 6:
		if g.planStepsLabel == nil {
			g.planStepsLabel = wrapLabel("")
		}
		if g.planSummaryText == nil {
			g.planSummaryText = wrapLabel("")
		}
		return widget.NewCard(g.state.Title(6), "", container.NewVBox(g.planLabel,
			g.planSummaryText, g.planStepsLabel,
			widget.NewButton(g.tr("btn.plan"), g.asyncPlan)))
	case 7:
		g.applyBtn = widget.NewButton(g.tr("btn.apply")+" (pkexec)", g.asyncApply)
		g.applyBtn.Importance = widget.HighImportance
		g.progress = widget.NewProgressBar()
		g.actionLabel = wrapLabel("")
		g.etaLabel = wrapLabel("")
		g.stallLabel = wrapLabel("")
		g.stallLabel.Hide()
		return widget.NewCard(g.state.Title(7), g.tr("step7.hint"), container.NewVBox(g.applyBtn,
			g.progress, g.actionLabel, g.etaLabel, g.stallLabel,
			widget.NewButton(g.tr("btn.pause"), g.pauseApply),
			widget.NewButton(g.tr("btn.abort"), g.abortApply)))
	case 8:
		return widget.NewCard(g.state.Title(8), "", container.NewVBox(g.verifyLabel, widget.NewButton(g.tr("btn.verify"), g.asyncVerify)))
	case 9:
		url := strings.TrimSuffix(s.Origin, "/") + "/admin/setup"
		g.receiptLabel = wrapLabel(s.ReceiptText)
		if s.ReceiptText == "" {
			g.receiptLabel.Hide()
		}
		return widget.NewCard(g.state.Title(9), g.tr("step9.hint"), container.NewVBox(
			g.receiptLabel,
			container.NewHBox(
				widget.NewButton(g.tr("btn.receipt"), g.asyncReceipt),
				widget.NewButton(g.tr("btn.collect"), func() { g.asyncCore("collect") })),
			wrapLabel(url)))
	default:
		return widget.NewLabel("")
	}
}

func probeText(rs []probe.Result) string {
	lines := make([]string, 0, len(rs))
	for _, r := range rs {
		lines = append(lines, fmt.Sprintf("%s %s %s %s", r.ID, r.Status, r.Code, r.Detail))
	}
	return strings.Join(lines, "\n")
}

// repairCodes are the doctor/repair checks the GUI can drive end to end.
// disk-almost-full and mail-unavailable stay CLI-manual (report-only).
func (g *appUI) repairCodes() []string {
	return []string{
		"app-not-ready", "migration-missing", "storage-probe-fail", "valkey-unreachable",
		"env-missing-key", "caddy-cert-fail", "backup-stale", "verify-fail",
		"data-dir-not-writable", "docker-ce-conflict", "regen-setup-token",
	}
}

func (g *appUI) manage() fyne.CanvasObject {
	g.mgmtStatus = wrapLabel(g.tr("mgmt.status.empty"))
	g.mgmtProgress = widget.NewProgressBar()
	g.mgmtAction = wrapLabel("")
	g.mgmtRepair = &widget.Select{Options: g.repairCodes(), OnChanged: func(string) {}, PlaceHolder: g.tr("select.placeholder")}
	g.mgmtRepair.PlaceHolder = g.tr("mgmt.repair.label")

	refresh := widget.NewButton(g.tr("btn.refresh"), g.refreshStatus)
	statusCard := widget.NewCard(g.tr("mgmt.state"), "", container.NewVBox(g.mgmtStatus, refresh))

	progressCard := widget.NewCard(g.tr("mgmt.progress.title"), "",
		container.NewVBox(g.mgmtProgress, g.mgmtAction))

	maintenance := widget.NewCard(g.tr("manage.title"), g.tr("manage.hint"), container.NewVBox(
		widget.NewButton(g.tr("btn.doctor"), func() { g.asyncCore("doctor") }),
		widget.NewButton(g.tr("btn.verify"), g.asyncVerify),
		widget.NewButton(g.tr("btn.collect"), func() { g.asyncCore("collect") }),
		widget.NewButton(g.tr("btn.reconfigure"), g.startReconfigure),
		container.NewHBox(g.mgmtRepair,
			widget.NewButton(g.tr("btn.preview"), g.mgmtRepairPreview)),
		widget.NewButton(g.tr("btn.uninstall"), g.confirmUninstall),
	))

	reserved := widget.NewCard(g.tr("mgmt.reserved.title"), "", container.NewVBox(
		wrapLabel(g.tr("mgmt.reserved.upgrade")),
		wrapLabel(g.tr("mgmt.reserved.rollback")),
		wrapLabel(g.tr("mgmt.reserved.restore"))))

	return container.NewScroll(container.NewVBox(statusCard, progressCard, maintenance, reserved))
}

// refreshStatus loads state.json via pkexec and renders the summary card.
func (g *appUI) refreshStatus() {
	g.retryFn = g.refreshStatus
	g.lastOp = "status"
	g.async(func() {
		args := []string{g.state.Opts.CorePath, "status", "--data-dir", g.state.DataDir, "--json"}
		out, err := g.pkexecOutput(args)
		if err != nil {
			g.fail(g.state.PolkitHint(err))
			return
		}
		var st api.State
		if jerr := json.Unmarshal([]byte(strings.TrimSpace(string(out))), &st); jerr != nil {
			g.fail(fmt.Errorf("%s: %s", g.tr("status.error"), strings.TrimSpace(string(out))))
			return
		}
		text := fmt.Sprintf("%s\ninstallId=%s\nimage=%s\nplanHash=%s",
			st.State, st.InstallID, st.ImageDigest, st.PlanHash)
		g.ui(func() { g.mgmtStatus.SetText(text) })
		g.done(g.tr("status.statusDone"))
	})
}

// startReconfigure flips apply into reconfigure mode and jumps to the plan
// preview step; the wizard stays the single configuration surface.
func (g *appUI) startReconfigure() {
	g.mgmtReconf = true
	g.gotoStep(6)
}

func (g *appUI) mgmtRepairPreview() {
	code := g.mgmtRepair.Selected
	if code == "" {
		g.fail(errors.New(g.tr("mgmt.repair.label")))
		return
	}
	destructive := code == "data-dir-not-writable" || code == "docker-ce-conflict"
	extra := []string{"--check", code, "--confirm"}
	g.mgmtPreview("repair", extra, destructive)
}

func (g *appUI) confirmUninstall() {
	g.mgmtPreview("uninstall", []string{"--confirm"}, true)
}

// mgmtPreview derives a lifecycle plan under pkexec (state is root-owned),
// then asks for confirmation with a human-readable summary before apply.
func (g *appUI) mgmtPreview(op string, extra []string, destructive bool) {
	g.retryFn = func() { g.mgmtPreview(op, extra, destructive) }
	g.lastOp = op + "-preview"
	g.async(func() {
		answers, err := g.saveAnswers()
		if err != nil {
			g.fail(err)
			return
		}
		args := MgmtPreviewArgs(g.state.Opts.CorePath, g.state.AppDir, answers,
			g.state.DataDir, extra)
		if g.state.Opts.ImageTag != "" {
			args = append(args, "--image-tag", g.state.Opts.ImageTag)
		}
		out, err := g.pkexecOutput(args)
		if err != nil {
			g.fail(g.state.PolkitHint(err))
			return
		}
		var p api.Plan
		if jerr := json.Unmarshal([]byte(strings.TrimSpace(string(out))), &p); jerr != nil || p.PlanHash == "" {
			g.fail(fmt.Errorf("%s: %s", g.tr("status.error"), strings.TrimSpace(string(out))))
			return
		}
		g.mgmtPlan = p
		g.applyTotal = len(p.Steps)
		g.applyDone = 0
		g.ui(func() { g.syncProgressUI() })
		g.log(fmt.Sprintf("%s plan %s (%d steps)", op, p.PlanHash, len(p.Steps)))
		title := g.mgmtTitle(op)
		dialog.NewCustomConfirm(title, g.tr("btn.applyNow"), g.tr("btn.cancel"),
			wrapLabel(planSummary(p)), func(ok bool) {
				if ok {
					g.mgmtApply(op, extra, p, destructive, false)
				}
			}, g.win).Show()
	})
}

// mgmtApply runs the confirmed lifecycle apply with the same event stream,
// progress widgets and error card as the install path.
func (g *appUI) mgmtApply(op string, extra []string, p api.Plan, coreConfirm, askDialog bool) {
	g.retryFn = func() { g.mgmtApply(op, extra, p, coreConfirm, false) }
	g.lastOp = "mgmt-" + op
	run := func() {
		g.async(func() {
			answers, err := g.saveAnswers()
			if err != nil {
				g.fail(err)
				return
			}
			args := MgmtApplyArgs(g.state.Opts.CorePath, g.state.AppDir, answers,
				g.state.DataDir, g.state.Opts.ControlDir, g.state.Opts.SecretsFile,
				op, p, extra, coreConfirm, true)
			if g.state.Opts.ImageTag != "" {
				args = append(args, "--image-tag", g.state.Opts.ImageTag)
			}
			if runtime.GOOS == "linux" {
				args = append([]string{"pkexec"}, args...)
			}
			g.applyTotal = len(p.Steps)
			g.applyDone = 0
			g.progMu.Lock()
			g.applyLast = time.Now()
			g.progMu.Unlock()
			g.ui(func() {
				g.statusLabel.SetText(g.tr("status.applying"))
				g.syncProgress(0, "", p.EstimatedSeconds)
			})
			if err := g.streamCommand(args, g.onApplyEvent); err != nil {
				g.fail(g.state.PolkitHint(fmt.Errorf("%s: %w", op, err)))
				return
			}
			g.done(fmt.Sprintf("%s: %s", op, g.tr("status.applyDone")))
		})
	}
	if askDialog {
		title := g.mgmtTitle(op)
		dialog.NewCustomConfirm(title, g.tr("btn.applyNow"), g.tr("btn.cancel"),
			wrapLabel(planSummary(p)), func(ok bool) {
				if ok {
					run()
				}
			}, g.win).Show()
		return
	}
	run()
}

// pkexecOutput runs a core command under pkexec on Linux and returns its
// combined output; errors surface through the caller's parse/parse-fail path
// so core-provided JSON errors stay visible.
func (g *appUI) pkexecOutput(args []string) ([]byte, error) {
	if runtime.GOOS == "linux" {
		args = append([]string{"pkexec"}, args...)
	}
	cmd := exec.Command(args[0], args[1:]...)
	return cmd.CombinedOutput()
}

func planSummary(p api.Plan) string {
	lines := []string{fmt.Sprintf("planHash %s", p.PlanHash)}
	for _, st := range p.Steps {
		mark := ""
		if st.Destructive {
			mark = " ⚠"
		}
		lines = append(lines, fmt.Sprintf("%s %s%s", st.ID, st.Title, mark))
	}
	return strings.Join(lines, "\n")
}

// mgmtTitle maps an op to its localized action name for dialogs.
func (g *appUI) mgmtTitle(op string) string {
	if v := g.tr("btn." + op); v != "btn."+op {
		return v
	}
	return op
}

func (g *appUI) runCore(op string) error {
	var args []string
	switch op {
	case "status":
		args = []string{g.state.Opts.CorePath, op, "--data-dir", g.state.DataDir, "--json"}
	case "doctor":
		args = []string{g.state.Opts.CorePath, op, "--app-dir", g.state.AppDir,
			"--data-dir", g.state.DataDir, "--json"}
		if g.answersPath != "" {
			args = append(args, "--answers", g.answersPath)
		}
	case "collect":
		args = []string{g.state.Opts.CorePath, op, "--app-dir", g.state.AppDir,
			"--data-dir", g.state.DataDir,
			"--out", filepath.Join(os.TempDir(), "web-lair-support-gui.zip")}
	default:
		args = []string{g.state.Opts.CorePath, op, "--app-dir", g.state.AppDir, "--json"}
	}
	if runtime.GOOS == "linux" {
		args = append([]string{"pkexec"}, args...)
	}
	cmd := exec.Command(args[0], args[1:]...)
	b, err := cmd.CombinedOutput()
	for _, line := range strings.Split(strings.TrimSpace(string(b)), "\n") {
		if line != "" {
			g.log(line)
		}
	}
	return err
}

func (g *appUI) asyncCore(op string) {
	g.async(func() {
		g.ui(func() { g.statusLabel.SetText(g.tr("status." + op)) })
		if err := g.runCore(op); err != nil {
			g.fail(g.state.PolkitHint(fmt.Errorf("%s: %w", op, err)))
			return
		}
		switch op {
		case "doctor":
			g.done(g.tr("status.doctorDone"))
		case "collect":
			g.done(g.tr("status.collectDone"))
		case "status":
			g.done(g.tr("status.statusDone"))
		default:
			g.done(op + " complete")
		}
	})
}

func (g *appUI) asyncDoctor() {
	g.retryFn = g.asyncDoctor
	g.lastOp = "doctor"
	g.async(func() {
		g.ui(func() { g.statusLabel.SetText(g.tr("status.doctor")) })
		rs := doctor.Run(context.Background(), doctor.Input{
			Host: probe.RealHost(g.state.AppDir), Contract: g.contract,
			Opts:   probe.Opts{AppDir: g.state.AppDir, DataDir: g.state.DataDir, Domain: g.state.Domain, Topology: g.state.EdgeTopology},
			AppDir: g.state.AppDir, DataDir: g.state.DataDir, External: g.state.Answers().External,
			Secrets: g.doctorSecrets(),
			ReadFile: func(path string) (string, error) {
				b, err := os.ReadFile(path)
				return string(b), err
			},
		})
		// Pre-flight (step 0) shows host probes (PF-*) only; DR-* checks
		// (env keys / state.json) are post-install health checks that make
		// no sense before apply has ever run on a fresh host.
		var hostProbes []probe.Result
		for _, r := range rs {
			if strings.HasPrefix(r.ID, "PF-") {
				hostProbes = append(hostProbes, r)
			}
		}
		g.state.Probe = hostProbes
		g.state.ProbeAt = time.Now()
		g.state.WarningsAcked = false
		g.ui(func() {
			// DNS/port checks also run from step 5; rebuild the CURRENT step
			// or the pane would jump back to the pre-flight page.
			g.views.Objects = []fyne.CanvasObject{g.step(g.state.Step)}
			g.views.Refresh()
			g.statusLabel.SetText(g.tr("status.doctorDone"))
		})
	})
}

func (g *appUI) asyncPlan() {
	g.retryFn = g.asyncPlan
	g.lastOp = "plan"
	g.async(func() {
		g.ui(func() { g.statusLabel.SetText(g.tr("status.planning")) })
		tag := g.state.Version
		if g.state.Opts.ImageTag != "" {
			tag = g.state.Opts.ImageTag
		}
		b := plan.Builder{Components: g.cs, Contract: g.contract, ImageTag: tag}
		p, err := b.Build(g.state.Answers(), "gui")
		if err != nil {
			g.fail(err)
			return
		}
		g.state.Plan = p
		g.state.HasPlan = true
		g.log(fmt.Sprintf("plan %s has %d steps", p.PlanHash, len(p.Steps)))
		lines := make([]string, 0, len(p.Steps))
		for _, st := range p.Steps {
			mark := ""
			if st.Destructive {
				mark = " ⚠"
			}
			lines = append(lines, fmt.Sprintf("%s %s (~%ds)%s", st.ID, st.Title, st.EstimatedSeconds, mark))
		}
		a := g.state.Answers()
		refs := []string{}
		if a.External.Postgres.Mode == "external" {
			refs = append(refs, a.External.Postgres.SecretRef)
		}
		if a.External.S3.Mode == "external" {
			refs = append(refs, "RUSTFS_ACCESS_KEY", a.External.S3.SecretRef)
		}
		if a.External.SMTP.Mode == "external" {
			refs = append(refs, a.External.SMTP.SecretRef)
		}
		summary := fmt.Sprintf("%s=%s\n%s=%s\n%s=%s\n%s=%s\n%s=%s\n%s=%s",
			g.tr("field.appDir"), g.state.AppDir,
			g.tr("field.dataDir"), g.state.DataDir,
			g.tr("domain.topology"), a.Domain.Topology,
			g.tr("plan.components"), strings.Join(a.Components, ","),
			g.tr("plan.image"), appImageOf(p),
			g.tr("plan.secretRefs"), strings.Join(refs, ","))
		stepsText := strings.Join(lines, "\n")
		g.ui(func() {
			g.planLabel.SetText(fmt.Sprintf("%s\n%d %s, %s %d %s",
				p.PlanHash, len(p.Steps), g.tr("plan.steps"), g.tr("plan.etaWord"), p.EstimatedSeconds, g.tr("plan.seconds")))
			g.planStepsLabel.SetText(stepsText)
			g.planSummaryText.SetText(summary)
			g.statusLabel.SetText(g.tr("status.planReady"))
			// A new plan must be re-applied and re-verified (hash-pinned lifecycle).
			g.state.ApplyOK = false
			g.state.VerifyOK = false
		})
	})
}

func (g *appUI) saveAnswers() (string, error) {
	if g.answersPath != "" {
		return g.answersPath, nil
	}
	f, err := os.CreateTemp("", "web-lair-answers-*.json")
	if err != nil {
		return "", err
	}
	g.answersPath = f.Name()
	if err := f.Chmod(0o600); err != nil {
		f.Close()
		return "", err
	}
	b, _ := json.MarshalIndent(g.state.Answers(), "", "  ")
	if _, err := f.WriteString(string(b) + "\n"); err != nil {
		f.Close()
		return "", err
	}
	return g.answersPath, f.Close()
}

func (g *appUI) asyncApply() {
	g.retryFn = g.asyncApply
	g.lastOp = "apply"
	g.async(func() {
		if !g.state.HasPlan {
			g.fail(errors.New(g.tr("err.noPlan")))
			return
		}
		g.applyTotal = len(g.state.Plan.Steps)
		g.applyDone = 0
		g.progMu.Lock()
		g.applyLast = time.Now()
		g.progMu.Unlock()
		stopStall := make(chan struct{})
		defer close(stopStall)
		go g.stallWatcher(stopStall)
		g.state.ApplyOK = false
		g.ui(func() {
			g.applyBtn.Disable()
			g.statusLabel.SetText(g.tr("status.applying"))
			g.stallLabel.Hide()
			g.syncProgress(0, "", g.state.Plan.EstimatedSeconds)
		})
		answers, err := g.saveAnswers()
		if err != nil {
			g.fail(err)
			return
		}
		if g.state.Opts.ControlDir != "" {
			if err := os.MkdirAll(g.state.Opts.ControlDir, 0o700); err != nil {
				g.fail(err)
				return
			}
		}
		op := "install"
		if g.mgmtReconf {
			op = "reconfigure"
		}
		args := []string{g.state.Opts.CorePath, "apply", "--op", op,
			"--app-dir", g.state.AppDir,
			"--answers", answers,
			"--expect-plan-hash", g.state.Plan.PlanHash,
			"--data-dir", g.state.DataDir,
			"--control-dir", g.state.Opts.ControlDir,
			"--json"}
		if g.state.Opts.SecretsFile != "" {
			args = append(args, "--secrets-file", g.state.Opts.SecretsFile)
		}
		// The core re-derives the plan from the same flags; without this the
		// re-derivation uses its build version and the hash check refuses.
		if g.state.Opts.ImageTag != "" {
			args = append(args, "--image-tag", g.state.Opts.ImageTag)
		}
		if runtime.GOOS == "linux" {
			args = append([]string{"pkexec"}, args...)
		}
		if err := g.streamCommand(args, g.onApplyEvent); err != nil {
			g.fail(g.state.PolkitHint(fmt.Errorf("apply: %w", err)))
			return
		}
		if op == "reconfigure" {
			g.mgmtReconf = false
		}
		// Persist the answers so CLI verify/re-apply can reuse the exact
		// input without re-entering the wizard.
		if g.state.Opts.ControlDir != "" && answers != "" {
			_ = os.MkdirAll(g.state.Opts.ControlDir, 0o700)
			if b, rerr := os.ReadFile(answers); rerr == nil {
				_ = os.WriteFile(filepath.Join(g.state.Opts.ControlDir, "answers.json"), b, 0o600)
			}
		}
		g.state.ApplyOK = true
		g.done(g.tr("status.applyDone"))
	})
}

func (g *appUI) streamCommand(argv []string, onEvent func(api.Event)) error {
	cmd := exec.Command(argv[0], argv[1:]...)
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return err
	}
	cmd.Stderr = cmd.Stdout
	if err := cmd.Start(); err != nil {
		return err
	}
	sc := bufio.NewScanner(stdout)
	sc.Buffer(make([]byte, 0, 64*1024), 1024*1024)
	for sc.Scan() {
		line := sc.Text()
		var ev api.Event
		if json.Unmarshal([]byte(line), &ev) == nil && ev.Step != "" {
			line = fmt.Sprintf("[%s] %s %s", ev.Step, ev.Phase, ev.Msg)
			if onEvent != nil {
				onEvent(ev)
			}
		}
		g.log(line)
	}
	if err := sc.Err(); err != nil {
		_ = cmd.Wait()
		return err
	}
	return cmd.Wait()
}

func (g *appUI) controlPath(name string) string {
	return filepath.Join(g.state.Opts.ControlDir, name)
}

func (g *appUI) pauseApply() {
	if g.state.Opts.ControlDir == "" {
		g.fail(errors.New("control dir is required for pause"))
		return
	}
	if err := os.MkdirAll(g.state.Opts.ControlDir, 0o700); err != nil {
		g.fail(err)
		return
	}
	if err := os.WriteFile(g.controlPath("pause"), []byte("1"), 0o600); err != nil {
		g.fail(err)
		return
	}
	g.done(g.tr("exec.paused"))
}

func (g *appUI) abortApply() {
	if g.state.Opts.ControlDir == "" {
		g.fail(errors.New("control dir is required for abort"))
		return
	}
	if err := os.MkdirAll(g.state.Opts.ControlDir, 0o700); err != nil {
		g.fail(err)
		return
	}
	if err := os.WriteFile(g.controlPath("abort"), []byte("1"), 0o600); err != nil {
		g.fail(err)
		return
	}
	g.done(g.tr("exec.abort"))
}

func (g *appUI) asyncVerify() {
	g.retryFn = g.asyncVerify
	g.lastOp = "verify"
	g.async(func() {
		g.state.VerifyOK = false
		g.ui(func() {
			g.verifyLabel.SetText(g.tr("status.verifying"))
			g.statusLabel.SetText(g.tr("status.verifying"))
		})
		answers, err := g.saveAnswers()
		if err != nil {
			g.fail(err)
			return
		}
		args := []string{g.state.Opts.CorePath, "verify", "--app-dir", g.state.AppDir,
			"--data-dir", g.state.DataDir, "--answers", answers, "--json"}
		if runtime.GOOS == "linux" {
			// state.json is root 0600: verify needs privileges like status.
			args = append([]string{"pkexec"}, args...)
		}
		cmd := exec.Command(args[0], args[1:]...)
		b, err := cmd.CombinedOutput()
		text := strings.TrimSpace(string(b))
		if text != "" {
			g.log(text)
		}
		if err != nil && text == "" {
			g.fail(g.state.PolkitHint(err))
			return
		}
		var v api.Verify
		structured := json.Unmarshal([]byte(text), &v) == nil && len(v.Items) > 0
		g.ui(func() {
			if structured {
				g.verifyLabel.SetText(g.state.RenderVerify(v))
			} else {
				g.verifyLabel.SetText(text)
			}
			if err != nil {
				g.statusLabel.SetText(g.tr("status.verifyFail"))
			} else {
				g.state.VerifyOK = true
				g.statusLabel.SetText(g.tr("status.verifyPass"))
			}
		})
	})
}
