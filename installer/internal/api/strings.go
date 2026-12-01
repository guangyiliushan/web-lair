package api

import (
	_ "embed"
	"encoding/json"
)

//go:embed strings.zh.json
var zhRaw []byte

//go:embed strings.en.json
var enRaw []byte

var (
	stringsZh = map[string]string{}
	stringsEn = map[string]string{}
)

func init() {
	_ = json.Unmarshal(zhRaw, &stringsZh)
	_ = json.Unmarshal(enRaw, &stringsEn)
}

// S returns the localized string for key in lang ("zh"/"en"), falling back to
// zh, then to the key itself. The table is frozen; TUI/GUI share it.
func S(lang, key string) string {
	m := stringsZh
	if lang == "en" {
		m = stringsEn
	}
	if v, ok := m[key]; ok {
		return v
	}
	if v, ok := stringsZh[key]; ok {
		return v
	}
	return key
}
