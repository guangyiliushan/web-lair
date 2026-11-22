#!/usr/bin/env bash
# Runtime-contract verification for a built image.
#
# Ten checks, one verdict line each, run against the image itself - not against
# the compose stack around it:
#
#   user           the process runs as uid 1000 (contract `image.user`), never root
#   exposed-port   the image declares 3000/tcp (contract `image.port`)
#   entrypoint     Entrypoint + Cmd resolve to the server command (`node build`)
#   health         GET /api/health answers 200 with status=ok
#   ready-404      no READY_TOKEN in production -> 404, indistinguishable from no route
#   ready-401      READY_TOKEN set, no bearer -> 401
#   ready-200      READY_TOKEN set, correct bearer, reachable DB -> 200 status=ready
#   ready-503      a degraded dependency -> 503 status=not_ready (never a hang, never 200)
#   migrate-entry  `bin/lair db migrate-prod --print` resolves inside the image
#   sigterm        SIGTERM stops the container without a SIGKILL escalation
#
# The app is probed from inside its own container (`docker exec ... node -e`),
# so no host port is published and nothing is exposed while verifying. The
# readiness token is generated per run and handed to the container through a
# 0600 env-file: it never appears in an argv (visible in `ps`) or in the log.
#
# usage:
#   bash deploy/verify-contract.sh <image>
#   VERIFY_DATABASE_URL=postgres://... bash deploy/verify-contract.sh <image>
#   bash deploy/verify-contract.sh --self-test
#   bash deploy/verify-contract.sh --help
#
# `ready-200` needs a reachable database: without VERIFY_DATABASE_URL the
# check reports SKIP (the other three readiness states still run). Release
# gates pass a throwaway database so all four states are exercised. A DSN on
# loopback is rewritten to `host.docker.internal` and the probe containers get
# `--add-host=host.docker.internal:host-gateway`: loopback inside a container
# is the container, and a workflow publishes its throwaway postgres on the
# runner. A docker too old to map that name is a setup error (exit 2), never a
# silent SKIP.
#
# tuning (env): VERIFY_READY_WAIT (30 s to boot), VERIFY_SIGTERM_TIMEOUT (30 s
# grace), VERIFY_EXPECTED_UID (1000), VERIFY_APP_PORT (3000), DOCKER (docker).
#
# `--self-test` runs this script end to end against deploy/tests/fake-docker.sh
# - no daemon, no image, no network - and asserts the verdicts for a good image
# and for one broken property at a time.
#
# exit: 0 every check passed (skips allowed), 1 at least one FAIL, 2 usage/setup.
# `bash` (not `./`) on purpose: core.filemode=false does not preserve 100755 in
# this repository unless the index is updated explicitly.
set -uo pipefail

SCRIPT_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
SELF="${SCRIPT_DIR}/$(basename "${BASH_SOURCE[0]}")"
DOCKER=${DOCKER:-docker}

APP_PORT=${VERIFY_APP_PORT:-3000}
EXPECTED_UID=${VERIFY_EXPECTED_UID:-1000}
READY_WAIT=${VERIFY_READY_WAIT:-30}
SIGTERM_WAIT=${VERIFY_SIGTERM_TIMEOUT:-30}
# A DSN on loopback names the probe *container*, not the host that runs the
# database. Rewrite the host to `host.docker.internal` and hand every probe
# container `--add-host=host.docker.internal:host-gateway`, so the same
# throwaway postgres a workflow publishes on the runner is reachable from
# inside the container (see the header).
LOOPBACK_DSN='^(postgres(ql)?://)(([^@/]*@))?(127(\.[0-9]+){3}|localhost|\[::1\])([:/?].*)?$'
# Matches a loopback host in any DSN shape, so a shape the rewrite above does
# not understand fails loudly instead of silently probing the container itself.
LOOPBACK_HINT='(^|[@/])(127(\.[0-9]+){3}|localhost|\[::1\])([:/?]|$)'
DATABASE_URL_FOR_PROBES=${VERIFY_DATABASE_URL:-}
LOOPBACK_REWRITTEN=0
DOCKER_RUN_EXTRA=()
if [ -n "$DATABASE_URL_FOR_PROBES" ]; then
	if [[ "$DATABASE_URL_FOR_PROBES" =~ $LOOPBACK_DSN ]]; then
		DATABASE_URL_FOR_PROBES="${BASH_REMATCH[1]}${BASH_REMATCH[3]}host.docker.internal${BASH_REMATCH[7]:-}"
		LOOPBACK_REWRITTEN=1
		DOCKER_RUN_EXTRA+=(--add-host=host.docker.internal:host-gateway)
	elif [[ "$DATABASE_URL_FOR_PROBES" =~ $LOOPBACK_HINT ]]; then
		echo "verify-contract: cannot rewrite the loopback host in VERIFY_DATABASE_URL; pass a postgres:// DSN whose host is the database, not the probe container" >&2
		exit 2
	fi
