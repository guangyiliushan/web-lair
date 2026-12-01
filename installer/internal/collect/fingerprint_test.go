package collect

import (
	"archive/zip"
	"bytes"
	"io"
	"strings"
	"testing"
	"time"
)

func TestArtifactFingerprints(t *testing.T) {
	in := Input{
		DataDir: "/data", AppDir: "/proj", Version: "v", OS: "linux", Arch: "amd64",
		FingerprintDirs: []string{"/proj", "/proj/deploy/quadlet"},
		List: func(dir string) ([]string, error) {
			if dir == "/proj" {
				return []string{"/proj/compose.yaml", "/proj/.env"}, nil // .env must be excluded
			}
			return []string{"/proj/deploy/quadlet/app.container"}, nil
		},
		ReadFile: func(p string) (string, error) {
			if p == "/proj/.env" {
				return "SECRET=1", nil
			}
			return "content-of-" + p, nil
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
	var fp string
	for _, f := range zr.File {
		if f.Name == "artifact-fingerprints.txt" {
			rc, _ := f.Open()
			b, _ := io.ReadAll(rc)
			rc.Close()
			fp = string(b)
		}
	}
	if fp == "" {
		t.Fatal("artifact-fingerprints.txt missing")
	}
	if !strings.Contains(fp, "compose.yaml") || !strings.Contains(fp, "app.container") {
		t.Fatalf("fingerprints incomplete:\n%s", fp)
	}
	if strings.Contains(fp, "SECRET=1") || strings.Contains(fp, ".env") {
		t.Fatalf("secret file leaked into fingerprints:\n%s", fp)
	}
}
