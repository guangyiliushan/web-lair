// Fixture: one OS process in the cross-process save race.
//
// Started twice by `cross-process.integration.test.ts` with the SAME name and
// the SAME (old) hash. Each process connects, prints `J10_READY`, waits for
// the shared go-file, then calls the real repository `save()`. The test
// releases the barrier only after both processes are connected, so the two
// UPDATEs overlap on the row lock instead of being serialized by startup
// jitter.
//
// Protocol (stdout):
//   J10_READY
//   J10_RESULT {"kind":"saved",...} | {"kind":"conflict",...}
//   J10_ERROR  {"message":...}          (unexpected throw)

import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { createJobScriptsStore } from '../../job-scripts.ts';

const url = process.env.DATABASE_URL;
const name = process.env.J10_NAME;
const codeFile = process.env.J10_CODE_FILE;
const expectedHash = process.env.J10_EXPECTED_HASH;
const goFile = process.env.J10_GO_FILE;

if (!url || !name || !codeFile || !expectedHash || !goFile) {
	console.error('J10_ERROR {"message":"missing save-worker env"}');
	process.exit(2);
}

const sql = postgres(url, {
	max: 1,
	onnotice: () => {},
	connection: { application_name: 'j10-save-worker' }
});
const store = createJobScriptsStore(drizzle({ client: sql }));

try {
	const code = await readFile(codeFile, 'utf8');
	// Connect before announcing readiness: the barrier must release two
	// already-connected clients, not two clients that still have to pay
	// connection setup after it.
	await sql`select 1 as ready`;
	console.log('J10_READY');
	while (!existsSync(goFile)) await delay(5);

	const result = await store.save(name, code, { expectedHash });
	console.log(`J10_RESULT ${JSON.stringify(result)}`);
} catch (error) {
	const message = error instanceof Error ? error.message : String(error);
	console.log(`J10_ERROR ${JSON.stringify({ name, message })}`);
	process.exitCode = 1;
} finally {
	await sql.end({ timeout: 5 });
}