fi
# Deliberately unreachable: loopback port 1 refuses immediately *inside* the
# container, so the degraded readiness probe answers 503 instead of timing out.
CLOSED_DATABASE_URL='postgres://verify:verify@127.0.0.1:1/verify'

IMAGE=''
PASSED=0
FAILED=0
SKIPPED=0
CHECK_ID=''
CONTAINERS=()
ENV_FILES=()
TMP_DIR=''

# The header is this file's leading `#` block, not a line-number window: a
# fixed range started printing `set -uo pipefail` and the assignments under it
# as soon as the comment grew, so `--help` ended in shell code.
usage() {
	awk 'NR == 1 { next }
	     /^#/ { sub(/^# ?/, ""); print; next }
	     /^[[:space:]]*$/ { print ""; next }
	     { exit }' "$SELF"
}

# Verdict lines: exactly one per check. Context (a hint or captured output)
# follows indented, so `grep -c '^PASS\|^FAIL'` stays one per check.
begin() {
	CHECK_ID=$1
}

pass() {
	printf 'PASS  %-14s %s\n' "$CHECK_ID" "$1"
	PASSED=$((PASSED + 1))
}

fail() {
	printf 'FAIL  %-14s %s\n' "$CHECK_ID" "$1"
	FAILED=$((FAILED + 1))
	if [ -n "${2:-}" ]; then
		printf '%s\n' "$2" | tr -d '\r' | head -n 4 | sed 's/^/      | /'
	fi
}

skip() {
	printf 'SKIP  %-14s %s\n' "$CHECK_ID" "$1"
	SKIPPED=$((SKIPPED + 1))
}

one_line() {
	printf '%s' "$1" | tr '\n' ' ' | tr -s ' ' | cut -c1-240
}

http_code() {
	case "${1:-}" in
		[1-5][0-9][0-9]) printf '%s' "$1" ;;
		*) printf '000' ;;
	esac
}

body_of() {
	printf '%s\n' "$1" | tail -n +2
}

rand_hex() {
	head -c 16 /dev/urandom | od -An -tx1 | tr -d ' \n'
}

rand_b64() {
	head -c 32 /dev/urandom | base64 | tr -d '\n'
}

# `docker` is a native binary: under MSYS/Git Bash a `/tmp/...` path is not
# resolvable, so convert it when cygpath exists (Linux keeps the POSIX path).
docker_path() {
	if command -v cygpath >/dev/null 2>&1; then
		cygpath -w "$1"
	else
		printf '%s' "$1"
	fi
}

cleanup() {
	local container file
	for container in ${CONTAINERS[0]+"${CONTAINERS[@]}"}; do
		"$DOCKER" rm -f "$container" >/dev/null 2>&1
	done
	for file in ${ENV_FILES[0]+"${ENV_FILES[@]}"}; do
		rm -f "$file"
	done
	if [ -n "$TMP_DIR" ]; then rm -rf "$TMP_DIR"; fi
}
trap cleanup EXIT

# --- environment for the probed container -----------------------------------
#
# The same throwaway set deploy/verify-image.sh uses: enough for a production
# boot, nothing that looks like a deployment credential.
write_env() {
	local file=$1 token=$2 database_url=$3
	{
		printf 'ORIGIN=http://localhost\n'
		printf 'PORT=%s\n' "$APP_PORT"
		printf 'HOST=0.0.0.0\n'
		printf 'NODE_ENV=production\n'
		printf 'DATABASE_URL=%s\n' "$database_url"
		printf 'BETTER_AUTH_SECRET=%s\n' "$(rand_hex)"
		printf 'SUPPRESSION_HMAC_KEY=%s\n' "$(rand_b64)"
		printf 'SUBSCRIBE_TOKEN_SECRET=%s\n' "$(rand_b64)"
		if [ -n "$token" ]; then printf 'READY_TOKEN=%s\n' "$token"; fi
	} >"$file"
	chmod 600 "$file"
	ENV_FILES+=("$file")
}

