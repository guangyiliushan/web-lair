import { fail } from '@sveltejs/kit';
import { requireAdminRole } from '$lib/server/authz';
import { isUuid } from '$lib/utils/uuid';
import { getOption } from '$lib/server/config/options-registry';
import { zonedNaiveOf, zonedNaiveToUtc } from '$lib/server/media/exif';
import { MAX_BATCH_COUNT, MAX_UPLOAD_BYTES } from '$lib/server/media/sniff';
import { getCache } from '$lib/server/cache';
import { rateLimitStrict } from '$lib/server/cache/store';
import { readUploadBodies } from '$lib/server/storage/upload-bodies';
import { requestAddress } from '$lib/server/security/request-address';
import { clientAddressKey } from '$lib/utils/cidr';
import {
	UPLOAD_IP_RATE_LIMIT,
	UPLOAD_RATE_LIMIT,
	uploadFiles,
	uploadIpRateLimitKey,
	uploadRateLimitKey,
	UploadRejected
} from '$lib/server/services/files';
import {
	PHOTO_LIST_LIMIT,
	addPhotoTags,
	createPhotoFromFile,
	listAdminPhotos,
	listTagOptions,
	removePhoto,
	updatePhoto
} from '$lib/server/services/photos';
import type { PageServerLoad, Actions } from './$types';
import { m } from '$lib/paraglide/messages';

/**
 * Admin gallery: grid + filters, batch ops (visibility / tags / delete), the edit
 * drawer and the upload entry (upload -> registry -> gallery; the bulk importer
 * stays on the CLI: `pnpm ops media import`).
 */

const SINCE_DAYS = { '7d': 7, '30d': 30, '90d': 90 } as const;
const VISIBILITIES = ['all', 'visible', 'hidden'] as const;
const LOCALES = ['en', 'zh-cn', 'ja'] as const;

export const load: PageServerLoad = async ({ url }) => {
	await requireAdminRole();
	const visibilityParam = url.searchParams.get('visibility');
	const visibility = VISIBILITIES.find((value) => value === visibilityParam) ?? 'all';
	const location = url.searchParams.get('location') === '1';
	const tagParam = url.searchParams.get('tag') ?? '';
	const sinceParam = url.searchParams.get('since') ?? '';
	const keyword = url.searchParams.get('keyword') ?? '';
	const sinceDays = SINCE_DAYS[sinceParam as keyof typeof SINCE_DAYS];

	const [rows, tagOptions, siteTz] = await Promise.all([
		listAdminPhotos({
			visibility: visibility === 'all' ? undefined : visibility === 'visible',
			hasLocation: location,
			tagId: isUuid(tagParam) ? tagParam : undefined,
			since: sinceDays ? new Date(Date.now() - sinceDays * 24 * 60 * 60 * 1000) : undefined,
			slugKeyword: keyword
		}),
		listTagOptions(),
		getOption('site.timezone')
	]);

	return {
		headerTitle: m.admin_nav_photos(),
		headerActions: [
			{
				label: m.admin_media_upload(),
				iconName: 'upload',
				variant: 'default',
				// opens the upload dialog registered by +page.svelte
				actionId: 'photos:upload'
			}
		],
		photos: rows.map((row) => ({
			...row,
			// The drawer's datetime-local value, rendered in the site timezone.
			takenAtLocal: row.takenAt ? zonedNaiveOf(new Date(row.takenAt), siteTz) : ''
		})),
		tagOptions,
		siteTz,
		listTruncated: rows.length >= PHOTO_LIST_LIMIT,
		filters: {
			visibility,
			location,
			tag: isUuid(tagParam) ? tagParam : '',
			since: sinceDays ? sinceParam : '',
			keyword
		},
		limits: { maxBytes: MAX_UPLOAD_BYTES, maxBatch: MAX_BATCH_COUNT }
	};
};

function str(form: FormData, key: string): string {
	return (form.get(key) ?? '').toString();
}

/** Same shape as the pages editor: empty strings mean "locale absent". */
function localizedFrom(form: FormData, prefix: string): Record<string, string> {
	const result: Record<string, string> = {};
	for (const locale of LOCALES) {
		const value = str(form, `${prefix}_${locale}`).trim();
		if (value !== '') result[locale] = value;
	}
	return result;
}

function tagNamesFrom(form: FormData): string[] {
	return str(form, 'tags')
		.split(/[,\n]+/)
		.map((name) => name.trim())
		.filter((name) => name !== '');
}

