package api

import (
	"bytes"
	"encoding/json"
	"strings"
	"testing"
	"time"
)

// The one check that matters: the planHash commitment is stable for the same
// answers+steps, changes when answers change, and the event stream is JSONL.
func TestPlanHashCommitment(t *testing.T) {
	a := Answers{SchemaVersion: SchemaAnswers, Components: []string{"app", "db", "caddy"}}
	steps := []Step{{ID: "S1", Kind: StepPullImage, Image: "app@sha256:aa"}}
	h1, err := PlanHashOf(a, steps)
	if err != nil {
		t.Fatal(err)
	}
	h2, _ := PlanHashOf(a, steps)
	if h1 != h2 || !strings.HasPrefix(h1, "sha256:") {
		t.Fatalf("hash unstable or malformed: %q %q", h1, h2)
	}
	a.Domain.Domain = "example.com"
	h3, _ := PlanHashOf(a, steps)
	if h3 == h1 {
		t.Fatal("hash did not change when answers changed")
	}
}

func TestEventJSONL(t *testing.T) {
	e := Event{SchemaVersion: SchemaEvent, InstallID: "x", Seq: 1, TS: time.Unix(0, 0).UTC(),
		Step: "S1", Phase: "start", Level: "info", Msg: "pulling"}
	var buf bytes.Buffer
	if err := WriteEventLine(&buf, e); err != nil {
		t.Fatal(err)
	}
	lines := strings.Split(strings.TrimRight(buf.String(), "\n"), "\n")
	if len(lines) != 1 {
		t.Fatalf("want 1 line, got %d", len(lines))
	}
	var back Event
	if err := json.Unmarshal([]byte(lines[0]), &back); err != nil {
		t.Fatal(err)
	}
	if back.Seq != 1 || back.Step != "S1" || back.SchemaVersion != SchemaEvent {
		t.Fatalf("round trip mismatch: %+v", back)
	}
}
