#!/usr/bin/env bash
# Image size gate: the image must not grow more than `regression_ratio` over the
# recorded baseline, so a dependency that quietly ships a 400 MB CLI chain fails
# the PR instead of the deploy.
# The metric is `docker image inspect .Size` (compressed). The baseline's
# `app_tree` figures come from `du -sb /app` (uncompressed, ~2.5x larger) and
# are documentation only — one rule per metric, never compare the two; see the
# `calibration` note in `deploy/image-size-baseline.json`.
# Baselines are per architecture: the same Dockerfile compiles different native
# modules on amd64 and arm64, so one number cannot police both release legs.
# `--arch` selects `bytes_amd64` / `bytes_arm64` and refuses an image built for
# the other platform; without it the legacy `bytes` key is used, which keeps
# `image-size-check.sh <image>` working unchanged.
#
# Modes (`--mode`, default `pr`):
# * `pr` — the enforcing gate used by `image.yml`. `arch_pending` is ignored: a
#   reading over budget exits 1 on every architecture. The legacy `bytes`
#   figure is the PR-time number, because that is the only baseline every leg
#   can be compared against before a runner has measured it.
# * `release` — used by `release-image.yml`. A real per-arch baseline is
#   enforced exactly like `pr`. An arch listed in `arch_pending` is the *first
#   measurement run* exception: the gate writes the reading to
#   `--write-measurement PATH` (the workflow uploads that file as an artifact)
#   and exits 0 with `PASS (measured)` instead of failing. The exception is
#   bounded so it cannot become a permanent report-only gate:
#     - `--write-measurement` is mandatory while pending, and a failed write
#       fails the gate — an unrecorded measurement is not an exemption;
#     - the baseline must date the placeholder (`pending_since`, falling back to
#       `recorded_at`) and `pending_max_age_days` (default 30) caps how long it
#       may stay pending; an expired placeholder exits 1 with the number that
#       has to be committed.
# Usage: deploy/image-size-check.sh [--mode release|pr] [--arch amd64|arm64]
#            [--write-measurement PATH] <image> [baseline.json]
set -euo pipefail

usage() {
	echo "usage: deploy/image-size-check.sh [--mode release|pr] [--arch amd64|arm64] [--write-measurement PATH] <image> [baseline.json]" >&2
}

MODE="pr"
ARCH=""
MEASUREMENT=""
POSITIONAL=()
while [ "$#" -gt 0 ]; do
	case "$1" in
	--mode)
		if [ "$#" -lt 2 ] || [ -z "$2" ]; then
			echo "FAIL: --mode needs a value (release or pr)" >&2
			exit 2
		fi
		MODE="$2"
		shift 2
		;;
	--mode=*)
		MODE="${1#--mode=}"
		if [ -z "$MODE" ]; then
			echo "FAIL: --mode needs a value (release or pr)" >&2
			exit 2
		fi
		shift
		;;
	--arch)
		if [ "$#" -lt 2 ] || [ -z "$2" ]; then
			echo "FAIL: --arch needs a value (amd64 or arm64)" >&2
			exit 2
		fi
		ARCH="$2"
		shift 2
		;;
	--arch=*)
		ARCH="${1#--arch=}"
		if [ -z "$ARCH" ]; then
			echo "FAIL: --arch needs a value (amd64 or arm64)" >&2
			exit 2
		fi
		shift
		;;
	--write-measurement)
		if [ "$#" -lt 2 ] || [ -z "$2" ]; then
			echo "FAIL: --write-measurement needs a file path" >&2
			exit 2
		fi
		MEASUREMENT="$2"
		shift 2
		;;
	--write-measurement=*)
		MEASUREMENT="${1#--write-measurement=}"
		if [ -z "$MEASUREMENT" ]; then
			echo "FAIL: --write-measurement needs a file path" >&2
			exit 2
		fi
		shift
		;;
	-h | --help)
		usage
		exit 0
		;;
	--)
		shift
		POSITIONAL+=("$@")
		break
		;;
	-*)
		echo "FAIL: unknown option: $1" >&2
		usage
		exit 2
		;;
	*)
		POSITIONAL+=("$1")
		shift
		;;
	esac
done

case "$MODE" in
'pr' | 'release') ;;
*)
	echo "FAIL: --mode must be release or pr (got: $MODE)" >&2
	exit 2
	;;
esac

case "$ARCH" in
'' | amd64 | arm64) ;;
*)
	echo "FAIL: --arch must be amd64 or arm64 (got: $ARCH)" >&2
	exit 2
	;;
esac

if [ "${#POSITIONAL[@]}" -lt 1 ] || [ "${#POSITIONAL[@]}" -gt 2 ]; then
	usage
	exit 2
fi

IMAGE="${POSITIONAL[0]}"
BASELINE="${POSITIONAL[1]:-$(dirname "$0")/image-size-baseline.json}"

