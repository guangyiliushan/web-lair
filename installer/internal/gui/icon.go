package gui

import (
	_ "embed"

	"fyne.io/fyne/v2"
)

// iconPNG is the lair squircle mark, rasterized from src/lib/assets/mix.svg.
// Fyne needs a raster image here: window icons and canvas images are decoded
// bitmaps, and shipping the PNG avoids a runtime SVG rasterizer.
//
//go:embed Icon.png
var iconPNG []byte

// installerIcon is shared by the app/window icon and the in-window header mark
// so the two can never drift apart.
var installerIcon = fyne.NewStaticResource("web-lair.png", iconPNG)
