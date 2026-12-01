package engine

import (
	"context"
	"strings"
	"testing"

	"web-lair/installer/internal/api"
	"web-lair/installer/internal/lifecycle"
	"web-lair/installer/internal/plan"
)

// lifecycle ops run ON an installed install; install ops must NOT.
func TestOpGates(t *testing.T) {
	okRunner := func(ctx context.Context, p api.Plan, emit func(api.Event)) int { return api.ExitOK }
	newTr := func(t *testing.T, op string) *Transport {
		cs, err := modelLoad()
		if err != nil {
			t.Fatal(err)
		}
		c, err := contractLoad()
		if err != nil {
			t.Fatal(err)
		}
		_ = c
		tr := newWithRunner(t, okRunner)
		tr.Op = op
		tr.Builder = plan.Builder{Components: cs, Contract: c, ImageTag: "v"}
		return tr
	}
	t.Run("install rejects installed", func(t *testing.T) {
		tr := newTr(t, "install")
		a := answers()
		_ = tr.Submit(a)
		p, _ := tr.Preview()
		_ = tr.Store.Save(&api.State{SchemaVersion: api.SchemaState, InstallID: "x", State: api.StateInstalled})
		if _, err := tr.Apply(context.Background(), p.PlanHash, "x"); err == nil || !strings.Contains(err.Error(), "does not accept apply") {
			t.Fatalf("install on installed: %v", err)
		}
	})
	t.Run("reconfigure accepts installed, rejects planned", func(t *testing.T) {
		tr := newTr(t, "reconfigure")
		a := answers()
		_ = tr.Submit(a)
		p, _ := tr.Preview()
		if _, err := tr.Apply(context.Background(), p.PlanHash, "x"); err == nil || !strings.Contains(err.Error(), "does not accept apply") {
			t.Fatalf("reconfigure on planned: %v", err)
		}
		_ = tr.Store.Save(installed())
		st, err := tr.Apply(context.Background(), p.PlanHash, "x")
		if err != nil || st.State != api.StateInstalled {
			t.Fatalf("reconfigure: %+v %v", st, err)
		}
	})
	t.Run("upgrade accepts installed", func(t *testing.T) {
		tr := newTr(t, "upgrade")
		a := answers()
		_ = tr.Submit(a)
		_ = tr.Store.Save(&api.State{SchemaVersion: api.SchemaState, InstallID: "x", State: api.StateInstalled})
		lb := lifecycle.Builder{Components: tr.Builder.Components, Contract: tr.Builder.Contract, ImageTag: "v"}
		p, _, err := lb.Upgrade(a, installed(), "2026-11-01", "2026-11-30", "app@sha256:aa")
		if err != nil {
			t.Fatal(err)
		}
		tr.SetPlan(p)
		st, err := tr.Apply(context.Background(), p.PlanHash, "x")
		if err != nil || st.State != api.StateInstalled {
			t.Fatalf("upgrade: %+v %v", st, err)
		}
	})
	t.Run("uninstall removes state files", func(t *testing.T) {
		tr := newTr(t, "uninstall")
		a := answers()
		_ = tr.Submit(a)
		_ = tr.Store.Save(&api.State{SchemaVersion: api.SchemaState, InstallID: "x", State: api.StateInstalled})
		lb := lifecycle.Builder{Components: tr.Builder.Components, Contract: tr.Builder.Contract, ImageTag: "v"}
		p, _, err := lb.Uninstall(a, true)
		if err != nil {
			t.Fatal(err)
		}
		tr.SetPlan(p)
		st, err := tr.Apply(context.Background(), p.PlanHash, "x")
		if err != nil || st.State != api.StateAbsent {
			t.Fatalf("uninstall: %+v %v", st, err)
		}
		if st2, _ := tr.State(); st2.State != api.StateAbsent {
			t.Fatalf("state must be absent: %+v", st2)
		}
	})
}

func installed() *api.State {
	return &api.State{SchemaVersion: api.SchemaState, InstallID: "x", State: api.StateInstalled}
}
