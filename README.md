# web-lair

A trilingual (English, 简体中文, 日本語) personal blog and blog framework: posts,
pages, notes, moments, photos, projects, quotes and friend links, with an admin
area, Markdown and rich-text editing, AI-assisted writing and a self-hosted
deployment.

Stack: SvelteKit 2 · Svelte 5 · Tailwind CSS 4 · PostgreSQL (Drizzle) · Better
Auth · mdsvex / Lexical · Paraglide (inlang) · Valkey · RustFS.

## Requirements

- Node.js 24 or later
- pnpm 12.16.1 (declared in `package.json#packageManager`)
- Docker with Compose v2 (local database, and the production stack)

## Local development

```sh
pnpm install
cp .env.example .env
pnpm db:start   # the dev stack (PostgreSQL and friends) through Docker Compose
pnpm dev        # http://localhost:5173
```

## Background jobs in development

Anything that only _enqueues_ work — requesting a translation, "generate summary",
running a job from `/admin/jobs` — inserts a `job_runs(status='queued')` row. The
web process never runs it: in production a systemd timer starts
`node jobs/drain.ts` once a minute (`deploy/systemd/web-lair-drain.timer`).

`vite dev` has no timer, so in development run the worker in a second terminal:

```sh
pnpm dev            # terminal 1 - the app
pnpm ops jobs dev   # terminal 2 - the worker (3s tick)
```

`pnpm ops jobs dev` is the same drain tick on a loop; it never overlaps two ticks,
prints only the ticks that did something, and stops cleanly on Ctrl+C.

- `pnpm ops jobs drain` runs a single tick instead of a loop.
- `pnpm ops jobs dev --interval 1000` polls faster while debugging.
- Both use `--env-file=.env`, so provider keys (`AI_DEEPSEEK_KEY`, …) reach the
  job exactly like they do from the production timer.

## Ops CLI

Operational commands are not `package.json` scripts, and there is no alias per
command. The single entry point is `bin/lair`; the catalog is
`scripts/manifest.ts`:

```sh
pnpm ops                          # grouped help
pnpm ops db                       # help for one group
pnpm ops db verify-baseline       # run; arguments are forwarded verbatim
pnpm ops storage migrate --print  # print the command line only
pnpm ops deploy pre|post          # the deploy hooks
```

`deploy pre` runs the migration (`db migrate-prod`); `deploy post` runs the
baseline gate, the fallback category, the default maintenance schedules and the
suppression-version gate (order fixed in `scripts/deploy-hooks.ts`).

The container image has no pnpm/tsx, so deploy scripts and the runbook use
`node bin/lair <group> <cmd>`. Entries marked `runtime=tsx` reach `$lib` and run
only on a host with devDependencies installed.

`node scripts/check-entries.ts` checks that the manifest, its files, the deploy
hooks, the docs and `package.json` agree; CI runs it before the build.

`node scripts/check-titles.ts` is the route-title guard: it scans every
`src/routes/**/+page.svelte`, requires a document title through
`<SeoHead title=...>` or `<svelte:head><title>`, and exits 1 when one is missing.
It is not in CI — run it by hand when changing titles or adding pages.

## Documentation

| Document                                            | Audience                   | Content                                                                                 |
| --------------------------------------------------- | -------------------------- | --------------------------------------------------------------------------------------- |
| `docs/` (Astro Starlight, `en` + `zh-cn`)           | public users and operators | quickstart, first post, Markdown cookbook, deployment, backup, upgrade, troubleshooting |
| `deploy/RUNBOOK.md`                                 | operators                  | deploy, update, rollback, backups, monitoring, email operations                         |
| `deploy/SECRETS.md`                                 | operators, security        | threat model, keyring, rotation, and what each control does not buy                     |
| `deploy/PRIVACY.md`                                 | operators                  | data inventory, retention, data-subject requests, audit queries                         |
| `deploy/EDGE.md`                                    | operators                  | Cloudflare/Caddy baseline, rate-limit buckets, verification                             |
| `deploy/host-requirements.md`, `deploy/contract.md` | operators, installer       | what the host must provide; the install contract                                        |
| `deploy/monitoring/README.md`                       | operators                  | Gatus, Bark alerts, healthchecks, drain heartbeat                                       |
| `installer/docs/INSTALL.md`                         | operators, desktop users   | installer quick start (desktop + CLI/TUI) and lifecycle commands                         |
| `deploy/history/one-offs.md`                        | reference                  | executed one-off procedures and rehearsals                                              |

Public documentation lives in `docs/` and uses Astro Starlight. From the app root:

```sh
pnpm --dir docs dev
pnpm --dir docs build
pnpm --dir docs docs:check
pnpm --dir docs docs:report
pnpm --dir docs docs:release
```

Documentation quality gates run locally only. CI builds and uploads `docs/dist` through
`.github/workflows/docs-build.yml`; it does not run the documentation quality gates.

## Project scaffold

The repository was created with [`sv`](https://github.com/sveltejs/cli). To
recreate the scaffold with the same add-ons:

```sh
pnpm dlx sv@0.15.3 create --template minimal --types ts --add prettier eslint vitest="usages:unit,component" playwright tailwindcss="plugins:typography,forms" sveltekit-adapter="adapter:auto" drizzle="database:postgresql+postgresql:postgres.js+docker:yes" better-auth="demo:password,github" mdsvex paraglide="languageTags:en, zh-CN, ja+demo:yes" storybook mcp="ide:claude-code,cursor,gemini,opencode,vscode,other+setup:local" --install pnpm web
```
