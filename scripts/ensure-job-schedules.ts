/**
 * Default maintenance schedules: a fresh install has no `job_schedules` rows,
 * so the 1-min drain timer ticks with nothing due and maintenance never fires
 * while the timer looks healthy. This seeds the listed defaults idempotently;
 * everything else stays opt-in through the admin surface.
 *
 * Usage: `pnpm ops site ensure-schedules [--dry-run]`. The seeding policy, the
 * seed list and the idempotent insert live in `scripts/lib/ensure-job-schedules.ts`
 * (unit-tested there); this file owns the connection and the exit codes.
 */
import postgres from 'postgres';
import { isDryRun, seedSchedules, type SqlRunner } from './lib/ensure-job-schedules.ts';

const DB_URL = process.env.DATABASE_URL;
if (!DB_URL) {
	console.error('[ensure-job-schedules] DATABASE_URL is required.');
	process.exit(1);
}

async function main(): Promise<void> {
	const sql = postgres(DB_URL!, { max: 1 });
	try {
		// `postgres()` returns a thenable PendingQuery rather than a Promise, and
		// its parameter type is narrower than `unknown`; the cast is the seam the
		// test fake and the real client share.
		await seedSchedules(sql as unknown as SqlRunner, { dryRun: isDryRun(process.argv) });
	} finally {
		await sql.end({ timeout: 5 });
	}
}

main().catch((error: unknown) => {
	console.error('[ensure-job-schedules] failed', error);
	process.exit(1);
});
