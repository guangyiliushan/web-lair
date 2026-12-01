package svcprobe

import (
	"context"
	"fmt"
	"os"
	"strings"

	"web-lair/installer/internal/api"
)

// For runs the external-service probes declared external in answers.
// Secrets resolve from OS env, the optional 0600 secrets map, then the .env
// managed block — never from answers.json.
func For(ext api.External, osGetenv func(string) string, readFile func(string) (string, error), secrets map[string]string) []Result {
	var out []Result
	if ext.Postgres.Mode == "external" && ext.Postgres.Host != "" {
		password := lookup(ext.Postgres.SecretRef, osGetenv, readFile, secrets)
		dsn := fmt.Sprintf("postgres://%s:%s@%s:%d/%s?sslmode=prefer",
			ext.Postgres.User, password, ext.Postgres.Host, ext.Postgres.Port, ext.Postgres.Database)
		if ext.Postgres.Database == "" {
			dsn = fmt.Sprintf("postgres://%s:%s@%s:%d/?sslmode=prefer", ext.Postgres.User, password, ext.Postgres.Host, ext.Postgres.Port)
		}
		out = append(out, PG(context.Background(), dsn))
	}
	if ext.S3.Mode == "external" && ext.S3.Host != "" {
		r := S3(context.Background(), ext.S3.Host, "web-lair-probe",
			lookup("RUSTFS_ACCESS_KEY", osGetenv, readFile, secrets),
			lookup(ext.S3.SecretRef, osGetenv, readFile, secrets), nil)
		r.Probe = "s3"
		out = append(out, r)
	}
	if ext.SMTP.Mode == "external" && ext.SMTP.Host != "" {
		out = append(out, SMTP(ext.SMTP.Host, ext.SMTP.Port, false))
	}
	return out
}

// lookup: OS env, secrets file map, then the .env managed block.
func lookup(name string, osGetenv func(string) string, readFile func(string) (string, error), secrets map[string]string) string {
	if name == "" {
		return ""
	}
	if v := osGetenv(name); v != "" {
		return v
	}
	if v := secrets[name]; v != "" {
		return v
	}
	if readFile == nil {
		return ""
	}
	envPath := os.Getenv("WL_ENV_FILE")
	if envPath == "" {
		envPath = "/opt/web-lair/.env"
	}
	if content, err := readFile(envPath); err == nil {
		for _, line := range strings.Split(content, "\n") {
			line = strings.TrimSpace(line)
			if strings.HasPrefix(line, name+"=") {
				return strings.Trim(strings.TrimPrefix(line, name+"="), "\"")
			}
		}
	}
	return ""
}
