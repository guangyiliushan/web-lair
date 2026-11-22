#!/usr/bin/env bash
# Offline stand-in for `docker`, used by `deploy/verify-contract.sh --self-test`.
#
# It answers the exact subcommand shapes verify-contract.sh issues, driven by
# FAKE_* variables, so the verifier can be exercised end to end without a
# daemon, an image or a network:
#
#   FAKE_USER            {{.Config.User}}                     (1000:1000)
#   FAKE_UID_OUT         `run --entrypoint id IMAGE -u`       (1000)
#   FAKE_EXPOSED_PORTS   {{json .Config.ExposedPorts}}        ({"3000/tcp":{}})
#   FAKE_ENTRYPOINT      {{json .Config.Entrypoint}}          (null)
#   FAKE_CMD             {{json .Config.Cmd}}                 (["node","build"])
#   FAKE_HEALTH_CODE     /api/health status                   (200)
#   FAKE_READY_NO_TOKEN  /api/ready on the token-less image   (404)
#   FAKE_READY_NOAUTH    /api/ready with a token, no bearer   (401)
#   FAKE_READY_AUTH      /api/ready with a token and bearer   (200)
#   FAKE_READY_DEGRADED  /api/ready with a dependency down    (503)
#   FAKE_MIGRATE_EXIT    `bin/lair db migrate-prod --print`    (0)
#   FAKE_SIGTERM_IGNORE  1 = keep running after SIGTERM        (0)
#   FAKE_SIGTERM_EXIT    exit code recorded after SIGTERM      (0)
#
# Container names carry the role in their last dash-segment (`...-app`,
# `...-token`, `...-ready`, `...-degraded`), because that is how the verifier
# distinguishes the three readiness scenarios. State lives in $FAKE_STATE so
# `inspect` can report `Running` / `ExitCode` after a signal.
#
# Not executable on purpose: the self-test writes a wrapper that runs it with
# `bash`, so a checkout with core.filemode=false still works.

set -uo pipefail

STATE=${FAKE_STATE:?FAKE_STATE must name a writable scenario directory}
CONTAINERS="${STATE}/containers"
mkdir -p "$CONTAINERS"

value() { # variable-name default
	local name=$1 fallback=$2
	printf '%s' "${!name:-$fallback}"
}

cmd=${1:-}
shift || true

case "$cmd" in
image)
	sub=${1:-}
	shift || true
	if [ "$sub" != 'inspect' ]; then
		echo "fake-docker: unsupported 'image ${sub}'" >&2
		exit 1
	fi
	format=''
	while [ $# -gt 0 ]; do
		case "$1" in
		--format | -f)
			format=${2:-}
			shift 2
			;;
		*) shift ;;
		esac
	done
	case "$format" in
	'{{.Config.User}}') value FAKE_USER '1000:1000' ;;
	'{{json .Config.ExposedPorts}}') value FAKE_EXPOSED_PORTS '{"3000/tcp":{}}' ;;
	'{{json .Config.Entrypoint}}') value FAKE_ENTRYPOINT 'null' ;;
	'{{json .Config.Cmd}}') value FAKE_CMD '["node","build"]' ;;
	*) printf 'null' ;;
	esac
	printf '\n'
	;;

run)
	detached=0
	name=''
	entry=''
	while [ $# -gt 0 ]; do
		case "$1" in
		-d | --detach)
			detached=1
			shift
			;;
		--rm | -q | --init)
			shift
			;;
		--name)
			name=${2:-}
			shift 2
			;;
		--entrypoint)
			entry=${2:-}
			shift 2
			;;
		--env-file | -e | --env | -p | --publish | --network | -v | --volume | -w | --workdir)
			shift 2
			;;
		-*)
			shift
			;;
		*)
			break
			;;
		esac
	done
	# Remaining argv: image [command...]
	shift || true

	if [ "$detached" -eq 1 ]; then
		if [ -z "$name" ]; then
			echo 'fake-docker: -d needs --name' >&2
			exit 1
		fi
		mkdir -p "${CONTAINERS}/${name}"
		printf 'true\n' >"${CONTAINERS}/${name}/running"
		printf '%s\n' "$(value FAKE_SIGTERM_EXIT '0')" >"${CONTAINERS}/${name}/exit"
		printf 'fake-container-%s\n' "$name"
		exit 0
	fi

	case "$entry" in
	id)
		printf '%s\n' "$(value FAKE_UID_OUT '1000')"
		exit 0
		;;
	node)
		case " $* " in
		*' bin/lair db migrate-prod --print '*)
			printf '%s\n' "$(value FAKE_MIGRATE_OUTPUT 'node scripts/migrate.ts')"
			exit "$(value FAKE_MIGRATE_EXIT '0')"
			;;
		esac
		exit 0
		;;
	esac
	exit 0
	;;

