// Package plan derives the executable Plan from Answers + component table +
// contract. The Plan is display-only; apply re-derives it under
// root and commits via api.PlanHashOf.
package plan

import (
	"fmt"
	"path/filepath"
	"strings"

	"web-lair/installer/internal/api"
	"web-lair/installer/internal/contract"
	"web-lair/installer/internal/model"
)

type Builder struct {
	Components *model.Components
	Contract   *contract.Contract
	ImageTag   string // e.g. v0.0.1-alpha.1; digest pinning happens at pull time
	Topology   string // local|existing: existing = caddy not deployed (fronted by existing reverse proxy)
	Images     map[string]ServiceRef
}

// objectInitScript creates the configured bucket using the app image's own
// tested S3 adapter. It is idempotent and never logs credentials.
const objectInitScript = `import { createHash, createHmac } from 'node:crypto';

const endpoint = (process.env.RUSTFS_ENDPOINT || '').replace(/\/+$/, '');
const bucket = process.env.RUSTFS_BUCKET || 'web-lair';
const accessKey = process.env.RUSTFS_ACCESS_KEY || '';
const secretKey = process.env.RUSTFS_SECRET_KEY || '';
const region = 'us-east-1';
if (!endpoint || !bucket || !accessKey || !secretKey) {
  throw new Error('RustFS endpoint, bucket, access key and secret key are required');
}

const url = new URL('/' + bucket, endpoint);
const payloadHash = createHash('sha256').update('').digest('hex');
const now = new Date();
const amzDate = now.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
const dateStamp = amzDate.slice(0, 8);
const canonicalHeaders =
  'host:' + url.host + '\n' +
  'x-amz-content-sha256:' + payloadHash + '\n' +
  'x-amz-date:' + amzDate + '\n';
const signedHeaders = 'host;x-amz-content-sha256;x-amz-date';
const canonicalRequest = [
  'PUT',
  '/' + bucket,
  '',
  canonicalHeaders,
  signedHeaders,
  payloadHash
].join('\n');
const scope = [dateStamp, region, 's3', 'aws4_request'].join('/');
const stringToSign = [
  'AWS4-HMAC-SHA256',
  amzDate,
  scope,
  createHash('sha256').update(canonicalRequest).digest('hex')
].join('\n');

function hmac(key, data) {
  return createHmac('sha256', key).update(data).digest();
}
let signingKey = hmac('AWS4' + secretKey, dateStamp);
signingKey = hmac(signingKey, region);
signingKey = hmac(signingKey, 's3');
signingKey = hmac(signingKey, 'aws4_request');
const signature = createHmac('sha256', signingKey).update(stringToSign).digest('hex');

const response = await fetch(url, {
  method: 'PUT',
  headers: {
    'authorization': 'AWS4-HMAC-SHA256 Credential=' + accessKey + '/' + scope +
      ', SignedHeaders=' + signedHeaders + ', Signature=' + signature,
    'x-amz-content-sha256': payloadHash,
    'x-amz-date': amzDate
  }
});
const body = await response.text();
if (response.status !== 200 && response.status !== 409) {
  throw new Error('CreateBucket failed: HTTP ' + response.status + ' ' + body);
}
console.log('bucket ready:', bucket);
`

// readinessScript polls the app from inside its own container so verify does
// not race the post-restart healthcheck interval.
const readinessScript = `const url = 'http://127.0.0.1:3000/api/health';
for (let attempt = 0; attempt < 40; attempt++) {
  try {
    const response = await fetch(url);
    if (response.ok) {
      console.log('app ready');
      process.exit(0);
    }
  } catch {}
  await new Promise((resolve) => setTimeout(resolve, 500));
}
throw new Error('app readiness timed out');
`

