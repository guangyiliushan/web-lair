package quadlet

import (
	"fmt"
	"path/filepath"
	"sort"
	"strings"

	"github.com/compose-spec/compose-go/v2/types"
)

// Render produces filename → unit content for every service plus the project
// network. Mapping subset: image / environment / env_file /
// ports / volumes (binds get :Z) / depends_on / healthcheck / restart.
// Unknown compose fields are ignored deliberately — this skeleton covers the
// 10 web-lair services only (golden tests guard regressions).
func Render(p *types.Project, baseDir string) map[string]string {
	out := map[string]string{}
	names := make([]string, 0, len(p.Services))
	for name := range p.Services {
		names = append(names, name)
	}
	sort.Strings(names)
	for _, name := range names {
		svc := p.Services[name]
		if svc.Image == "" {
			continue
		}
		out[name+".container"] = renderService(p, name, svc, baseDir)
	}
	out[p.Name+".network"] = renderNetwork(p.Name)
	return out
}

func renderService(p *types.Project, name string, svc types.ServiceConfig, baseDir string) string {
	var b strings.Builder
	b.WriteString("[Unit]\n")
	fmt.Fprintf(&b, "Description=web-lair %s\n", name)
	deps := make([]string, 0, len(svc.DependsOn))
	for dep := range svc.DependsOn {
		deps = append(deps, dep)
	}
	sort.Strings(deps)
	for _, dep := range deps {
		fmt.Fprintf(&b, "After=%s.service\n", dep)
		fmt.Fprintf(&b, "Requires=%s.service\n", dep)
	}
	b.WriteString("\n[Container]\n")
	fmt.Fprintf(&b, "Image=%s\n", svc.Image)

	for _, f := range svc.EnvFiles {
		ef := f.Path
		if baseDir != "" {
			if rel, err := filepath.Rel(filepath.ToSlash(baseDir), filepath.ToSlash(f.Path)); err == nil && !strings.HasPrefix(rel, "../") {
				ef = filepath.ToSlash(rel)
			}
		}
		fmt.Fprintf(&b, "EnvFile=%s\n", ef)
	}
	envKeys := make([]string, 0, len(svc.Environment))
	for k := range svc.Environment {
		envKeys = append(envKeys, k)
	}
	sort.Strings(envKeys)
	for _, k := range envKeys {
		if v := svc.Environment[k]; v != nil {
			fmt.Fprintf(&b, "Environment=%s=%s\n", k, *v)
		}
	}
	for _, pt := range svc.Ports {
		fmt.Fprintf(&b, "PublishPort=%s:%d\n", pt.Published, pt.Target)
	}
	for _, vol := range svc.Volumes {
		switch vol.Type {
		case "bind":
			// Quadlet resolves relative Volume paths against the unit file
			// directory; units ship in <APP_DIR>/deploy/quadlet, so
			// repo-relative sources become stable ../ paths (no absolute
			// dirs in goldens).
			src := vol.Source
			// Only repository files are made relative to the unit directory.
			// Host paths such as /srv/web-lair remain absolute and portable;
			// otherwise Linux would fold them into implementation-specific ../ chains.
			if baseDir != "" && withinBase(baseDir, src) {
				if rel, relErr := filepath.Rel(filepath.ToSlash(filepath.Join(baseDir, "deploy", "quadlet")), filepath.ToSlash(src)); relErr == nil {
					rel = filepath.ToSlash(rel)
					src = rel
				}
			}
			mode := "Z"
			if vol.ReadOnly {
				mode = "Z,rw"
			}
			fmt.Fprintf(&b, "Volume=%s:%s:%s\n", src, vol.Target, mode)
		case "volume":
			fmt.Fprintf(&b, "Volume=%s:%s\n", vol.Source, vol.Target)
		}
	}
	if hc := svc.HealthCheck; hc != nil && len(hc.Test) > 0 {
		cmd := strings.Join(hc.Test, " ")
		cmd = strings.TrimPrefix(cmd, "CMD-SHELL ")
		cmd = strings.TrimPrefix(cmd, "CMD ")
		fmt.Fprintf(&b, "HealthCmd=%s\n", cmd)
		if hc.Interval != nil {
			fmt.Fprintf(&b, "HealthInterval=%s\n", hc.Interval)
		}
		if hc.Timeout != nil {
			fmt.Fprintf(&b, "HealthTimeout=%s\n", hc.Timeout)
		}
		if hc.Retries != nil {
			fmt.Fprintf(&b, "HealthRetries=%d\n", *hc.Retries)
		}
	}
	netName := p.Name + ".network"
	if _, hasDefault := p.Networks["default"]; hasDefault || len(p.Networks) == 0 {
		fmt.Fprintf(&b, "Network=%s\n", netName)
	} else {
		nets := make([]string, 0, len(svc.Networks))
		for n := range svc.Networks {
			nets = append(nets, n)
		}
		sort.Strings(nets)
		for _, n := range nets {
			fmt.Fprintf(&b, "Network=%s.network\n", n)
		}
	}

	restart := "no"
	switch svc.Restart {
	case "always", "unless-stopped":
		restart = "always"
	case "on-failure":
		restart = "on-failure"
	}
	b.WriteString("\n[Service]\n")
	fmt.Fprintf(&b, "Restart=%s\n", restart)
	b.WriteString("\n[Install]\nWantedBy=multi-user.target\n")
	return b.String()
}

// withinBase reports whether path resolves inside base without traversing
// outside it. It accepts slash-normalized POSIX paths from compose-go.
func withinBase(base, path string) bool {
	root, err := filepath.Abs(base)
	if err != nil {
		return false
	}
	target, err := filepath.Abs(path)
	if err != nil {
		return false
	}
	rel, err := filepath.Rel(root, target)
	return err == nil && rel != ".." && !strings.HasPrefix(rel, ".."+string(filepath.Separator))
}

func renderNetwork(name string) string {
	return "[Network]\n[Install]\nWantedBy=multi-user.target\n"
}
