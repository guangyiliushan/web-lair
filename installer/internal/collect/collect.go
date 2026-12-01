// Package collect builds the support bundle:
// state + receipt + journal tail + env fingerprint (hash and key NAMES only,
// never values) + rendered-artifact fingerprints + contract copy + host
// facts. Nothing sensitive enters the archive.
package collect

import (
	"archive/zip"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"io"
	"strings"
	"time"

	"web-lair/installer/internal/plan"
)

type Input struct {
	DataDir, AppDir   string
	Version, OS, Arch string
	ReadFile          func(path string) (string, error)
	List              func(dir string) ([]string, error) // fingerprint dirs: compose/quadlet artifacts
	Now               func() time.Time
	FingerprintDirs   []string
}

func Run(in Input, out io.Writer) error {
	now := time.Now().UTC()
	if in.Now != nil {
		now = in.Now()
	}
	zw := zip.NewWriter(out)
	defer zw.Close()

	add := func(name, content string) error {
		w, err := zw.Create(name)
		if err != nil {
			return err
		}
		_, err = w.Write([]byte(content))
		return err
	}

	for _, f := range []struct{ arc, disk string }{
		{"state.json", in.DataDir + "/installer/state.json"},
		{"install-report.json", in.DataDir + "/installer/install-report.json"},
		{"contract.json", in.AppDir + "/deploy/contract.json"},
	} {
		if b, err := in.ReadFile(f.disk); err == nil {
			if err := add(f.arc, b); err != nil {
				return err
			}
		}
	}

	if j, err := in.ReadFile(in.DataDir + "/installer/journal.jsonl"); err == nil {
		lines := strings.Split(strings.TrimRight(j, "\n"), "\n")
		if len(lines) > 200 {
			lines = lines[len(lines)-200:]
		}
		if err := add("journal-tail.jsonl", strings.Join(lines, "\n")+"\n"); err != nil {
			return err
		}
	}

	// Rendered-artifact fingerprints (compose/quadlet units; no secret files).
	var artifact strings.Builder
	for _, dir := range in.FingerprintDirs {
		files, err := in.List(dir)
		if err != nil {
			continue
		}
		for _, f := range files {
			if !strings.HasSuffix(f, ".yaml") && !strings.HasSuffix(f, ".container") &&
				!strings.HasSuffix(f, ".network") && !strings.HasSuffix(f, ".timer") {
				continue
			}
			b, err := in.ReadFile(f)
			if err != nil {
				continue
			}
			sum := sha256.Sum256([]byte(b))
			fmt.Fprintf(&artifact, "sha256: %s  %s\n", hex.EncodeToString(sum[:]), f)
		}
	}
	if artifact.Len() > 0 {
		if err := add("artifact-fingerprints.txt", artifact.String()); err != nil {
			return err
		}
	}

	if env, err := in.ReadFile(in.AppDir + "/.env"); err == nil {
		sum := sha256.Sum256([]byte(env))
		kv := plan.ParseEnvBlock(env)
		keys := make([]string, 0, len(kv))
		for k := range kv {
			keys = append(keys, k)
		}
		var b strings.Builder
		fmt.Fprintf(&b, "env_sha256: %s\n", hex.EncodeToString(sum[:]))
		fmt.Fprintf(&b, "managed_keys (%d):\n", len(keys))
		for _, k := range keys {
			b.WriteString("  " + k + "\n")
		}
		if err := add("env-fingerprint.txt", b.String()); err != nil {
			return err
		}
	}

	manifest := fmt.Sprintf(
		"web-lair installer support bundle\nversion: %s\nhost: %s/%s\ncollected: %s\n",
		in.Version, in.OS, in.Arch, now.Format(time.RFC3339))
	return add("manifest.txt", manifest)
}