// Build composes the ordered steps for a fresh install.
func (b *Builder) Build(a api.Answers, installID string) (api.Plan, error) {
	var steps []api.Step
	env := filepath.Join(a.Paths.AppDir, ".env")
	steps = append(steps, api.Step{
		ID: "S1", Title: "write .env managed block", Kind: api.StepWriteFile, WritePath: env,
		EstimatedSeconds: 1,
	})
	selected := b.SelectedComponents(a)
	offline, err := offlineImages(a, b.Components, selected)
	if err != nil {
		return api.Plan{}, err
	}
	for _, id := range selected {
		comp, _ := b.Components.Get(id)
		image := comp.Image
		if image == "" {
			if id == "app" {
				// The release workflow publishes one app image under the contract repository itself.
				image = fmt.Sprintf("%s:%s", b.Contract.Image.Repository, b.ImageTag)
			} else {
				image = fmt.Sprintf("%s/%s:%s", b.Contract.Image.Repository, id, b.ImageTag)
			}
		}
		if comp.LocalBuild {
			steps = append(steps, api.Step{
				ID: "S2-" + id, Title: "build image " + id, Kind: api.StepExec,
				Argv:             b.composeArgv(a, "build", id),
				EstimatedSeconds: 180,
			})
			continue
		}
		if src, ok := offline[id]; ok {
			steps = append(steps, api.Step{
				ID: "S2-" + id, Title: "load offline image " + id, Kind: api.StepLoadImage,
				Image: image, Digest: src.Digest,
				Argv:             []string{"docker", "load", "-i", src.Tar},
				EstimatedSeconds: 60,
			})
			continue
		}
		steps = append(steps, api.Step{
			ID: "S2-" + id, Title: "pull image " + id, Kind: api.StepPullImage, Image: image,
			Argv:             []string{"docker", "pull", image},
			EstimatedSeconds: 30,
		})
	}
	// Bind-mounted state must exist and belong to the image's uid/gid before
	// the app starts; a root-owned smoke directory otherwise makes boot fail.
	steps = append(steps, api.Step{
		ID: "S3", Title: "create data directories", Kind: api.StepExec,
		Argv: []string{
			"install", "-d", "-o", "1000", "-g", "1000",
			a.Paths.DataDir, a.Paths.BackupDir,
		},
		EstimatedSeconds: 1,
	})
	steps = append(steps, api.Step{
		ID: "S4", Title: "set data ownership", Kind: api.StepExec,
		Argv:             []string{"chown", "-R", "1000:1000", a.Paths.DataDir, a.Paths.BackupDir},
		EstimatedSeconds: 5,
	})
	// Gatus panic-loops without a rendered config (conf.d is empty on a fresh
	// checkout). deploy/compose-prod.sh renders it before up; the installer
	// calls compose directly, so the render is a plan step with .env loaded.
	for _, id := range selected {
		if id != "gatus" {
			continue
		}
		steps = append(steps, api.Step{
			ID: "S4b", Title: "render monitoring config", Kind: api.StepExec,
			Argv: []string{"bash", "-c",
				"set -a; . ./.env; set +a; bash deploy/monitoring/render-config.sh deploy/monitoring/conf.d"},
			EstimatedSeconds: 2,
		})
		break
	}
	compose := b.composeArgv(a, append([]string{"up", "-d", "--no-build"}, selected...)...)
	steps = append(steps, api.Step{
		ID: "S5", Title: "docker compose up", Kind: api.StepExec, Argv: compose,
		EstimatedSeconds: 60,
	})
	objectInitArgv := append([]string{
		"exec", "-T", "app", "node", "--input-type=module", "-e",
	}, objectInitScript)
	steps = append(steps, api.Step{
		ID: "S6", Title: "initialize object storage", Kind: api.StepExec,
		Argv:             b.composeArgv(a, objectInitArgv...),
		EstimatedSeconds: 10,
	})
	steps = append(steps, api.Step{
		ID: "S7", Title: "run migrations (advisory lock)", Kind: api.StepMigrate,
		Argv:             b.composeArgv(a, append([]string{"exec", "-T", "app"}, b.Contract.MigrateArgv()...)...),
		EstimatedSeconds: 60,
	})
	scheduleArgv := append([]string{"exec", "-T", "app", "node", "bin/lair"},
		"site", "ensure-schedules")
	steps = append(steps, api.Step{
		ID: "S8", Title: "seed job schedules", Kind: api.StepExec,
		Argv:             b.composeArgv(a, scheduleArgv...),
		EstimatedSeconds: 10,
	})
	steps = append(steps, api.Step{
		ID: "S9", Title: "restart app", Kind: api.StepRestart,
		Argv:             b.composeArgv(a, "restart", "app"),
		EstimatedSeconds: 20,
	})
	readyArgv := append([]string{
		"exec", "-T", "app", "node", "--input-type=module", "-e",
	}, readinessScript)
	steps = append(steps, api.Step{
		ID: "S10", Title: "wait for app readiness", Kind: api.StepExec,
		Argv:             b.composeArgv(a, readyArgv...),
		EstimatedSeconds: 20,
	})
	// Host systemd units: the drain/deadman timers plus the alert template
	// they reference survive reboots (deploy/RUNBOOK.md). Units render from
	// deploy/systemd with the app dir substituted for the baked-in
	// /srv/web-lair/app prefix.
	for i, unit := range systemdUnits {
		steps = append(steps, api.Step{
			ID:               fmt.Sprintf("S10w%d", i+1),
			Title:            "install systemd unit " + unit,
			Kind:             api.StepWriteFile,
			WritePath:        SystemdUnitDest(unit),
			EstimatedSeconds: 1,
		})
	}
	steps = append(steps, api.Step{
		ID: "S10chmod", Title: "set unit file modes", Kind: api.StepExec,
		Argv:             append([]string{"chmod", "0644"}, SystemdUnitDests()...),
		EstimatedSeconds: 1,
	})
	steps = append(steps, api.Step{
		ID: "S10reload", Title: "systemctl daemon-reload", Kind: api.StepExec,
		Argv:             []string{"systemctl", "daemon-reload"},
		EstimatedSeconds: 2,
	})
	steps = append(steps, api.Step{
		ID: "S10enable", Title: "enable drain/deadman timers", Kind: api.StepExec,
		Argv:             []string{"systemctl", "enable", "--now", "web-lair-drain.timer", "web-lair-deadman.timer"},
		EstimatedSeconds: 5,
	})
	steps = append(steps, api.Step{
		ID: "S11", Title: "install verify", Kind: api.StepVerify,
		Argv:             b.composeArgv(a, append([]string{"exec", "-T", "app"}, b.Contract.VerifyArgv()...)...),
		EstimatedSeconds: 30,
	})

	est := 0
	for _, s := range steps {
		est += s.EstimatedSeconds
	}
	hash, err := api.PlanHashOf(a, steps)
	if err != nil {
		return api.Plan{}, err
	}
	return api.Plan{
		SchemaVersion: api.SchemaPlan, InstallID: installID, PlanHash: hash,
		Steps: steps, EstimatedSeconds: est,
	}, nil
}

