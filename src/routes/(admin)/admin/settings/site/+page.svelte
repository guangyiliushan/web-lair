<script lang="ts">
	import type { PageProps } from './$types';
	import { untrack } from 'svelte';
	import { m } from '$lib/paraglide/messages';
	import { Badge } from '$lib/components/ui/badge';
	import { Button } from '$lib/components/ui/button';
	import { Input } from '$lib/components/ui/input';
	import { Textarea } from '$lib/components/ui/textarea';
	import { licenseName } from '$lib/utils/content-license';
	import type {
		LegalCustomLink,
		LegalNotice,
		LegalNoticeKind,
		LegalPreset
	} from '$lib/utils/site-legal';
	import {
		SettingsForm,
		SettingsStatusList,
		SettingsStatusRow
	} from '$lib/components/admin/settings';

	let { data, form }: PageProps = $props();

	type SiteOp = 'info' | 'icon' | 'timezone' | 'languages' | 'legal';
	type SiteActionForm = { op?: SiteOp; message?: string; error?: boolean } | null;
	const actionForm = $derived(form as SiteActionForm);
	const messageFor = (op: SiteOp) => (actionForm?.op === op ? (actionForm.message ?? null) : null);
	const errorFor = (op: SiteOp) => actionForm?.op === op && actionForm.error === true;

	// --- Site identity (name / description / avatar) ---
	let name = $state<string | null>(null);
	let description = $state<string | null>(null);
	let avatar = $state<string | null>(null);
	const currentName = $derived(name ?? data.info.name);
	const currentDescription = $derived(description ?? data.info.description);
	const currentAvatar = $derived(avatar ?? data.info.avatar);
	const infoDirty = $derived(
		currentName !== data.info.name ||
			currentDescription !== data.info.description ||
			currentAvatar !== data.info.avatar
	);
	function resetInfo() {
		name = null;
		description = null;
		avatar = null;
	}

	// --- Favicon ---
	let iconUrl = $state<string | null>(null);
	const currentIconUrl = $derived(iconUrl ?? data.icon.url);
	const iconDirty = $derived(currentIconUrl !== data.icon.url);

	// --- Time zone ---
	let tz = $state<string | null>(null);
	const currentTz = $derived(tz ?? data.timezone);
	const tzDirty = $derived(currentTz !== data.timezone);
	// Suggestions only; the server validates against Intl + pg_timezone_names.
	const TZ_SUGGESTIONS = [
		'UTC',
		'Asia/Taipei',
		'Asia/Shanghai',
		'Asia/Tokyo',
		'Asia/Singapore',
		'Europe/London',
		'Europe/Berlin',
		'America/New_York',
		'America/Los_Angeles',
		'Australia/Sydney'
	];

	// --- Languages (owner-only, paired write) ---
	// Mirrors OPTION_LANGS on the server; the generated page data already
	// narrows to this union.
	type SiteLang = 'en' | 'zh-cn' | 'ja';
	let enabledLangs = $state<SiteLang[] | null>(null);
	let defaultLang = $state<SiteLang | null>(null);
	const currentEnabledLangs: SiteLang[] = $derived(enabledLangs ?? data.languages.enabled);
	const currentDefaultLang: SiteLang = $derived(defaultLang ?? data.defaultLang);
	const languagesDirty = $derived(
		currentDefaultLang !== data.defaultLang ||
			currentEnabledLangs.length !== data.languages.enabled.length ||
			currentEnabledLangs.some((lang) => !data.languages.enabled.includes(lang))
	);
	function resetLanguages() {
		enabledLangs = null;
		defaultLang = null;
	}
	function toggleLanguage(lang: SiteLang, checked: boolean) {
		const nextEnabled = data.langs.filter((option) =>
			option === lang ? checked : currentEnabledLangs.includes(option)
		);
		enabledLangs = nextEnabled;
		// The server rejects default ∉ enabled; don't let the client post that
		// pair when the current default is unchecked.
		if (!nextEnabled.includes(currentDefaultLang) && nextEnabled.length > 0) {
			defaultLang = nextEnabled[0];
		}
	}

	// --- Legal footer (owner-only) ---
	// The whole profile is one state object so the hidden JSON fields and the
	// dirty check always describe the same snapshot. Nested $state proxies make
	// the dynamic rows editable in place.
	let legal = $state(untrack(() => structuredClone(data.legal)));
	let newNoticeKind = $state<LegalNoticeKind>('custom');
	const legalDirty = $derived(JSON.stringify(legal) !== JSON.stringify(data.legal));
	function resetLegal() {
		legal = structuredClone(data.legal);
	}

	const selectClass =
		'h-8 min-w-0 rounded-lg border border-input bg-transparent px-2.5 text-sm transition-colors outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring dark:bg-input/30';

	function newRowId(prefix: string): string {
		return `${prefix}-${Math.random().toString(36).slice(2, 10)}`;
	}

	function defaultNoticeHref(kind: LegalNoticeKind): string {
		if (kind === 'icp') return 'https://beian.miit.gov.cn/';
		if (kind === 'publicSecurity') return 'https://beian.mps.gov.cn/';
		return '';
	}

	function addCustomLink() {
		const row: LegalCustomLink = {
			id: newRowId('link'),
			label: '',
			href: '',
			external: false,
			enabled: true,
			order: legal.customLinks.length
		};
		legal.customLinks = [...legal.customLinks, row];
	}

	function removeCustomLink(index: number) {
		legal.customLinks = legal.customLinks.filter((_, rowIndex) => rowIndex !== index);
	}

	function addNotice(kind: LegalNoticeKind = 'custom') {
		const row: LegalNotice = {
			id: newRowId('notice'),
			kind,
			label: '',
			value: '',
			href: defaultNoticeHref(kind),
			external: kind === 'icp' || kind === 'publicSecurity',
			enabled: false,
			order: legal.notices.length,
			showLabel: true
		};
		legal.notices = [...legal.notices, row];
	}

	function removeNotice(index: number) {
		legal.notices = legal.notices.filter((_, rowIndex) => rowIndex !== index);
	}

	function addNoticeIfMissing(kind: LegalNoticeKind) {
		if (legal.notices.some((notice) => notice.kind === kind)) return;
		addNotice(kind);
	}

	function applyPreset(preset: LegalPreset) {
		legal.preset = preset;
		legal.enabled = true;
		legal.links.terms.enabled = true;
		legal.links.privacy.enabled = true;
		legal.links.cookies.enabled = true;
		legal.links.imprint.enabled = preset === 'de';
		if (preset === 'cn') {
			addNoticeIfMissing('icp');
			addNoticeIfMissing('publicSecurity');
		}
		if (preset === 'de') {
			addNoticeIfMissing('vat');
			addNoticeIfMissing('register');
			addNoticeIfMissing('responsible');
			addNoticeIfMissing('consumerDispute');
		}
	}

	// A successful action returns the reloaded data; drop the local edits so
	// the form reflects the stored value (and is clean again). Failed actions
	// keep the user's input.
	$effect(() => {
		const payload = actionForm;
		if (!payload || payload.error) return;
		if (payload.op === 'info') resetInfo();
		if (payload.op === 'icon') iconUrl = null;
		if (payload.op === 'timezone') tz = null;
		if (payload.op === 'languages') resetLanguages();
		if (payload.op === 'legal') resetLegal();
	});
