package state

import (
	"os"
	"testing"

	"web-lair/installer/internal/api"
)

// kill -9 mid-append leaves a torn final line; Journal must drop it
// and keep the readable prefix so recovery stays usable.
func TestJournalTornTailDropped(t *testing.T) {
	s := newStore(t)
	for seq := int64(1); seq <= 2; seq++ {
		if err := s.AppendJournal(api.Event{SchemaVersion: api.SchemaEvent, InstallID: "i", Seq: seq, Step: "S1", Phase: "post", Level: "info"}); err != nil {
			t.Fatal(err)
		}
	}
	f, err := os.OpenFile(s.journalPath(), os.O_APPEND|os.O_WRONLY, 0o600)
	if err != nil {
		t.Fatal(err)
	}
	_, _ = f.WriteString(`{"schemaVersion":1,"install`)
	f.Close()

	j, err := s.Journal()
	if err != nil {
		t.Fatalf("torn tail must not error: %v", err)
	}
	if len(j) != 2 {
		t.Fatalf("want 2 valid events, got %d", len(j))
	}
	if j[1].Seq != 2 {
		t.Fatalf("valid prefix wrong: %+v", j)
	}
}
