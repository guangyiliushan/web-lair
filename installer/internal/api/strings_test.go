package api

import (
	"strings"
	"testing"
)

// The frozen zh/en tables must stay in key parity, and S must fall back.
func TestStringsParityAndFallback(t *testing.T) {
	if len(stringsZh) == 0 || len(stringsZh) != len(stringsEn) {
		t.Fatalf("key parity broken: zh=%d en=%d", len(stringsZh), len(stringsEn))
	}
	for k := range stringsZh {
		if _, ok := stringsEn[k]; !ok {
			t.Fatalf("en missing key %q", k)
		}
		if !strings.Contains(k, ".") {
			t.Fatalf("key %q lacks area prefix", k)
		}
	}
	if got := S("zh", "step.0.title"); got != "体检" {
		t.Fatalf("zh: %q", got)
	}
	if got := S("en", "step.0.title"); got != "Pre-flight" {
		t.Fatalf("en: %q", got)
	}
	if got := S("en", "no.such.key"); got != "no.such.key" {
		t.Fatalf("fallback: %q", got)
	}
}
