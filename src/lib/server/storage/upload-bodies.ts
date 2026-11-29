/**
 * Bounded upload-body reads. The admin batch uploads used to materialize every
 * body at once (`Promise.all` over `arrayBuffer()`), so a full batch at the
 * per-file cap peaked at batchCount x MAX_UPLOAD_BYTES. Reading through a small
 * in-flight window bounds that peak at `limit` bodies instead of one per file.
 *
 * Order is preserved: result[i] is always the body of sources[i].
 */

export interface UploadBodySource {
	name: string;
	arrayBuffer(): Promise<ArrayBuffer>;
}

export interface UploadBody {
	fileName: string;
	bytes: Uint8Array;
}

export interface ReadUploadBodiesOptions {
	/** Max arrayBuffer() reads in flight at any moment (clamped to >= 1). */
	limit?: number;
}

/** Two bodies in flight keeps the peak at 2 x MAX_UPLOAD_BYTES. */
const DEFAULT_READ_LIMIT = 2;

export async function readUploadBodies(
	sources: readonly UploadBodySource[],
	options: ReadUploadBodiesOptions = {}
): Promise<UploadBody[]> {
	if (sources.length === 0) return [];
	const requested = options.limit ?? DEFAULT_READ_LIMIT;
	const limit = Number.isFinite(requested)
		? Math.max(1, Math.floor(requested))
		: DEFAULT_READ_LIMIT;

	const bodies: UploadBody[] = new Array(sources.length);
	let next = 0;
	const worker = async (): Promise<void> => {
		// Each worker takes the next unclaimed index; the shared counter keeps
		// at most `limit` reads outstanding without buffering the whole batch.
		while (next < sources.length) {
			const index = next;
			next += 1;
			const source = sources[index];
			bodies[index] = {
				fileName: source.name,
				bytes: new Uint8Array(await source.arrayBuffer())
			};
		}
	};
	// A rejected read surfaces as the first rejection, same as Promise.all.
	await Promise.all(Array.from({ length: Math.min(limit, sources.length) }, () => worker()));
	return bodies;
}