[ -f "$BASELINE" ] || { echo "FAIL: baseline file not found: $BASELINE" >&2; exit 1; }

# `--arch` also pins the measurement to the platform the baseline was recorded
# on: an arm64 image measured against the amd64 figure is wrong by a few percent
# in whichever direction the native modules differ — close enough to pass, which
# is the dangerous kind of wrong.
if [ -n "$ARCH" ]; then
	ACTUAL_ARCH="$(docker image inspect --format '{{.Architecture}}' "$IMAGE")" || {
		echo "FAIL: could not read the architecture of $IMAGE (docker image inspect failed)" >&2
		exit 1
	}
	if [ "$ACTUAL_ARCH" != "$ARCH" ]; then
		echo "FAIL: $IMAGE is built for '$ACTUAL_ARCH' but --arch $ARCH was requested" >&2
		exit 1
	fi
fi

SIZE="$(docker image inspect --format '{{.Size}}' "$IMAGE")" || {
	echo "FAIL: could not read the size of $IMAGE (docker image inspect failed)" >&2
	exit 1
}
# `-gt` on a non-number is a syntax error inside an `if`, not a failure: with
# `set -e` that quietly falls through and the gate reports OK. The image store
# is exactly what changed between Docker 28 (classic) and 29 (containerd), so
# this must fail closed instead of skipping the comparison.
case "$SIZE" in
'' | *[!0-9]*)
	echo "FAIL: docker reported a non-numeric size for $IMAGE ('$SIZE'); the image store may have changed" >&2
	exit 1
	;;
esac
if [ "$SIZE" -le 0 ]; then
	echo "FAIL: docker reported $SIZE bytes for $IMAGE" >&2
	exit 1
fi

