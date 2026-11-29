import { defineConfig } from '@playwright/test';
import { PREVIEW_ENV } from './e2e/test-keys';

export default defineConfig({
	// Flaky policy: one retry in CI only — Playwright
	// labels tests that pass on retry as "flaky" in the report, which feeds the
	// registry (rerun-to-green is evidence, not a fix). Trace on first retry
	// keeps the artifact budget small while every retried test carries a
	// timeline. `globalTimeout` catches hangs before the runner kills the job
	// mid-run without a report (Playwright CI docs).
	retries: process.env.CI ? 1 : 0,
	globalTimeout: 50 * 60_000,
	reporter: process.env.CI
		? [['list'], ['junit', { outputFile: 'test-results/e2e-junit-results.xml' }]]
		: 'list',
	use: {
		baseURL: 'http://localhost:4173',
		// MapLibre needs a WebGL context: headless chromium falls back to
		// SwiftShader, which recent versions gate behind this flag.
		launchOptions: { args: ['--enable-unsafe-swiftshader'] },
		trace: 'on-first-retry'
	},
	webServer: {
		command: 'npm run build && npm run preview',
		port: 4173,
		// A cold production build takes ~50s on an idle machine and 130-260s
		// on a loaded one; on 2026-10-02 the 300s budget was blown three
		// times in a row (build 256s + preview boot). Keep a generous margin.
		// A scratch-database run keeps one preview server alive across chunks;
		// reusing it avoids rebuilding and keeps DATABASE_URL pinned.
		reuseExistingServer: true,
		timeout: 600_000,
		// `preview` is a production build, so the loopback sign-in source has to
		// be switched on explicitly (see security/tailscale-auth.ts).
		// ORIGIN pins better-auth's baseURL: with it empty AND NODE_ENV=production,
		// better-auth marks every cookie Secure (`__Secure-` prefix), and those
		// set by form actions never reached the browser on this plain-http origin
		// (the challenge/page flows lost their
		// session cookie). Pinning the http origin makes the preview behave like
		// a real deployment on its own scheme.
		env: {
			ORIGIN: 'http://localhost:4173',
			// Isolation seam: when the caller points DATABASE_URL at a scratch
			// database (local_e2e), the preview and the psql helper must use it
			// too. Unset keeps the historical dev database.
			...(process.env.DATABASE_URL ? { DATABASE_URL: process.env.DATABASE_URL } : {}),
			// Mail dev-log, the boot-guard keys and the webhook keyring; shared
			// with the e2e workflow's hand-started preview (see test-keys.ts).
			...PREVIEW_ENV
		}
	},
	testDir: 'e2e',
	testMatch: '**/*.e2e.{ts,js}'
});
