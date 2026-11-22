#!/usr/bin/env bash
# Runtime-image smoke gate.
#
# The image ships `jobs/` + `src/` and runs drain with Node's type stripping.
# A syntax feature Vite accepts but the stripper rejects would only fail in
# production, so every release proves the graph loads: without DATABASE_URL
# the entry must exit 2 at its configuration guard.
#
# The script adapts to the architecture it finds instead of assuming amd64: it
# reads `.Architecture` off the image, refuses an image that belongs to a
# different architecture than the docker host, and then runs every probe
# unchanged. The release legs are `ubuntu-24.04` (amd64) and `ubuntu-24.04-arm`
# (arm64), so both legs execute this exact file; nothing below is
# arch-conditional.
#
# Usage: deploy/verify-image.sh <image>
set -euo pipefail

IMAGE="${1:?usage: deploy/verify-image.sh <image>}"

# Architecture preflight. Every probe below executes node inside the image, and
# a foreign-architecture image either fails with `exec format error` deep inside
# a probe or - with QEMU/Rosetta registered - runs under emulation, which proves
# nothing about the native modules the deploy will load. Refuse that case here,
# with both sides named, instead of letting it surface as a sharp/esbuild import
# error that reads like a broken build.
image_arch="$(docker image inspect --format '{{.Architecture}}' "$IMAGE")" || {
	echo "FAIL: could not read the architecture of $IMAGE (docker image inspect failed)" >&2
	exit 1
}
if [ -z "$image_arch" ]; then
	echo "FAIL: docker reported an empty architecture for $IMAGE" >&2
	exit 1
fi
case "$image_arch" in
amd64 | arm64) ;;
*)
	echo "FAIL: $IMAGE is built for '$image_arch'; this gate covers amd64 and arm64 only" >&2
	exit 1
	;;
esac

# `uname -m` is the architecture of the kernel this container will execute on
# (the release runners are native, so it matches the runner label). Docker's
# own `docker info .Architecture` is not used: under Docker Desktop it reports
# the VM/kernel, which is the same question, but it costs a daemon round trip
# that can hang when the daemon is unhealthy - `docker image inspect` above
# already proved the daemon answers.
host_arch="$(uname -m)"
case "$host_arch" in
x86_64 | amd64) host_arch=amd64 ;;
aarch64 | arm64) host_arch=arm64 ;;
esac
if [ "$image_arch" != "$host_arch" ]; then
	cat >&2 <<EOF
FAIL: $IMAGE is linux/$image_arch but this host is $host_arch - the image was
cross-built for the other platform (or built on the wrong release runner).

The probes in this script run node inside the image. A foreign-architecture
image only starts under emulation (QEMU/Rosetta) or not at all, so a green run
would say nothing about the native sharp build and the vendored exiftool binary
on the platform that serves traffic.

