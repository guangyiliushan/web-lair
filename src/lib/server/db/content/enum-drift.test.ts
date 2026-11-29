import { readSchemaSql } from '$lib/server/db/migration-folders';
import { describe, expect, it } from 'vitest';
import { LINK_STATUSES } from '$lib/utils/link-meta';
import {
	PROJECT_PROVIDERS as META_PROJECT_PROVIDERS,
	PROJECT_STATUSES as META_PROJECT_STATUSES,
	PROJECT_SYNC_PROVIDERS
} from '$lib/utils/project-meta';
import { NOTE_MOODS, NOTES_STATUSES } from './note.schema.ts';
import { WRITING_ORIGINS } from './post-provenance.ts';
import { PROJECT_PROVIDERS, PROJECT_STATUSES } from './project.schema.ts';
import { DRAFT_REF_TYPES } from './draft.schema.ts';
import { SLUG_TRACKER_TYPES } from '../system/slug-tracker.schema.ts';
import { FILE_REF_TYPES } from '../system/file-reference.schema.ts';
import { MOMENT_KINDS } from '$lib/utils/moment-meta';

// Guards the reviewed "enum dual-source" risk: the TS constants consumed by
// services and the literals baked into the single baseline must not drift.
// Reads the append-built schema as a whole: the enum CHECKs live in the
// pinned baseline folder, not in the newest append.
const BASELINE = readSchemaSql();

function checkLiterals(constraint: string): string[] {
	const line = BASELINE.split('\n').find((l) => l.includes(`CONSTRAINT "${constraint}" CHECK`));
	if (!line) throw new Error(`constraint not found in baseline: ${constraint}`);
	return [...new Set([...line.matchAll(/'([^']+)'/g)].map((match) => match[1]))];
}

describe('enum drift guard', () => {
	it('links_status_check literals match LINK_STATUSES', () => {
		expect(new Set(checkLiterals('links_status_check'))).toEqual(new Set(LINK_STATUSES));
	});

	it('projects_provider_check literals match PROJECT_PROVIDERS', () => {
		expect(new Set(checkLiterals('projects_provider_check'))).toEqual(new Set(PROJECT_PROVIDERS));
	});

	it('projects_status_check literals match PROJECT_STATUSES', () => {
		expect(new Set(checkLiterals('projects_status_check'))).toEqual(new Set(PROJECT_STATUSES));
	});

	it('projects_provider_check literals match the UI-facing provider list', () => {
		expect(new Set(checkLiterals('projects_provider_check'))).toEqual(
			new Set(META_PROJECT_PROVIDERS)
		);
	});

	it('projects_status_check literals match the UI-facing status list', () => {
		expect(new Set(checkLiterals('projects_status_check'))).toEqual(new Set(META_PROJECT_STATUSES));
	});

	it('projects_external_id_check literals match PROJECT_SYNC_PROVIDERS', () => {
		expect(new Set(checkLiterals('projects_external_id_check'))).toEqual(
			new Set(PROJECT_SYNC_PROVIDERS)
		);
	});

	it('notes_status_check literals match NOTES_STATUSES', () => {
		expect(new Set(checkLiterals('notes_status_check'))).toEqual(new Set(NOTES_STATUSES));
	});

	it('notes_mood_check literals match NOTE_MOODS', () => {
		expect(new Set(checkLiterals('notes_mood_check'))).toEqual(new Set(NOTE_MOODS));
	});

	it('drafts_ref_type_check literals match DRAFT_REF_TYPES', () => {
		expect(new Set(checkLiterals('drafts_ref_type_check'))).toEqual(new Set(DRAFT_REF_TYPES));
	});

	it('file_references_ref_type_check literals match FILE_REF_TYPES', () => {
		expect(new Set(checkLiterals('file_references_ref_type_check'))).toEqual(
			new Set(FILE_REF_TYPES)
		);
	});

	it('slug_trackers_type_check literals match SLUG_TRACKER_TYPES', () => {
		expect(new Set(checkLiterals('slug_trackers_type_check'))).toEqual(new Set(SLUG_TRACKER_TYPES));
	});

	it('posts_writing_origin_check literals match WRITING_ORIGINS', () => {
		expect(new Set(checkLiterals('posts_writing_origin_check'))).toEqual(new Set(WRITING_ORIGINS));
	});

	it('moments_type_check literals match MOMENT_KINDS', () => {
		expect(new Set(checkLiterals('moments_type_check'))).toEqual(new Set(MOMENT_KINDS));
	});
});
