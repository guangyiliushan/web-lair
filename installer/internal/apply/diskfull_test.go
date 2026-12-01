package apply

import (
	"context"
	"strings"
	"testing"

	"web-lair/installer/internal/api"
	"web-lair/installer/internal/exec"
)

// Disk full (offline): the .env write fails -> the apply aborts with
// exit 5 semantics and an error event, state stays applying.
func TestWriteEnvFailureAborts(t *testing.T) {
	fs := newFakeFS()
	fs.errs["/proj/.env"] = &diskFullErr{}
	in, b, a := newTestInstaller(t, "/proj", "/data", fs)
	p, err := b.Build(a, "apply")
	if err != nil {
		t.Fatal(err)
	}
	var lastErr string
	in.Emit = func(ev api.Event) {
		if ev.Level == "error" && ev.Step != "apply" {
			lastErr = ev.Msg
		}
	}
	ex := exec.New()
	ex.Register("docker", "pull", "compose")
	ex.Runner = func(ctx context.Context, argv []string) (string, error) { return "", nil }
	in.Ex = ex
	code := in.RunInstall(context.Background(), p, exec.ControlDir{})
	if code != api.ExitExec {
		t.Fatalf("exit %d", code)
	}
	if lastErr == "" || !strings.Contains(lastErr, "no space") {
		t.Fatalf("error event: %q", lastErr)
	}
	st, _ := in.Store.Load()
	if st == nil || st.State != api.StateApplying {
		t.Fatalf("state must stay applying: %+v", st)
	}
}

type diskFullErr struct{}

func (diskFullErr) Error() string { return "no space left on device" }