start_app() {
	local name=$1 file=$2 out
	out=$("$DOCKER" run -d --name "$name" --env-file "$(docker_path "$file")" \
	${DOCKER_RUN_EXTRA[@]+"${DOCKER_RUN_EXTRA[@]}"} "$IMAGE" 2>&1)
	if [ $? -ne 0 ] || [ -z "$out" ]; then
		printf '%s' "$(one_line "$out")"
		return 1
	fi
	CONTAINERS+=("$name")
	printf '%s' "$(one_line "$out")"
	return 0
}

# The probe runs inside the container: no published port, no host networking,
# and the bearer is read from the container's own READY_TOKEN.
NODE_PROBE='const [url,mode]=process.argv.slice(1);const h=mode==="auth"&&process.env.READY_TOKEN?{authorization:"Bearer "+process.env.READY_TOKEN}:{};try{const r=await fetch(url,{headers:h});const b=await r.text();console.log(String(r.status));if(b)console.log(b)}catch(e){console.log("000");console.log(String((e&&e.message)||e))}'

probe() {
	local container=$1 path=$2 mode=${3:-none}
	"$DOCKER" exec "$container" node --input-type=module -e "$NODE_PROBE" \
		"http://127.0.0.1:${APP_PORT}${path}" "$mode" 2>&1
}

probe_code() {
	http_code "$(probe "$1" "$2" "${3:-none}" | head -n1)"
}

wait_for_server() {
	local container=$1 i code
	for i in $(seq 1 "$READY_WAIT"); do
		code=$(probe_code "$container" /api/health)
		if [ "$code" != '000' ]; then
			printf '%s' "$code"
			return 0
		fi
		sleep 1
	done
	printf '000'
}

logs_of() {
	"$DOCKER" logs "$1" 2>&1 | tail -n 20
}

# --- checks -----------------------------------------------------------------

check_metadata() {
	local config_user uid_out uid_status ports entry cmd argv

	begin user
	config_user=$("$DOCKER" image inspect --format '{{.Config.User}}' "$IMAGE" 2>/dev/null)
	uid_out=$("$DOCKER" run --rm --entrypoint id "$IMAGE" -u 2>&1)
	uid_status=$?
	if [ "$uid_status" -ne 0 ]; then
		fail "could not read the runtime uid: $(one_line "$uid_out")" \
			'hint: the image needs /usr/bin/id; seen when the runtime stage is scratch-based'
	elif [ "$uid_out" = "$EXPECTED_UID" ]; then
		pass "uid=${uid_out} Config.User=${config_user:-<empty>}"
	else
		fail "uid=${uid_out}, expected ${EXPECTED_UID} (Config.User=${config_user:-<empty>})" \
			'hint: Dockerfile USER must be the non-root deploy user'
	fi

	begin exposed-port
	ports=$("$DOCKER" image inspect --format '{{json .Config.ExposedPorts}}' "$IMAGE" 2>/dev/null)
	case "$ports" in
		*"\"${APP_PORT}/tcp\""*) pass "EXPOSE ${APP_PORT}/tcp" ;;
		*) fail "EXPOSE ${APP_PORT}/tcp is missing (ExposedPorts=${ports:-<empty>})" \
			'hint: Dockerfile EXPOSE; the reverse proxy targets this port' ;;
	esac

	begin entrypoint
	entry=$("$DOCKER" image inspect --format '{{json .Config.Entrypoint}}' "$IMAGE" 2>/dev/null)
	cmd=$("$DOCKER" image inspect --format '{{json .Config.Cmd}}' "$IMAGE" 2>/dev/null)
	argv=$(printf 'entrypoint=%s cmd=%s' "${entry:-null}" "${cmd:-null}")
	case "$(printf '%s %s' "$entry" "$cmd")" in
		*'"node"'*'"build"'*) pass "$argv" ;;
		*) fail "$argv does not launch the server (expected node + build)" \
			'hint: Dockerfile CMD ["node","build"]; a wrapper entrypoint must forward it' ;;
	esac
}

