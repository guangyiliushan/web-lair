import { error, fail, redirect } from '@sveltejs/kit';
import { db } from '$lib/server/db';
import { requireAdminRole } from '$lib/server/authz';
import { recordActivity } from '$lib/server/audit';
import { resolveDataDir } from '$lib/server/jobs/data-dir';
import { createJobScriptsSource, type SaveScriptOutcome } from '$lib/server/jobs/script-source';
import type { JobDefinition } from '$lib/server/jobs/registry';
import { enqueueJob } from '$lib/server/jobs/queue';
import { sanitizeErrorText } from '$lib/server/jobs/error-text';
import { parseBaseHash, parseCode } from '../maintenance-form-utils';
import type { PageServerLoad, Actions } from './$types';
import { m } from '$lib/paraglide/messages';

/**
 * /admin/maintenance/[name]: the script editor page -
 * CodeMirror mounts client-side behind a route-level dynamic import, saves
 * ride the optimistic lock (`baseHash` = the hash the editor loaded,
 * `bundle.user?.hash ?? null` - see `JobScriptsSource.save`), and the fork
 * lifecycle (first save forks / restore built-in / ignore update / hard delete) hangs off the
 * same page. Every read and write goes through `script-source.ts`, so
 * `JOBS_SCRIPTS_SOURCE` decides whether this page edits `job_scripts` or the
 * legacy filesystem layer (which is read-only there). The editor NEVER
 * auto-adopts a server value after an action: conflict/reload is an explicit
 * choice ("Load latest from server"), mirroring the drafts 409 precedent.
 */

export const load: PageServerLoad = async ({ params }) => {
	await requireAdminRole();
	const name = params.name;
	const bundle = await createJobScriptsSource({
		db,
		dataDir: resolveDataDir()
	}).get(name);
	if (!bundle) throw error(404, m.admin_maintenance_err_not_found({ name: name }));
	const { info, user, builtin } = bundle;
	return {
		headerTitle: `${m.admin_nav_maintenance()} · ${name}`,
		name,
		info,
		/** Editor seed + the optimistic-lock token for the next save. */
		saveCode: user?.code ?? builtin?.code ?? '',
		saveBaseHash: user?.hash ?? null,
		userCode: user?.code ?? null,
		builtinCode: builtin?.code ?? null
	};
};

