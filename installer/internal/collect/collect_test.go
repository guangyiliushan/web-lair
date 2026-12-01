package collect

import (
	"archive/zip"
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"io"
	"strings"
	"testing"
	"time"
)

func TestBundleRedactsSecretValues(t *testing.T) {
	secret := "supersecret-do-not-leak"
	env := "# >>> web-lair installer\nDOMAIN=x.example\nPOSTGRES_PASSWORD=" + secret + "\n# <<< web-lair installer\n"
	sum := sha256.Sum256([]byte(env))
	fs := map[string]string{
		"/data/installer/state.json":          `{"installId":"i","state":"installed"}`,
		"/data/installer/install-report.json": `{"planHash":"sha256:aa"}`,
		"/data/installer/journal.jsonl":       "line1\nline2\n",
		"/proj/.env":                          env,
		"/proj/deploy/contract.json":          `{"schemaVersion":1}`,
	}
	in := Input{
		DataDir: "/data", AppDir: "/proj", Version: "0.1.0", OS: "linux", Arch: "amd64",
		ReadFile: func(p string) (string, error) {
			if v, ok := fs[p]; ok {
				return v, nil
			}
			return "", errNotFound{}
		},
		Now: func() time.Time { return time.Unix(0, 0).UTC() },
	}
	var buf bytes.Buffer
	if err := Run(in, &buf); err != nil {
		t.Fatal(err)
	}
	zr, err := zip.NewReader(bytes.NewReader(buf.Bytes()), int64(buf.Len()))
	if err != nil {
		t.Fatal(err)
	}
	var all strings.Builder
	want := map[string]bool{"manifest.txt": false, "state.json": false, "install-report.json": false,
		"contract.json": false, "journal-tail.jsonl": false, "env-fingerprint.txt": false}
	for _, f := range zr.File {
		want[f.Name] = true
		rc, err := f.Open()
		if err != nil {
			t.Fatal(err)
		}
		b, err := io.ReadAll(rc)
		rc.Close()
		if err != nil {
			t.Fatal(err)
		}
		all.Write(b)
	}
	if strings.Contains(all.String(), secret) {
		t.Fatal("secret value leaked into bundle")
	}
	if !strings.Contains(all.String(), "env_sha256: "+hex.EncodeToString(sum[:])) {
		t.Fatal("env fingerprint missing")
	}
	if !strings.Contains(all.String(), "POSTGRES_PASSWORD") {
		t.Fatal("managed key NAMES should be listed (names are not secret)")
	}
	for k, v := range want {
		if !v {
			t.Fatalf("missing bundle entry %s", k)
		}
	}
}

func TestBundleToleratesMissingFiles(t *testing.T) {
	in := Input{DataDir: "/data", AppDir: "/proj", Version: "v", OS: "linux", Arch: "amd64",
		ReadFile: func(string) (string, error) { return "", errNotFound{} },
		Now:      func() time.Time { return time.Unix(0, 0).UTC() }}
	var buf bytes.Buffer
	if err := Run(in, &buf); err != nil {
		t.Fatal(err)
	}
	zr, err := zip.NewReader(bytes.NewReader(buf.Bytes()), int64(buf.Len()))
	if err != nil {
		t.Fatal(err)
	}
	if len(zr.File) != 1 || zr.File[0].Name != "manifest.txt" {
		t.Fatalf("empty-input bundle should only carry the manifest: %v", zr.File)
	}
}

type errNotFound struct{}

func (errNotFound) Error() string { return "not found" }
