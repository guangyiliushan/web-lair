package gui

import (
	"bytes"
	"image/png"
	"testing"

	"fyne.io/fyne/v2"
)

// SetIcon and NewImageFromResource both take fyne.Resource; pin the conformance
// here so the GUI build cannot silently lose the icon.
var _ fyne.Resource = installerIcon

// Fyne decodes the embedded mark only when it paints the window icon and the
// header logo, so a corrupt or non-square PNG would show up as a blank icon at
// runtime instead of failing a build. Decode it in CI instead.
func TestInstallerIconIsUsablePNG(t *testing.T) {
	cfg, err := png.DecodeConfig(bytes.NewReader(iconPNG))
	if err != nil {
		t.Fatalf("embedded icon is not a decodable PNG: %v", err)
	}
	if cfg.Width != cfg.Height {
		t.Fatalf("embedded icon must be square, got %dx%d", cfg.Width, cfg.Height)
	}
	if cfg.Width < 256 {
		t.Fatalf("embedded icon is too small for HiDPI window icons: %dpx", cfg.Width)
	}
	if len(installerIcon.Content()) != len(iconPNG) {
		t.Fatal("installerIcon does not serve the embedded PNG bytes")
	}
}
