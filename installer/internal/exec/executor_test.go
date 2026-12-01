package exec

import (
	"context"
	"strings"
	"testing"
)

func TestWhitelistRejectsUnknownBinary(t *testing.T) {
	e := New()
	if _, err := e.Run(context.Background(), []string{"rm", "-rf", "/"}); err == nil || !strings.Contains(err.Error(), "not whitelisted") {
		t.Fatalf("want rejection, got %v", err)
	}
}

func TestWhitelistRejectsUnknownVerb(t *testing.T) {
	e := New()
	if _, err := e.Run(context.Background(), []string{"docker", "system", "prune", "-af"}); err == nil {
		t.Fatal("docker system prune must be rejected")
	}
}

func TestEmptyArgvRejected(t *testing.T) {
	e := New()
	if _, err := e.Run(context.Background(), nil); err == nil {
		t.Fatal("empty argv must be rejected")
	}
}

func TestFakeRunnerCapturesArgv(t *testing.T) {
	var got []string
	e := New()
	e.Runner = func(ctx context.Context, argv []string) (string, error) { got = argv; return "ok", nil }
	if _, err := e.Run(context.Background(), []string{"docker", "compose", "up", "-d", "--no-build"}); err != nil {
		t.Fatal(err)
	}
	if strings.Join(got, " ") != "docker compose up -d --no-build" {
		t.Fatalf("argv mangled: %v", got)
	}
}

func TestRealRunnerRunsWhitelisted(t *testing.T) {
	e := New()
	e.Register("go", "version")
	out, err := e.Run(context.Background(), []string{"go", "version"})
	if err != nil || !strings.Contains(out, "go1.") {
		t.Fatalf("real runner: %q %v", out, err)
	}
}
