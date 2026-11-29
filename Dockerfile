# Deployment image: one Node process behind Caddy.
# Node 24: the password gate imports `argon2` from `node:crypto`, which Node 22
# does not export (the postbuild analyse fails with "no export named argon2").
# Build runs inside the deployment host; the gate is
# < 4 GB peak and < 8 minutes.
#
# Base image pinned by digest, not by `node:24-bookworm-slim`: that tag is a
# moving pointer (a Node patch release or a Debian base rebuild re-points it),
# so two builds of the same commit could pull different bytes and the
# `sha-<commit>` release tag would silently mean "same commit, different image".
# This digest is the multi-arch index, so both release legs (linux/amd64 and
# linux/arm64) resolve their own manifest from the same pinned input. Bump it
# deliberately, in a commit that expects the image to change:
#
#   docker buildx imagetools inspect node:24-bookworm-slim   # index digest
#
# Scope of the promise: the base, the lockfile and the source are pinned by
# this commit, so a rebuild reproduces the same tree. The one input still
# outside the repository is the Debian package set the runtime stage installs
# below - the mirror only serves the current bookworm point release, so a
# rebuild after a Debian security update can still produce a different layer.
# That is deliberate rather than papered over with `perl=<version>` pins: an
# exact-version pin starts failing the build outright when Debian rotates the
# package out of the index, and it still would not pin the transitive closure
# (libperl5.36, openssl) that `apt-get` resolves. Installers consume the
# published digest, which is immutable in the registry either way.

# --- build: full dependency tree + SvelteKit build ---------------------------
FROM node:24-bookworm-slim@sha256:dc26ae92c9fb15cf6b1d63e20f0944b2efe0f115b20e00be48fb23fceb061c54 AS build
ENV PNPM_HOME=/pnpm
ENV PATH=$PNPM_HOME:$PATH
# SvelteKit's route analysis imports server modules at build time; these
# placeholders satisfy import-time guards. They are passed per-command (not
# ENV) so no secret-looking value lands in image metadata, and they never
# reach the runtime stage.
# Pinned to `package.json` `packageManager` (pnpm@12.16.1): a different pnpm
# interprets the lockfile with its own settings and can silently re-resolve
# the tree.
RUN corepack enable && corepack prepare pnpm@12.16.1 --activate
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile
COPY . .
RUN DATABASE_URL=postgres://build:build@127.0.0.1:5432/build \
	ORIGIN=http://localhost:3000 \
	BETTER_AUTH_SECRET=build-time-placeholder-secret-000000 \
	pnpm build

# --- prod deps: runtime tree only (sharp/exiftool postinstall needs network) --
FROM node:24-bookworm-slim@sha256:dc26ae92c9fb15cf6b1d63e20f0944b2efe0f115b20e00be48fb23fceb061c54 AS prod-deps
ENV PNPM_HOME=/pnpm
ENV PATH=$PNPM_HOME:$PATH
RUN corepack enable && corepack prepare pnpm@12.16.1 --activate
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --prod --frozen-lockfile
# Curated prune. The manifest removes the
# paraglide COMPILER chain (~480 MB unpacked: @lix-js/sdk-linux-x64 alone is
# ~360 MB) that only the build stage uses; the runtime imports nothing from it
# (`build/server` references exactly one paraglide subpath,
# `@inlang/paraglide-js/urlpattern-polyfill`). The script also asserts the
# packages the runtime does import are still present - a wrong prune fails the
# build here instead of at 03:00.
COPY deploy/prune-prod-modules.sh deploy/image-prune.txt ./
RUN bash prune-prod-modules.sh image-prune.txt /app