Build the leg on a runner of the same architecture - the release workflow uses
ubuntu-24.04 for amd64 and ubuntu-24.04-arm for arm64 - or rebuild locally with
\`--platform linux/$host_arch\`.
EOF
	exit 1
fi

echo "-> image $IMAGE (linux/$image_arch, host $host_arch)"
echo "-> drain entry in $IMAGE"
set +e
out="$(docker run --rm --entrypoint node "$IMAGE" jobs/drain.ts 2>&1)"
status=$?
set -e

if [ "$status" -ne 2 ]; then
	echo "FAIL: expected exit 2 (DATABASE_URL missing), got $status" >&2
	printf '%s\n' "$out" >&2
	exit 1
fi

case "$out" in
	*"DATABASE_URL is not set"*) ;;
	*)
		echo "FAIL: drain did not reach the configuration guard:" >&2
		printf '%s\n' "$out" >&2
		exit 1
		;;
esac

echo "OK: drain graph loads and stops on configuration"

# The operator entry is what the deploy calls; prove the manifest + shim +
# scripts tree are all present in the image before shipping it.
echo "-> lair entry"
set +e
out="$(docker run --rm --entrypoint node "$IMAGE" bin/lair --list 2>&1)"
status=$?
set -e
if [ "$status" -ne 0 ]; then
	echo "FAIL: bin/lair --list exited $status" >&2
	printf '%s\n' "$out" >&2
	exit 1
fi
if ! printf '%s\n' "$out" | grep -q 'verify-baseline'; then
	echo "FAIL: bin/lair --list does not expose db verify-baseline:" >&2
	printf '%s\n' "$out" >&2
	exit 1
fi
echo "OK: lair manifest resolves inside the image"

# The entry only loads its static imports; builtin jobs are imported lazily by
# the loader on the first tick. Load every registered builtin here so an
# unsupported-syntax regression fails at release time, not at 03:00.
echo "-> builtin job modules"
set +e
out="$(timeout 60 docker run --rm --entrypoint node "$IMAGE" --input-type=module -e "
const { createBuiltinLoader } = await import('./src/lib/server/jobs/loader.ts');
const { JOBS } = await import('./src/lib/server/jobs/registry.ts');
const load = createBuiltinLoader();
for (const name of Object.keys(JOBS)) await load(name);
console.log('builtins ok: ' + Object.keys(JOBS).length);
" 2>&1)"
status=$?
set -e
if [ "$status" -ne 0 ] || ! printf '%s' "$out" | grep -qE "builtins ok: [1-9][0-9]*"; then
	echo "FAIL: builtin job graph did not load" >&2
	printf '%s\n' "$out" >&2
	exit 1
fi

echo "OK: all builtin job modules load"

# Native media dependencies, executed for real. `sharp` and `exiftool-vendored`
# are module-scope imports in the media routes; `/api/health` never loads those
# chunks, so a broken native build (libvips without a JPEG codec, a prebuild for
# the wrong architecture, a missing `perl`) would pass every other gate and only
# fail on the first upload. An import alone is not enough - sharp can resolve and
# still throw at the first decode - so this probe encodes a JPEG from raw pixels,
# decodes and resizes it back, and has the vendored exiftool read that same file.
# It is the same probe on amd64 and arm64 (the preflight above guarantees the
# container is executing natively), which is what makes the arm64 leg meaningful.
echo "-> native media probe (sharp encode/decode, exiftool read)"
set +e
out="$(timeout 120 docker run --rm --entrypoint node "$IMAGE" --input-type=module -e '
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { ExifTool } from "exiftool-vendored";

const W = 320;
const H = 200;
const dir = await mkdtemp(join(tmpdir(), "web-lair-verify-"));
try {
	const raw = Buffer.alloc(W * H * 3);
	for (let i = 0; i < raw.length; i += 3) {
		raw[i] = 51;
		raw[i + 1] = 102;
		raw[i + 2] = 170;
	}
	const jpeg = await sharp(raw, { raw: { width: W, height: H, channels: 3 } })
		.jpeg({ quality: 82 })
		.toBuffer();
	const framed =
		jpeg[0] === 0xff &&
		jpeg[1] === 0xd8 &&
		jpeg[jpeg.length - 2] === 0xff &&
		jpeg[jpeg.length - 1] === 0xd9;
	if (!framed || jpeg.length < 128) throw new Error("sharp produced no JPEG frame");

	const file = join(dir, "probe.jpg");
	await writeFile(file, jpeg);

	const meta = await sharp(file).metadata();
	if (meta.format !== "jpeg" || meta.width !== W || meta.height !== H) {
		throw new Error("sharp metadata " + meta.format + " " + meta.width + "x" + meta.height);
	}
	const decoded = await sharp(file).rotate().resize({ width: 64 }).raw().toBuffer({ resolveWithObject: true });
	const pixels = decoded.info.width * decoded.info.height * decoded.info.channels;
	if (decoded.info.width !== 64 || decoded.info.height !== 40 || decoded.data.length !== pixels) {
		throw new Error("sharp decode " + decoded.info.width + "x" + decoded.info.height + " " + decoded.data.length + "B");
	}

	const tool = new ExifTool();
	let tags;
	try {
		tags = await tool.read(file);
	} finally {
		await tool.end();
	}
	if (String(tags.FileType) !== "JPEG" || Number(tags.ImageWidth) !== W || Number(tags.ImageHeight) !== H) {
		throw new Error("exiftool read " + tags.FileType + " " + tags.ImageWidth + "x" + tags.ImageHeight);
	}

	console.log("sharp " + sharp.versions.sharp + " libvips " + sharp.versions.vips + " decoded " + decoded.info.width + "x" + decoded.info.height + "x" + decoded.info.channels);
	console.log("exiftool " + tags.ExifToolVersion + " read " + tags.FileType + " " + tags.ImageWidth + "x" + tags.ImageHeight);
} finally {
	await rm(dir, { recursive: true, force: true });
}
' 2>&1)"
status=$?
set -e
if [ "$status" -ne 0 ] ||
	! printf '%s\n' "$out" | grep -q '^sharp .* decoded 64x40x3$' ||
	! printf '%s\n' "$out" | grep -q '^exiftool .* read JPEG 320x200$'; then
	echo "FAIL: native media probe failed (sharp encode/decode + exiftool read)" >&2
	printf '%s\n' "$out" >&2
	exit 1
fi

echo "OK: sharp encodes/decodes a JPEG and exiftool reads it"

# Release gate for the app itself: the image must start with production deps
# (a build-server import missing from dependencies only fails here).
#
# The two boot guards in `src/hooks.server.ts` run in production builds:
# `SUPPRESSION_HMAC_KEY` and `SUBSCRIBE_TOKEN_SECRET`. Both are throwaway
# values generated per run - never deployment credentials. They go through a
# 0600 env-file instead of `-e`: `docker run -e` leaves the value in the host
# argv (visible to `ps`) and in the container's Config.Env (`docker inspect`).
echo "-> server startup"
app="web-lair-verify-$$"
envfile="$(mktemp)"
chmod 600 "$envfile"
# `docker` is a native binary: under MSYS/Git Bash a `/tmp/...` path is not
# resolvable, so convert it when cygpath exists (Linux CI keeps the POSIX path).
if command -v cygpath >/dev/null 2>&1; then
	docker_envfile="$(cygpath -w "$envfile")"
else
	docker_envfile="$envfile"
fi
cleanup() {
	docker rm -f "$app" >/dev/null 2>&1 || true
	rm -f "$envfile"
}
trap cleanup EXIT
cleanup
{
	printf 'ORIGIN=http://localhost\n'
	printf 'PORT=3000\n'
	printf 'HOST=0.0.0.0\n'
	printf 'DATABASE_URL=postgres://x:unused@127.0.0.1:1/x\n'
	printf 'BETTER_AUTH_SECRET=0123456789abcdef0123456789abcdef\n'
	printf 'SUPPRESSION_HMAC_KEY=BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc=\n'
	printf 'SUBSCRIBE_TOKEN_SECRET=%s\n' "$(head -c 32 /dev/urandom | base64)"
} > "$envfile"
docker run -d --rm --name "$app" --env-file "$docker_envfile" \
	-p 127.0.0.1::3000 "$IMAGE" >/dev/null
port="$(docker port "$app" 3000/tcp | head -n1 | sed 's/.*://')"
code=""
for _ in $(seq 1 30); do
	code="$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:${port}/api/health" || true)"
	[ "$code" = 200 ] && break
	sleep 1
done
if [ "$code" != 200 ]; then
	echo "FAIL: server did not answer /api/health (last: $code)" >&2
	docker logs "$app" >&2 || true
	exit 1
fi
echo "OK: server starts and /api/health answers"
