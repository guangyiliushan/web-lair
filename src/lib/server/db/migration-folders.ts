import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

/**
 * Drizzle v1 migration folders: `drizzle/<YYYYMMDDHHMMSS>_<name>/migration.sql`.
 * There is no `meta/_journal.json`; the folder name is the migration identity
 * the v1 migrator matches against `drizzle.__drizzle_migrations.name`.
 */
export interface MigrationFolder {
	/** Full folder name, e.g. `20261123025608_m8_baseline`. */
	name: string;
	dir: string;
	sqlPath: string;
	/** sha256 of migration.sql (the ledger `hash`). */
	hash: string;
	/** Folder timestamp in epoch ms, or null when the name is not v1-shaped. */
	when: number | null;
}

const FOLDER_RE = /^(\d{14})_([A-Za-z0-9_]+)$/;

function folderWhen(name: string): number | null {
	const match = FOLDER_RE.exec(name);
	if (!match) return null;
	const raw = match[1];
	const year = Number(raw.slice(0, 4));
	const month = Number(raw.slice(4, 6));
	const day = Number(raw.slice(6, 8));
	const hour = Number(raw.slice(8, 10));
	const minute = Number(raw.slice(10, 12));
	const second = Number(raw.slice(12, 14));
	const value = Date.UTC(year, month - 1, day, hour, minute, second);
	return Number.isFinite(value) ? value : null;
}

/** List every v1 migration folder, oldest first by folder name. */
export function readMigrationFolders(
	drizzleDir = path.resolve(process.cwd(), 'drizzle')
): MigrationFolder[] {
	if (!existsSync(drizzleDir)) throw new Error(`migration directory not found: ${drizzleDir}`);
	const folders: MigrationFolder[] = [];
	for (const entry of readdirSync(drizzleDir, { withFileTypes: true })) {
		if (!entry.isDirectory()) continue;
		if (entry.name === 'meta') continue;
		const dir = path.join(drizzleDir, entry.name);
		const sqlPath = path.join(dir, 'migration.sql');
		if (!existsSync(sqlPath)) continue;
		folders.push({
			name: entry.name,
			dir,
			sqlPath,
			hash: createHash('sha256').update(readFileSync(sqlPath)).digest('hex'),
			when: folderWhen(entry.name)
		});
	}
	if (folders.length === 0) throw new Error(`no migration folders under ${drizzleDir}`);
	return folders.sort((a, b) => a.name.localeCompare(b.name));
}

export function latestMigrationFolder(drizzleDir?: string): MigrationFolder {
	const folders = readMigrationFolders(drizzleDir);
	return folders[folders.length - 1];
}

/**
 * The whole schema as one text: every folder's `migration.sql`, oldest first.
 *
 * Tests that pin DDL created by the pinned baseline must read THIS, not
 * `latestMigrationFolder()` — under the append policy the newest folder holds
 * only the latest addition, so a table created in the baseline is invisible
 * there. Mirrors how `scripts/verify-baseline.ts` parses the inventory.
 */
export function readSchemaSql(drizzleDir?: string): string {
	return readMigrationFolders(drizzleDir)
		.map((folder) => readFileSync(folder.sqlPath, 'utf8'))
		.join('\n');
}