check_migrate_entry() {
	local out status
	begin migrate-entry
	out=$("$DOCKER" run --rm --entrypoint node "$IMAGE" bin/lair db migrate-prod --print 2>&1)
	status=$?
	if [ "$status" -ne 0 ]; then
		fail "bin/lair db migrate-prod --print exited ${status}" "$(one_line "$out")"
		return
	fi
	case "$out" in
		*scripts/migrate.ts*) pass "resolves to $(one_line "$out")" ;;
		*) fail "unexpected command line: $(one_line "$out")" \
			'hint: the manifest entry db migrate-prod moved; check scripts/manifest.ts' ;;
	esac
}

check_app_container() {
	local name=''
	name="verify-contract-$$-app"
	local file out code resp body

	write_env "$TMPDIR_VERIFY/env-app" '' "$CLOSED_DATABASE_URL"
	if ! out=$(start_app "$name" "$TMPDIR_VERIFY/env-app"); then
		begin health
		fail "docker run failed: ${out}" 'hint: see `docker run` above; the image may not start'
		begin ready-404
		fail "container did not start, so /api/ready could not be probed" ''
		return
	fi

	begin health
	code=$(wait_for_server "$name")
	if [ "$code" = '200' ]; then
		resp=$(probe "$name" /api/health)
		body=$(body_of "$resp")
		case "$body" in
			*'"status":"ok"'*) pass '200 status=ok' ;;
			*) fail "200 with an unexpected body: $(one_line "$body")" '' ;;
		esac
	elif [ "$code" = '000' ]; then
		fail "no answer on /api/health within ${READY_WAIT}s" "$(logs_of "$name")"
	else
		fail "GET /api/health -> ${code} (expected 200)" "$(logs_of "$name")"
	fi

	begin ready-404
	code=$(probe_code "$name" /api/ready)
	case "$code" in
		404) pass '404 with no READY_TOKEN in production' ;;
		000) fail 'no answer on /api/ready (the route must exist and answer)' "$(logs_of "$name")" ;;
		*) fail "GET /api/ready -> ${code} (expected 404: fail closed)" \
			'hint: without READY_TOKEN the route must be indistinguishable from a missing route' ;;
	esac
}

check_ready_states() {
	local token file code resp body name

	token=$(rand_b64 | cut -c1-32)

	begin ready-401
	name="verify-contract-$$-token"
	write_env "$TMPDIR_VERIFY/env-token" "$token" "$CLOSED_DATABASE_URL"
	if ! start_app "$name" "$TMPDIR_VERIFY/env-token" >/dev/null; then
		fail "container did not start" 'hint: readiness needs a bootable image'
		begin ready-200
		fail "container did not start" ''
		begin ready-503
		fail 'container did not start' ''
		return
	fi
	# Wait for the HTTP server before judging an auth answer: 000 means "not
	# listening yet", 401 means the gate itself answered.
	wait_for_server "$name" >/dev/null
	code=$(probe_code "$name" /api/ready)
	case "$code" in
		401) pass '401 without a bearer' ;;
		*) fail "GET /api/ready without a bearer -> ${code} (expected 401)" \
			'hint: READY_TOKEN is set, so every caller must present the bearer' ;;
	esac

	begin ready-200
	if [ -z "$DATABASE_URL_FOR_PROBES" ]; then
		skip 'needs VERIFY_DATABASE_URL (readiness cannot be green with every dependency down)'
	else
		name="verify-contract-$$-ready"
		write_env "$TMPDIR_VERIFY/env-ready" "$token" "$DATABASE_URL_FOR_PROBES"
		if start_app "$name" "$TMPDIR_VERIFY/env-ready" >/dev/null; then
			wait_for_server "$name" >/dev/null
			resp=$(probe "$name" /api/ready auth)
			code=$(http_code "$(printf '%s\n' "$resp" | head -n1)")
			body=$(body_of "$resp")
			if [ "$code" = '200' ]; then
				case "$body" in
					*'"status":"ready"'*) pass '200 status=ready' ;;
					*) fail "200 with an unexpected body: $(one_line "$body")" '' ;;
				esac
			else
				fail "GET /api/ready with a bearer -> ${code} (expected 200)" "$(one_line "$body")"
			fi
		else
			fail 'container did not start with VERIFY_DATABASE_URL' ''
		fi
	fi

	begin ready-503
	name="verify-contract-$$-degraded"
	write_env "$TMPDIR_VERIFY/env-degraded" "$token" "$CLOSED_DATABASE_URL"
	if start_app "$name" "$TMPDIR_VERIFY/env-degraded" >/dev/null; then
		wait_for_server "$name" >/dev/null
		resp=$(probe "$name" /api/ready auth)
		code=$(http_code "$(printf '%s\n' "$resp" | head -n1)")
		body=$(body_of "$resp")
		if [ "$code" = '503' ]; then
			case "$body" in
				*'"status":"not_ready"'*) pass '503 status=not_ready with the database down' ;;
				*) fail "503 with an unexpected body: $(one_line "$body")" '' ;;
			esac
		else
			fail "GET /api/ready with the database down -> ${code} (expected 503)" \
				'hint: a dependency failure must degrade the answer, not raise or hang'
		fi
	else
		fail 'container did not start' ''
	fi
}

