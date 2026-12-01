package quadlet

import (
	"context"

	"github.com/compose-spec/compose-go/v2/types"
)

type ServiceImage struct {
	Image      string
	LocalBuild bool // compose declares build: → image is built on the host, never pulled
}

// ServiceImages returns component-name → image info from the compose files
// (source of truth; corrected against a real-machine attempt).
func ServiceImages(ctx context.Context, files []string, workDir, projectName string, env []string) (map[string]ServiceImage, error) {
	p, err := LoadWithEnv(ctx, files, workDir, projectName, env)
	if err != nil {
		return nil, err
	}
	out := map[string]ServiceImage{}
	for name, svc := range p.Services {
		if svc.Image == "" {
			continue
		}
		out[name] = ServiceImage{Image: svc.Image, LocalBuild: svc.Build != nil}
	}
	var _ types.ServiceConfig
	return out, nil
}
