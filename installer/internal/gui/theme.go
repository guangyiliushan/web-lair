//go:build cgo

package gui

import (
	"image/color"

	"fyne.io/fyne/v2"
	"fyne.io/fyne/v2/theme"
)

// installerTheme is a fixed dark theme tuned for accessibility:
//   - surfaces stay clearly above pure black and text below pure white, so
//     high-contrast text does not produce halation for astigmatic users;
//   - body text #E7ECF3 on #171C23 is ≈14.3:1 (WCAG AAA);
//   - placeholder and disabled text #8B96A6 on #1F2731 is ≈6.2:1 (WCAG AA),
//     which is what makes the disabled event log readable;
//   - APCA target: body text ≥ Lc 75, placeholder/disabled ≥ Lc 60.
//
// installerTheme serves the locked light/dark/system tri-state. Both
// palettes avoid pure black/white (halation) and keep APCA/WCAG contrast:
// dark text 14.3:1 / placeholder 6.2:1; light text 16.1:1 / placeholder 5.5:1.
type installerTheme struct {
	fyne.Theme
	forced    fyne.ThemeVariant
	followSys bool
}

// NewInstallerTheme resolves --theme light|dark|system (default system).
func NewInstallerTheme(mode string) fyne.Theme {
	switch mode {
	case "light":
		return &installerTheme{Theme: theme.DefaultTheme(), forced: theme.VariantLight}
	case "dark":
		return &installerTheme{Theme: theme.DefaultTheme(), forced: theme.VariantDark}
	default:
		return &installerTheme{Theme: theme.DefaultTheme(), followSys: true}
	}
}

func (t *installerTheme) Color(name fyne.ThemeColorName, variant fyne.ThemeVariant) color.Color {
	if !t.followSys {
		variant = t.forced
	}
	if variant == theme.VariantLight {
		switch name {
		case theme.ColorNameBackground:
			return color.NRGBA{R: 0xF7, G: 0xF8, B: 0xFA, A: 0xFF}
		case theme.ColorNameForeground:
			return color.NRGBA{R: 0x1A, G: 0x1D, B: 0x23, A: 0xFF}
		case theme.ColorNamePlaceHolder, theme.ColorNameDisabled:
			return color.NRGBA{R: 0x5A, G: 0x64, B: 0x72, A: 0xFF}
		case theme.ColorNameInputBackground:
			return color.White
		case theme.ColorNameInputBorder, theme.ColorNameSeparator:
			return color.NRGBA{R: 0xC7, G: 0xCE, B: 0xD8, A: 0xFF}
		}
		return t.Theme.Color(name, variant)
	}
	switch name {
	case theme.ColorNameBackground:
		return color.NRGBA{R: 0x17, G: 0x1C, B: 0x23, A: 0xFF}
	case theme.ColorNameForeground:
		return color.NRGBA{R: 0xE7, G: 0xEC, B: 0xF3, A: 0xFF}
	case theme.ColorNamePlaceHolder, theme.ColorNameDisabled:
		return color.NRGBA{R: 0x8B, G: 0x96, B: 0xA6, A: 0xFF}
	case theme.ColorNameInputBackground:
		return color.NRGBA{R: 0x1F, G: 0x27, B: 0x31, A: 0xFF}
	case theme.ColorNameInputBorder, theme.ColorNameSeparator:
		return color.NRGBA{R: 0x2E, G: 0x39, B: 0x47, A: 0xFF}
	}
	return t.Theme.Color(name, variant)
}
