package exec

import (
	"context"
	"fmt"
	"strings"
)

// RegisterLoad whitelists `docker load -i <tar>` for offline installs.
func (e *Executor) RegisterLoad() {
	e.Register("docker", "load")
}

// VerifyImageDigest asserts a loaded/built image carries the expected digest:
// `docker image inspect <img>` output must contain the digest string.
// Verifies the offline digest.
func VerifyImageDigest(ctx context.Context, run Runner, image, digest string) error {
	out, err := run(ctx, []string{"docker", "image", "inspect", "--format", "{{join .RepoDigests \",\"}}", image})
	if err != nil {
		return err
	}
	if !strings.Contains(out, strings.TrimPrefix(digest, "sha256:")) {
		return fmt.Errorf("digest mismatch: %s does not carry %s", image, digest)
	}
	return nil
}
