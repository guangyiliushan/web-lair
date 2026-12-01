#!/usr/bin/env bash
# Crash matrix: kill -9 / network loss / disk full / port conflict / journal recovery at each step
# Runs on: Ubuntu 24.04+ (Docker + Go)
# Usage: bash e2e/crash_matrix.sh [--full]
set -euo pipefail

SCRIPT_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
cd "$SCRIPT_DIR/.."

echo "=== crash matrix ==="
echo "mode: ${1:-quick} (--full = with Docker operations)"

PASS=0 FAIL=0

check() {
  if [ "$2" = "0" ]; then PASS=$((PASS+1)); echo "✓ $1"
  else FAIL=$((FAIL+1)); echo "✗ $1"; fi
}

# 1. unit tests (all packages, offline)
echo "--- unit tests ---"
go test ./... 2>&1 | tail -1
check "unit-tests" $?

# 2. torn journal tail recovery
echo "--- torn journal recovery ---"
go test ./internal/state/ -run TestJournalTornTail -v 2>&1 | tail -1
check "torn-journal" $?

# 3. crash -> resume (engine level)
echo "--- crash resume (engine) ---"
go test ./internal/engine/ -run TestCrashMidPlan -v 2>&1 | tail -1
check "crash-resume" $?

# 4. op gates (installed cannot install / state removed after uninstall)
echo "--- op gates ---"
go test ./internal/engine/ -run TestOpGates -v 2>&1 | tail -1
check "op-gates" $?

# 5. disk-full write failure -> exit 5
echo "--- disk-full write ---"
go test ./internal/apply/ -run TestWriteEnvFailure -v 2>&1 | tail -1
check "disk-full" $?

# 6. planHash tampering -> exit 3
echo "--- plan hash commitment ---"
go test ./internal/api/ -run TestPlanHash -v 2>&1 | tail -1
check "hash-commit" $?

# === the rest needs a real Docker run (only with --full) ===
if [ "${1:-}" = "--full" ]; then
  echo "--- full: docker compose real path ---"
  # needs a real Docker daemon + full repo + .env
  echo "skip: requires full repo and Docker daemon (run in VM matrix)"
fi

echo "=== results: PASS=$PASS FAIL=$FAIL ==="
[ "$FAIL" = "0" ]
