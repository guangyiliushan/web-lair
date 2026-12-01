package apply

import (
	"crypto/rand"
	"encoding/base64"
	"encoding/hex"
	"fmt"
	"sort"
	"strings"

	"web-lair/installer/internal/api"
	"web-lair/installer/internal/contract"
	"web-lair/installer/internal/plan"
)

// Secret formats mirror deploy/bootstrap-secrets.sh (frozen inventory;
// compose-prod.sh fails closed on a malformed SECRETS_KEYS).
func hex32() string {
	b := make([]byte, 32)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}

func b64_32() string {
	b := make([]byte, 32)
	_, _ = rand.Read(b)
	return base64.StdEncoding.EncodeToString(b)
}

// secretFor returns a fresh value in the format the inventory fixes for name.
func secretFor(name string) (string, error) {
	switch name {
	case "POSTGRES_PASSWORD", "SENTINEL_TOKEN":
		return hex32(), nil
	case "RUSTFS_ACCESS_KEY":
		// SigV4 Credential scope is <access-key>/<date>/[service]/...; a
		// standard base64 key containing "/" breaks RustFS/AWS header
		// parsing (403 Invalid SigV4 authorization header). Hex keys are
		// credential-safe; the secret key is hashed, not parsed, so it
		// keeps the higher-entropy base64 format.
		return hex32(), nil
	case "SECRETS_KEYS":
		return "1:" + b64_32(), nil
	default:
		// BETTER_AUTH_SECRET, ADMIN_SETUP_TOKEN, *_HMAC_KEY, READY_TOKEN, …
		return b64_32(), nil
	}
}

// EnvValues derives the .env managed-block values for a contract install.
//
// Rules (formats per deploy/bootstrap-secrets.sh):
//   - answers feed DOMAIN / ACME_EMAIL / ORIGIN
//   - required+sensitive keys are generated only when missing
//   - ADMIN_SETUP_TOKEN is generated when missing even though optional
//     (the installer always hands over a setup token)
//   - optional keys keep whatever the block already had
//   - derivedFrom templates (${VAR}) render in a second pass; unresolved
//     placeholders are a config error
//   - required non-sensitive keys use the frozen defaults below
func EnvValues(c *contract.Contract, a api.Answers, existing string, userSecrets map[string]string, imageTag string) (map[string]string, []string, error) {
	vals := plan.ParseEnvBlock(existing)
	var generated []string

	defaults := map[string]string{
		"POSTGRES_USER":      "web_lair",
		"POSTGRES_DB":        "web_lair",
		"SECRETS_KEY_ACTIVE": "1",
	}
	answerMap := map[string]string{
		"DOMAIN":         a.Domain.Domain,
		"SITE_DOMAIN":    a.Domain.Domain,
		"ACME_EMAIL":     a.Domain.ACMEEmail,
		"ORIGIN":         a.Domain.Origin,
		"DATA_DIR":       a.Paths.DataDir,
		"BACKUP_DIR":     a.Paths.BackupDir,
		"APP_IMAGE":      fmt.Sprintf("%s:%s", c.Image.Repository, imageTag),
		"BACKREST_IMAGE": fmt.Sprintf("web-lair-backrest:%s", imageTag),
	}

	contractEnv := make(map[string]contract.EnvEntry, len(c.AllEnv()))
	for _, e := range c.AllEnv() {
		contractEnv[e.Name] = e
	}
	for name, inline := range a.Integrations {
		e, known := contractEnv[name]
		if !known {
			return nil, nil, fmt.Errorf("integration env %q is not in contract", name)
		}
		if e.Sensitive {
			if inline != "" {
				return nil, nil, fmt.Errorf("integration env %q is sensitive; leave the Answers value empty and use the secrets file", name)
			}
			continue
		}
		if inline != "" {
			vals[name] = inline
		}
	}

	generate := func(name string) error {
		if vals[name] != "" {
			return nil
		}
		if v := userSecrets[name]; v != "" {
			vals[name] = v
			return nil
		}
		v, err := secretFor(name)
		if err != nil {
			return err
		}
		vals[name] = v
		generated = append(generated, name)
		return nil
	}

	for _, e := range c.AllEnv() {
		switch {
		case e.DerivedFrom != nil:
			// Derived values are rendered after all source values exist.
		case answerMap[e.Name] != "":
			vals[e.Name] = answerMap[e.Name]
		case e.Required && e.Sensitive:
			if err := generate(e.Name); err != nil {
				return nil, nil, err
			}
		case e.Required:
			if vals[e.Name] == "" {
				d, ok := defaults[e.Name]
				if !ok {
					return nil, nil, fmt.Errorf("required env %q has no answers mapping or default", e.Name)
				}
				vals[e.Name] = d
			}
		case e.Name == "ADMIN_SETUP_TOKEN":
			// Optional, but the installer always provides a setup token.
			if err := generate(e.Name); err != nil {
				return nil, nil, err
			}
		case e.Sensitive && (e.Name == "RUSTFS_ACCESS_KEY" || e.Name == "RUSTFS_SECRET_KEY") && a.External.S3.Mode != "external":
			// The bundled RustFS always receives credentials; use the private
			// channel when supplied, otherwise generate a stable install pair.
			if err := generate(e.Name); err != nil {
				return nil, nil, err
			}
		case e.Name == "RUSTFS_BUCKET" && a.External.S3.Mode != "external":
			if vals[e.Name] == "" {
				vals[e.Name] = "web-lair"
			}
		case e.Sensitive:
			// Optional sensitive integrations travel only through the secrets channel.
			if v := userSecrets[e.Name]; v != "" {
				vals[e.Name] = v
			}
		default:
			// Optional non-sensitive keys keep an existing block value unless
			// an explicit integration value was provided above.
		}
	}

	// Render templates only after every referenced source value is final.
	for _, e := range c.AllEnv() {
		if e.DerivedFrom == nil {
			continue
		}
		out := e.DerivedFrom.Template
		var names []string
		for k := range vals {
			names = append(names, k)
		}
		sort.Strings(names)
		for _, k := range names {
			out = strings.ReplaceAll(out, "${"+k+"}", vals[k])
		}
		if strings.Contains(out, "${") {
			return nil, nil, fmt.Errorf("derived env %q has unresolved placeholder: %s", e.Name, out)
		}
		vals[e.Name] = out
	}
	return vals, generated, nil
}

