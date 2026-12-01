// Package api defines the versioned contracts shared by the CLI, TUI and GUI
// front-ends and the installer core (API frozen).
//
// Wire rules:
//   - Events are emitted by the privileged apply process as JSONL on stdout;
//     pkexec passes stdio through, so the unprivileged GUI reads the same
//     stream the CLI gets.
//   - Pause/abort are cooperative files in a user-owned control dir; the root
//     process polls between steps. Signals to a pkexec child must not be relied on.
//   - apply never trusts a plan file: it re-derives the Plan from Answers under
//     root and compares against --expect-plan-hash. Secrets never travel in
//     Answers or Events; only secretRef names.
package api

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"time"
)

// Schema versions. Bump on incompatible changes; front-ends must refuse
// payloads with an unknown major version.
const (
	SchemaState   = 1
	SchemaAnswers = 1
	SchemaPlan    = 2 // v2: added delete-file kind (uninstall)
	SchemaEvent   = 1
	SchemaReceipt = 1
	SchemaVerify  = 1
)

// StateName is the install lifecycle.
type StateName string

const (
	StateAbsent    StateName = "absent"
	StatePlanned   StateName = "planned"
	StateApplying  StateName = "applying"
	StateInstalled StateName = "installed"
	StateDegraded  StateName = "degraded"
	StateUpgrading StateName = "upgrading"
	StateRepairing StateName = "repairing"
)

// State is the summary of state.json. Identity is three-source
// (state + container labels + machineIdHash); the DB marker is deferred to
// v1.1 and is intentionally absent here.
type State struct {
	SchemaVersion   int       `json:"schemaVersion"`
	InstallID       string    `json:"installId"`     // uuid v4
	HostID          string    `json:"hostId"`        // uuid v4, random per host
	MachineIDHash   string    `json:"machineIdHash"` // sha256 hex of /etc/machine-id
	ContractVersion string    `json:"contractVersion"`
	ImageDigest     string    `json:"imageDigest"` // name@sha256:...
	State           StateName `json:"state"`
	PlanHash        string    `json:"planHash,omitempty"`
	StepIndex       int       `json:"stepIndex,omitempty"` // in-flight step; journal is authoritative
	CreatedAt       time.Time `json:"createdAt"`
	UpdatedAt       time.Time `json:"updatedAt"`
}

// Answers is the 10-step wizard output. No secret values ever appear here;
// external services carry connection facts plus a secretRef name only.
type Answers struct {
	SchemaVersion int               `json:"schemaVersion"`
	Components    []string          `json:"components"` // subset of internal/model component table
	Paths         Paths             `json:"paths"`
	Domain        Domain            `json:"domain"`
	External      External          `json:"external"`
	Integrations  map[string]string `json:"integrations,omitempty"`  // optional integration env (key→value; empty value = registered only)
	OfflineImages []OfflineImage    `json:"offlineImages,omitempty"` // preloaded archives; no registry pull for a listed component
}

// OfflineImage names an archive loaded with docker load. The digest is the
// required commitment checked after load; no archive bytes enter Answers.
type OfflineImage struct {
	Component string `json:"component"`
	Tar       string `json:"tar"`
	Digest    string `json:"digest"`
}

type Paths struct {
	AppDir    string `json:"appDir"`
	DataDir   string `json:"dataDir"`
	BackupDir string `json:"backupDir"`
}

type Domain struct {
	Domain    string `json:"domain"`
	ACMEEmail string `json:"acmeEmail"`
	Origin    string `json:"origin"`
	// v1.1 (additive): edge topology decides the DNS pre-check semantics and
	// whether caddy is rendered. direct|cloudflare|nat|existing ("" = direct).
	Topology string `json:"topology,omitempty"`
}

type External struct {
	Postgres ExternalService `json:"postgres"`
	S3       ExternalService `json:"s3"`
	SMTP     ExternalService `json:"smtp"`
}

// ExternalService: probeable facts + a secretRef; the secret itself is
// written only by the privileged apply (write-only).
type ExternalService struct {
	Mode      string `json:"mode"` // internal|external|disabled
	Host      string `json:"host,omitempty"`
	Port      int    `json:"port,omitempty"`
	Database  string `json:"database,omitempty"` // postgres
	User      string `json:"user,omitempty"`
	Bucket    string `json:"bucket,omitempty"` // s3
	SecretRef string `json:"secretRef,omitempty"`
	// v1.1 (additive), smtp only. The DKIM private key is a secretRef
	// (MAIL_DKIM_PRIVATE_KEY) whose VALUE travels via the 0600 secrets channel.
	From         string `json:"from,omitempty"`         // MAIL_FROM
	DKIMDomain   string `json:"dkimDomain,omitempty"`   // MAIL_DKIM_DOMAIN
	DKIMSelector string `json:"dkimSelector,omitempty"` // MAIL_DKIM_SELECTOR
}

// StepKind enumerates the privileged action classes (whitelist-registered).
type StepKind string

const (
	StepWriteFile  StepKind = "write-file" // rendered artifact / managed .env block
	StepPullImage  StepKind = "pull-image"
	StepExec       StepKind = "exec" // argv from exec registry, no shell
	StepMigrate    StepKind = "migrate"
	StepRestart    StepKind = "restart"
	StepVerify     StepKind = "verify"
	StepDeleteFile StepKind = "delete-file" // installer-owned paths only
	StepLoadImage  StepKind = "load-image"  // offline: docker load -i <tar>; digest verified after load (v1.1)
)

