package probe

import (
	"context"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// TestFixHintsResolveToRunbookAnchors: every Fix hint of the form
// "RUNBOOK:install/<topic>" must have a matching anchor in deploy/RUNBOOK.md.
func TestFixHintsResolveToRunbookAnchors(t *testing.T) {
	b, err := os.ReadFile(filepath.Join("..", "..", "..", "deploy", "RUNBOOK.md"))
	if err != nil {
		t.Skipf("RUNBOOK not found: %v", err)
	}
	runbook := string(b)

	// Drive every probe to a failing state so each Fix hint is produced.
	h := Host{OS: "linux", Arch: "amd64"}
	h.Run = func(ctx context.Context, name string, args ...string) (string, error) {
		return "", errTest{}
	}
	h.ReadFile = func(string) (string, error) { return "", errTest{} }
	h.Listen = func(network, addr string) (io.Closer, error) { return nil, errTest{} }
	h.LookupHost = func(string) ([]string, error) { return nil, errTest{} }
	h.StatFS = func(string) (uint64, uint64, error) { return 0, 0, errTest{} }
	h.HasState = func(string) (bool, error) { return false, nil }

	anchors := map[string]bool{}
	for _, line := range strings.Split(runbook, "\n") {
		if strings.HasPrefix(line, "### install/") {
			anchors[strings.TrimPrefix(line, "### ")] = true
		}
	}
	var fixHints []string
	for _, r := range RunAll(context.Background(), h, Opts{AppDir: "/p", DataDir: "/d", Domain: "x.example"}) {
		if i := strings.Index(r.Fix, "RUNBOOK:"); i >= 0 {
			fixHints = append(fixHints, r.Fix[i:])
		}
	}
	if len(fixHints) < 5 {
		t.Fatalf("expected several anchor hints, got %v", fixHints)
	}
	for _, hint := range fixHints {
		topic := strings.TrimPrefix(hint, "RUNBOOK:")
		if !anchors[topic] {
			t.Errorf("Fix hint %q has no RUNBOOK anchor \"### %s\"", hint, topic)
		}
	}
}

type errTest struct{}

func (errTest) Error() string { return "test failure" }