// BackupValues derives the deploy/backup.env managed block. POSTGRES_*
// mirror .env (compose-prod.sh refuses when the copies differ; see the MIRROR note in
// bootstrap-secrets.sh); RESTIC passwords are generated.
func BackupValues(vals map[string]string, a api.Answers, existingBackup string, userSecrets map[string]string) (map[string]string, []string, error) {
	bv := plan.ParseEnvBlock(existingBackup)
	var generated []string
	mirror := []string{"POSTGRES_USER", "POSTGRES_DB", "POSTGRES_PASSWORD"}
	for _, k := range mirror {
		if v, ok := vals[k]; ok && v != "" {
			if bv[k] == "" {
				bv[k] = v
				if k == "POSTGRES_PASSWORD" {
					generated = append(generated, k) // mirrored fresh secret
				}
			}
		}
	}
	if a.Paths.DataDir != "" {
		bv["DATA_DIR"] = a.Paths.DataDir
	}
	if a.Paths.BackupDir != "" {
		bv["BACKUP_DIR"] = a.Paths.BackupDir
	}
	for _, k := range []string{"RESTIC_PASSWORD", "RESTIC_CONFIG_PASSWORD"} {
		if bv[k] == "" {
			if v := userSecrets[k]; v != "" {
				bv[k] = v
			} else {
				bv[k] = b64_32()
				generated = append(generated, k)
			}
		}
	}
	// Repositories default to local rest dirs inside the backrest /staging
	// mount (= BACKUP_DIR on the host) so the bundled Backrest cron works out
	// of the box; offsite (s3:/rest:) remains the production recommendation —
	// supply it via the secrets channel to override.
	for _, k := range []string{"RESTIC_REPOSITORY", "RESTIC_CONFIG_REPOSITORY"} {
		if bv[k] == "" {
			if v := userSecrets[k]; v != "" {
				bv[k] = v
			} else {
				if k == "RESTIC_REPOSITORY" {
					bv[k] = "/staging/restic-data"
				} else {
					bv[k] = "/staging/restic-config"
				}
				generated = append(generated, k)
			}
		}
	}
	return bv, generated, nil
}

// RenderInstallEnv renders .env and deploy/backup.env for a fresh install.
func RenderInstallEnv(c *contract.Contract, a api.Answers, existingEnv, existingBackup string, userSecrets map[string]string, imageTag string) (string, string, []string, error) {
	vals, generated, err := EnvValues(c, a, existingEnv, userSecrets, imageTag)
	if err != nil {
		return "", "", nil, err
	}
	envOut := plan.RenderEnvBlock(existingEnv, vals)
	bv, gen2, err := BackupValues(vals, a, existingBackup, userSecrets)
	if err != nil {
		return "", "", nil, err
	}
	backupOut := plan.RenderEnvBlock(existingBackup, bv)
	return envOut, backupOut, uniqueNames(append(generated, gen2...)), nil
}

func uniqueNames(names []string) []string {
	seen := make(map[string]bool, len(names))
	out := make([]string, 0, len(names))
	for _, name := range names {
		if seen[name] {
			continue
		}
		seen[name] = true
		out = append(out, name)
	}
	return out
}