// Step is one unit of the plan. Argv values are concrete arguments for a
// whitelisted program; free-form shell strings are rejected by the executor.
type Step struct {
	ID          string   `json:"id"`
	Title       string   `json:"title"`
	Kind        StepKind `json:"kind"`
	Argv        []string `json:"argv,omitempty"`
	WritePath   string   `json:"writePath,omitempty"`
	Image       string   `json:"image,omitempty"`  // image reference pulled, loaded, restarted, or verified
	Digest      string   `json:"digest,omitempty"` // sha256 commitment for load-image
	Destructive bool     `json:"destructive,omitempty"`
	// Optional steps tolerate failure with a warning event (e.g. pausing a
	// timer an install predating host-unit support never created). Additive
	// + omitempty keeps existing plan hashes stable.
	Optional         bool `json:"optional,omitempty"`
	EstimatedSeconds int  `json:"estimatedSeconds,omitempty"`
}

// Plan is the preview artifact. It is display-only: apply re-derives it from
// Answers under root and refuses on hash mismatch.
type Plan struct {
	SchemaVersion    int    `json:"schemaVersion"`
	InstallID        string `json:"installId"`
	PlanHash         string `json:"planHash"`
	Steps            []Step `json:"steps"`
	EstimatedSeconds int    `json:"estimatedSeconds"`
}

// PlanHashOf derives the commitment hash from answers + steps the same way on
// both sides of the privilege boundary. json.Marshal over structs has a
// deterministic field order, so both sides hash identical bytes.
func PlanHashOf(a Answers, steps []Step) (string, error) {
	payload := struct {
		Answers Answers `json:"answers"`
		Steps   []Step  `json:"steps"`
	}{a, steps}
	b, err := json.Marshal(payload)
	if err != nil {
		return "", err
	}
	sum := sha256.Sum256(b)
	return "sha256:" + hex.EncodeToString(sum[:]), nil
}

// Event is installer.event/v1, emitted as one JSON object per line
// on the privileged process stdout.
type Event struct {
	SchemaVersion int       `json:"schemaVersion"`
	InstallID     string    `json:"installId"`
	Seq           int64     `json:"seq"`
	TS            time.Time `json:"ts"`
	Step          string    `json:"step"`
	Phase         string    `json:"phase"` // start|post|pause|abort|resume|done
	Level         string    `json:"level"` // info|warn|error
	Code          string    `json:"code,omitempty"`
	Msg           string    `json:"msg"`
}

// WriteEventLine emits one Event as a JSONL line.
func WriteEventLine(w io.Writer, e Event) error {
	b, err := json.Marshal(e)
	if err != nil {
		return err
	}
	_, err = fmt.Fprintln(w, string(b))
	return err
}

// Versions are the four version axes of install-report/v1.
type Versions struct {
	Installer string `json:"installer"`
	AppImage  string `json:"appImage"` // name@sha256:...
	Contract  string `json:"contract"`
	Schema    string `json:"schema"`
}

type StepResult struct {
	ID        string `json:"id"`
	ExitCode  int    `json:"exitCode"`
	Durations int64  `json:"durationMs"`
}

// FileFingerprint: rendered artifacts + managed .env block sha256.
type FileFingerprint struct {
	Path   string `json:"path"`
	SHA256 string `json:"sha256"`
}

// SecretRecovery records where a named secret was written. Values never
// appear here; the name and managed file location are enough for the
// operator's offline recovery note.
type SecretRecovery struct {
	Name string `json:"name"`
	Path string `json:"path"`
}

// Receipt is install-report/v1.
type Receipt struct {
	SchemaVersion  int               `json:"schemaVersion"`
	InstallID      string            `json:"installId"`
	Versions       Versions          `json:"versions"`
	ImageDigest    string            `json:"imageDigest"`
	PlanHash       string            `json:"planHash"`
	Decisions      map[string]string `json:"decisions,omitempty"`
	Steps          []StepResult      `json:"steps"`
	Verify         Verify            `json:"verify"`
	Files          []FileFingerprint `json:"files"`
	SecretRefs     []string          `json:"secretRefs"` // names only, never values
	SecretRecovery []SecretRecovery  `json:"secretRecovery,omitempty"`
}

// Verify is install verify (10 checks; required vs optional).
type Verify struct {
	SchemaVersion  int          `json:"schemaVersion"`
	Items          []VerifyItem `json:"items"`
	PassedRequired bool         `json:"passedRequired"`
}

type VerifyItem struct {
	ID       string `json:"id"` // VL-01..VL-10
	Name     string `json:"name"`
	Required bool   `json:"required"`
	Status   string `json:"status"` // pass|warn|fail|skipped
	Code     string `json:"code,omitempty"`
	Detail   string `json:"detail,omitempty"`
}

// Exit codes: 0 ok / 1 unexpected / 2 config / 3 conflict
// (incl. planHash mismatch) / 4 probe / 5 exec (incl. abort) / 6 verify /
// 7 lock conflict.
const (
	ExitOK         = 0
	ExitUnexpected = 1
	ExitConfig     = 2
	ExitConflict   = 3
	ExitProbe      = 4
	ExitExec       = 5
	ExitVerify     = 6
	ExitLock       = 7
)
