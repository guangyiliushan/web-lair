package main

import (
	"flag"
	"log"
	"os/exec"

	"web-lair/installer/internal/gui"
)

var version = "0.1.0-dev"

// defaultCorePath lets a native package install the core in /usr/bin (on PATH)
// while keeping the historic /usr/local/bin fallback.
func defaultCorePath() string {
	if path, err := exec.LookPath("web-lair-installer"); err == nil {
		return path
	}
	return "/usr/local/bin/web-lair-installer"
}

func main() {
	core := flag.String("core", defaultCorePath(), "absolute path to web-lair-installer core")
	lang := flag.String("lang", "zh", "wizard language (zh/en)")
	secrets := flag.String("secrets-file", "", "user-owned 0600 KEY=VALUE file for external/integration secrets")
	theme := flag.String("theme", "system", "color theme: light | dark | system")
	appDir := flag.String("app-dir", "/opt/web-lair", "repository root")
	dataDir := flag.String("data-dir", "/srv/web-lair", "DATA_DIR")
	backupDir := flag.String("backup-dir", "/srv/backups/web-lair", "BACKUP_DIR")
	controlDir := flag.String("control-dir", "/tmp/web-lair-gui-control", "user-owned pause/abort control dir")
	imageTag := flag.String("image-tag", "", "tag for contract-published app images (default: build version)")
	flag.Parse()
	if err := gui.Run(version, gui.Options{
		CorePath: *core, AppDir: *appDir, DataDir: *dataDir,
		BackupDir: *backupDir, ControlDir: *controlDir, Lang: *lang, SecretsFile: *secrets, Theme: *theme, ImageTag: *imageTag,
	}); err != nil {
		log.Fatal(err)
	}
}