</script>

<svelte:head>
	<title>{m.admin_settings_site_title()} - Lair Admin</title>
</svelte:head>

<div class="space-y-8">
	<!-- Site identity · S1/S4/S5 -->
	<SettingsForm
		action="?/saveInfo"
		dirty={infoDirty}
		message={infoDirty && !errorFor('info') ? null : messageFor('info')}
		error={errorFor('info')}
		onCancel={resetInfo}
	>
		<fieldset class="space-y-4" disabled={!data.canEditInfo}>
			<legend class="text-sm font-medium">{m.admin_settings_site_identity()}</legend>
			<div class="space-y-1.5">
				<label for="site-name" class="text-sm">{m.admin_settings_site_name()}</label>
				<Input
					id="site-name"
					name="name"
					required
					maxlength={80}
					value={currentName}
					oninput={(event) => (name = event.currentTarget.value)}
				/>
				<p class="text-xs text-muted-foreground">{m.admin_settings_site_name_hint()}</p>
			</div>
			<div class="space-y-1.5">
				<label for="site-description" class="text-sm"
					>{m.admin_settings_site_field_description()}</label
				>
				<Input
					id="site-description"
					name="description"
					maxlength={300}
					value={currentDescription}
					oninput={(event) => (description = event.currentTarget.value)}
				/>
				<p class="text-xs text-muted-foreground">
					{m.admin_settings_site_description_hint()}
				</p>
			</div>
			<div class="space-y-1.5">
				<label for="site-avatar" class="text-sm">{m.admin_settings_site_avatar()}</label>
				<Input
					id="site-avatar"
					name="avatar"
					type="url"
					placeholder="https://…"
					value={currentAvatar}
					oninput={(event) => (avatar = event.currentTarget.value)}
				/>
				<p class="text-xs text-muted-foreground">{m.admin_settings_site_avatar_hint()}</p>
			</div>
		</fieldset>
	</SettingsForm>

	<!-- Favicon · S3 -->
	<SettingsForm
		action="?/saveIcon"
		dirty={iconDirty}
		message={iconDirty && !errorFor('icon') ? null : messageFor('icon')}
		error={errorFor('icon')}
		onCancel={() => (iconUrl = null)}
	>
		<fieldset class="space-y-4" disabled={!data.canEditIcon}>
			<legend class="text-sm font-medium">{m.admin_settings_site_icon()}</legend>
			<div class="space-y-1.5">
				<label for="site-icon" class="text-sm">{m.admin_settings_site_icon_url()}</label>
				<Input
					id="site-icon"
					name="url"
					placeholder="https://… or /i/…"
					value={currentIconUrl}
					oninput={(event) => (iconUrl = event.currentTarget.value)}
				/>
				<p class="text-xs text-muted-foreground">{m.admin_settings_site_icon_hint()}</p>
			</div>
			<dl class="flex items-center justify-between gap-4 text-sm">
				<dt class="text-muted-foreground">{m.admin_settings_site_icon_version()}</dt>
				<dd class="tabular-nums" data-testid="site-icon-version">{data.icon.version}</dd>
			</dl>
			<div class="flex flex-wrap items-center gap-2">
				<Button type="submit" variant="outline" size="sm">
					{m.admin_settings_site_icon_bump()}
				</Button>
				<span class="text-xs text-muted-foreground">{m.admin_settings_site_icon_bump_hint()}</span>
			</div>
		</fieldset>
	</SettingsForm>

	<!-- Languages · owner-only paired write -->
	{#if data.canEditLanguages}
		<SettingsForm
			action="?/saveLanguages"
			dirty={languagesDirty}
			message={languagesDirty && !errorFor('languages') ? null : messageFor('languages')}
			error={errorFor('languages')}
			onCancel={resetLanguages}
		>
			<fieldset class="space-y-4">
				<legend class="text-sm font-medium">{m.admin_settings_site_languages()}</legend>
				<p class="text-xs text-muted-foreground">{m.admin_settings_site_languages_hint()}</p>
				<fieldset class="space-y-2">
					<legend class="text-sm">{m.admin_settings_site_enabled_languages()}</legend>
					{#each data.langs as lang (lang)}
						<label class="flex items-center gap-2 text-sm">
							<input
								type="checkbox"
								name="enabled"
								value={lang}
								checked={currentEnabledLangs.includes(lang)}
								onchange={(event) => toggleLanguage(lang, event.currentTarget.checked)}
								class="size-3.5 accent-primary"
							/>
							{lang}
						</label>
					{/each}
				</fieldset>
				<div class="space-y-1.5">
					<label for="site-default-lang" class="text-sm"
						>{m.admin_settings_site_default_lang()}</label
					>
					<select
						id="site-default-lang"
						name="default"
						value={currentDefaultLang}
						onchange={(event) => (defaultLang = event.currentTarget.value as SiteLang)}
						class="h-8 min-w-0 rounded-lg border border-input bg-transparent px-2.5 text-sm transition-colors outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring dark:bg-input/30"
					>
						{#each currentEnabledLangs as lang (lang)}
							<option value={lang}>{lang}</option>
						{/each}
					</select>
					<p class="text-xs text-muted-foreground">
						{m.admin_settings_site_default_lang_hint()}
					</p>
				</div>
			</fieldset>
		</SettingsForm>
	{:else}
		<SettingsStatusList
			title={m.admin_settings_site_languages()}
			description={m.admin_settings_site_languages_hint()}
		>
			{#snippet actions()}
				<Badge variant="secondary">{m.admin_settings_common_owner_only()}</Badge>
			{/snippet}
			<SettingsStatusRow
				label={m.admin_settings_site_languages()}
				value={data.languages.enabled.join(', ')}
			/>
			<SettingsStatusRow
				label={m.admin_settings_site_default_lang()}
				value={data.defaultLang}
				hint={m.admin_settings_site_default_lang_hint()}
			/>
		</SettingsStatusList>
	{/if}

	<!-- Legal footer · owner-only. Every field is a choice: the owner can
	     turn the block off, use a regional preset, override every link
	     target, add custom links and add arbitrary compliance notices. -->
	<SettingsForm
		action="?/saveLegal"
		dirty={legalDirty}
		message={legalDirty && !errorFor('legal') ? null : messageFor('legal')}
		error={errorFor('legal')}
		onCancel={resetLegal}
	>
		<fieldset class="space-y-6" disabled={!data.canEditLegal}>
			<legend class="text-sm font-medium">{m.admin_settings_site_legal_section()}</legend>
			<p class="text-xs text-muted-foreground">{m.admin_settings_site_legal_desc()}</p>

			<div class="grid gap-4 sm:grid-cols-2">
				<label class="flex items-center gap-2 text-sm">
					<input
						type="checkbox"
						name="enabled"
						checked={legal.enabled}
						onchange={(event) => (legal.enabled = event.currentTarget.checked)}
						class="size-3.5 accent-primary"
					/>
					{m.admin_settings_site_legal_enable()}
				</label>
				<div class="space-y-1.5">
					<label for="site-legal-preset" class="text-sm">
						{m.admin_settings_site_legal_preset()}
					</label>
					<select
						id="site-legal-preset"
						name="preset"
						value={legal.preset}
						onchange={(event) => (legal.preset = event.currentTarget.value as LegalPreset)}
						class={selectClass}
					>
						<option value="global">{m.admin_settings_site_legal_preset_global()}</option>
						<option value="cn">{m.admin_settings_site_legal_preset_cn()}</option>
						<option value="de">{m.admin_settings_site_legal_preset_de()}</option>
						<option value="jp">{m.admin_settings_site_legal_preset_jp()}</option>
						<option value="custom">{m.admin_settings_site_legal_preset_custom()}</option>
					</select>
					<p class="text-xs text-muted-foreground">
						{m.admin_settings_site_legal_preset_hint()}
					</p>
				</div>
			</div>

			<div class="flex flex-wrap gap-2">
				<Button type="button" variant="outline" size="sm" onclick={() => applyPreset('global')}>
					{m.admin_settings_site_legal_apply_preset()}
					{m.admin_settings_site_legal_preset_global()}
				</Button>
				<Button type="button" variant="outline" size="sm" onclick={() => applyPreset('cn')}>
					{m.admin_settings_site_legal_apply_preset()}
					{m.admin_settings_site_legal_preset_cn()}
				</Button>
				<Button type="button" variant="outline" size="sm" onclick={() => applyPreset('de')}>
					{m.admin_settings_site_legal_apply_preset()}
					{m.admin_settings_site_legal_preset_de()}
				</Button>
				<Button type="button" variant="outline" size="sm" onclick={() => applyPreset('jp')}>
					{m.admin_settings_site_legal_apply_preset()}
					{m.admin_settings_site_legal_preset_jp()}
				</Button>
			</div>

			<section class="space-y-3" aria-labelledby="site-legal-operator-title">
				<h3 id="site-legal-operator-title" class="text-sm font-medium">
					{m.admin_settings_site_legal_operator()}
				</h3>
				<div class="grid gap-3 sm:grid-cols-2">
					<div class="space-y-1.5">
						<label for="site-legal-legal-name" class="text-sm">
							{m.admin_settings_site_legal_legal_name()}
						</label>
						<Input
							id="site-legal-legal-name"
							name="legalName"
							maxlength={200}
							value={legal.operator.legalName}
							oninput={(event) => (legal.operator.legalName = event.currentTarget.value)}
						/>
						<p class="text-xs text-muted-foreground">
							{m.admin_settings_site_legal_legal_name_hint()}
						</p>
					</div>
					<div class="space-y-1.5">
						<label for="site-legal-display-name" class="text-sm">
							{m.admin_settings_site_legal_display_name()}
						</label>
						<Input
							id="site-legal-display-name"
							name="displayName"
							maxlength={120}
							value={legal.operator.displayName}
							oninput={(event) => (legal.operator.displayName = event.currentTarget.value)}
						/>
					</div>
					<div class="space-y-1.5 sm:col-span-2">
						<label for="site-legal-address" class="text-sm">
							{m.admin_settings_site_legal_address()}
						</label>
						<Textarea
							id="site-legal-address"
							name="address"
							rows={3}
							maxlength={1000}
							value={legal.operator.addressLines.join('\n')}
							oninput={(event) =>
								(legal.operator.addressLines = event.currentTarget.value.split(/\r?\n/))}
						/>
					</div>
					<div class="space-y-1.5">
						<label for="site-legal-country" class="text-sm">
							{m.admin_settings_site_legal_country()}
						</label>
						<Input
							id="site-legal-country"
							name="country"
							maxlength={2}
							placeholder="CN"
							value={legal.operator.country}
							oninput={(event) =>
								(legal.operator.country = event.currentTarget.value.toUpperCase())}
						/>
					</div>
					<div class="space-y-1.5">
						<label for="site-legal-email" class="text-sm">
							{m.admin_settings_site_legal_email()}
						</label>
						<Input
							id="site-legal-email"
							name="email"
							type="email"
							maxlength={200}
							value={legal.operator.email}
							oninput={(event) => (legal.operator.email = event.currentTarget.value)}
						/>
						<p class="text-xs text-muted-foreground">
							{m.admin_settings_site_legal_email_hint()}
						</p>
					</div>
					<div class="space-y-1.5">
						<label for="site-legal-phone" class="text-sm">
							{m.admin_settings_site_legal_phone()}
						</label>
						<Input
							id="site-legal-phone"
							name="phone"
							maxlength={60}
							value={legal.operator.phone}
							oninput={(event) => (legal.operator.phone = event.currentTarget.value)}
						/>
					</div>
					<div class="space-y-1.5">
						<label for="site-legal-website" class="text-sm">
							{m.admin_settings_site_legal_website()}
						</label>
						<Input
							id="site-legal-website"
							name="website"
							type="url"
							maxlength={2048}
							value={legal.operator.website}
							oninput={(event) => (legal.operator.website = event.currentTarget.value)}
						/>
					</div>
					<div class="space-y-1.5">
						<label for="site-legal-lang" class="text-sm">
							{m.admin_settings_site_legal_lang()}
						</label>
						<Input
							id="site-legal-lang"
							name="lang"
							maxlength={35}
							placeholder="zh-CN"
							value={legal.operator.lang}
							oninput={(event) => (legal.operator.lang = event.currentTarget.value)}
						/>
					</div>
					<div class="space-y-1.5">
						<label for="site-legal-register-court" class="text-sm">
							{m.admin_settings_site_legal_register_court()}
						</label>
						<Input
							id="site-legal-register-court"
							name="registerCourt"
							maxlength={120}
							value={legal.operator.registerCourt}
							oninput={(event) => (legal.operator.registerCourt = event.currentTarget.value)}
						/>
					</div>
					<div class="space-y-1.5">
						<label for="site-legal-register-number" class="text-sm">
							{m.admin_settings_site_legal_register_number()}
						</label>
						<Input
							id="site-legal-register-number"
							name="registerNumber"
							maxlength={80}
							value={legal.operator.registerNumber}
							oninput={(event) => (legal.operator.registerNumber = event.currentTarget.value)}
						/>
					</div>
					<div class="space-y-1.5">
						<label for="site-legal-vat" class="text-sm">
							{m.admin_settings_site_legal_vat_id()}
						</label>
						<Input
							id="site-legal-vat"
							name="vatId"
							maxlength={40}
							value={legal.operator.vatId}
							oninput={(event) => (legal.operator.vatId = event.currentTarget.value)}
						/>
					</div>
					<div class="space-y-1.5">
						<label for="site-legal-supervisory" class="text-sm">
							{m.admin_settings_site_legal_supervisory_authority()}
						</label>
						<Input
							id="site-legal-supervisory"
							name="supervisoryAuthority"
							maxlength={200}
							value={legal.operator.supervisoryAuthority}
							oninput={(event) => (legal.operator.supervisoryAuthority = event.currentTarget.value)}
						/>
					</div>
					<div class="space-y-1.5 sm:col-span-2">
						<label for="site-legal-responsible" class="text-sm">
							{m.admin_settings_site_legal_responsible_person()}
						</label>
						<Input
							id="site-legal-responsible"
							name="responsiblePerson"
							maxlength={200}
							value={legal.operator.responsiblePerson}
							oninput={(event) => (legal.operator.responsiblePerson = event.currentTarget.value)}
						/>
					</div>
				</div>
			</section>

			<section class="space-y-3" aria-labelledby="site-legal-copyright-title">
				<h3 id="site-legal-copyright-title" class="text-sm font-medium">
					{m.admin_settings_site_legal_copyright()}
				</h3>
				<label class="flex items-center gap-2 text-sm">
					<input
						type="checkbox"
						name="copyrightEnabled"
						checked={legal.copyright.enabled}
						onchange={(event) => (legal.copyright.enabled = event.currentTarget.checked)}
						class="size-3.5 accent-primary"
					/>
					{m.admin_settings_site_legal_copyright_enable()}
				</label>
				<div class="grid gap-3 sm:grid-cols-2">
					<div class="space-y-1.5">
						<label for="site-legal-holder" class="text-sm">
							{m.admin_settings_site_legal_copyright_holder()}
						</label>
						<select
							id="site-legal-holder"
							name="copyrightHolder"
							value={legal.copyright.holder}
							onchange={(event) =>
								(legal.copyright.holder = event.currentTarget
									.value as typeof legal.copyright.holder)}
							class={selectClass}
						>
							<option value="operator">{m.admin_settings_site_legal_holder_operator()}</option>
							<option value="site">{m.admin_settings_site_legal_holder_site()}</option>
							<option value="custom">{m.admin_settings_site_legal_holder_custom()}</option>
						</select>
					</div>
					{#if legal.copyright.holder === 'custom'}
						<div class="space-y-1.5">
							<label for="site-legal-custom-holder" class="text-sm">
								{m.admin_settings_site_legal_custom_holder()}
							</label>
							<Input
								id="site-legal-custom-holder"
								name="customHolder"
								maxlength={200}
								value={legal.copyright.customHolder}
								oninput={(event) => (legal.copyright.customHolder = event.currentTarget.value)}
							/>
						</div>
					{/if}
					<div class="space-y-1.5">
						<label for="site-legal-year-mode" class="text-sm">
							{m.admin_settings_site_legal_year_mode()}
						</label>
						<select
							id="site-legal-year-mode"
							name="yearMode"
							value={legal.copyright.yearMode}
							onchange={(event) =>
								(legal.copyright.yearMode = event.currentTarget
									.value as typeof legal.copyright.yearMode)}
							class={selectClass}
						>
							<option value="current">{m.admin_settings_site_legal_year_current()}</option>
							<option value="range">{m.admin_settings_site_legal_year_range()}</option>
							<option value="custom">{m.admin_settings_site_legal_year_custom()}</option>
						</select>
					</div>
					{#if legal.copyright.yearMode === 'range'}
						<div class="space-y-1.5">
							<label for="site-legal-start-year" class="text-sm">
								{m.admin_settings_site_legal_start_year()}
							</label>
							<Input
								id="site-legal-start-year"
								name="startYear"
								type="number"
								min={1900}
								max={2200}
								value={legal.copyright.startYear ?? ''}
								oninput={(event) =>
									(legal.copyright.startYear =
										event.currentTarget.value === '' ? null : Number(event.currentTarget.value))}
							/>
						</div>
					{:else if legal.copyright.yearMode === 'custom'}
						<div class="space-y-1.5">
							<label for="site-legal-custom-year" class="text-sm">
								{m.admin_settings_site_legal_custom_year()}
							</label>
							<Input
								id="site-legal-custom-year"
								name="customYear"
								maxlength={40}
								value={legal.copyright.customYear}
								oninput={(event) => (legal.copyright.customYear = event.currentTarget.value)}
							/>
						</div>
					{/if}
					<div class="space-y-1.5">
						<label for="site-legal-license-mode" class="text-sm">
							{m.admin_settings_site_legal_license_mode()}
						</label>
						<select
							id="site-legal-license-mode"
							name="licenseMode"
							value={legal.copyright.licenseMode}
							onchange={(event) =>
								(legal.copyright.licenseMode = event.currentTarget
									.value as typeof legal.copyright.licenseMode)}
							class={selectClass}
						>
							<option value="site">{m.admin_settings_site_legal_license_site()}</option>
							<option value="reserved">{m.admin_settings_site_legal_license_reserved()}</option>
							<option value="none">{m.admin_settings_site_legal_license_none()}</option>
							<option value="custom">{m.admin_settings_site_legal_license_custom()}</option>
						</select>
						{#if legal.copyright.licenseMode === 'site'}
							<p class="text-xs text-muted-foreground">
								{m.admin_settings_site_legal_license_site_hint()}
								{data.siteLicense
									? licenseName(data.siteLicense)
									: m.admin_settings_site_legal_license_fallback()}
							</p>
						{/if}
					</div>
					{#if legal.copyright.licenseMode === 'custom'}
						<div class="space-y-1.5">
							<label for="site-legal-custom-license-name" class="text-sm">
								{m.admin_settings_site_legal_custom_license_name()}
							</label>
							<Input
								id="site-legal-custom-license-name"
								name="customLicenseName"
								maxlength={120}
								value={legal.copyright.customLicenseName}
								oninput={(event) => (legal.copyright.customLicenseName = event.currentTarget.value)}
							/>
						</div>
						<div class="space-y-1.5">
							<label for="site-legal-custom-license-url" class="text-sm">
								{m.admin_settings_site_legal_custom_license_url()}
							</label>
							<Input
								id="site-legal-custom-license-url"
								name="customLicenseUrl"
								type="url"
								maxlength={2048}
								value={legal.copyright.customLicenseUrl}
								oninput={(event) => (legal.copyright.customLicenseUrl = event.currentTarget.value)}
							/>
						</div>
					{/if}
					<div class="space-y-2 sm:col-span-2">
						<label class="flex items-center gap-2 text-sm">
							<input
								type="checkbox"
								name="showPoweredBy"
								checked={legal.copyright.showPoweredBy}
								onchange={(event) => (legal.copyright.showPoweredBy = event.currentTarget.checked)}
								class="size-3.5 accent-primary"
							/>
							{m.admin_settings_site_legal_powered_by_enable()}
						</label>
						{#if legal.copyright.showPoweredBy}
							<div class="grid gap-3 sm:grid-cols-2">
								<div class="space-y-1.5">
									<label for="site-legal-powered-by-name" class="text-sm">
										{m.admin_settings_site_legal_powered_by_name()}
									</label>
									<Input
										id="site-legal-powered-by-name"
										name="poweredByName"
										maxlength={120}
										value={legal.copyright.poweredByName}
										oninput={(event) => (legal.copyright.poweredByName = event.currentTarget.value)}
									/>
								</div>
								<div class="space-y-1.5">
									<label for="site-legal-powered-by-url" class="text-sm">
										{m.admin_settings_site_legal_powered_by_url()}
									</label>
									<Input
										id="site-legal-powered-by-url"
										name="poweredByUrl"
										type="url"
										maxlength={2048}
										value={legal.copyright.poweredByUrl}
										oninput={(event) => (legal.copyright.poweredByUrl = event.currentTarget.value)}
									/>
								</div>
							</div>
							<p class="text-xs text-muted-foreground">
								{m.admin_settings_site_legal_powered_by_hint()}
							</p>
						{/if}
					</div>
					<div class="space-y-1.5 sm:col-span-2">
						<label for="site-legal-copyright-notice" class="text-sm">
							{m.admin_settings_site_legal_notice()}
						</label>
						<Input
							id="site-legal-copyright-notice"
							name="copyrightNotice"
							maxlength={300}
							value={legal.copyright.notice}
							oninput={(event) => (legal.copyright.notice = event.currentTarget.value)}
						/>
					</div>
				</div>
			</section>

			<section class="space-y-3" aria-labelledby="site-legal-links-title">
				<h3 id="site-legal-links-title" class="text-sm font-medium">
					{m.admin_settings_site_legal_links()}
				</h3>
				<div class="space-y-2">
					{#each [{ key: 'terms', label: m.admin_settings_site_legal_link_terms(), link: legal.links.terms }, { key: 'privacy', label: m.admin_settings_site_legal_link_privacy(), link: legal.links.privacy }, { key: 'cookies', label: m.admin_settings_site_legal_link_cookies(), link: legal.links.cookies }, { key: 'imprint', label: m.admin_settings_site_legal_link_imprint(), link: legal.links.imprint }] as row (row.key)}
						<div class="grid items-center gap-2 sm:grid-cols-[auto_8rem_minmax(0,1fr)]">
							<input
								type="checkbox"
								name="{row.key}Enabled"
								checked={row.link.enabled}
								onchange={(event) => (row.link.enabled = event.currentTarget.checked)}
								class="size-3.5 accent-primary"
							/>
							<label for="site-legal-link-{row.key}" class="text-sm">{row.label}</label>
							<Input
								id="site-legal-link-{row.key}"
								name="{row.key}Href"
								maxlength={2048}
								value={row.link.href}
								oninput={(event) => (row.link.href = event.currentTarget.value)}
							/>
						</div>
					{/each}
				</div>
			</section>

			<section class="space-y-3" aria-labelledby="site-legal-custom-links-title">
				<div class="flex flex-wrap items-center justify-between gap-2">
					<h3 id="site-legal-custom-links-title" class="text-sm font-medium">
						{m.admin_settings_site_legal_custom_links()}
					</h3>
					<Button type="button" variant="outline" size="sm" onclick={addCustomLink}>
						{m.admin_settings_site_legal_add_link()}
					</Button>
				</div>
				<input type="hidden" name="customLinks" value={JSON.stringify(legal.customLinks)} />
				{#each legal.customLinks as link, index (link.id)}
					<div class="space-y-2 rounded-md border p-3">
						<div class="grid gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto]">
							<Input
								aria-label={m.admin_settings_site_legal_label()}
								placeholder={m.admin_settings_site_legal_label()}
								maxlength={120}
								value={link.label}
								oninput={(event) => (legal.customLinks[index].label = event.currentTarget.value)}
							/>
							<Input
								aria-label={m.admin_settings_site_legal_href()}
								placeholder={m.admin_settings_site_legal_href()}
								maxlength={2048}
								value={link.href}
								oninput={(event) => (legal.customLinks[index].href = event.currentTarget.value)}
							/>
							<Button
								type="button"
								variant="ghost"
								size="sm"
								onclick={() => removeCustomLink(index)}
							>
								{m.admin_settings_site_legal_remove()}
							</Button>
						</div>
						<div class="flex flex-wrap items-center gap-4 text-sm">
							<label class="flex items-center gap-2">
								<input
									type="checkbox"
									checked={link.enabled}
									onchange={(event) =>
										(legal.customLinks[index].enabled = event.currentTarget.checked)}
									class="size-3.5 accent-primary"
								/>
								{m.admin_settings_site_legal_enabled()}
							</label>
							<label class="flex items-center gap-2">
								<input
									type="checkbox"
									checked={link.external}
									onchange={(event) =>
										(legal.customLinks[index].external = event.currentTarget.checked)}
									class="size-3.5 accent-primary"
								/>
								{m.admin_settings_site_legal_external()}
							</label>
							<label class="flex items-center gap-2">
								{m.admin_settings_site_legal_order()}
								<Input
									type="number"
									min={0}
									max={999}
									class="w-20"
									value={link.order}
									oninput={(event) =>
										(legal.customLinks[index].order = Number(event.currentTarget.value))}
								/>
							</label>
						</div>
					</div>
				{/each}
			</section>

			<section class="space-y-3" aria-labelledby="site-legal-notices-title">
				<div class="flex flex-wrap items-center justify-between gap-2">
					<h3 id="site-legal-notices-title" class="text-sm font-medium">
						{m.admin_settings_site_legal_notices()}
					</h3>
					<div class="flex items-end gap-2">
						<select
							aria-label={m.admin_settings_site_legal_kind()}
							value={newNoticeKind}
							onchange={(event) => (newNoticeKind = event.currentTarget.value as LegalNoticeKind)}
							class={selectClass}
						>
							<option value="icp">{m.admin_settings_site_legal_kind_icp()}</option>
							<option value="publicSecurity">
								{m.admin_settings_site_legal_kind_public_security()}
							</option>
							<option value="vat">{m.admin_settings_site_legal_kind_vat()}</option>
							<option value="register">{m.admin_settings_site_legal_kind_register()}</option>
							<option value="responsible">
								{m.admin_settings_site_legal_kind_responsible()}
							</option>
							<option value="consumerDispute">
								{m.admin_settings_site_legal_kind_consumer_dispute()}
							</option>
							<option value="custom">{m.admin_settings_site_legal_kind_custom()}</option>
						</select>
						<Button
							type="button"
							variant="outline"
							size="sm"
							onclick={() => addNotice(newNoticeKind)}
						>
							{m.admin_settings_site_legal_add_notice()}
						</Button>
					</div>
				</div>
				<input type="hidden" name="notices" value={JSON.stringify(legal.notices)} />
				{#each legal.notices as notice, index (notice.id)}
					<div class="space-y-2 rounded-md border p-3">
						<div class="grid gap-2 sm:grid-cols-[10rem_minmax(0,1fr)_minmax(0,1fr)]">
							<select
								aria-label={m.admin_settings_site_legal_kind()}
								value={notice.kind}
								onchange={(event) => {
									const kind = event.currentTarget.value as LegalNoticeKind;
									legal.notices[index].kind = kind;
									if (!legal.notices[index].href) {
										legal.notices[index].href = defaultNoticeHref(kind);
									}
								}}
								class={selectClass}
							>
								<option value="icp">{m.admin_settings_site_legal_kind_icp()}</option>
								<option value="publicSecurity">
									{m.admin_settings_site_legal_kind_public_security()}
								</option>
								<option value="vat">{m.admin_settings_site_legal_kind_vat()}</option>
								<option value="register">{m.admin_settings_site_legal_kind_register()}</option>
								<option value="responsible">
									{m.admin_settings_site_legal_kind_responsible()}
								</option>
								<option value="consumerDispute">
									{m.admin_settings_site_legal_kind_consumer_dispute()}
								</option>
								<option value="custom">{m.admin_settings_site_legal_kind_custom()}</option>
							</select>
							<Input
								aria-label={m.admin_settings_site_legal_value()}
								placeholder={m.admin_settings_site_legal_value()}
								maxlength={300}
								value={notice.value}
								oninput={(event) => (legal.notices[index].value = event.currentTarget.value)}
							/>
							<Input
								aria-label={m.admin_settings_site_legal_href()}
								placeholder={m.admin_settings_site_legal_href()}
								maxlength={2048}
								value={notice.href}
								oninput={(event) => (legal.notices[index].href = event.currentTarget.value)}
							/>
						</div>
						<div class="grid gap-2 sm:grid-cols-[minmax(0,1fr)_auto]">
							<Input
								aria-label={m.admin_settings_site_legal_label()}
								placeholder={m.admin_settings_site_legal_label()}
								maxlength={120}
								value={notice.label}
								oninput={(event) => (legal.notices[index].label = event.currentTarget.value)}
							/>
							<Button type="button" variant="ghost" size="sm" onclick={() => removeNotice(index)}>
								{m.admin_settings_site_legal_remove()}
							</Button>
						</div>
						<div class="flex flex-wrap items-center gap-4 text-sm">
							<label class="flex items-center gap-2">
								<input
									type="checkbox"
									checked={notice.enabled}
									onchange={(event) => (legal.notices[index].enabled = event.currentTarget.checked)}
									class="size-3.5 accent-primary"
								/>
								{m.admin_settings_site_legal_enabled()}
							</label>
							<label class="flex items-center gap-2">
								<input
									type="checkbox"
									checked={notice.showLabel}
									onchange={(event) =>
										(legal.notices[index].showLabel = event.currentTarget.checked)}
									class="size-3.5 accent-primary"
								/>
								{m.admin_settings_site_legal_show_label()}
							</label>
							<label class="flex items-center gap-2">
								<input
									type="checkbox"
									checked={notice.external}
									onchange={(event) =>
										(legal.notices[index].external = event.currentTarget.checked)}
									class="size-3.5 accent-primary"
								/>
								{m.admin_settings_site_legal_external()}
							</label>
							<label class="flex items-center gap-2">
								{m.admin_settings_site_legal_order()}
								<Input
									type="number"
									min={0}
									max={999}
									class="w-20"
									value={notice.order}
									oninput={(event) =>
										(legal.notices[index].order = Number(event.currentTarget.value))}
								/>
							</label>
						</div>
					</div>
				{/each}
			</section>

			<section class="space-y-3" aria-labelledby="site-legal-placement-title">
				<h3 id="site-legal-placement-title" class="text-sm font-medium">
					{m.admin_settings_site_legal_placements()}
				</h3>
				<div class="grid gap-3 sm:grid-cols-2">
					<div class="space-y-1.5">
						<label for="site-legal-links-placement" class="text-sm">
							{m.admin_settings_site_legal_links_placement()}
						</label>
						<select
							id="site-legal-links-placement"
							name="linksPlacement"
							value={legal.placements.links}
							onchange={(event) =>
								(legal.placements.links = event.currentTarget
									.value as typeof legal.placements.links)}
							class={selectClass}
						>
							<option value="column">{m.admin_settings_site_legal_placement_column()}</option>
							<option value="bottom">{m.admin_settings_site_legal_placement_bottom()}</option>
						</select>
					</div>
					<div class="space-y-1.5">
						<label for="site-legal-notices-placement" class="text-sm">
							{m.admin_settings_site_legal_notices_placement()}
						</label>
						<select
							id="site-legal-notices-placement"
							name="noticesPlacement"
							value={legal.placements.notices}
							onchange={(event) =>
								(legal.placements.notices = event.currentTarget
									.value as typeof legal.placements.notices)}
							class={selectClass}
						>
							<option value="bottom">{m.admin_settings_site_legal_placement_bottom()}</option>
							<option value="column">{m.admin_settings_site_legal_placement_column()}</option>
						</select>
					</div>
				</div>
			</section>

			{#if !data.canEditLegal}
				<p class="text-xs text-muted-foreground">{m.admin_settings_common_owner_only()}</p>
			{/if}
		</fieldset>
	</SettingsForm>

	<!-- Time zone -->
	<SettingsForm
		action="?/saveTimezone"
		dirty={tzDirty}
		message={tzDirty && !errorFor('timezone') ? null : messageFor('timezone')}
		error={errorFor('timezone')}
		onCancel={() => (tz = null)}
	>
		<fieldset class="space-y-4" disabled={!data.canEditTimezone}>
			<legend class="text-sm font-medium">{m.admin_settings_site_timezone()}</legend>
			<div class="space-y-1.5">
				<label for="site-timezone" class="text-sm">{m.admin_settings_site_timezone()}</label>
				<Input
					id="site-timezone"
					name="tz"
					list="site-timezone-suggestions"
					required
					value={currentTz}
					oninput={(event) => (tz = event.currentTarget.value)}
				/>
				<datalist id="site-timezone-suggestions">
					{#each TZ_SUGGESTIONS as suggestion (suggestion)}
						<option value={suggestion}></option>
					{/each}
				</datalist>
				<p class="text-xs text-muted-foreground">{m.admin_settings_site_timezone_hint()}</p>
			</div>
		</fieldset>
	</SettingsForm>

	<!-- Deployment · read-only (S2/S8): no URL editor, no TLS/ACME controls -->
	<SettingsStatusList
		title={m.admin_settings_site_deployment()}
		description={m.admin_settings_site_deployment_hint()}
	>
		<SettingsStatusRow
			label={m.admin_settings_site_origin()}
			value={data.deployment.origin ?? '—'}
		/>
		<SettingsStatusRow
			label={m.admin_settings_site_admin_path()}
			value={data.deployment.adminPath}
		/>
		<SettingsStatusRow
			label={m.admin_settings_site_environment()}
			value={data.deployment.environment}
		/>
		<SettingsStatusRow label={m.admin_settings_site_version()} value={data.deployment.version} />
	</SettingsStatusList>

	<!-- Search indexing · read-only (SE1-SE4); real routes only, no key fields -->
	<SettingsStatusList
		title={m.admin_settings_site_search_indexing()}
		description={m.admin_settings_site_search_indexing_hint()}
	>
		<SettingsStatusRow label={m.admin_settings_site_sitemap()} value="/sitemap.xml" />
		<SettingsStatusRow label={m.admin_settings_site_robots()} value="/robots.txt" />
		<SettingsStatusRow
			label={m.admin_settings_site_site_search()}
			hint={m.admin_settings_site_site_search_hint()}
			badge={m.admin_settings_site_not_implemented()}
		/>
		<SettingsStatusRow
			label={m.admin_settings_site_indexnow()}
			badge={m.admin_settings_integrations_planned()}
		/>
		<SettingsStatusRow
			label={m.admin_settings_site_baidu()}
			badge={m.admin_settings_integrations_planned()}
		/>
		<SettingsStatusRow
			label={m.admin_settings_site_bing()}
			badge={m.admin_settings_integrations_planned()}
		/>
	</SettingsStatusList>
	<p class="-mt-4 flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
		<a class="underline underline-offset-2" href="/sitemap.xml" target="_blank" rel="noopener">
			{m.admin_settings_site_open_sitemap()}
		</a>
		<a class="underline underline-offset-2" href="/robots.txt" target="_blank" rel="noopener">
			{m.admin_settings_site_open_robots()}
		</a>
	</p>
</div>