check_sigterm() {
	local name="verify-contract-$$-app" i running code

	begin sigterm
	if ! "$DOCKER" inspect --format '{{.State.Running}}' "$name" >/dev/null 2>&1; then
		fail 'the app container is not running, so SIGTERM could not be delivered' ''
		return
	fi
	"$DOCKER" kill -s TERM "$name" >/dev/null 2>&1
	running='true'
	for i in $(seq 1 "$SIGTERM_WAIT"); do
		running=$("$DOCKER" inspect --format '{{.State.Running}}' "$name" 2>/dev/null)
		[ "$running" = 'false' ] && break
		sleep 1
	done
	if [ "$running" != 'false' ]; then
		fail "still running ${SIGTERM_WAIT}s after SIGTERM (the supervisor would SIGKILL it)" \
			'hint: the server must handle SIGTERM and close its listener'
		return
	fi
	code=$("$DOCKER" inspect --format '{{.State.ExitCode}}' "$name" 2>/dev/null)
	case "$code" in
		0 | 143) pass "exited on SIGTERM (code=${code})" ;;
		137) fail 'killed by SIGKILL instead of shutting down on SIGTERM' \
			'hint: SIGTERM was ignored for the whole grace period' ;;
		*) fail "exited with code=${code} after SIGTERM (expected 0 or 143)" '' ;;
	esac
}

run_checks() {
	TMP_DIR=$(mktemp -d)
	TMPDIR_VERIFY=$TMP_DIR
	printf 'verify-contract: %s (port %s, uid %s)\n\n' "$IMAGE" "$APP_PORT" "$EXPECTED_UID"
	check_metadata
	check_migrate_entry
	check_app_container
	check_ready_states
	check_sigterm
	printf '\n%d checks: %d pass, %d fail, %d skip\n' \
		"$((PASSED + FAILED + SKIPPED))" "$PASSED" "$FAILED" "$SKIPPED"
	if [ "$FAILED" -gt 0 ]; then exit 1; fi
	exit 0
}

# --- offline self-test ------------------------------------------------------
#
# One scenario per contract break. Each case runs this same script (no special
# casing in the checks) with the fake docker first on the path, then asserts
# the exit code, the failing check id, and that every check still printed one
# verdict line.

