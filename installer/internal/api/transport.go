package api

import "context"

// Transport is the single front-end contract: CLI, TUI and GUI
// all drive the 10-step flow through it. engine.Transport implements it;
// front-ends depend on this interface only.
type Transport interface {
	State() (State, error)
	Submit(Answers) error
	Preview() (Plan, error)
	// Apply re-derives the plan, enforces the hash commitment
	// and drives the state machine. expectHash is the hash the user saw.
	Apply(ctx context.Context, expectHash, installID string) (State, error)
}
