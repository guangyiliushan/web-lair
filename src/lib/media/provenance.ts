/**
 * Asset provenance shared by the server registry and the public/client
 * surfaces. Kept free of runtime imports so both sides can use the types.
 */

/** Where the bytes entered the registry. */
export type FileProvenanceSource = 'upload' | 'import' | 'ai';

/**
 * How an AI origin was declared:
 * - `iptc` — IPTC `DigitalSourceType` (usually carried in XMP);
 * - `generator` — a generator name found in `Software`/`CreatorTool`.
 *
 * C2PA is deliberately absent until a signature can be VERIFIED; a manifest
 * that merely exists is not proof.
 */
export type FileAiOriginStandard = 'iptc' | 'generator';

/** `declared` means metadata says so, not that a signature was verified. */
export type FileAiOriginConfidence = 'declared';

/**
 * AI-origin signal recorded at ingest. `value` is the raw metadata value
 * (for IPTC, the DigitalSourceType URI); `generator` is the human-readable
 * generator name when one was recognised.
 */
export interface FileAiOrigin {
	standard: FileAiOriginStandard;
	value: string;
	generator?: string;
	confidence: FileAiOriginConfidence;
	detectedAt: string;
}

/**
 * Write-path provenance on a registry row. `source` records why the row was
 * created; `aiOrigin` records what the file itself declares. A missing
 * `aiOrigin` means "no AI signal found", not "verified non-AI".
 */
export interface FileProvenance {
	source: FileProvenanceSource;
	at: string;
	actorId?: string;
	aiOrigin?: FileAiOrigin;
}