self_test() {
	local shim="${SCRIPT_DIR}/tests/fake-docker.sh"
	if [ ! -f "$shim" ]; then
		echo "self-test: missing ${shim}" >&2
		exit 2
	fi
	local root
	root=$(mktemp -d)
	local wrapper="${root}/docker"
	printf '#!/usr/bin/env bash\nexec bash "%s" "$@"\n' "$shim" >"$wrapper"
	chmod +x "$wrapper"

	local cases=0
	local failures=0

	run_case() {
		local name=$1 expected=$2 expect_fail=${3:-}
		shift 3
		cases=$((cases + 1))
		local state="${root}/${name}"
		mkdir -p "$state"
		local out status verdicts
		out=$(env FAKE_STATE="$state" DOCKER="$wrapper" IMAGE='web-lair:verify' \
			VERIFY_READY_WAIT=2 VERIFY_SIGTERM_TIMEOUT=2 "$@" \
			bash "$SELF" 'web-lair:verify' 2>&1)
		status=$?
		verdicts=$(printf '%s\n' "$out" | grep -cE '^(PASS|FAIL|SKIP)  ')

		local problems=''
		[ "$status" -eq "$expected" ] || problems="exit=${status} expected=${expected}"
		[ "$verdicts" -eq 10 ] || problems="${problems} verdict_lines=${verdicts} expected=10"
		if [ -n "$expect_fail" ]; then
			printf '%s\n' "$out" | grep -qE "^FAIL  ${expect_fail} " ||
				problems="${problems} missing 'FAIL  ${expect_fail}'"
		elif printf '%s\n' "$out" | grep -q '^FAIL '; then
			problems="${problems} unexpected FAIL"
		fi

		if [ -z "$problems" ]; then
			printf 'PASS  self-test %s (exit %s)\n' "$name" "$status"
		else
			failures=$((failures + 1))
			printf 'FAIL  self-test %s: %s\n' "$name" "$problems"
			printf '%s\n' "$out" | sed 's/^/      | /'
		fi
	}

	printf 'verify-contract self-test (fake docker: %s)\n\n' "$shim"

	run_case good 0 '' VERIFY_DATABASE_URL='postgres://verify:verify@db:5432/verify'
	run_case root-user 1 user FAKE_USER='root' FAKE_UID_OUT='0' \
		VERIFY_DATABASE_URL='postgres://verify:verify@db:5432/verify'
	run_case missing-port 1 exposed-port FAKE_EXPOSED_PORTS='{}' \
		VERIFY_DATABASE_URL='postgres://verify:verify@db:5432/verify'
	run_case wrong-entrypoint 1 entrypoint FAKE_CMD='["node","server.js"]' \
		VERIFY_DATABASE_URL='postgres://verify:verify@db:5432/verify'
	run_case health-down 1 health FAKE_HEALTH_CODE='500' \
		VERIFY_DATABASE_URL='postgres://verify:verify@db:5432/verify'
	run_case ready-fail-open 1 ready-401 FAKE_READY_NOAUTH='200' \
		VERIFY_DATABASE_URL='postgres://verify:verify@db:5432/verify'
	run_case ready-404-leaks 1 ready-404 FAKE_READY_NO_TOKEN='200' \
		VERIFY_DATABASE_URL='postgres://verify:verify@db:5432/verify'
	run_case ready-200-not-ready 1 ready-200 FAKE_READY_AUTH='503' \
		VERIFY_DATABASE_URL='postgres://verify:verify@db:5432/verify'
	run_case ready-503-green 1 ready-503 FAKE_READY_DEGRADED='200' \
		VERIFY_DATABASE_URL='postgres://verify:verify@db:5432/verify'
	run_case migrate-entry-broken 1 migrate-entry FAKE_MIGRATE_EXIT='1' \
		VERIFY_DATABASE_URL='postgres://verify:verify@db:5432/verify'
	run_case sigterm-ignored 1 sigterm FAKE_SIGTERM_IGNORE='1' \
		VERIFY_DATABASE_URL='postgres://verify:verify@db:5432/verify'
	run_case no-database 0 '' VERIFY_READY_WAIT=2

	rm -rf "$root"
	printf '\nself-test: %d scenarios, %d failed\n' "$cases" "$failures"
	[ "$failures" -eq 0 ] || exit 1
	exit 0
}

# --- entry -------------------------------------------------------------------

case "${1:-}" in
	'' | -h | --help)
		usage
		if [ -z "${1:-}" ]; then exit 2; fi
		exit 0
		;;
	--self-test)
		self_test
		;;
	-*)
		echo "verify-contract: unknown option: $1" >&2
		usage >&2
		exit 2
		;;
	*)
		IMAGE=$1
		;;
esac

if ! command -v "$DOCKER" >/dev/null 2>&1; then
	echo "verify-contract: docker not found (DOCKER=${DOCKER})" >&2
	exit 2
fi
if ! "$DOCKER" image inspect --format '{{.Config.User}}' "$IMAGE" >/dev/null 2>&1; then
	echo "verify-contract: cannot inspect image '${IMAGE}' (missing image or daemon down)" >&2
	exit 2
fi
# `--add-host=...:host-gateway` is the only way a probe container can reach a
# database published on the runner. Docker < 20.10 rejects the value at
# `docker run`, which would fail every readiness check with a message about the
# host mapping rather than about the contract; and dropping the mapping would
# turn `ready-200` into a SKIP that looks green. Fail as a setup error instead.
if [ "$LOOPBACK_REWRITTEN" = 1 ]; then
	if ! "$DOCKER" run --rm --add-host=host.docker.internal:host-gateway \
		--entrypoint /bin/sh "$IMAGE" -c true >/dev/null 2>&1; then
		echo "verify-contract: VERIFY_DATABASE_URL points at loopback and this docker cannot map host.docker.internal (needs --add-host host-gateway, Docker 20.10+); pass a DSN the probe container can reach" >&2
		exit 2
	fi
fi

run_checks