export const actions: Actions = {
	upload: async ({ request, locals, getClientAddress, setHeaders }) => {
		await requireAdminRole();
		// Same fail-CLOSED account + per-IP pair as /admin/files.
		const address = clientAddressKey(requestAddress(getClientAddress));
		const [accountRate, addressRate] = await Promise.all([
			rateLimitStrict(
				getCache(),
				uploadRateLimitKey(locals.user?.id),
				UPLOAD_RATE_LIMIT.limit,
				UPLOAD_RATE_LIMIT.windowSeconds
			),
			rateLimitStrict(
				getCache(),
				uploadIpRateLimitKey(address),
				UPLOAD_IP_RATE_LIMIT.limit,
				UPLOAD_IP_RATE_LIMIT.windowSeconds
			)
		]);
		if (!accountRate.allowed || !addressRate.allowed) {
			const unavailable = accountRate.unavailable || addressRate.unavailable;
			setHeaders({
				'retry-after': String(
					Math.max(UPLOAD_RATE_LIMIT.windowSeconds, UPLOAD_IP_RATE_LIMIT.windowSeconds)
				)
			});
			return fail(unavailable ? 503 : 429, {
				message: unavailable ? m.admin_media_err_unavailable() : m.admin_media_err_rate()
			});
		}
		const form = await request.formData();
		const uploads = form
			.getAll('files')
			.filter((entry): entry is File => entry instanceof File && entry.size > 0);
		if (uploads.length === 0) return fail(400, { message: m.admin_photos_err_no_files() });
		if (uploads.length > MAX_BATCH_COUNT) {
			return fail(400, { message: m.admin_media_err_too_many({ count: MAX_BATCH_COUNT }) });
		}
		const oversized = uploads.find((file) => file.size > MAX_UPLOAD_BYTES);
		if (oversized)
			return fail(400, { message: m.admin_media_err_too_big({ name: oversized.name }) });

		try {
			// Same bounded reads as /admin/files: keep the batch peak at
			// 2 x MAX_UPLOAD_BYTES; the gallery loop below is unchanged.
			const bodies = await readUploadBodies(uploads);
			const results = await uploadFiles(
				bodies.map((body) => ({
					...body,
					uploadedBy: locals.user?.id ?? null,
					provenance: { source: 'upload' as const, actorId: locals.user?.id ?? null }
				}))
			);
			const enriched = [];
			for (const result of results) {
				if (!result.ok || !result.file) {
					enriched.push({ ...result, added: false, galleryError: null });
					continue;
				}
				try {
					const created = await createPhotoFromFile(result.file.id);
					enriched.push({
						...result,
						added: created.kind === 'ok' || created.kind === 'already-in-gallery',
						galleryError:
							created.kind === 'not-image'
								? m.admin_photos_info_non_image()
								: created.kind === 'source-missing'
									? m.admin_photos_info_missing_object()
									: null
					});
				} catch (error) {
					// Per-file isolation: one gallery hiccup
					// must not 500 the whole batch — the upload above is
					// already registered, report the file and move on.
					console.warn('[admin/photos] gallery entry failed', {
						fileName: result.file.fileName,
						error: error instanceof Error ? error.name : typeof error
					});
					enriched.push({
						...result,
						added: false,
						galleryError: m.admin_photos_info_gallery_failed()
					});
				}
			}
			return { uploadResults: enriched };
		} catch (error) {
			if (error instanceof UploadRejected) {
				// The migration freeze is temporary and retryable: 503, not 400
				// (same contract as editor-uploads).
				return fail(error.code === 'migration' ? 503 : 400, { message: error.message });
			}
			throw error;
		}
	},

	update: async ({ request }) => {
		await requireAdminRole();
		const form = await request.formData();
		const id = str(form, 'id');
		if (!isUuid(id)) return fail(400, { message: m.admin_photos_err_bad_id() });

		const siteTz = await getOption('site.timezone');
		const takenRaw = str(form, 'takenAt').trim();
		let takenAt: Date | null = null;
		if (takenRaw !== '') {
			takenAt = zonedNaiveToUtc(takenRaw.slice(0, 16), siteTz);
			if (!takenAt) return fail(400, { message: m.admin_photos_err_bad_taken_at() });
		}

		const result = await updatePhoto(id, {
			title: localizedFrom(form, 'title'),
			description: localizedFrom(form, 'description'),
			slug: str(form, 'slug'),
			takenAt,
			isVisible: form.get('isVisible') !== null,
			tags: tagNamesFrom(form)
		});
		if (result.kind === 'not-found') return fail(404, { message: m.admin_photos_err_not_found() });
		if (result.kind === 'slug-invalid') {
			return fail(400, { message: m.admin_photos_err_bad_slug() });
		}
		if (result.kind === 'slug-taken')
			return fail(409, { message: m.admin_photos_err_slug_taken() });
		return { saved: true };
	},

	bulk: async ({ request }) => {
		await requireAdminRole();
		const form = await request.formData();
		const ids = form
			.getAll('ids')
			.map((value) => value.toString())
			.filter((value) => isUuid(value));
		const op = str(form, 'op');
		if (ids.length === 0) return fail(400, { message: m.admin_photos_err_no_selection() });
		if (!['show', 'hide', 'tag', 'delete'].includes(op)) {
			return fail(400, { message: m.admin_photos_err_unknown_op() });
		}
		if (op === 'tag' && tagNamesFrom(form).length === 0) {
			return fail(400, { message: m.admin_photos_err_no_tag() });
		}
		let done = 0;
		let failed = 0;
		for (const id of ids) {
			try {
				if (op === 'show' || op === 'hide') {
					const result = await updatePhoto(id, { isVisible: op === 'show' });
					if (result.kind === 'ok') done += 1;
					else failed += 1;
				} else if (op === 'tag') {
					await addPhotoTags(id, tagNamesFrom(form));
					done += 1;
				} else {
					const result = await removePhoto(id);
					if (result.kind === 'ok') done += 1;
					else failed += 1;
				}
			} catch {
				failed += 1;
			}
		}
		return { bulkResult: { op, done, failed } };
	},

	delete: async ({ request }) => {
		await requireAdminRole();
		const form = await request.formData();
		const id = str(form, 'id');
		if (!isUuid(id)) return fail(400, { message: m.admin_photos_err_bad_id() });
		const removeFile = form.get('removeFile') !== null;
		const result = await removePhoto(id, { removeFile });
		if (result.kind === 'not-found') return fail(404, { message: m.admin_photos_err_not_found() });
		return {
			deleted: {
				removeFile,
				fileDeleted: result.fileDeleted,
				fileBlocked: result.fileBlocked,
				fileDeleteFailed: result.fileDeleteFailed === true
			}
		};
	}
} satisfies Actions;
