package engine

import (
	"path/filepath"
	"testing"

	"web-lair/installer/internal/contract"
	"web-lair/installer/internal/model"
)

func modelLoad() (*model.Components, error) {
	return model.Load(filepath.Join("..", "model", "components.yaml"))
}

func contractLoad() (*contract.Contract, error) {
	return contract.Load(
		filepath.Join("..", "..", "..", "deploy", "contract.schema.json"),
		filepath.Join("..", "..", "..", "deploy", "contract.json"))
}

func newWithRunner(t *testing.T, runner Runner) *Transport {
	t.Helper()
	return &Transport{
		Store:   stateStore(t),
		Runner:  runner,
		Control: execControl(),
	}
}