export const actions: Actions = {
	save: async ({ request, params, locals }) => {
		await requireAdminRole();
		const form = await request.formData();
		let result: SaveScriptOutcome;
		try {
			result = await createJobScriptsSource({
				db,
				dataDir: resolveDataDir()
			}).save({
				name: params.name,
				code: parseCode(form),
				baseHash: parseBaseHash(form.get('baseHash')),
				actorId: locals.user?.id ?? null
			});
		} catch (error) {
			// A driver/DB fault is not the author's mistake, and the raw error
			// text is not for the page (it can embed the statement and its
			// bound values). Answer with a banner so the editor buffer and the
			// baseHash survive; a thrown 500 would discard both.
			console.error('[admin/maintenance] save failed', error);
			return fail(500, { message: m.admin_maintenance_err_save_failed() });
		}
		if (result.kind === 'read-only') return fail(409, { message: result.message });
		if (result.kind === 'invalid') return fail(400, { errors: result.errors });
		if (result.kind === 'conflict') {
			return fail(409, {
				conflict: true,
				currentHash: result.currentHash,
				message: m.admin_maintenance_conflict()
			});
		}
		return { saved: true, hash: result.hash, created: result.created, forked: result.forked };
	},

	/** Save & try a run: save, then queue one manual run. */
	saveRun: async ({ request, params, locals }) => {
		await requireAdminRole();
		const dataDir = resolveDataDir();
		const form = await request.formData();
		const scriptSource = createJobScriptsSource({ db, dataDir });
		let result: SaveScriptOutcome;
		try {
			result = await scriptSource.save({
				name: params.name,
				code: parseCode(form),
				baseHash: parseBaseHash(form.get('baseHash')),
				actorId: locals.user?.id ?? null
			});
		} catch (error) {
			// Same contract as `save`: a DB fault answers a banner (no SQL,
			// no bound values) instead of a 500 that drops the editor buffer.
			console.error('[admin/maintenance] save-and-run save failed', error);
			return fail(500, { message: m.admin_maintenance_err_save_failed() });
		}
		if (result.kind === 'read-only') return fail(409, { message: result.message });
		if (result.kind === 'invalid') return fail(400, { errors: result.errors });
		if (result.kind === 'conflict') {
			return fail(409, {
				conflict: true,
				currentHash: result.currentHash,
				message: m.admin_maintenance_conflict()
			});
		}
		// Re-resolve AFTER the save: a first save of a builtin name just
		// created the fork, and non-registry names need the user-layer
		// definition for enqueueJob. The facade read the DB again because the
		// save invalidated its summary snapshot.
		// The manifest already landed: every failure below carries the fresh
		// hash so the editor can advance its optimistic-lock token instead of
		// re-saving against a stale one.
		let definition: JobDefinition | null;
		try {
			definition = await scriptSource.resolve(params.name);
		} catch (error) {
			// The save already landed; only the follow-up read failed. Carry the
			// fresh hash so the editor advances its lock token and can retry
			// without a conflict.
			console.error('[admin/maintenance] save-and-run resolve failed', error);
			return fail(500, {
				message: m.admin_maintenance_err_resolve_failed(),
				hash: result.hash
			});
		}
		if (!definition) {
			return fail(404, {
				message: m.admin_maintenance_err_parse({ name: params.name }),
				hash: result.hash
			});
		}
		if (!definition.manual) {
			return fail(400, { message: m.admin_maintenance_manual_blocked(), hash: result.hash });
		}
		let queued;
		try {
			queued = await enqueueJob(db, params.name, 'manual', definition);
		} catch (error) {
			console.error('[jobs] manual enqueue failed', error);
			return fail(400, { message: sanitizeErrorText(error), hash: result.hash });
		}
		await recordActivity(db, {
			event: 'job.run',
			actorId: locals.user?.id ?? null,
			payload: {
				name: params.name,
				trigger: 'manual',
				deduplicated: queued.deduplicated,
				via: 'save-and-run'
			}
		});
		// Jump to the ledger: the fresh queued row is the feedback.
		redirect(303, '/admin/maintenance');
	},

	revert: async ({ params, locals }) => {
		await requireAdminRole();
		let result;
		try {
			result = await createJobScriptsSource({
				db,
				dataDir: resolveDataDir()
			}).revertToBuiltin({
				name: params.name,
				actorId: locals.user?.id ?? null
			});
		} catch (error) {
			console.error('[admin/maintenance] revert failed', error);
			return fail(500, { message: m.admin_maintenance_err_action_failed() });
		}
		if (result.kind === 'not-forked') {
			return fail(400, { message: m.admin_maintenance_err_not_forked() });
		}
		return { reverted: true };
	},

	delete: async ({ params, locals }) => {
		await requireAdminRole();
		let result;
		try {
			result = await createJobScriptsSource({
				db,
				dataDir: resolveDataDir()
			}).delete({
				name: params.name,
				actorId: locals.user?.id ?? null
			});
		} catch (error) {
			console.error('[admin/maintenance] delete failed', error);
			return fail(500, { message: m.admin_maintenance_err_action_failed() });
		}
		if (result.kind === 'not-user-job') {
			return fail(400, { message: m.admin_maintenance_err_not_deletable() });
		}
		redirect(303, '/admin/maintenance');
	},

	ignoreUpdate: async ({ params }) => {
		await requireAdminRole();
		let result;
		try {
			result = await createJobScriptsSource({
				db,
				dataDir: resolveDataDir()
			}).dismissBuiltinUpdate({ name: params.name });
		} catch (error) {
			console.error('[admin/maintenance] dismiss update failed', error);
			return fail(500, { message: m.admin_maintenance_err_action_failed() });
		}
		if (result.kind === 'not-forked')
			return fail(400, { message: m.admin_maintenance_err_no_copy() });
		if (result.kind === 'no-update')
			return fail(400, { message: m.admin_maintenance_err_no_update() });
		return { ignored: true, dismissed: result.dismissed };
	}
};
