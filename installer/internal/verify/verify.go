// Package verify parses the app's install-verify/v1 document
// (scripts/verify-install.ts) into the installer's api.Verify and runs the
// contract verify entry inside the app container (step 7).
package verify

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
)

// rawReport mirrors install-verify/v1 (frozen by the app; scripts/verify-install.ts).
type rawReport struct {
	Schema string `json:"schema"`
	OK     bool   `json:"ok"`
	Checks []struct {
		ID       string `json:"id"`
		Required bool   `json:"required"`
		Status   string `json:"status"` // pass|fail|skip|error|timeout
		Reason   string `json:"reason,omitempty"`
		Code     string `json:"code,omitempty"`
		Detail   string `json:"detail,omitempty"`
	} `json:"checks"`
}

// Parse maps install-verify/v1 into api.Verify. skip → skipped;
// error/timeout → fail (the runner produced them, they are not optional).
func Parse(doc []byte) (apiVerify, error) {
	var raw rawReport
	if err := json.Unmarshal(doc, &raw); err != nil {
		return apiVerify{}, fmt.Errorf("verify doc: %w", err)
	}
	if !strings.HasPrefix(raw.Schema, "install-verify/") {
		return apiVerify{}, fmt.Errorf("verify doc schema %q is not install-verify/*", raw.Schema)
	}
	out := apiVerify{SchemaVersion: 1, PassedRequired: raw.OK}
	for _, c := range raw.Checks {
		status := "pass"
		switch c.Status {
		case "pass":
		case "skip":
			status = "skipped"
		default: // fail | error | timeout
			status = "fail"
		}
		out.Items = append(out.Items, item{
			ID: c.ID, Name: c.ID, Required: c.Required, Status: status,
			Code: c.Code, Detail: firstNonEmpty(c.Detail, c.Reason),
		})
	}
	return out, nil
}

func firstNonEmpty(a, b string) string {
	if a != "" {
		return a
	}
	return b
}

// Run executes the verify argv (compose exec … node bin/lair install verify
// --json) and parses its stdout. The raw output is returned for receipts.
type Runner func(ctx context.Context, argv []string) (string, error)

func Run(ctx context.Context, run Runner, argv []string) (apiVerify, string, error) {
	stdout, err := run(ctx, argv)
	if err != nil {
		return apiVerify{}, stdout, fmt.Errorf("verify exec: %w", err)
	}
	v, err := Parse([]byte(stdout))
	if err != nil {
		return apiVerify{}, stdout, err
	}
	return v, stdout, nil
}