# --- runtime: glibc + perl (exiftool-vendored.pl shebang), non-root ----------
FROM node:24-bookworm-slim@sha256:dc26ae92c9fb15cf6b1d63e20f0944b2efe0f115b20e00be48fb23fceb061c54 AS runtime
# Contract identity lives in the image config, not in a release asset: the
# installer pulls a digest, reads these labels off that digest and cross-checks
# them against the contract copy it carries. Values are injected at build time
# from `deploy/contract.json` (see `.github/workflows/release-image.yml`) and
# default to empty so a local `docker build` needs no extra flags. Labels are
# image config, so `docker inspect` / `docker image inspect` reads them — a
# manifest list has no labels of its own.
ARG CONTRACT_SCHEMA=""
ARG CONTRACT_VERSION=""
ARG CONTRACT_SHA256=""
ARG CONTRACT_COMMIT=""
LABEL io.web-lair.contract.schema="$CONTRACT_SCHEMA" \
	io.web-lair.contract.version="$CONTRACT_VERSION" \
	io.web-lair.contract.sha256="$CONTRACT_SHA256" \
	io.web-lair.contract.commit="$CONTRACT_COMMIT"
# exiftool-vendored 39 runs `exiftool-vendored.pl` on POSIX (#!/usr/bin/perl);
# sharp and @lix-js ship linux-x64 *and* linux-arm64 glibc prebuilds (the
# lockfile carries both), which is what lets this one Dockerfile serve both
# release legs. No build toolchain in the image.
# This is the one layer the pinned base does not fix: the mirror serves only
# the current bookworm point release, so the package bytes can change between
# rebuilds of the same commit (see the scope note at the top of this file).
RUN apt-get update \
	&& apt-get install -y --no-install-recommends perl ca-certificates \
	&& rm -rf /var/lib/apt/lists/*
WORKDIR /app
ENV NODE_ENV=production
COPY --from=prod-deps /app/node_modules ./node_modules
COPY --from=build /app/build ./build
COPY --from=build /app/drizzle ./drizzle
COPY --from=build /app/.drizzle ./.drizzle
# Ops surface: ship the whole scripts tree + the `lair` shim instead of a
# hand-maintained file list. A missed COPY used to surface only when a
# deploy ran a script the image did not contain. The manifest
# (scripts/manifest.ts) + scripts/deploy-hooks.ts make that class checkable:
# scripts/check-entries.ts asserts every entry exists and every hook resolves,
# and verify-image.sh asserts `bin/lair --list` works inside the image.
# The tree is ~250 KB of text; tsx-only entries are inert in this stage.
COPY --from=build /app/scripts ./scripts
COPY --from=build /app/bin ./bin
# Drain executes `node jobs/drain.ts`, and the ops commands run
# `scripts/*.ts` under plain Node, so both import src/ by relative `.ts` path -
# a bundler never sees them, and src/ cannot be dropped outright. It ships the
# trees that closure actually reaches:
#   - src/lib/server (+ config/media/utils): drain and the ops entries import it;
#   - src/lib/paraglide: `options-registry.ts` imports the message catalog (`m`)
#     at module load, and the jobs SDK pulls that registry in - the catalog is a
#     runtime dependency, not a build artifact;
# and leaves out the build-only trees: `routes/` (compiled into `build/`) and
# `components/` (reached only by a tsx entry, inert in this stage).
# These COPY lines are the contract: `scripts/check-entries.ts` walks every
# runtime=node closure (static + literal dynamic imports, generated `.js`,
# `#jobs-sdk` and the builtin job modules) and fails when a file lands outside
# them, so a new import cannot silently depend on a tree the image dropped.
COPY --from=build /app/jobs ./jobs
COPY --from=build /app/src/lib/server ./src/lib/server
COPY --from=build /app/src/lib/config ./src/lib/config
COPY --from=build /app/src/lib/media ./src/lib/media
COPY --from=build /app/src/lib/utils ./src/lib/utils
COPY --from=build /app/src/lib/paraglide ./src/lib/paraglide
COPY package.json ./
# uid/gid 1000 matches a standard Ubuntu deploy user so bind-mounted DATA_DIR
# works without chown gymnastics.
USER node
EXPOSE 3000
CMD ["node", "build"]
