package plan

import "testing"

func TestRoundTripDebug(t *testing.T) {
	out := RenderEnvBlock("", map[string]string{"A_B": "x+y/z=", "C_D": "1:wQ=="})
	t.Logf("rendered:\n%q", out)
	back := ParseEnvBlock(out)
	t.Logf("parsed: %#v", back)
	if back["A_B"] != "x+y/z=" || back["C_D"] != "1:wQ==" {
		t.Fatal("round trip broken")
	}
}
