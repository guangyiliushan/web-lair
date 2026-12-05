## Project Configuration

- **Language**: TypeScript
- **Package Manager**: pnpm
- **Add-ons**: prettier, eslint, vitest, playwright, tailwindcss, sveltekit-adapter, drizzle, better-auth, mdsvex, paraglide, storybook, mcp

## Project rules

web-lair is a trilingual (en / zh-CN / ja) blog product and framework: SvelteKit 2,
Svelte 5, Tailwind 4, PostgreSQL through Drizzle, Better Auth. Public documentation
lives in `docs/` (Astro Starlight), operational documentation in `deploy/`, the Go
installer in `installer/`.

### Toolchain

- Node 24+ and pnpm only (`packageManager` in `package.json`; `docs:release` pins the
  exact pnpm version).
- `pnpm install`, then `pnpm check` (svelte-check + tsc), `pnpm lint` (prettier +
  eslint), `pnpm test` or a single `pnpm test:unit`.
- Local stack: `pnpm db:start`, `pnpm dev`, and `pnpm ops jobs dev` in a second
  terminal — queued jobs never run inside `vite dev`.

### Ground rules

1. **No new `package.json` scripts.** Operational commands live in
   `scripts/manifest.ts` and run through `node bin/lair <group> <cmd>`
   (`pnpm ops …` on the host). `node scripts/check-entries.ts` is the CI gate for
   the manifest, `package.json`, the runtime image closure and stale command names
   in docs — run it after touching any of them.
2. **Documents name commands by their `bin/lair` name** (for example
   `node bin/lair secrets verify-keys`), never as a direct
   `node scripts/<file>.ts` call. Checks that are not in the manifest
   (`scripts/check-entries.ts`, `scripts/check-titles.ts`) are the exception.
3. **Migrations are one frozen baseline**: `drizzle/<timestamp>_baseline/`. Never
   edit it in place; generate a new folder with `pnpm db:generate --name <slug>`
   and keep the 14-digit prefix the generator writes (the migrator parses it).
   Development runs `pnpm db:migrate`; production runs
   `node bin/lair db migrate-prod` and `db verify-baseline`.
   `deploy/history/one-offs.md` explains the earlier generations.
4. **The contract surface is code-owner reviewed**: `deploy/contract.*`,
   `deploy/host-requirements.md`, `deploy/secret-inventory.json`,
   `src/lib/server/config/env-contract.ts`, `.env.example` (`.github/CODEOWNERS`).
   After a change run both contract gates listed in the pull request template
   (`.github/pull_request_template.md`).
5. **`runtime=node` entries and their imports must stay plain Node**: no `$lib` /
   `$app`, explicit `.ts` extensions. The runtime image ships `scripts/` and `bin/`
   only — no tsx, no `deploy/`.
6. **UI strings live in `messages/<namespace>/{en,ja,zh-cn}.json`** (Paraglide).
   The three catalogs must keep identical key sets; `pnpm ops dev i18n-check-keys`
   checks them.
7. **Every page sets a document title** through `<SeoHead title>` or
   `<svelte:head><title>`. `node scripts/check-titles.ts` guards it but is not in
   CI — run it when adding pages or changing titles.
8. **Documentation is written in English** (public pages also have a `zh-cn`
   translation that must stay in step with `en`). Public pages live in
   `docs/src/content/docs/{en,zh-cn}` with the frontmatter described in
   `docs/templates/page.md`; they never reference source paths. Run
   `pnpm --dir docs docs:check` locally (CI only builds) and bump `reviewedAt` when
   re-reviewing a page. Operational documents: `deploy/RUNBOOK.md` for procedures,
   `deploy/SECRETS.md` for the security model, `deploy/PRIVACY.md`, `deploy/EDGE.md`,
   `deploy/monitoring/README.md`. Dated receipts, progress boards and executed
   one-off procedures do not belong in them (`deploy/history/one-offs.md` is the
   archive).
9. **Tests and flakiness.** Red does not get "rerun to green" as a fix: every rerun
   is flake evidence, not a pass. When a run shows failures, rerun the whole job if
   several tests failed together (shared-root-cause clusters dominate —
   network/external services) and record each incident in the operator's flaky registry with
   test name, run id/URL, suspected class (test / environment / infrastructure) and
   disposition. A red stays red at most 4 days, then exactly one of: fixed, or the
   test is isolated/quarantined with the reason written down. Retries in CI are
   capped at 1 (`playwright.config.ts`); Playwright's own "flaky" label (passed on
   retry) marks the entries to log.

---

You are able to use the Svelte MCP server, where you have access to comprehensive Svelte 5 and SvelteKit documentation. Here's how to use the available tools effectively:

## Available Svelte MCP Tools:

### 1. list-sections

Use this FIRST to discover all available documentation sections. Returns a structured list with titles, use_cases, and paths.
When asked about Svelte or SvelteKit topics, ALWAYS use this tool at the start of the chat to find relevant sections.

### 2. get-documentation

Retrieves full documentation content for specific sections. Accepts single or multiple sections.
After calling the list-sections tool, you MUST analyze the returned documentation sections (especially the use_cases field) and then use the get-documentation tool to fetch ALL documentation sections that are relevant for the user's task.

### 3. svelte-autofixer

Analyzes Svelte code and returns issues and suggestions.
You MUST use this tool whenever writing Svelte code before sending it to the user. Keep calling it until no issues or suggestions are returned.

### 4. playground-link

Generates a Svelte Playground link with the provided code.
After completing the code, ask the user if they want a playground link. Only call this tool after user confirmation and NEVER if code was written to files in their project.
