// Package quadlet renders Podman Quadlet units from the handwritten compose
// files (compose is the service-graph source of truth; no IR).
// Parsing uses compose-go — the same library docker compose itself uses —
// so anchors, env_file and interpolation behave identically.
package quadlet

import (
	"context"
	"fmt"

	"github.com/compose-spec/compose-go/v2/cli"
	"github.com/compose-spec/compose-go/v2/types"
)

// Load parses the compose files into a project. ProjectName fixes the
// network/unit naming; env interpolation uses the OS environment (empty on
// a fresh host), keeping output deterministic for golden tests.
func Load(ctx context.Context, files []string, workDir, projectName string) (*types.Project, error) {
	return LoadWithEnv(ctx, files, workDir, projectName, nil)
}

// LoadWithEnv interpolates from an explicit KEY=VALUE list (deterministic
// goldens); nil falls back to the OS environment.
func LoadWithEnv(ctx context.Context, files []string, workDir, projectName string, env []string) (*types.Project, error) {
	opts, err := cli.NewProjectOptions(files,
		cli.WithWorkingDirectory(workDir),
		envOpt(env),
		cli.WithName(projectName),
	)
	if err != nil {
		return nil, fmt.Errorf("compose options: %w", err)
	}
	p, err := opts.LoadProject(ctx)
	if err != nil {
		return nil, fmt.Errorf("compose load: %w", err)
	}
	return p, nil
}

func envOpt(env []string) cli.ProjectOptionsFn {
	if len(env) == 0 {
		return cli.WithOsEnv
	}
	return cli.WithEnv(env)
}
