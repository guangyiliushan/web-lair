//go:build !cgo

// Package gui: stub selected when the module is built without CGO. The real
// front-end (gui.go) needs CGO plus GL/X11/Wayland development headers.
package gui

import (
	"errors"
)

// Run reports that this binary was built without CGO and exits non-zero.
func Run(version string, o Options) error {
	_ = version
	_ = o
	return errors.New("GUI requires a CGO build with GL/X11/Wayland development headers")
}
