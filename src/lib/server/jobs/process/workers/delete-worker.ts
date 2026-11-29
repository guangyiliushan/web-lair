// Fixture: the process a crash suite SIGKILLs mid-transaction.
//
// The real repository `delete()` opens a transaction and writes three things
// before it reaches `delete from job_scripts`: the schedule row, the queued
// run and the running-row finalization. The copy database carries a
// BEFORE DELETE trigger on `job_scripts` that sleeps, so the transaction is
// paused with those writes already applied but not committed. SIGKILL at that
// point must roll every one of them back.
//
// Protocol (stdout): J10_DELETE_STARTED, then J10_RESULT on success.

import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { createJobScriptsStore } from '../../job-scripts.ts';

const url = process.env.DATABASE_URL;
const name = process.env.J10_NAME;
if (!url || !name) {
	console.error('J10_ERROR {"message":"missing delete-worker env"}');
	process.exit(2);
}

const sql = postgres(url, {
	max: 1,
	onnotice: () => {},
	connection: { application_name: 'j10-crash-worker' }
});
const store = createJobScriptsStore(drizzle({ client: sql }));

try {
	await sql`select 1 as ready`;
	console.log('J10_DELETE_STARTED');
	const result = await store.delete(name, { reason: 'crash drill' });
	console.log(`J10_RESULT ${JSON.stringify(result)}`);
} catch (error) {
	const message = error instanceof Error ? error.message : String(error);
	console.log(`J10_ERROR ${JSON.stringify({ name, message })}`);
	process.exitCode = 1;
} finally {
	await sql.end({ timeout: 5 });
}
