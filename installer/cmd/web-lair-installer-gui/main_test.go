package main

import (
	"os"
	"path/filepath"
	"runtime"
	"testing"
)

func TestDefaultCorePathFindsPath(t *testing.T) {
	dir := t.TempDir()
	name := "web-lair-installer"
	if runtime.GOOS == "windows" {
		name += ".exe"
	}
	if err := os.WriteFile(filepath.Join(dir, name), []byte("x"), 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", dir)
	if got := defaultCorePath(); got != filepath.Join(dir, name) {
		t.Fatalf("defaultCorePath() = %q, want %q", got, filepath.Join(dir, name))
	}
}

func TestDefaultCorePathFallback(t *testing.T) {
	t.Setenv("PATH", t.TempDir())
	if got := defaultCorePath(); got != "/usr/local/bin/web-lair-installer" {
		t.Fatalf("defaultCorePath() = %q, want /usr/local/bin/web-lair-installer", got)
	}
}