exec)
	cid=${1:-}
	shift || true
	while [ $# -gt 0 ]; do
		case "$1" in
		-e | --env | -w | --workdir | -u | --user)
			shift 2
			;;
		-i | -t | --interactive | --tty)
			shift
			;;
		*)
			break
			;;
		esac
	done
	# node --input-type=module -e <script> <url> <mode>
	args=("$@")
	count=${#args[@]}
	url=${args[$((count - 2))]:-}
	mode=${args[$((count - 1))]:-none}
	role=${cid##*-}

	case "$url" in
	*/api/health)
		printf '%s\n' "$(value FAKE_HEALTH_CODE '200')"
		value FAKE_HEALTH_BODY '{"status":"ok","uptime":1}'
		printf '\n'
		;;
	*/api/ready)
		case "$role" in
		app)
			printf '%s\n' "$(value FAKE_READY_NO_TOKEN '404')"
			;;
		token | ready)
			if [ "$mode" = 'auth' ]; then
				printf '%s\n' "$(value FAKE_READY_AUTH '200')"
				value FAKE_READY_AUTH_BODY \
					'{"status":"ready","db":"ok","valkey":"disabled","checkedAt":"2026-01-01T00:00:00.000Z","cached":false}'
				printf '\n'
			else
				printf '%s\n' "$(value FAKE_READY_NOAUTH '401')"
				printf '{"status":"unauthorized"}\n'
			fi
			;;
		degraded)
			printf '%s\n' "$(value FAKE_READY_DEGRADED '503')"
			value FAKE_READY_DEGRADED_BODY \
				'{"status":"not_ready","db":"fail","valkey":"disabled","checkedAt":"2026-01-01T00:00:00.000Z","cached":false}'
			printf '\n'
			;;
		*)
			printf '000\n'
			;;
		esac
		;;
	*)
		printf '000\n'
		;;
	esac
	exit 0
	;;

inspect)
	format=''
	name=''
	while [ $# -gt 0 ]; do
		case "$1" in
		--format | -f)
			format=${2:-}
			shift 2
			;;
		*)
			name=$1
			shift
			;;
		esac
	done
	dir="${CONTAINERS}/${name}"
	[ -d "$dir" ] || {
		echo "Error: No such container: ${name}" >&2
		exit 1
	}
	case "$format" in
	'{{.State.Running}}') cat "${dir}/running" 2>/dev/null || printf 'false\n' ;;
	'{{.State.ExitCode}}') cat "${dir}/exit" 2>/dev/null || printf '1\n' ;;
	*) printf '{}\n' ;;
	esac
	;;

kill)
	signal='TERM'
	name=''
	while [ $# -gt 0 ]; do
		case "$1" in
		-s | --signal)
			signal=${2:-}
			shift 2
			;;
		-*)
			shift
			;;
		*)
			name=$1
			shift
			;;
		esac
	done
	dir="${CONTAINERS}/${name}"
	[ -d "$dir" ] || {
		echo "Error: No such container: ${name}" >&2
		exit 1
	}
	if [ "$(value FAKE_SIGTERM_IGNORE '0')" = '1' ]; then exit 0; fi
	printf 'false\n' >"${dir}/running"
	printf '%s\n' "$(value FAKE_SIGTERM_EXIT '0')" >"${dir}/exit"
	;;

logs)
	name=${1:-}
	printf 'fake logs for %s (signal=%s)\n' "$name" "$(value FAKE_SIGTERM_EXIT '-')"
	;;

stop)
	name=${1:-}
	dir="${CONTAINERS}/${name}"
	if [ -d "$dir" ]; then
		printf 'false\n' >"${dir}/running"
		printf '%s\n' "$(value FAKE_SIGTERM_EXIT '0')" >"${dir}/exit"
	fi
	;;

rm)
	name=''
	for arg in "$@"; do
		case "$arg" in -*) ;; *) name=$arg ;; esac
	done
	[ -n "$name" ] && rm -rf "${CONTAINERS}/${name}"
	;;

port)
	printf '127.0.0.1:32768\n'
	;;

version | --version)
	printf 'fake-docker 0.0.0\n'
	;;

*)
	echo "fake-docker: unsupported command '${cmd}'" >&2
	exit 1
	;;
esac
