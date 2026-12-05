<script lang="ts">
	import { untrack, tick } from 'svelte';
	import { enhance, deserialize } from '$app/forms';
	import { afterNavigate, goto, invalidateAll, replaceState } from '$app/navigation';
	import { page } from '$app/state';
	import type { ActionResult } from '@sveltejs/kit';
	import type { ActionData, PageData } from './$types';
	import { m } from '$lib/paraglide/messages';
	import { getLocale } from '$lib/paraglide/runtime';
	import * as Select from '$lib/components/ui/select';
	import { Input } from '$lib/components/ui/input';
	import { Button } from '$lib/components/ui/button';
	import { Badge } from '$lib/components/ui/badge';
	import * as Collapsible from '$lib/components/ui/collapsible';
	import * as DropdownMenu from '$lib/components/ui/dropdown-menu';
	import * as Popover from '$lib/components/ui/popover';
	import * as Dialog from '$lib/components/ui/dialog';
	import * as AlertDialog from '$lib/components/ui/alert-dialog';
	import * as Alert from '$lib/components/ui/alert';
	import { MarkdownEditor } from '$lib/components/markdown';
	import { ImageInsertDialog } from '$lib/components/markdown/toolbar';
	import { useAdminHeaderActionRegistry } from '$lib/components/admin/admin-header-actions';
	import LicenseFields from '$lib/components/admin/license-fields.svelte';
	import SettingsField from '$lib/components/admin/settings-field.svelte';
	import SettingsFieldGrid from '$lib/components/admin/settings-field-grid.svelte';
	import TranslationDrawer, {
		type DrawerAction
	} from '$lib/components/admin/translation-drawer.svelte';
	import { drawerStateFor } from '$lib/utils/translation-drawer-state';
	import { buildLangCells, chipDotClass, type LangCell } from '$lib/utils/translation-lang-cells';
	import { formatDateTime } from '$lib/utils/i18n';
	import {
		licenseForMode,
		licenseName,
		licenseOverrideFormMode,
		type LicenseFormMode
	} from '$lib/utils/content-license';
	import { titleSlug } from '$lib/utils/slug';
	import {
		NOTE_EMOTIONS,
		NOTE_EMOTION_LABELS,
		NOTE_MOODS,
		NOTE_MOOD_LABELS,
		NOTE_WEATHER
	} from '$lib/utils/note-meta';
	import IconDots from '@tabler/icons-svelte-runes/icons/dots';
	import IconChevronDown from '@tabler/icons-svelte-runes/icons/chevron-down';
	import IconChevronUp from '@tabler/icons-svelte-runes/icons/chevron-up';
	import IconPencil from '@tabler/icons-svelte-runes/icons/pencil';
	import IconTrash from '@tabler/icons-svelte-runes/icons/trash';
	import IconPhoto from '@tabler/icons-svelte-runes/icons/photo';
	import IconLock from '@tabler/icons-svelte-runes/icons/lock';
	import IconPin from '@tabler/icons-svelte-runes/icons/pin';
	import IconMessage from '@tabler/icons-svelte-runes/icons/message';
	import IconArchive from '@tabler/icons-svelte-runes/icons/archive';
	import IconArrowBackUp from '@tabler/icons-svelte-runes/icons/arrow-back-up';

	let { data, form }: { data: PageData; form: ActionData } = $props();

	const AUTOSAVE_DEBOUNCE_MS = 2500;
	const THROTTLE_RETRY_MS = 12_000;
	const NONE = '__none__';

	// ── Editor state ───────────────────────────────────────────────────────────
	let title = $state('');
	let slug = $state('');
	let slugTouched = $state(false);
	let topicId = $state('');
	let mood = $state('');
	let weatherCode = $state('');
	let temperatureC = $state('');
	let latitude = $state('');
	let longitude = $state('');
	let location = $state('');
	let coverImage = $state('');
	let coverAlt = $state('');
	let coverDialogOpen = $state(false);
	let contentMarkdown = $state('');
	let lang = $state<string>(untrack(() => data.defaultLang));

	let noteId = $state<string | null>(null);
	let draftId = $state<string | null>(null);
	let draftVersion = $state<number | null>(null);

	// `savedSnapshot` mirrors the last payload the server acknowledged; the
	// dirty test and the publish flush both compare against it.
	let savedSnapshot = $state('');
	let lastSeen = $state('');
	let lastSavedAt = $state<Date | null>(null);
	type SaveState = 'idle' | 'saved' | 'saving' | 'dirty' | 'throttled' | 'conflict' | 'error';
	let saveState = $state<SaveState>('idle');
	let saveError = $state<string | null>(null);
	let conflictMessage = $state<string | null>(null);
	let inFlight = false;
	let pendingResave = false;
	let autosaveTimer: ReturnType<typeof setTimeout> | null = null;

	let slugDialogOpen = $state(false);
	/** Inline settings card: collapsed by default, mirrors the posts editor. */
	let metaOpen = $state(false);
	let emotionsOpen = $state(false);
	let discardOpen = $state(false);
	let trashOpen = $state(false);
	let passwordOpen = $state(false);
	let publishing = $state(false);
	let publishErrors = $state<Record<string, string>>({});
	let flash = $state<string | null>(null);

	// ── Translation drawer ───────────────────────────────────────────────
	let drawerOpen = $state(false);
	let drawerLang = $state('');
	let drawerBusy = $state(false);
	let drawerError = $state<string | null>(null);
	let drawerNotice = $state<{ text: string; href: string } | null>(null);
	// Seeded from the load and re-seeded by `applyAll()`: the drawer refreshes
	// through `?/translationStatus`, never by invalidating the page.
	let translationCandidates = $state(untrack(() => data.translationCandidates ?? []));
	let translationPresence = $state(untrack(() => data.translationPresence ?? {}));
	/** Job-level liveness from `job_runs`; filled by the status action. */
	let translationJob = $state<{
		queuedAgeSec: number | null;
		runningSinceSec: number | null;
		lastStatus: string | null;
	} | null>(null);
	/** Budget pause is a display state: it explains why a queued row is idle. */
	let translationBudget = $state<{
		paused: boolean;
		monthly: number;
		spent: number;
		currency: string;
	} | null>(null);
	/** The drawn language's row state: `waiting` means parked, not generating. */
	let translationStage = $state<string | null>(null);
	let translationWaitingReason = $state<string | null>(null);

	/** Set when an action answers with a redirect instead of data (session). */
	let reauthUrl = $state<string | null>(null);
	let flashTimer: ReturnType<typeof setTimeout> | null = null;

	/**
	 * Shared handler for the publish/discard/settings forms: on failure the
	 * messages surface in the editor banners; on success/redirect the default
	 * update() runs (so navigations and redirects land).
	 */
	type FormResultInput = {
		result: ActionResult;
		update: (options?: { reset?: boolean; invalidateAll?: boolean }) => Promise<void>;
	};
	const formResultHandler =
		() =>
		async ({ result, update }: FormResultInput) => {
			if (result.type === 'failure') {
				const d = (result.data ?? {}) as { message?: string; errors?: Record<string, string> };
				publishing = false;
				publishErrors = { ...(d.errors ?? {}) };
				if (d.message) publishErrors = { ...publishErrors, form: d.message };
				// A publish-side conflict also freezes publishes until reload.
				if (result.status === 409) conflictMessage = d.message ?? conflictMessage;
			} else {
				await update();
			}
		};

	/**
	 * Row-level action handler (pin / comments / emotions / password): the
	 * inline settings card stays open so several toggles can be made in a row;
	 * only a failure banner changes on error.
	 */
	const rowActionHandler =
		() =>
		async ({ result, update }: FormResultInput) => {
			if (result.type === 'failure') {
				const d = (result.data ?? {}) as { message?: string };
				publishErrors = d.message ? { form: d.message } : {};
			} else {
				publishErrors = {};
				await update();
			}
		};

	/** Emotions live in a popover; close it once the save lands. */
	const emotionsHandler = () => async (input: FormResultInput) => {
		await rowActionHandler()(input);
		if (input.result.type !== 'failure') emotionsOpen = false;
	};

	/** Password lives in a small dialog: close it once the new hash lands. */
	const passwordHandler = () => async (input: FormResultInput) => {
		await rowActionHandler()(input);
		if (input.result.type !== 'failure') passwordOpen = false;
	};

	let licenseOpen = $state(false);
	const licenseMode = $derived<LicenseFormMode>(
		licenseOverrideFormMode(data.note?.license ?? null)
	);
	const licenseLabel = $derived(
		licenseMode === 'inherit'
			? m.admin_license_mode_inherit()
			: licenseMode === 'off'
				? m.admin_license_mode_off()
				: licenseMode === 'reserved'
					? m.content_license_reserved()
					: licenseName(licenseForMode(licenseMode) ?? { kind: 'reserved' })
	);
	const licenseHandler = () => async (input: FormResultInput) => {
		await rowActionHandler()(input);
		if (input.result.type !== 'failure') licenseOpen = false;
	};

	/** Menu items submit the hidden status/discard forms by id. */
	function submitForm(id: string) {
		const target = document.getElementById(id);
		if (target instanceof HTMLFormElement) target.requestSubmit();
	}

	/** Move keyboard focus to the error summary after a failed manual submit. */
	async function focusErrorSummary() {
		await tick();
		document.getElementById('note-error-summary')?.focus();
	}

	function currentPayload(): string {
		return JSON.stringify([
			title,
			slug,
			topicId,
			mood,
			weatherCode,
			temperatureC,
			latitude,
			longitude,
			location,
			coverImage,
			coverAlt,
			contentMarkdown
		]);
	}

	function isDirty(): boolean {
		return currentPayload() !== savedSnapshot;
	}

	/** Narrowing-proof state readers ($state writes elsewhere confuse tsc). */
	function isSettledState(state: SaveState): boolean {
		return state === 'saved' || state === 'idle';
	}

	function applyAll() {
		const draft = data.draft;
		const note = data.note;
		title = draft?.title ?? note?.title ?? '';
		slug = draft ? (draft.slug ?? '') : note && !note.placeholder ? note.slug : '';
		slugTouched = !!slug;
		topicId = draft?.topicId ?? note?.topicId ?? '';
		mood = draft?.mood ?? note?.mood ?? '';
		weatherCode =
			draft?.weatherCode != null
				? String(draft.weatherCode)
				: note?.weatherCode != null
					? String(note.weatherCode)
					: '';
		temperatureC = draft?.temperatureC ?? note?.temperatureC ?? '';
		latitude = draft?.coordinates
			? String(draft.coordinates.latitude)
			: note?.coordinates
				? String(note.coordinates.latitude)
				: '';
		longitude = draft?.coordinates
			? String(draft.coordinates.longitude)
			: note?.coordinates
				? String(note.coordinates.longitude)
				: '';
		location = draft?.location ?? note?.location ?? '';
		// A draft is the full working copy: its null cover means "removed",
		// never "fall back to the published row".
		coverImage = draft ? (draft.coverImage ?? '') : (note?.coverImage ?? '');
		coverAlt = draft ? (draft.coverAlt ?? '') : (note?.coverAlt ?? '');
		// A published note without a draft opens on its published content;
		// an empty editor here silently staged a blank first draft.
		contentMarkdown = draft?.content ?? note?.content ?? '';
		lang = note?.lang ?? data.defaultLang;
		noteId = note?.id ?? null;
		draftId = draft?.id ?? null;
		draftVersion = draft?.version ?? null;
		saveState = 'idle';
		saveError = null;
		conflictMessage = null;
		publishErrors = {};
		reauthUrl = null;
		lastSavedAt = null;
		translationCandidates = data.translationCandidates ?? [];
		translationPresence = data.translationPresence ?? {};
		const snapshot = currentPayload();
		savedSnapshot = snapshot;
		lastSeen = snapshot;
	}

	// Initialize from the load data (intentional first apply).
	applyAll();

	// Background refreshes (row-level actions, the first-save URL anchor) must
	// never replay the server copy over unsaved edits: draft.version stays OUT
	// of the key - it advances on every autosave, which used to make any
	// row-level click wipe the editor working copy.
	// reloadFromServer() remounts the editor explicitly via editorEpoch.
	const dataKey = $derived(`${data.note?.id ?? 'new'}@${data.draft?.id ?? ''}`);
	let loadedKey = $state(untrack(() => dataKey));
	/** Bumped to force an editor remount (MarkdownEditor reads initialMarkdown at mount only). */
	let editorEpoch = $state(0);
	$effect(() => {
		if (dataKey === loadedKey) return;
		loadedKey = dataKey;
		// The draft vanished server-side (published or discarded from this or
		// another tab): drop the stale address so the dirty working copy can
		// re-save as a FRESH draft instead of 409ing against a deleted row.
		if (!data.draft && draftId !== null) {
			draftId = null;
			draftVersion = null;
		}
		if (isDirty()) return; // keep the working copy; id state already tracks the save
		applyAll();
	});

	// ── Dirty tracking + autosave scheduling ───────────────────────────────────
	$effect(() => {
		const current = currentPayload();
		if (current === lastSeen) return;
		lastSeen = current;
		onFieldsChanged();
	});

	function onFieldsChanged() {
		// Frozen after a conflict until the editor reloads the server state.
		if (saveState === 'conflict') return;
		if (publishErrors && Object.keys(publishErrors).length > 0) publishErrors = {};
		saveState = 'dirty';
		scheduleSave(AUTOSAVE_DEBOUNCE_MS);
	}

	/** One scheduler for both the debounce and the throttle/error retry. */
	function scheduleSave(delayMs: number) {
		if (autosaveTimer) clearTimeout(autosaveTimer);
		autosaveTimer = setTimeout(() => {
			autosaveTimer = null;
			if (saveState === 'conflict') return;
			void runSave(true);
		}, delayMs);
	}

	/** Working copy as form fields - shared by `save` and the single `publish`. */
	function draftForm(): FormData {
		const fd = new FormData();
		fd.set('title', title);
		fd.set('slug', slug);
		fd.set('topicId', topicId);
		fd.set('mood', mood);
		fd.set('weatherCode', weatherCode);
		fd.set('temperatureC', temperatureC);
		fd.set('latitude', latitude);
		fd.set('longitude', longitude);
		fd.set('location', location);
		fd.set('coverImage', coverImage);
		fd.set('coverAlt', coverAlt);
		fd.set('content', contentMarkdown);
		if (noteId) fd.set('id', noteId);
		if (draftId) fd.set('draftId', draftId);
		if (draftVersion != null) fd.set('draftVersion', String(draftVersion));
		if (!noteId) fd.set('lang', lang);
		return fd;
	}

	/**
	 * Publish in ONE request. The action persists the working copy
	 * and publishes it together, so a first-time publish (no draft row yet) can
	 * no longer lose the race between the old two client-side requests - which
	 * is how a placeholder-slug draft ended up in the database.
	 */
	async function runPublish(): Promise<void> {
		if (inFlight) {
			// Wait out an in-flight autosave instead of dropping the click.
			for (let waited = 0; waited < 100 && inFlight; waited += 1) {
				await new Promise((resolve) => setTimeout(resolve, 100));
			}
			if (inFlight) return;
		}
		inFlight = true;
		saveState = 'saving';
		const snapshotAtSubmit = currentPayload();
		try {
			const response = await fetch('?/publish', {
				method: 'POST',
				body: draftForm(),
				headers: { 'x-sveltekit-action': 'true', accept: 'application/json' }
			});
			const result = deserialize(await response.text());
			if (result.type === 'redirect') {
				// Success (or an auth bounce, which the target page resolves).
				savedSnapshot = snapshotAtSubmit;
				await goto(result.location);
				return;
			}
			if (result.type === 'success') {
				savedSnapshot = snapshotAtSubmit;
				saveState = 'saved';
				return;
			}
			if (result.type === 'failure') {
				const d = (result.data ?? {}) as {
					message?: string;
					errors?: Record<string, string>;
				};
				if (result.status === 409) {
					saveState = 'conflict';
					conflictMessage = d.message ?? m.admin_posts_edit_conflict_short();
					return;
				}
				// Graded field errors win over the generic banner (mirror save()).
				const graded = Object.values(d.errors ?? {}).filter(Boolean);
				publishErrors = { ...(d.errors ?? {}) };
				saveState = 'error';
				saveError =
					graded.length > 0
						? graded.join(m.admin_posts_edit_error_join())
						: (d.message ?? m.admin_posts_edit_err_publish_validation());
				void focusErrorSummary();
				return;
			}
			saveState = 'error';
			saveError = m.admin_posts_edit_err_network();
		} catch {
			saveState = 'error';
			saveError = m.admin_posts_edit_err_network();
		} finally {
			inFlight = false;
		}
	}

	async function runSave(autosave: boolean): Promise<boolean> {
		if (inFlight) {
			if (autosave) {
				pendingResave = true;
				return false;
			}
			// Manual saves (and the publish flush) must not be dropped by a race
			// with the autosave flight: wait it out, then save the latest state
			// below.
			for (let waited = 0; waited < 100 && inFlight; waited += 1) {
				await new Promise((resolve) => setTimeout(resolve, 100));
			}
			if (inFlight) return false;
		}
		inFlight = true;
		saveState = 'saving';
		const snapshotAtSubmit = currentPayload();
		try {
			const fd = draftForm();
			fd.set('autosave', autosave ? '1' : '0');

			const response = await fetch('?/save', {
				method: 'POST',
				body: fd,
				// The JSON action protocol is selected by Accept negotiation; the
				// x-sveltekit-action header is only a bypass switch (probe finding).
				headers: { 'x-sveltekit-action': 'true', accept: 'application/json' }
			});
			const result = deserialize(await response.text());
			if (result.type === 'redirect') {
				// A guard bounced us (session expired): stop the retry loop and
				// offer a re-login instead of blaming the network forever.
				saveState = 'error';
				saveError = m.admin_posts_edit_err_session_expired();
				reauthUrl = result.location ?? null;
			} else if (result.type === 'success') {
				const d = result.data as {
					saved: boolean;
					reason?: 'unchanged' | 'throttled';
					draftId: string;
					draftVersion: number;
					noteId: string | null;
					retryAfterMs?: number;
					updatedAt?: Date | string | null;
				};
				reauthUrl = null;
				draftId = d.draftId;
				draftVersion = d.draftVersion;
				if (d.noteId && d.noteId !== noteId) {
					noteId = d.noteId;
					// First save of a new note: anchor the URL to the row.
					replaceState(`/admin/notes/edit?id=${d.noteId}${page.url.search}`, {});
				}
				if (d.saved || d.reason === 'unchanged') {
					savedSnapshot = snapshotAtSubmit;
					lastSavedAt = new Date();
					saveState = currentPayload() === savedSnapshot ? 'saved' : 'dirty';
				} else if (d.reason === 'throttled') {
					saveState = 'throttled';
					// Retry when the server window has actually elapsed.
					const wait =
						typeof d.retryAfterMs === 'number' && d.retryAfterMs > 0
							? d.retryAfterMs + 1500
							: THROTTLE_RETRY_MS;
					scheduleSave(wait);
				}
			} else if (result.type === 'failure') {
				const d = (result.data ?? {}) as {
					message?: string;
					errors?: Record<string, string>;
				};
				if (result.status === 409) {
					saveState = 'conflict';
					conflictMessage = d.message ?? m.admin_posts_edit_conflict_short();
				} else {
					// Prefer the graded field errors (e.g. a topic deleted while
					// the editor held its id) over the generic message.
					const graded = Object.values(d.errors ?? {}).filter(Boolean);
					saveState = 'error';
					saveError =
						graded.length > 0
							? graded.join(m.admin_posts_edit_error_join())
							: (d.message ?? m.admin_posts_edit_err_save_failed());
					if (!autosave) void focusErrorSummary();
				}
			} else {
				saveState = 'error';
				saveError = m.admin_posts_edit_err_network();
				scheduleSave(THROTTLE_RETRY_MS);
			}
		} catch {
			saveState = 'error';
			saveError = m.admin_posts_edit_err_network();
			scheduleSave(THROTTLE_RETRY_MS);
		} finally {
			inFlight = false;
			if (pendingResave) {
				pendingResave = false;
				if (saveState !== 'conflict') scheduleSave(AUTOSAVE_DEBOUNCE_MS);
			} else if (saveState === 'saved' && currentPayload() !== savedSnapshot) {
				scheduleSave(AUTOSAVE_DEBOUNCE_MS);
			}
		}
		return isSettledState(saveState);
	}

	async function reloadFromServer() {
		await invalidateAll();
		applyAll();
		// The editor holds its own DOM: bump the epoch so it remounts with the
		// freshly applied server copy.
		editorEpoch += 1;
	}

	async function onPublish() {
		if (saveState === 'conflict' || publishing) return;
		publishing = true;
		try {
			await runPublish();
		} finally {
			publishing = false;
		}
	}

	// The shared titleSlug rule (CJK kept, separators collapsed) lives in
	// $lib/utils/slug - the local copy had drifted without its 120-char cap.
	function onTitleInput(e: Event) {
		const input = e.currentTarget as HTMLInputElement;
		title = input.value;
		if (!slugTouched) slug = titleSlug(title);
	}

	function onSlugInput(e: Event) {
		const input = e.currentTarget as HTMLInputElement;
		slugTouched = true;
		slug = titleSlug(input.value);
	}

	// Transient banners for ?published=1 / ?discarded=1 / ?private=1 /
	// ?restored=1 / ?translation=1.
	// afterNavigate (not $effect) - replaceState throws before the router is
	// initialized, which a hard load of such a URL used to hit.
	afterNavigate(() => {
		const params = page.url.searchParams;
		let message: string | null = null;
		if (params.get('published') === '1') message = m.admin_posts_status_published();
		else if (params.get('discarded') === '1') message = m.admin_posts_edit_flash_discarded();
		else if (params.get('private') === '1') message = m.admin_notes_edit_flash_private();
		else if (params.get('restored') === '1') message = m.admin_notes_edit_flash_restored();
		else if (params.get('translation') === '1')
			message = m.admin_posts_edit_flash_translation_created();
		if (!message) return;
		flash = message;
		if (flashTimer) clearTimeout(flashTimer);
		flashTimer = setTimeout(() => (flash = null), 3500);
		const url = new URL(page.url);
		for (const key of ['published', 'discarded', 'private', 'restored', 'translation'])
			url.searchParams.delete(key);
		replaceState(url.pathname + url.search, {});
	});

	const formErrorMessages = $derived(
		form?.errors ? (Object.values(form.errors).filter(Boolean) as string[]) : []
	);
	const publishErrorMessages = $derived(Object.values(publishErrors).filter(Boolean));
	const activeErrors = $derived(
		publishErrorMessages.length > 0 ? publishErrorMessages : formErrorMessages
	);

	const saveLabel = $derived.by(() => {
		switch (saveState) {
			case 'saving':
				return m.admin_posts_edit_saving();
			case 'saved':
				return lastSavedAt
					? m.admin_posts_edit_saved_at({
							time: formatDateTime(lastSavedAt, { timeStyle: 'medium' })
						})
					: m.admin_posts_edit_saved();
			case 'dirty':
				return m.admin_posts_edit_unsaved();
			case 'throttled':
				return m.admin_posts_edit_autosave_throttled();
			case 'conflict':
				return m.admin_posts_edit_conflict_detected();
			case 'error':
				return saveError ?? m.admin_posts_edit_err_save_failed();
			default:
				return null;
		}
	});

	const statusText = $derived.by(() => {
		// After the first autosave the row exists but the load data still holds
		// the pre-save snapshot (no invalidate), so the id is the truer signal.
		if (!data.note) return noteId ? m.admin_posts_status_draft() : m.admin_notes_edit_new();
		if (data.note.status === 'published') return m.admin_posts_status_published();
		if (data.note.status === 'private') return m.admin_notes_status_private();
		if (data.note.status === 'scheduled') return m.admin_notes_edit_status_scheduled();
		if (data.note.status === 'trash') return m.admin_posts_status_trash();
		return m.admin_posts_status_draft();
	});

	// Static option list: no reactive dependency, computed once per module.
	const weatherOptions = Object.entries(NOTE_WEATHER)
		.map(([code, entry]) => ({
			value: code,
			label: `${code} ${entry.labels[getLocale()] ?? entry.labels.en}`
		}))
		.sort((a, b) => Number(a.value) - Number(b.value));

	/** Collapsed-card summary: the state an author checks most often. */
	const metaSummary = $derived.by(() => {
		const parts: string[] = [];
		const topic = data.topics.find((entry) => entry.id === topicId)?.name;
		if (topic) parts.push(topic);
		if (mood) {
			parts.push(NOTE_MOOD_LABELS[mood as (typeof NOTE_MOODS)[number]]?.[getLocale()] ?? mood);
		}
		const weather = weatherCode
			? weatherOptions.find((option) => option.value === weatherCode)?.label
			: null;
		if (weather) parts.push(weather);
		if (coverImage) parts.push(m.admin_notes_edit_cover());
		if (data.note?.locked) parts.push(m.notes_locked());
		if (data.note?.pinAt) parts.push(m.admin_notes_pinned());
		return parts.join(' · ');
	});

	// ── Translation family (ruler + drawer) ───────────────────────────────
	/** Language of the group source - the one that owns the shared slug. */
	const sourceLang = $derived(data.translationSource?.lang ?? data.note?.lang ?? lang);

	const langCells = $derived.by<LangCell[]>(() =>
		buildLangCells({
			langs: data.langs,
			currentLang: data.note?.lang ?? lang,
			sourceLang,
			presence: translationPresence,
			current: { id: noteId, status: data.note?.status ?? null }
		})
	);

	function noteStatusLabel(status: string | null): string {
		if (status === 'published') return m.admin_posts_status_published();
		if (status === 'private') return m.admin_notes_status_private();
		if (status === 'scheduled') return m.admin_notes_edit_status_scheduled();
		if (status === 'trash') return m.admin_posts_status_trash();
		return m.admin_posts_status_draft();
	}

	function langCellLabel(cell: LangCell): string {
		if (cell.kind === 'missing') return `${cell.lang}·${m.admin_posts_edit_lang_missing()}`;
		const role = cell.lang === sourceLang ? `·${m.admin_posts_edit_lang_source()}` : '';
		return `${cell.lang}${role}·${noteStatusLabel(cell.status)}`;
	}

	function cellDot(cell: LangCell): string {
		return chipDotClass({
			lang: cell.lang,
			presence: translationPresence,
			candidates: translationCandidates
		});
	}

	const drawerCandidate = $derived(
		translationCandidates.find((c) => c.targetLang === drawerLang && c.status === 'draft') ?? null
	);
	const drawerState = $derived(
		drawerStateFor({
			lang: drawerLang,
			presence: translationPresence,
			candidates: translationCandidates
		})
	);
	// The row the drawer can open: presence is the only place that knows it, and
	// an accept into a new language shows up there on the next refresh.
	const drawerTargetId = $derived(translationPresence[drawerLang]?.targetId ?? null);
	// Only a real draft can be retranslated (the service refuses other states).
	const canRetranslate = $derived(translationPresence[drawerLang]?.status === 'draft');
	// Translation reads the published body; a never-published note has none.
	const canGenerate = $derived(Boolean((data.translationSource?.content ?? '').trim()));
	const drawerSource = $derived({
		lang: sourceLang,
		content: data.translationSource?.content ?? null
	});

	/** A language chip opens the drawer; the chip itself stays a read-out. */
	function openDrawerFor(target: string) {
		drawerLang = target;
		// Seed from the load copy so a parked row explains itself on frame one.
		const seeded = translationCandidates.find(
			(candidate) => candidate.targetLang === target && candidate.status === 'draft'
		);
		translationStage = seeded?.stage ?? null;
		translationWaitingReason = seeded?.waitingReason ?? null;
		drawerError = null;
		drawerNotice = null;
		drawerOpen = true;
	}

	/** The editor speaks the action protocol; the drawer only asks for verbs. */
	async function postAction(name: string, fd: FormData): Promise<ActionResult> {
		const response = await fetch(`?/${name}`, {
			method: 'POST',
			body: fd,
			headers: { 'x-sveltekit-action': 'true', accept: 'application/json' }
		});
		return deserialize(await response.text());
	}

	async function refreshTranslationState(noteRowId: string, target: string) {
		const fd = new FormData();
		fd.set('noteId', noteRowId);
		fd.set('lang', target);
		const result = await postAction('translationStatus', fd);
		if (result.type === 'success') {
			const d = result.data as {
				candidates: typeof translationCandidates;
				presence: typeof translationPresence;
				job?: typeof translationJob;
				stage?: string | null;
				waitingReason?: string | null;
				budget?: typeof translationBudget;
			};
			translationCandidates = d.candidates;
			translationPresence = d.presence;
			translationJob = d.job ?? null;
			translationStage = d.stage ?? null;
			translationWaitingReason = d.waitingReason ?? null;
			translationBudget = d.budget ?? null;
		}
	}

	async function runDrawerAction(action: DrawerAction) {
		if (drawerBusy) return;
		if (!noteId) {
			drawerError = m.admin_posts_edit_ai_save_first();
			return;
		}
		drawerBusy = true;
		drawerError = null;
		drawerNotice = null;
		try {
			const fd = new FormData();
			if (action === 'generate') {
				fd.set('id', data.translationSource?.id ?? noteId);
				fd.set('lang', drawerLang);
				const r = await postAction('requestTranslation', fd);
				if (r.type === 'failure') drawerError = (r.data as { message?: string })?.message ?? null;
			} else if (action === 'accept' && drawerCandidate) {
				fd.set('id', drawerCandidate.id);
				fd.set('noteId', noteId);
				const r = await postAction('acceptTranslation', fd);
				if (r.type === 'failure') {
					drawerError = (r.data as { message?: string })?.message ?? null;
				} else if (r.type === 'success' && (r.data as { isCurrent?: boolean }).isCurrent) {
					// Accepted into the note being edited: only a full reload can
					// show it, and it must stay the author's own click.
					drawerNotice = {
						text: m.admin_posts_edit_translation_reload(),
						href: page.url.pathname + page.url.search
					};
				}
			} else if (action === 'retry' || action === 'discard') {
				if (drawerCandidate) fd.set('id', drawerCandidate.id);
				const r = await postAction(`${action}Translation`, fd);
				if (r.type === 'failure') drawerError = (r.data as { message?: string })?.message ?? null;
			} else if (action === 'retranslate') {
				fd.set('id', data.translationSource?.id ?? noteId);
				fd.set('lang', drawerLang);
				const r = await postAction('retranslateDraft', fd);
				if (r.type === 'failure') drawerError = (r.data as { message?: string })?.message ?? null;
			} else if (action === 'copy-source') {
				fd.set('id', data.translationSource?.id ?? noteId);
				fd.set('lang', drawerLang);
				const r = await postAction('createTranslation', fd);
				if (r.type === 'redirect' && r.location) {
					await goto(r.location);
					return;
				}
				if (r.type === 'failure') drawerError = (r.data as { message?: string })?.message ?? null;
			} else if (action === 'open-target' && drawerTargetId) {
				await goto(`/admin/notes/edit?id=${drawerTargetId}`);
				return;
			}
			await refreshTranslationState(noteId, drawerLang);
		} catch {
			drawerError = m.admin_translations_err_generic();
		} finally {
			drawerBusy = false;
		}
	}

	// A queued candidate is the only state that changes without the drawer.
	// 2s while a run is likely streaming, 5s after the first minute; stops on
	// close, unmount, or the first non-queued state. Keyed on the BOOLEAN
	// "is the drawer queued" so a progress frame cannot restart the timer.
	const drawerQueued = $derived(drawerState === 'queued');
	let queuedPolls = 0;
	$effect(() => {
		if (!drawerOpen || !drawerQueued) {
			queuedPolls = 0;
			return;
		}
		const id = noteId;
		const target = drawerLang;
		if (!id) return;
		let cancelled = false;
		let timer: ReturnType<typeof setTimeout> | null = null;
		const tickPoll = async (): Promise<void> => {
			queuedPolls += 1;
			try {
				await refreshTranslationState(id, target);
			} catch {
				// A transport failure must not end the wait; the next tick retries.
			}
			if (cancelled) return;
			if (untrack(() => drawerState) !== 'queued') return;
			timer = setTimeout(() => void tickPoll(), queuedPolls < 90 ? 2000 : 5000);
		};
		void tickPoll();
		return () => {
			cancelled = true;
			if (timer !== null) clearTimeout(timer);
		};
	});

	// ── Header actions (declared in +page.server.ts, bound here) ──────────
	const headerActions = useAdminHeaderActionRegistry();
	$effect(() => {
		if (!headerActions) return;
		const cleanups = [
			headerActions.register('notes:edit:save', () => {
				if (saveState === 'conflict') return;
				void runSave(false);
			}),
			headerActions.register('notes:edit:publish', () => void onPublish())
		];
		return () => cleanups.forEach((cleanup) => cleanup());
	});

	let beforeUnloadHandler: ((e: BeforeUnloadEvent) => void) | null = null;
	$effect(() => {
		beforeUnloadHandler = (e: BeforeUnloadEvent) => {
			// A conflict freezes SAVES but the typed text is still unsaved and
			// would be lost silently; guard it like any other dirty state.
			if (isDirty()) {
				e.preventDefault();
				e.returnValue = '';
			}
		};
		window.addEventListener('beforeunload', beforeUnloadHandler);
		return () => {
			if (beforeUnloadHandler) window.removeEventListener('beforeunload', beforeUnloadHandler);
			if (autosaveTimer) clearTimeout(autosaveTimer);
			if (flashTimer) clearTimeout(flashTimer);
		};
	});
