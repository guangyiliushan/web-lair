package plan

import (
	"strings"
	"testing"
)

func TestRenderEnvBlockIdempotent(t *testing.T) {
	first := RenderEnvBlock("", map[string]string{"DOMAIN": "a.example", "ACME_EMAIL": "x@y"})
	second := RenderEnvBlock(first, map[string]string{"ACME_EMAIL": "x@y", "DOMAIN": "a.example"})
	if first != second {
		t.Fatalf("not idempotent:\n%q\n%q", first, second)
	}
}

func TestRenderEnvBlockPreservesUserKeys(t *testing.T) {
	existing := "MY_CUSTOM_KEY=keep\n# a comment\n"
	out := RenderEnvBlock(existing, map[string]string{"DOMAIN": "d"})
	if !strings.Contains(out, "MY_CUSTOM_KEY=keep") || !strings.Contains(out, "# a comment") {
		t.Fatalf("user keys lost:\n%s", out)
	}
	if strings.Count(out, EnvBlockBegin) != 1 || strings.Count(out, EnvBlockEnd) != 1 {
		t.Fatalf("block duplicated:\n%s", out)
	}
}

func TestRenderEnvBlockReplacesOldBlock(t *testing.T) {
	old := RenderEnvBlock("", map[string]string{"DOMAIN": "old.example", "OLD_ONLY": "1"})
	next := RenderEnvBlock(old, map[string]string{"DOMAIN": "new.example"})
	if strings.Contains(next, "OLD_ONLY") || strings.Contains(next, "old.example") {
		t.Fatalf("stale keys survived:\n%s", next)
	}
	if !strings.Contains(next, "DOMAIN=new.example") {
		t.Fatalf("new key missing:\n%s", next)
	}
}

func TestParseEnvBlock(t *testing.T) {
	content := RenderEnvBlock("USER_K=1", map[string]string{"A": "1", "B": "2"})
	kv := ParseEnvBlock(content)
	if kv["A"] != "1" || kv["B"] != "2" || len(kv) != 2 {
		t.Fatalf("parse mismatch: %v", kv)
	}
}
