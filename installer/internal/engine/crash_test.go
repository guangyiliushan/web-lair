package engine

import (
	"context"
	"strings"
	"testing"

	"web-lair/installer/internal/api"
)

// Crash offline portion: crash at step k leaves state=applying with the
// journal intact; a fresh Transport resumes the SAME install_id and completes.
func TestCrashMidPlanThenJournalResume(t *testing.T) {
	var events []api.Event
	tr := newTransport(t, func(ctx context.Context, p api.Plan, emit func(api.Event)) int {
		for _, s := range p.Steps {
			emit(api.Event{SchemaVersion: api.SchemaEvent, Step: s.ID, Phase: "post", Level: "info"})
			events = append(events, api.Event{Step: s.ID})
			if s.ID == "S3" {
				return api.ExitExec // "crash" (kill -9 equivalent) after S3
			}
		}
		return api.ExitOK
	})
	_ = tr.Submit(answers())
	p, _ := tr.Preview()
	st, err := tr.Apply(context.Background(), p.PlanHash, "inst-1")
	if err == nil || st.State != api.StateApplying {
		t.Fatalf("crash: %+v %v", st, err)
	}
	if !strings.Contains(err.Error(), "exit 5") {
		t.Fatalf("crash error: %v", err)
	}
	// journal keeps the in-flight record with the same install_id
	j, _ := tr.Store.Journal()
	if len(j) == 0 || j[0].InstallID != "inst-1" {
		t.Fatalf("journal: %+v", j)
	}
	// resume with a fresh Transport on the same store
	tr2 := newTransport(t, okRunner(&[]api.Event{}))
	_ = tr2.Submit(answers())
	p2, _ := tr2.Preview()
	st2, err := tr2.Apply(context.Background(), p2.PlanHash, "inst-1")
	if err != nil || st2.State != api.StateInstalled || st2.InstallID != "inst-1" {
		t.Fatalf("resume: %+v %v", st2, err)
	}
	// journal continuity: every event belongs to the same install
	j2, _ := tr2.Store.Journal()
	for _, e := range j2 {
		if e.InstallID != "inst-1" {
			t.Fatalf("journal install drift: %+v", e)
		}
	}
}