# Third field is `1` when the chosen architecture's baseline is still a
# placeholder (listed in `arch_pending`) *and* this mode lets it be one: `pr`
# never does, `release` does. The remaining fields bound that exemption —
# `expired` (pending longer than `pending_max_age_days`), the age in days (-1
# when the baseline carries no date) and the age limit. An undated pending arch
# is only a warning for the first run; the shipped baseline dates every entry.
read -r BASE RATIO PENDING EXPIRED AGE_DAYS MAX_AGE < <(node -e '
const fs = require("node:fs");
const [file, arch, mode] = process.argv.slice(1);
const b = JSON.parse(fs.readFileSync(file, "utf8"));
const num = (v, name) => {
	if (typeof v !== "number" || !Number.isFinite(v) || v <= 0) {
		console.error(`FAIL: baseline ${name} must be a positive number`);
		process.exit(1);
	}
	return v;
};
const key = arch ? `bytes_${arch}` : "bytes";
if (arch && b[key] === undefined) {
	console.error(`FAIL: baseline has no ${key}; add the ${arch} figure to ${file}`);
	process.exit(1);
}
const listed = Boolean(arch) && Array.isArray(b.arch_pending) && b.arch_pending.includes(arch);
// `pr` compares the legacy `bytes` figure on every leg; only `release` may be
// in the first-measurement state.
const pending = listed && mode === "release";
const maxAge = b.pending_max_age_days === undefined ? 30 : b.pending_max_age_days;
if (typeof maxAge !== "number" || !Number.isFinite(maxAge) || maxAge <= 0) {
	console.error("FAIL: baseline pending_max_age_days must be a positive number");
	process.exit(1);
}
let expired = 0;
let ageDays = -1;
if (pending) {
	let since = "";
	if (b.pending_since !== undefined) {
		if (typeof b.pending_since !== "object" || b.pending_since === null || Array.isArray(b.pending_since)) {
			console.error("FAIL: baseline pending_since must be an object keyed by architecture");
			process.exit(1);
		}
		const value = b.pending_since[arch];
		if (value !== undefined && (typeof value !== "string" || value.trim() === "")) {
			console.error(`FAIL: baseline pending_since.${arch} must be a date string or absent`);
			process.exit(1);
		}
		since = typeof value === "string" ? value : "";
	}
	// A baseline written before `pending_since` existed may only carry
	// `recorded_at`; falling back to it is still a bounded exemption, just a
	// less precise one.
	if (!since && typeof b.recorded_at === "string") since = b.recorded_at;
	if (since) {
		const started = Date.parse(`${since}T00:00:00Z`);
		if (!Number.isFinite(started)) {
			console.error(`FAIL: baseline pending_since.${arch} is not a date: ${since}`);
			process.exit(1);
		}
		ageDays = Math.max(0, Math.floor((Date.now() - started) / 86400000));
		expired = ageDays > maxAge ? 1 : 0;
	}
}
console.log([num(arch ? b[key] : b.bytes, key), num(b.regression_ratio, "regression_ratio"), pending ? "1" : "0", expired, ageDays, maxAge].join(" "));
' "$BASELINE" "$ARCH" "$MODE") || { echo "FAIL: could not parse $BASELINE" >&2; exit 1; }
[ -n "${BASE:-}" ] || { echo "FAIL: baseline parse produced no values" >&2; exit 1; }

# A number far below the baseline is the other half of the store-change failure:
# a layer-only or shared-blob reading looks like a huge improvement and silently
# disables the gate. Baselines are ~250 MB, so under a quarter of the baseline is
# a metric change, not a diet. In the first-measurement state the placeholder is
# by definition a reading from another store/platform, so a low number is
# evidence about the placeholder, not a regression — it is recorded in the
# measurement instead of blocking the run that exists to replace it.
FLOOR=$((BASE / 4))
FLOOR_SUSPECT=0
if [ "$SIZE" -lt "$FLOOR" ]; then
	if [ "$PENDING" = "1" ]; then
		echo "WARN: measured $SIZE bytes is below a quarter of the provisional $BASE-byte baseline; recording the reading instead of treating it as a metric change" >&2
		FLOOR_SUSPECT=1
	else
		echo "FAIL: measured $SIZE bytes is below a quarter of the $BASE-byte baseline; the image store is reporting a different metric, not a smaller image" >&2
		exit 1
	fi
fi

# Bound the exemption before anything is measured: an expired placeholder is a
# hard failure, and a pending arch without a destination for its reading would
# be a report-only gate again.
if [ "$PENDING" = "1" ]; then
	if [ "$EXPIRED" = "1" ]; then
		echo "FAIL: the $ARCH baseline has been provisional for $AGE_DAYS days (limit $MAX_AGE); commit the measured figure to $BASELINE and remove \"$ARCH\" from arch_pending" >&2
		exit 1
	fi
	if [ -z "$MEASUREMENT" ]; then
		echo "FAIL: the $ARCH baseline is provisional and release mode only exempts a measurement run; pass --write-measurement PATH so the reading is published as an artifact" >&2
		exit 1
	fi
	if [ "$AGE_DAYS" -lt 0 ]; then
		echo "WARN: $BASELINE has no pending_since or recorded_at for $ARCH; this exemption has no expiry anchor" >&2
	fi
fi

mb() { awk -v b="$1" 'BEGIN { printf "%.0f", b / 1000000 }'; }
pct() { awk -v n="$1" -v d="$2" 'BEGIN { printf "%+.1f", (n / d - 1) * 100 }'; }

LIMIT="$(awk -v b="$BASE" -v r="$RATIO" 'BEGIN { printf "%d", b * (1 + r) }')"
DELTA="$(pct "$SIZE" "$BASE")"

echo "image:      $IMAGE"
echo "arch:       ${ARCH:-unset (legacy 'bytes' baseline)}"
echo "mode:       $MODE"
echo "size:       ${SIZE} bytes ($(mb "$SIZE") MB)"
echo "baseline:   ${BASE} bytes ($(mb "$BASE") MB), delta ${DELTA}%"
echo "regression: ${LIMIT} bytes (baseline x $(awk -v r="$RATIO" 'BEGIN { printf "%.2f", 1 + r }'))"

fail=0
if [ "$SIZE" -gt "$LIMIT" ]; then
	if [ "$PENDING" = "1" ]; then
		# A provisional figure cannot be a gate: the first run on this
		# architecture is the measurement run, and the artifact written below is
		# the evidence that replaces the placeholder. The PR-time gate still
		# enforces the legacy `bytes` figure, so this is not a hole in regression
		# coverage; the expiry above is what stops it from staying that way.
		echo "WARN: image measures ${DELTA}% over the provisional $ARCH baseline (limit $(awk -v r="$RATIO" 'BEGIN { printf "%.0f", r * 100 }')%); recording the reading instead of failing" >&2
	else
		echo "FAIL: image grew ${DELTA}% over baseline (limit $(awk -v r="$RATIO" 'BEGIN { printf "%.0f", r * 100 }')%)" >&2
		fail=1
	fi
fi

# The measurement is the deliverable of a pending run and useful evidence on an
# enforced one, so it is written before the exit decision: a red gate still
# leaves the numbers (image id, store, runner, commit) that explain the reading.
# A write failure is fatal — silently skipping the file is how a "measurement
# run" turns into an exemption with no measurement.
if [ -n "$MEASUREMENT" ]; then
	IMAGE_ID="$(docker image inspect --format '{{.Id}}' "$IMAGE" 2>/dev/null || true)"
	DOCKER_VERSION="$(docker version --format '{{.Server.Version}}' 2>/dev/null || true)"
	STORAGE_DRIVER="$(docker info --format '{{.Driver}}' 2>/dev/null || true)"
	OVER_BUDGET=0
	if [ "$SIZE" -gt "$LIMIT" ]; then
		OVER_BUDGET=1
	fi
	mkdir -p "$(dirname "$MEASUREMENT")" || {
		echo "FAIL: could not create the directory for the measurement: $MEASUREMENT" >&2
		exit 1
	}
	MEASUREMENT_PATH="$MEASUREMENT" MODE="$MODE" ARCH="$ARCH" IMAGE="$IMAGE" \
		IMAGE_ID="$IMAGE_ID" DOCKER_VERSION="$DOCKER_VERSION" STORAGE_DRIVER="$STORAGE_DRIVER" \
		SIZE="$SIZE" BASE="$BASE" RATIO="$RATIO" LIMIT="$LIMIT" DELTA="$DELTA" \
		PENDING="$PENDING" FLOOR_SUSPECT="$FLOOR_SUSPECT" OVER_BUDGET="$OVER_BUDGET" \
		BASELINE="$BASELINE" node -e '
const fs = require("node:fs");
const n = (v) => Number(v);
const arch = process.env.ARCH || null;
const doc = {
	schema: 1,
	mode: process.env.MODE,
	arch,
	image: process.env.IMAGE,
	image_id: process.env.IMAGE_ID || null,
	metric: "docker image inspect --format {{.Size}}",
	bytes: n(process.env.SIZE),
	baseline_bytes: n(process.env.BASE),
	baseline_source: process.env.BASELINE,
	regression_ratio: n(process.env.RATIO),
	limit_bytes: n(process.env.LIMIT),
	delta_percent: n(process.env.DELTA),
	over_budget: process.env.OVER_BUDGET === "1",
	baseline_pending: process.env.PENDING === "1",
	floor_suspect: process.env.FLOOR_SUSPECT === "1",
	measured_at: new Date().toISOString(),
	docker_version: process.env.DOCKER_VERSION || null,
	storage_driver: process.env.STORAGE_DRIVER || null,
	runner: process.env.RUNNER_NAME || process.env.HOSTNAME || null,
	source: {
		run_id: process.env.GITHUB_RUN_ID || null,
		run_attempt: process.env.GITHUB_RUN_ATTEMPT || null,
		sha: process.env.GITHUB_SHA || null,
		ref: process.env.GITHUB_REF || null,
		job: process.env.GITHUB_JOB || null,
	},
	// Paste-ready line for the baseline commit that closes this exemption.
	suggested_baseline: arch ? { [`bytes_${arch}`]: n(process.env.SIZE) } : { bytes: n(process.env.SIZE) },
};
fs.writeFileSync(process.env.MEASUREMENT_PATH, JSON.stringify(doc, null, 2) + "\n");
' || {
		echo "FAIL: could not write the measurement to $MEASUREMENT" >&2
		exit 1
	}
	echo "measurement: $MEASUREMENT"
