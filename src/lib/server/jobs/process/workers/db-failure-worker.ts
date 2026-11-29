// Fixture: `save()` against a database that cannot be reached.
//
// The point is the failure shape, not the write: the repository must reject
// with a readable connection error (no process crash, no unhandled rejection)
// and must not echo the URL's password. The test passes a password sentinel in
// DATABASE_URL and greps both streams for it.
//
// Protocol: J10_ERROR {"name","type","message"} and exit 0 - the caller
// handled the failure, which is exactly what "not a panic" means here.

import { readFile } from 'node:fs/promises';
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { createJobScriptsStore } from '../../job-scripts.ts';

const url = process.env.DATABASE_URL;
const name = process.env.J10_NAME;
const codeFile = process.env.J10_CODE_FILE;
if (!url || !name || !codeFile) {
	console.error('J10_ERROR {"message":"missing db-failure-worker env"}');
	process.exit(2);
}

// connect_timeout keeps a silent firewall from turning this into a 30s test;
// a refused port fails immediately either way.
const sql = postgres(url, {
	max: 1,
	connect_timeout: 5,
	onnotice: () => {},
	connection: { application_name: 'j10-dbfail-worker' }
});
const store = createJobScriptsStore(drizzle({ client: sql }));

try {
	const code = await readFile(codeFile, 'utf8');
	await store.save(name, code, { expectedHash: null });
	console.log(`J10_UNEXPECTED ${JSON.stringify({ name })}`);
	process.exitCode = 1;
} catch (error) {
	const message = error instanceof Error ? error.message : String(error);
	console.log(
		`J10_ERROR ${JSON.stringify({
			name,
			type: error instanceof Error ? error.constructor.name : typeof error,
			message
		})}`
	);
} finally {
	await sql.end({ timeout: 1 }).catch(() => {});
}
