package exec

import (
	"context"
	"strings"
	"testing"
)

func TestClassify(t *testing.T) {
	cases := map[string]string{
		"write /srv: no space left on device":            "WL-EXEC-DISK",
		"pull access denied for web-lair":                "WL-EXEC-PULL",
		"manifest unknown: app@sha256:00":                "WL-EXEC-PULL",
		"duplicate key value violates unique constraint": "WL-EXEC-MIGLOCK",
		"advisory lock already held":                     "WL-EXEC-MIGLOCK",
		"port is already allocated":                      "WL-EXEC-PORT",
		"weird failure":                                  "WL-EXEC-1",
	}
	for msg, want := range cases {
		if got := Classify(msg); got != want {
			t.Errorf("Classify(%q)=%s want %s", msg, got, want)
		}
	}
}

func TestVerifyDigest(t *testing.T) {
	run := func(ctx context.Context, argv []string) (string, error) {
		return "ghcr.io/x/app@sha256:bbbb", nil
	}
	if err := VerifyImageDigest(context.Background(), run, "ghcr.io/x/app:v", "sha256:bbbb"); err != nil {
		t.Fatal(err)
	}
	if err := VerifyImageDigest(context.Background(), run, "ghcr.io/x/app:v", "sha256:cccc"); err == nil || !strings.Contains(err.Error(), "digest mismatch") {
		t.Fatalf("mismatch must fail: %v", err)
	}
}
