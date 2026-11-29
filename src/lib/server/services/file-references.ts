import { and, eq, inArray, sql } from 'drizzle-orm';
// Type-only: the module never touches the connection itself (the executor is
// injected), and a value import would keep node scripts from reusing it.
import type { db } from '../db/index.ts';
import { files } from '../db/content/index.ts';
import { fileReferences, type FileRefType } from '../db/system/index.ts';
import { I_KEY_PATTERN } from '../../media/keys.ts';

// Reference maintenance: the write side runs in the SAME transaction as the content write.
// Passing `[]` clears the ENTIRE scope; a `drafts` delete MUST pair with a same-transaction call,
// or its references become orphans that audit check (4) reports.
// Concurrency: resolve takes `FOR KEY SHARE` and attach is unconditional; see
// `file-references.test.ts › "adds a reference: KEY SHARE resolve + unconditional attach update"`.

/**
 * Transaction-or-db executor (same structural shape as post-drafts).
 *
 * Write paths MUST pass their surrounding transaction: the concurrency
 * guarantees (the FOR KEY SHARE resolve and the status writes below) only
 * hold inside one, and a bare `db` executor would silently lose both the FK
 * protection and the atomicity with the content write.
 */
export type RefsExecutor = typeof db | Parameters<Parameters<typeof db.transaction>[0]>[0];

/** Unique bare `/i/<key>` object keys mentioned in stored markdown. */
export function keysFromContent(content: string | null | undefined): string[] {
	if (!content) return [];
	const keys = new Set<string>();
	for (const match of content.matchAll(I_KEY_PATTERN)) keys.add(match[1]);
	return [...keys];
}

/**
 * Content plus out-of-body media URLs (a note cover) in ONE reference scope:
 * the column is a first-class mention, so purge/audit see it exactly like a
 * body image.
 */
export function keysFromContentWithMedia(
	content: string | null | undefined,
	...media: Array<string | null | undefined>
): string[] {
	return keysFromContent(
		[content ?? '', ...media.filter((url): url is string => !!url)].join('\n')
	);
}

/**
 * `keysFromContent` over a per-locale jsonb body map (pages): every locale's
 * markdown is scanned and the key sets union (the mention scan
 * flattens the same way).
 */
export function keysFromLocalizedContent(
	content: Record<string, unknown> | null | undefined
): string[] {
	const keys = new Set<string>();
	for (const body of Object.values(content ?? {})) {
		if (typeof body === 'string') {
			for (const key of keysFromContent(body)) keys.add(key);
		}
	}
	return [...keys];
}

/**
 * Differential maintenance of `file_references` for one content target plus
 * the file status machine: refs > 0 -> `attached`; == 0 and the
 * row WAS `attached` -> `detached` + a `now()` anchor; `pending` stays
 * `pending`. Desired keys with no registry row are skipped (the file was
 * removed before this save); the skip is warned so a dangling image URL in
 * content stays observable (audit check (2) also surfaces it).
 */
export async function syncFileReferences(
	executor: RefsExecutor,
	ref: { type: FileRefType; id: string },
	keys: string[]
): Promise<void> {
	const desired = new Set(keys);

	const existing = await executor
		.select({ fileId: fileReferences.fileId, objectKey: files.objectKey })
		.from(fileReferences)
		.innerJoin(files, eq(fileReferences.fileId, files.id))
		.where(and(eq(fileReferences.refType, ref.type), eq(fileReferences.refId, ref.id)));
	const existingKeys = new Map(existing.map((row) => [row.objectKey, row.fileId]));

	const removeIds = existing.filter((row) => !desired.has(row.objectKey)).map((row) => row.fileId);
	const addKeys = [...desired].filter((key) => !existingKeys.has(key));

	if (addKeys.length > 0) {
		const resolved = await executor
			.select({ id: files.id, objectKey: files.objectKey })
			.from(files)
			.where(inArray(files.objectKey, addKeys))
			.for('key share');
		const byKey = new Map(resolved.map((row) => [row.objectKey, row.id]));
		const attachedIds: string[] = [];
		let missing = 0;
		for (const key of addKeys) {
			const fileId = byKey.get(key);
			if (!fileId) {
				missing += 1;
				continue;
			}
			await executor
				.insert(fileReferences)
				.values({ fileId, refType: ref.type, refId: ref.id })
				.onConflictDoNothing();
			attachedIds.push(fileId);
		}
		if (attachedIds.length > 0) {
			// Unconditional: locks every row even when it is already attached,
			// which is what serializes this against a concurrent detach.
			await executor
				.update(files)
				.set({ status: 'attached', detachedAt: null })
				.where(inArray(files.id, attachedIds));
		}
		if (missing > 0) {
			// The content mentions a key with no registry row: its URL will 404
			// for readers. Keep it observable without logging the body.
			console.warn('[refs] skipped missing keys', {
				refType: ref.type,
				refId: ref.id,
				missing
			});
		}
	}

	if (removeIds.length > 0) {
		// Lock the candidates first (ordered; the result is deliberately
		// discarded - this SELECT exists for its row locks): an in-flight
		// attach takes the same row lock at its unconditional update, so the
		// remaining-reference snapshot below cannot miss it.
		await executor
			.select({ id: files.id })
			.from(files)
			.where(inArray(files.id, removeIds))
			.orderBy(files.id)
			.for('no key update');
		await executor
			.delete(fileReferences)
			.where(
				and(
					eq(fileReferences.refType, ref.type),
					eq(fileReferences.refId, ref.id),
					inArray(fileReferences.fileId, removeIds)
				)
			);
		// Detach only when the file lost its LAST reference across every
		// target (same image in two posts keeps it attached).
		const remaining = await executor
			.select({ fileId: fileReferences.fileId })
			.from(fileReferences)
			.where(inArray(fileReferences.fileId, removeIds));
		const stillReferenced = new Set(remaining.map((row) => row.fileId));
		const detachIds = removeIds.filter((id) => !stillReferenced.has(id));
		if (detachIds.length > 0) {
			await executor
				.update(files)
				.set({ status: 'detached', detachedAt: sql`now()` })
				.where(and(inArray(files.id, detachIds), eq(files.status, 'attached')));
		}
	}
}