fi

if [ -n "${GITHUB_STEP_SUMMARY:-}" ]; then
	{
		echo "## Image size gate"
		echo ""
		echo "| | value |"
		echo "|---|---|"
		echo "| image | \`$IMAGE\` |"
		echo "| mode | $MODE |"
		echo "| arch | ${ARCH:-\`bytes\` (legacy)} |"
		echo "| size | $SIZE bytes ($(mb "$SIZE") MB) |"
		echo "| baseline | $BASE bytes ($(mb "$BASE") MB) |"
		echo "| regression limit (+$(awk -v r="$RATIO" 'BEGIN { printf "%.0f", r * 100 }')%) | $LIMIT bytes ($(mb "$LIMIT") MB) |"
		if [ -n "$MEASUREMENT" ]; then
			echo "| measurement | \`$MEASUREMENT\` |"
		fi
		echo ""
		if [ "$PENDING" = "1" ]; then
			echo "baseline for this architecture is provisional (see \`arch_pending\`); this run recorded the reading instead of enforcing it."
			echo ""
			echo "To close the exemption, commit \`\"bytes_$ARCH\": $SIZE\` to \`$BASELINE\` and remove \`$ARCH\` from \`arch_pending\`."
			echo ""
		fi
		if [ "$fail" -ne 0 ]; then
			echo "**result: FAIL**"
		elif [ "$PENDING" = "1" ]; then
			echo "**result: PASS (measured)**"
		else
			echo "**result: PASS**"
		fi
	} >>"$GITHUB_STEP_SUMMARY"
fi

if [ "$fail" -ne 0 ]; then
	exit 1
fi
if [ "$PENDING" = "1" ]; then
	echo "PASS (measured): the $ARCH baseline is provisional; wrote the reading to $MEASUREMENT"
	echo "next: commit \"bytes_$ARCH\": $SIZE to $BASELINE and remove \"$ARCH\" from arch_pending"
else
	echo "OK: image size within the regression budget"
fi
