import exifr from '@laosb/exifr';
import type { FileAiOrigin } from '$lib/media/provenance';

/**
 * Read an AI-origin signal from image metadata. This is ingestion-time
 * declaration detection, not binary classification:
 * - IPTC `DigitalSourceType` values for trained/composite algorithmic media;
 * - a conservative generator allowlist in `Software`/`CreatorTool`.
 *
 * C2PA is intentionally not handled here. A manifest is only useful after
 * signature verification, and this app has no verified C2PA reader yet;
 * claiming otherwise would turn a metadata hint into a false proof.
 */

/** IPTC DigitalSourceType suffixes that mean generative AI was involved. */
const AI_DIGITAL_SOURCE_TYPES = new Set([
	'trainedalgorithmicmedia',
	'compositewithtrainedalgorithmicmedia'
]);

/**
 * Conservative generator names. Generic tools (Photoshop, Lightroom, GIMP)
 * are absent on purpose: editing software is not evidence of generation.
 */
const AI_GENERATOR_PATTERN =
	/dall[·.\s-]?e|midjourney|stable[\s-]?diffusion|comfyui|automatic1111|\ba1111\b|adobe\s+firefly|\bfirefly\b|leonardo(?:\.ai)?|ideogram|invokeai|novelai|black\s+forest\s+labs|flux(?:\.1)?|imagen\s*\d|grok\s+imagine|nano\s+banana/i;

const SOURCE_TYPE_KEYS = new Set(['DigitalSourceType', 'digitalSourceType']);
const GENERATOR_KEYS = new Set(['Software', 'CreatorTool', 'Generator']);

/** jsonb cannot carry U+0000; cap metadata so one file cannot balloon a row. */
const MAX_METADATA_STRING = 512;
function cleanMetadataString(value: string): string {
	return value.replaceAll('\u0000', '').trim().slice(0, MAX_METADATA_STRING);
}

type Metadata = Record<string, unknown>;

/** Depth-limited walk over the parsed metadata; exifr groups by namespace. */
function collectStrings(
	value: unknown,
	keys: Set<string>,
	depth = 0,
	out: string[] = []
): string[] {
	if (depth > 6 || value === null || value === undefined) return out;
	if (typeof value === 'string') return out;
	if (Array.isArray(value)) {
		for (const entry of value) collectStrings(entry, keys, depth + 1, out);
		return out;
	}
	if (typeof value !== 'object') return out;
	for (const [key, entry] of Object.entries(value as Metadata)) {
		if (keys.has(key)) {
			if (typeof entry === 'string' && entry.trim() !== '') out.push(cleanMetadataString(entry));
			else if (Array.isArray(entry)) {
				for (const item of entry) {
					if (typeof item === 'string' && item.trim() !== '') out.push(cleanMetadataString(item));
				}
			}
		}
		collectStrings(entry, keys, depth + 1, out);
	}
	return out;
}

/** Canonical suffix of an IPTC URI, lowercased for comparison. */
function digitalSourceTypeKey(value: string): string {
	return (
		value
			.trim()
			.toLowerCase()
			.replace(/[/#]+$/, '')
			.split('/')
			.pop() ?? ''
	);
}

export function isAiDigitalSourceType(value: string): boolean {
	return AI_DIGITAL_SOURCE_TYPES.has(digitalSourceTypeKey(value));
}

/** Returns the recognised generator name, or null for ordinary software. */
export function classifyGenerator(value: string): string | null {
	const trimmed = cleanMetadataString(value);
	return trimmed !== '' && AI_GENERATOR_PATTERN.test(trimmed) ? trimmed : null;
}

/**
 * Pure classifier over already-parsed metadata. Exported so tests can cover
 * the IPTC values and the generator allowlist without building fixtures.
 */
export function detectAiOriginFromMetadata(
	parsed: unknown,
	detectedAt: Date = new Date()
): FileAiOrigin | null {
	if (parsed === null || typeof parsed !== 'object') return null;
	const metadata = parsed as Metadata;
	const sourceTypes = collectStrings(metadata, SOURCE_TYPE_KEYS);
	const generators = collectStrings(metadata, GENERATOR_KEYS);
	const generator = generators.map(classifyGenerator).find((value) => value !== null) ?? undefined;

	for (const value of sourceTypes) {
		if (!isAiDigitalSourceType(value)) continue;
		return {
			standard: 'iptc',
			value,
			...(generator ? { generator } : {}),
			confidence: 'declared',
			detectedAt: detectedAt.toISOString()
		};
	}

	if (generator) {
		return {
			standard: 'generator',
			value: generator,
			generator,
			confidence: 'declared',
			detectedAt: detectedAt.toISOString()
		};
	}
	return null;
}

/**
 * Parse the original bytes and return the AI-origin signal. Parsing failure
 * must never fail an upload: absent/unknown metadata is the normal case.
 */
export async function detectAiOrigin(
	bytes: Uint8Array,
	detectedAt: Date = new Date()
): Promise<FileAiOrigin | null> {
	if (bytes.byteLength === 0) return null;
	try {
		const parsed = (await exifr.parse(bytes, {
			xmp: true,
			iptc: true,
			gps: false,
			ifd1: false,
			interop: false,
			jfif: false,
			ihdr: false,
			icc: false
		})) as unknown;
		return detectAiOriginFromMetadata(parsed, detectedAt);
	} catch {
		return null;
	}
}
