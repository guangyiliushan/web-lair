package verify

import (
	"context"
	"strings"
	"testing"
)

const doc = `{
  "schema": "install-verify/v1",
  "ok": true,
  "startedAt": "2026-11-30T00:00:00Z",
  "finishedAt": "2026-11-30T00:00:05Z",
  "app": { "version": "v0.0.1", "commit": "abc" },
  "checks": [
    { "id": "containers", "required": true, "status": "pass", "durationMs": 10 },
    { "id": "gatus_collect", "required": false, "status": "skip", "reason": "monitoring absent", "durationMs": 1 },
    { "id": "db_migrated", "required": true, "status": "error", "code": "db_behind", "detail": "1 behind", "durationMs": 3 }
  ]
}`

func TestParseMapsStatuses(t *testing.T) {
	v, err := Parse([]byte(doc))
	if err != nil {
		t.Fatal(err)
	}
	if !v.PassedRequired || v.SchemaVersion != 1 || len(v.Items) != 3 {
		t.Fatalf("verify: %+v", v)
	}
	byID := map[string]item{}
	for _, it := range v.Items {
		byID[it.ID] = it
	}
	if byID["containers"].Status != "pass" {
		t.Fatalf("containers: %+v", byID["containers"])
	}
	if byID["gatus_collect"].Status != "skipped" || byID["gatus_collect"].Required {
		t.Fatalf("skip mapping: %+v", byID["gatus_collect"])
	}
	if byID["db_migrated"].Status != "fail" || byID["db_migrated"].Code != "db_behind" {
		t.Fatalf("error→fail mapping: %+v", byID["db_migrated"])
	}
}

func TestParseRejectsWrongSchema(t *testing.T) {
	if _, err := Parse([]byte(`{"schema":"other/v9"}`)); err == nil || !strings.Contains(err.Error(), "install-verify") {
		t.Fatalf("schema gate: %v", err)
	}
	if _, err := Parse([]byte(`not json`)); err == nil {
		t.Fatal("malformed doc must fail")
	}
}

func TestRunUsesRunnerAndParses(t *testing.T) {
	var got []string
	run := func(ctx context.Context, argv []string) (string, error) {
		got = argv
		return doc, nil
	}
	v, _, err := Run(context.Background(), run, []string{"docker", "compose", "exec", "-T", "app", "node", "bin/lair", "install", "verify", "--json"})
	if err != nil {
		t.Fatal(err)
	}
	if !v.PassedRequired || strings.Join(got, " ") != "docker compose exec -T app node bin/lair install verify --json" {
		t.Fatalf("run: %+v argv=%v", v, got)
	}
}

func TestRunPropagatesExecError(t *testing.T) {
	run := func(ctx context.Context, argv []string) (string, error) { return "", context.DeadlineExceeded }
	if _, _, err := Run(context.Background(), run, []string{"docker"}); err == nil {
		t.Fatal("exec error must surface")
	}
}