// SelectedComponents resolves the selected dependencies and omits caddy when
// an existing reverse proxy owns the edge.
func (b *Builder) SelectedComponents(a api.Answers) []string {
	ids := b.Components.ResolveDeps(a.Components)
	if a.Domain.Topology != "existing" {
		return ids
	}
	out := make([]string, 0, len(ids))
	for _, id := range ids {
		if id != "caddy" {
			out = append(out, id)
		}
	}
	return out
}

// offlineImages validates the optional archive list and indexes the selected
// components. Unknown, duplicate, relative, or malformed entries fail planning.
func offlineImages(a api.Answers, components *model.Components, selected []string) (map[string]api.OfflineImage, error) {
	if len(a.OfflineImages) == 0 {
		return nil, nil
	}
	known := make(map[string]bool, len(selected))
	for _, id := range selected {
		known[id] = true
	}
	out := make(map[string]api.OfflineImage, len(a.OfflineImages))
	for _, src := range a.OfflineImages {
		if src.Component == "" {
			return nil, fmt.Errorf("offline image component is required")
		}
		if !known[src.Component] {
			return nil, fmt.Errorf("offline image for unselected or unknown component %q", src.Component)
		}
		if _, ok := components.Get(src.Component); !ok {
			return nil, fmt.Errorf("offline image component %q is unknown", src.Component)
		}
		if !strings.HasPrefix(src.Tar, "/") {
			return nil, fmt.Errorf("offline image %q tar must be an absolute path", src.Component)
		}
		if !strings.HasPrefix(src.Digest, "sha256:") || len(src.Digest) != 71 {
			return nil, fmt.Errorf("offline image %q digest must be sha256:<64 hex>", src.Component)
		}
		if _, exists := out[src.Component]; exists {
			return nil, fmt.Errorf("duplicate offline image for component %q", src.Component)
		}
		out[src.Component] = src
	}
	return out, nil
}

// ComposeFiles lists the compose files the selected components need
// (deduped, in component resolution order).
func (b *Builder) ComposeFiles(a api.Answers) []string {
	var files []string
	seen := map[string]bool{}
	add := func(path string) {
		if !seen[path] {
			seen[path] = true
			files = append(files, path)
		}
	}
	for _, id := range b.SelectedComponents(a) {
		comp, _ := b.Components.Get(id)
		add(comp.ComposeFile)
	}
	// The existing-edge overlay exposes only the app on host loopback; the
	// host reverse proxy owns TLS and ports 80/443.
	if a.Domain.Topology == "existing" {
		add("compose.existing.yaml")
	}
	return files
}

// ComposeArgv builds a docker compose command with one -f per selected
// compose file.
func (b *Builder) ComposeArgv(a api.Answers, args ...string) []string {
	argv := []string{"docker", "compose"}
	for _, f := range b.ComposeFiles(a) {
		argv = append(argv, "-f", f)
	}
	return append(argv, args...)
}

// composeArgv keeps the internal call sites short.
func (b *Builder) composeArgv(a api.Answers, args ...string) []string {
	return b.ComposeArgv(a, args...)
}

// PlanFiles lists the compose files the selected components need.
func (b *Builder) PlanFiles(a api.Answers) []string {
	argv := b.composeArgv(a)
	var files []string
	for i, x := range argv {
		if x == "-f" && i+1 < len(argv) {
			files = append(files, argv[i+1])
		}
	}
	return files
}

// systemdUnits are the host units the installer owns: the two scheduled
// timers from deploy/RUNBOOK.md plus the shared alert template they reference.
var systemdUnits = []string{
	"web-lair-drain.timer", "web-lair-drain.service",
	"web-lair-deadman.timer", "web-lair-deadman.service",
	"web-lair-alert@.service",
}

// SystemdUnits lists the installer-owned host unit names.
func SystemdUnits() []string { return append([]string(nil), systemdUnits...) }

// SystemdUnitDest is the absolute install path for a unit name.
func SystemdUnitDest(unit string) string {
	return filepath.ToSlash(filepath.Join("/etc/systemd/system", unit))
}

// SystemdUnitDests lists install paths for every owned unit.
func SystemdUnitDests() []string {
	out := make([]string, 0, len(systemdUnits))
	for _, u := range systemdUnits {
		out = append(out, SystemdUnitDest(u))
	}
	return out
}

// Unused placeholder to keep strings import honest if steps change.
var _ = strings.TrimSpace

type ServiceRef struct {
	Image      string
	LocalBuild bool
}