</script>

<svelte:head>
	<title>{title ? `${title} - Lair Admin` : `${m.admin_notes_new()} - Lair Admin`}</title>
</svelte:head>

<div class="flex h-full min-h-0 min-w-0 flex-col">
	<!-- Discard/status live in their own forms; publish is a single fetch
	     (save → publish in one request). -->
	<form
		id="discard-form"
		method="POST"
		action="?/discard"
		use:enhance={formResultHandler}
		class="hidden"
	>
		<input type="hidden" name="draftId" value={draftId ?? ''} />
	</form>

	<!-- Action bar: language ruler, save state and row actions stay visible
	     while the document column scrolls. Save and publish live in the admin
	     header, matching the posts editor. -->
	<div
		class="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-border bg-muted/30 px-3 py-1.5"
	>
		{#if noteId}
			{#each langCells as cell (cell.lang)}
				{@const dot = cellDot(cell)}
				<Button
					type="button"
					variant={cell.kind === 'current'
						? 'secondary'
						: cell.kind === 'missing'
							? 'ghost'
							: 'outline'}
					size="sm"
					class="h-7 gap-1 px-2 text-xs {cell.kind === 'missing'
						? 'border border-dashed text-muted-foreground'
						: ''}"
					title={cell.kind === 'missing' ? m.admin_posts_edit_create_translation() : undefined}
					disabled={cell.kind === 'current'}
					aria-current={cell.kind === 'current' ? 'true' : undefined}
					aria-haspopup={cell.kind === 'current' ? undefined : 'dialog'}
					data-testid="note-lang-chip"
					data-kind={cell.kind}
					onclick={() => cell.kind !== 'current' && openDrawerFor(cell.lang)}
				>
					{#if cell.kind !== 'missing' && dot}
						<span class="size-1.5 shrink-0 rounded-full {dot}" aria-hidden="true"></span>
					{/if}
					{langCellLabel(cell)}
				</Button>
			{/each}
		{:else}
			<span
				class="inline-flex h-7 items-center gap-1 rounded-[min(var(--radius-md),12px)] bg-secondary px-2 text-xs font-medium text-secondary-foreground"
				title={m.admin_posts_edit_lang_label()}
			>
				<span
					aria-hidden="true"
					class="inline-block size-1.5 shrink-0 rounded-full {saveState === 'conflict'
						? 'bg-destructive'
						: 'bg-primary-text'}"
				></span>
				{lang}
				<span aria-hidden="true" class="text-muted-foreground">·</span>
				{statusText}
			</span>
		{/if}
		{#if data.note}
			<span class="text-xs text-muted-foreground">
				{m.admin_posts_edit_modified()}
				{formatDateTime(new Date(data.note.updatedAt ?? data.note.createdAt), {
					dateStyle: 'short',
					timeStyle: 'short'
				})}
			</span>
		{/if}
		{#if data.note && !data.note.placeholder && data.note.status !== 'draft' && data.draft}
			<Badge variant="secondary" class="shrink-0">{m.admin_posts_unpublished_changes()}</Badge>
		{/if}
		{#if data.note?.locked}
			<IconLock class="size-3.5 shrink-0" role="img" aria-label={m.notes_locked()} />
		{/if}
		{#if data.note?.pinAt}
			<IconPin class="size-3.5 shrink-0" role="img" aria-label={m.admin_notes_pinned()} />
		{/if}
		{#if flash}
			<span
				role="status"
				class="shrink-0 rounded-sm bg-success/10 px-1.5 py-0.5 text-xs text-success"
			>
				{flash}
			</span>
		{/if}
		{#if saveLabel}
			<span
				role="status"
				aria-live="polite"
				class="max-w-56 truncate text-xs {saveState === 'conflict'
					? 'text-destructive'
					: 'text-muted-foreground'}"
			>
				{saveLabel}
			</span>
		{/if}
		<div class="ml-auto flex min-w-0 items-center gap-1.5">
			<DropdownMenu.Root>
				<DropdownMenu.Trigger>
					{#snippet child({ props })}
						<Button
							variant="ghost"
							size="icon-sm"
							{...props}
							aria-label={m.admin_common_actions()}
							title={m.admin_common_actions()}
							data-testid="note-actions-menu"
						>
							<IconDots class="size-4" />
						</Button>
					{/snippet}
				</DropdownMenu.Trigger>
				<DropdownMenu.Content align="end" class="w-56">
					{#if noteId}
						<DropdownMenu.Group>
							<DropdownMenu.Label>{m.admin_common_status()}</DropdownMenu.Label>
							{#if data.note?.status === 'trash'}
								<DropdownMenu.Item onclick={() => submitForm('status-restore-form')}>
									<IconArrowBackUp class="size-4" />
									{m.admin_notes_edit_restore()}
								</DropdownMenu.Item>
							{:else if data.note?.status === 'private'}
								<DropdownMenu.Item onclick={() => submitForm('status-restore-form')}>
									<IconArrowBackUp class="size-4" />
									{m.admin_notes_edit_restore_public()}
								</DropdownMenu.Item>
								<DropdownMenu.Item variant="destructive" onclick={() => (trashOpen = true)}>
									<IconArchive class="size-4" />
									{m.admin_notes_edit_trash()}
								</DropdownMenu.Item>
							{:else}
								<DropdownMenu.Item onclick={() => submitForm('status-private-form')}>
									<IconLock class="size-4" />
									{m.admin_notes_edit_to_private()}
								</DropdownMenu.Item>
								<DropdownMenu.Item variant="destructive" onclick={() => (trashOpen = true)}>
									<IconArchive class="size-4" />
									{m.admin_notes_edit_trash()}
								</DropdownMenu.Item>
							{/if}
						</DropdownMenu.Group>
					{/if}
					{#if noteId}
						<DropdownMenu.Separator />
						<DropdownMenu.Group>
							<DropdownMenu.Label>{m.admin_notes_edit_row_settings()}</DropdownMenu.Label>
							<DropdownMenu.Item onclick={() => submitForm('pin-form')}>
								<IconPin class="size-4" />
								{data.note?.pinAt ? m.admin_notes_edit_unpin() : m.admin_notes_edit_pin()}
							</DropdownMenu.Item>
							<DropdownMenu.Item onclick={() => submitForm('comments-form')}>
								<IconMessage class="size-4" />
								{data.note?.allowComment
									? m.admin_notes_edit_comments_off()
									: m.admin_notes_edit_comments_on()}
							</DropdownMenu.Item>
							<DropdownMenu.Item onclick={() => (passwordOpen = true)}>
								<IconLock class="size-4" />
								{m.admin_notes_edit_password_action()}
							</DropdownMenu.Item>
						</DropdownMenu.Group>
					{/if}
					{#if draftId}
						<DropdownMenu.Separator />
						<DropdownMenu.Item variant="destructive" onclick={() => (discardOpen = true)}>
							<IconTrash class="size-4" />
							{m.admin_posts_edit_discard_draft()}
						</DropdownMenu.Item>
					{/if}
				</DropdownMenu.Content>
			</DropdownMenu.Root>
		</div>
	</div>

	<!-- Hidden status forms; the actions menu submits these by id. -->
	{#if noteId}
		<form
			id="status-private-form"
			method="POST"
			action="?/status"
			use:enhance={formResultHandler}
			class="hidden"
		>
			<input type="hidden" name="id" value={noteId} />
			<input type="hidden" name="action" value="private" />
		</form>
		<form
			id="status-trash-form"
			method="POST"
			action="?/status"
			use:enhance={formResultHandler}
			class="hidden"
		>
			<input type="hidden" name="id" value={noteId} />
			<input type="hidden" name="action" value="trash" />
		</form>
		<form
			id="status-restore-form"
			method="POST"
			action="?/status"
			use:enhance={formResultHandler}
			class="hidden"
		>
			<input type="hidden" name="id" value={noteId} />
			<input type="hidden" name="action" value="restore" />
		</form>
		<!-- Row-level toggles are menu items; they submit these forms. -->
		<form id="pin-form" method="POST" action="?/pin" use:enhance={rowActionHandler} class="hidden">
			<input type="hidden" name="id" value={noteId} />
			<input type="hidden" name="value" value={data.note?.pinAt ? '0' : '1'} />
		</form>
		<form
			id="comments-form"
			method="POST"
			action="?/comments"
			use:enhance={rowActionHandler}
			class="hidden"
		>
			<input type="hidden" name="id" value={noteId} />
			<input type="hidden" name="value" value={data.note?.allowComment ? '0' : '1'} />
		</form>
	{/if}

	<!-- Document column: the single scroll region; the action bar stays put. -->
	<div
		class="mx-auto min-h-0 w-full max-w-5xl flex-1 scroll-pt-14 overflow-y-auto overscroll-contain px-3 pb-16"
	>
		<!-- Conflict banner -->
		{#if saveState === 'conflict'}
			<Alert.Root variant="destructive" class="mt-3">
				<Alert.Description>
					<div class="flex flex-wrap items-center justify-between gap-2">
						<span
							>{conflictMessage ??
								m.admin_posts_edit_conflict_short()}{m.admin_posts_edit_conflict_frozen_suffix()}</span
						>
						<Button
							type="button"
							variant="outline"
							size="sm"
							onclick={() => void reloadFromServer()}
						>
							{m.admin_posts_edit_load_latest()}
						</Button>
					</div>
				</Alert.Description>
			</Alert.Root>
		{/if}

		<!-- Expired-session banner: an action answered with a redirect. -->
		{#if saveState === 'error' && reauthUrl}
			<Alert.Root variant="destructive" class="mt-3">
				<Alert.Description>
					<div class="flex flex-wrap items-center justify-between gap-2">
						<span>{saveError ?? m.admin_posts_edit_err_session_invalid()}</span>
						<Button
							type="button"
							variant="outline"
							size="sm"
							onclick={() => window.location.assign(reauthUrl ?? '/')}
						>
							{m.admin_posts_edit_relogin()}
						</Button>
					</div>
				</Alert.Description>
			</Alert.Root>
		{/if}

		<!-- Validation / save error summary (focus target after a failed submit) -->
		{#if activeErrors.length > 0}
			<Alert.Root
				variant="destructive"
				class="mt-3"
				id="note-error-summary"
				tabindex={-1}
				role="alert"
			>
				<Alert.Description>
					<p class="font-medium">{m.admin_posts_edit_validation_failed()}</p>
					<ul class="mt-1 list-inside list-disc">
						{#each activeErrors as message, index (index)}
							<li>{message}</li>
						{/each}
					</ul>
				</Alert.Description>
			</Alert.Root>
		{/if}

		<!-- Title input -->
		<div class="group pt-6">
			<input
				id="note-title"
				name="title"
				aria-label={m.admin_notes_edit_title_label()}
				class="w-full rounded-sm border-0 bg-transparent px-0 py-0 text-3xl font-semibold tracking-tight text-foreground outline-none placeholder:font-medium placeholder:text-muted-foreground/50 focus-visible:ring-3 focus-visible:ring-ring/30"
				placeholder={m.admin_posts_edit_title_placeholder()}
				autocomplete="off"
				bind:value={title}
				oninput={onTitleInput}
			/>
			<!-- Slug button -->
			<div class="mt-1 flex items-center gap-2">
				<button
					type="button"
					class="-ml-1 inline-flex items-center gap-1 rounded-sm px-1.5 py-0.5 font-mono text-xs text-muted-foreground transition-opacity duration-150 outline-none hover:bg-muted focus-visible:ring-[3px] focus-visible:ring-accent/15"
					onclick={() => (slugDialogOpen = true)}
					aria-label={m.admin_posts_edit_add_slug()}
				>
					<span class="truncate">{slug ? `/${slug}` : m.admin_posts_edit_add_slug_label()}</span>
					<IconPencil class="size-3 shrink-0" />
				</button>
				{#if title && !slug}
					<span class="text-xs text-destructive">{m.admin_notes_edit_slug_required_hint()}</span>
				{/if}
			</div>
		</div>

		<!-- Cover image: staged in the draft, copied to the row on publish. -->
		<div class="mt-3">
			{#if coverImage}
				<div class="relative overflow-hidden rounded-lg border border-border bg-muted/20">
					<img
						src={coverImage}
						alt=""
						class="aspect-video max-h-40 w-full object-cover"
						decoding="async"
					/>
					<div class="absolute top-2 right-2 flex items-center gap-1.5">
						<button
							type="button"
							class="rounded-md bg-black/60 px-2 py-1 text-xs text-white backdrop-blur transition-colors hover:bg-black/75 focus-visible:ring-2 focus-visible:ring-white/80 focus-visible:ring-offset-2 focus-visible:ring-offset-black/40"
							onclick={() => (coverDialogOpen = true)}
						>
							{m.admin_notes_edit_cover_change()}
						</button>
						<button
							type="button"
							class="rounded-md bg-black/60 px-2 py-1 text-xs text-white backdrop-blur transition-colors hover:bg-black/75 focus-visible:ring-2 focus-visible:ring-white/80 focus-visible:ring-offset-2 focus-visible:ring-offset-black/40"
							onclick={() => {
								coverImage = '';
								coverAlt = '';
							}}
						>
							{m.admin_notes_edit_cover_remove()}
						</button>
					</div>
				</div>
				<label class="mt-2 flex flex-col gap-1 text-xs text-muted-foreground">
					<span>{m.admin_notes_edit_cover_alt()}</span>
					<Input
						class="h-8 text-xs"
						maxlength={200}
						placeholder={m.admin_notes_edit_cover_alt_ph()}
						autocomplete="off"
						bind:value={coverAlt}
					/>
				</label>
			{:else}
				<button
					type="button"
					class="flex w-full items-center justify-center gap-1.5 rounded-md border border-dashed border-border py-2.5 text-xs text-muted-foreground transition-colors hover:border-foreground/25 hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/30"
					onclick={() => (coverDialogOpen = true)}
				>
					<IconPhoto class="size-3.5" aria-hidden="true" />
					{m.admin_notes_edit_cover_add()}
				</button>
			{/if}
		</div>

		<!-- Settings card: the former Sheet, inline and collapsed by default. -->
		<div class="mt-4 rounded-lg border border-border/60 bg-muted/20">
			<Collapsible.Root bind:open={metaOpen}>
				<Collapsible.Trigger>
					{#snippet child({ props })}
						<button
							type="button"
							class="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-xs text-muted-foreground transition-colors hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/30"
							{...props}
							aria-label={metaOpen
								? m.admin_notes_edit_meta_collapse()
								: m.admin_notes_edit_meta_expand()}
							data-testid="note-settings-toggle"
						>
							{#if metaOpen}
								<IconChevronUp class="size-3.5" aria-hidden="true" />
							{:else}
								<IconChevronDown class="size-3.5" aria-hidden="true" />
							{/if}
							<span class="truncate">
								{metaOpen
									? m.admin_notes_edit_settings()
									: metaSummary || m.admin_notes_edit_settings()}
							</span>
						</button>
					{/snippet}
				</Collapsible.Trigger>
				<Collapsible.Content>
					<div class="flex flex-col gap-3 px-3 pb-3">
						<!-- Metadata grid: label and control share one row so nine fields
						     fit in three rows instead of three tall stacked sections. -->
						<SettingsFieldGrid label={m.admin_notes_edit_section_basics()}>
							<!-- Language: only a new note chooses it; an existing row's
							     language lives on the ruler above (immutable). -->
							{#if !noteId}
								<SettingsField label={m.admin_posts_edit_lang_label()} for="settings-lang">
									<Select.Root type="single" bind:value={lang as never}>
										<Select.Trigger
											id="settings-lang"
											aria-label={m.admin_posts_edit_lang_label()}
											class="h-7 w-full text-xs"
										>
											{lang}
										</Select.Trigger>
										<Select.Content>
											{#each data.langs as l (l)}
												<Select.Item value={l}>{l}</Select.Item>
											{/each}
										</Select.Content>
									</Select.Root>
								</SettingsField>
							{/if}

							<!-- Topic -->
							<SettingsField
								label={m.admin_notes_topics()}
								for="settings-topic"
								error={publishErrors.topicId}
							>
								<Select.Root
									type="single"
									value={topicId === '' ? NONE : topicId}
									onValueChange={(v) => (topicId = v === NONE || v == null ? '' : v)}
								>
									<Select.Trigger
										id="settings-topic"
										aria-invalid={publishErrors.topicId ? true : undefined}
										class="h-7 w-full text-xs"
									>
										{topicId
											? (data.topics.find((t) => t.id === topicId)?.name ??
												m.admin_notes_edit_topic_select())
											: m.admin_notes_edit_none()}
									</Select.Trigger>
									<Select.Content>
										<Select.Item value={NONE}>{m.admin_notes_edit_none()}</Select.Item>
										{#each data.topics as topic (topic.id)}
											<Select.Item value={topic.id}>{topic.name}</Select.Item>
										{/each}
									</Select.Content>
								</Select.Root>
							</SettingsField>

							<!-- Mood -->
							<SettingsField
								label={m.admin_notes_edit_mood()}
								for="settings-mood"
								error={publishErrors.mood}
							>
								<Select.Root
									type="single"
									value={mood === '' ? NONE : mood}
									onValueChange={(v) => (mood = v === NONE || v == null ? '' : v)}
								>
									<Select.Trigger
										id="settings-mood"
										aria-invalid={publishErrors.mood ? true : undefined}
										class="h-7 w-full text-xs"
									>
										{mood
											? (NOTE_MOOD_LABELS[mood as (typeof NOTE_MOODS)[number]]?.[getLocale()] ??
												mood)
											: m.admin_notes_edit_none()}
									</Select.Trigger>
									<Select.Content>
										<Select.Item value={NONE}>{m.admin_notes_edit_none()}</Select.Item>
										{#each NOTE_MOODS as level (level)}
											<Select.Item value={level}>{NOTE_MOOD_LABELS[level][getLocale()]}</Select.Item
											>
										{/each}
									</Select.Content>
								</Select.Root>
							</SettingsField>

							<!-- Emotions (38-token vocabulary, in a popover) -->
							<SettingsField label={m.admin_notes_edit_emotion()}>
								{#if noteId}
									<Popover.Root bind:open={emotionsOpen}>
										<Popover.Trigger>
											{#snippet child({ props })}
												<Button
													variant="outline"
													size="sm"
													class="h-7 w-full justify-between px-2 text-xs font-normal"
													{...props}
													aria-label={`${m.admin_notes_edit_emotion()} ${data.note?.emotions.length ?? 0}/${NOTE_EMOTIONS.length}`}
													data-testid="note-emotions-trigger"
												>
													<span class="tabular-nums">
														{data.note?.emotions.length ?? 0}/{NOTE_EMOTIONS.length}
													</span>
													<IconChevronDown
														class="size-3.5 text-muted-foreground"
														aria-hidden="true"
													/>
												</Button>
											{/snippet}
										</Popover.Trigger>
										<Popover.Content align="start" class="w-80 max-w-[calc(100vw-2rem)]">
											<form
												method="POST"
												action="?/emotions"
												use:enhance={emotionsHandler}
												class="flex flex-col gap-2"
											>
												<input type="hidden" name="id" value={noteId} />
												<div
													class="grid max-h-64 grid-cols-2 gap-x-3 gap-y-1.5 overflow-y-auto pr-1"
												>
													{#each NOTE_EMOTIONS as token (token)}
														<label class="flex items-center gap-1.5 text-xs">
															<input
																type="checkbox"
																name="emotions"
																value={token}
																checked={data.note?.emotions.includes(token) ?? false}
																class="size-3.5 rounded border-border bg-transparent focus-visible:ring-3 focus-visible:ring-ring/30"
															/>
															{NOTE_EMOTION_LABELS[token][getLocale()]}
														</label>
													{/each}
												</div>
												<Button type="submit" variant="outline" size="sm" class="w-full">
													{m.admin_notes_edit_emotion_save()}
												</Button>
												<p class="text-xs text-muted-foreground">
													{m.admin_notes_edit_emotion_hint()}
												</p>
											</form>
										</Popover.Content>
									</Popover.Root>
								{:else}
									<span class="pt-1.5 text-[11px] text-muted-foreground">
										{m.admin_notes_edit_emotion_hint_unsaved()}
									</span>
								{/if}
							</SettingsField>

							<!-- License override (meta.license) -->
							<SettingsField label={m.admin_license_mode()}>
								{#if noteId}
									<Popover.Root bind:open={licenseOpen}>
										<Popover.Trigger>
											{#snippet child({ props })}
												<Button
													variant="outline"
													size="sm"
													class="h-7 w-full justify-between px-2 text-xs font-normal"
													{...props}
													aria-label={`${m.admin_license_mode()}: ${licenseLabel}`}
													data-testid="note-license-trigger"
												>
													<span class="truncate">{licenseLabel}</span>
													<IconChevronDown
														class="size-3.5 shrink-0 text-muted-foreground"
														aria-hidden="true"
													/>
												</Button>
											{/snippet}
										</Popover.Trigger>
										<Popover.Content align="start" class="w-80 max-w-[calc(100vw-2rem)]">
											<form
												method="POST"
												action="?/license"
												use:enhance={licenseHandler}
												class="flex flex-col gap-3"
											>
												<input type="hidden" name="id" value={noteId} />
												<LicenseFields mode={licenseMode} allowInherit />
												<Button type="submit" variant="outline" size="sm" class="w-full">
													{m.admin_license_save()}
												</Button>
											</form>
										</Popover.Content>
									</Popover.Root>
								{:else}
									<span class="pt-1.5 text-[11px] text-muted-foreground">
										{m.admin_license_save_first()}
									</span>
								{/if}
							</SettingsField>

							<!-- Weather -->
							<SettingsField label={m.admin_notes_edit_weather()} for="settings-weather">
								<Select.Root
									type="single"
									value={weatherCode === '' ? NONE : weatherCode}
									onValueChange={(v) => (weatherCode = v === NONE || v == null ? '' : v)}
								>
									<Select.Trigger id="settings-weather" class="h-7 w-full text-xs">
										{weatherCode
											? (weatherOptions.find((o) => o.value === weatherCode)?.label ?? weatherCode)
											: m.admin_notes_edit_none()}
									</Select.Trigger>
									<Select.Content>
										<Select.Item value={NONE}>{m.admin_notes_edit_none()}</Select.Item>
										{#each weatherOptions as option (option.value)}
											<Select.Item value={option.value}>{option.label}</Select.Item>
										{/each}
									</Select.Content>
								</Select.Root>
							</SettingsField>

							<!-- Temperature -->
							<SettingsField label={m.admin_notes_edit_temp()} for="settings-temp">
								<Input
									id="settings-temp"
									type="number"
									inputmode="decimal"
									step="0.1"
									placeholder="21.5"
									autocomplete="off"
									class="h-7 text-xs"
									bind:value={temperatureC}
								/>
							</SettingsField>
						</SettingsFieldGrid>

						<!-- Context grid: place fields belong together and fit one row. -->
						<SettingsFieldGrid
							label={m.admin_notes_edit_section_context()}
							class="border-t border-border/50 pt-2"
						>
							<SettingsField label={m.admin_notes_edit_location()} for="settings-location">
								<Input
									id="settings-location"
									placeholder={m.admin_notes_edit_ph_city()}
									autocomplete="off"
									class="h-7 text-xs"
									bind:value={location}
								/>
							</SettingsField>
							<SettingsField label={m.admin_notes_edit_lat()} for="settings-lat">
								<Input
									id="settings-lat"
									placeholder="25.03"
									inputmode="decimal"
									autocomplete="off"
									class="h-7 text-xs"
									bind:value={latitude}
								/>
							</SettingsField>
							<SettingsField label={m.admin_notes_edit_lng()} for="settings-lng">
								<Input
									id="settings-lng"
									placeholder="121.56"
									inputmode="decimal"
									autocomplete="off"
									class="h-7 text-xs"
									bind:value={longitude}
								/>
							</SettingsField>
						</SettingsFieldGrid>

						<!-- The pair rule only matters once one half is filled. -->
						{#if (latitude === '') !== (longitude === '')}
							<p class="-mt-1 text-[11px] text-destructive">{m.admin_notes_edit_geo_hint()}</p>
						{/if}
					</div>
				</Collapsible.Content>
			</Collapsible.Root>
		</div>

		<!-- Editor -->
		{#key `${loadedKey}@${editorEpoch}`}
			<MarkdownEditor
				initialMarkdown={contentMarkdown}
				placeholder={m.admin_notes_edit_body_placeholder()}
				stickyToolbar={true}
				stickyOffset="top-0"
				borderless={true}
				class="mt-4 min-h-[60vh]"
				onChange={(detail) => {
					contentMarkdown = detail.markdown;
				}}
			/>
		{/key}
	</div>
</div>

<!-- Translation drawer: one language's status, preview and verbs. -->
<TranslationDrawer
	bind:open={drawerOpen}
	lang={drawerLang}
	state={drawerState}
	candidate={drawerCandidate}
	source={drawerSource}
	targetId={drawerTargetId}
	busy={drawerBusy}
	error={drawerError}
	notice={drawerNotice}
	{canGenerate}
	{canRetranslate}
	job={translationJob}
	stage={translationStage}
	waitingReason={translationWaitingReason}
	budget={translationBudget}
	readiness={data.readiness.translation}
	glossaryMisses={drawerCandidate?.glossaryMisses ?? null}
	onAction={runDrawerAction}
/>

<!-- Password dialog: a row-level setting, opened from the actions menu. -->
<Dialog.Root bind:open={passwordOpen}>
	<Dialog.Content class="sm:max-w-md">
		<Dialog.Header>
			<Dialog.Title>{m.admin_notes_edit_password()}</Dialog.Title>
			<Dialog.Description>
				{m.admin_notes_edit_pw_state_label()}{data.note?.locked
					? m.admin_notes_edit_pw_on()
					: m.admin_notes_edit_pw_off()}
			</Dialog.Description>
		</Dialog.Header>
		<form method="POST" action="?/password" use:enhance={passwordHandler}>
			<input type="hidden" name="id" value={noteId ?? ''} />
			<div class="px-6 pb-4">
				<label for="settings-password" class="text-xs text-muted-foreground">
					{m.admin_notes_edit_password()}
				</label>
				<Input
					id="settings-password"
					name="password"
					type="password"
					class="mt-1.5"
					placeholder={m.admin_notes_edit_password_ph()}
					autocomplete="new-password"
				/>
			</div>
			<Dialog.Footer>
				<Button type="button" variant="outline" onclick={() => (passwordOpen = false)}>
					{m.admin_common_cancel()}
				</Button>
				<Button type="submit">{m.admin_common_save()}</Button>
			</Dialog.Footer>
		</form>
	</Dialog.Content>
</Dialog.Root>

<!-- Slug Dialog -->
<Dialog.Root open={slugDialogOpen} onOpenChange={(v) => (slugDialogOpen = v)}>
	<Dialog.Portal>
		<Dialog.Overlay />
		<Dialog.Content class="sm:max-w-md">
			<Dialog.Header>
				<Dialog.Title>{m.admin_posts_edit_slug_dialog_title()}</Dialog.Title>
				<Dialog.Description>{m.admin_notes_edit_slug_dialog_desc()}</Dialog.Description>
			</Dialog.Header>
			<div class="px-6 pb-2">
				<Input
					name="slug-input"
					aria-label="Slug"
					placeholder="my-note-slug"
					class="font-mono"
					value={slug}
					oninput={onSlugInput}
				/>
				<p class="mt-1.5 text-xs text-muted-foreground">{m.admin_notes_edit_slug_rule()}</p>
				{#if slug}
					<p class="mt-1.5 font-mono text-xs text-muted-foreground">
						{m.admin_notes_edit_slug_preview()}{slug}
					</p>
				{/if}
			</div>
			<Dialog.Footer>
				<Dialog.Close>
					{#snippet child({ props })}
						<Button variant="outline" {...props}>{m.admin_common_cancel()}</Button>
					{/snippet}
				</Dialog.Close>
				<Button onclick={() => (slugDialogOpen = false)}>{m.admin_common_confirm()}</Button>
			</Dialog.Footer>
		</Dialog.Content>
	</Dialog.Portal>
</Dialog.Root>

<!-- Trash confirmation: destructive row action from the actions menu. -->
<AlertDialog.Root bind:open={trashOpen}>
	<AlertDialog.Content>
		<AlertDialog.Header>
			<AlertDialog.Title>{m.admin_list_trash_title()}</AlertDialog.Title>
			<AlertDialog.Description>{m.admin_list_trash_desc()}</AlertDialog.Description>
		</AlertDialog.Header>
		<AlertDialog.Footer>
			<AlertDialog.Cancel>{m.admin_common_cancel()}</AlertDialog.Cancel>
			<AlertDialog.Action variant="destructive" onclick={() => submitForm('status-trash-form')}>
				{m.admin_list_trash()}
			</AlertDialog.Action>
		</AlertDialog.Footer>
	</AlertDialog.Content>
</AlertDialog.Root>

<!-- Discard-draft confirmation (was inside the removed settings Sheet). -->
<AlertDialog.Root bind:open={discardOpen}>
	<AlertDialog.Content>
		<AlertDialog.Header>
			<AlertDialog.Title>{m.admin_posts_edit_discard_title()}</AlertDialog.Title>
			<AlertDialog.Description>{m.admin_notes_edit_discard_desc()}</AlertDialog.Description>
		</AlertDialog.Header>
		<AlertDialog.Footer>
			<AlertDialog.Cancel>{m.admin_common_cancel()}</AlertDialog.Cancel>
			<AlertDialog.Action variant="destructive" onclick={() => submitForm('discard-form')}>
				{m.admin_posts_edit_discard_confirm()}
			</AlertDialog.Action>
		</AlertDialog.Footer>
	</AlertDialog.Content>
</AlertDialog.Root>

<!-- Cover picker: same dialog as the editor toolbar, in "pick" mode. -->
<ImageInsertDialog
	bind:open={coverDialogOpen}
	purpose="cover"
	onInsert={(url, alt) => {
		coverImage = url;
		coverAlt = alt;
	}}
/>
