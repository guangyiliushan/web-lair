<script lang="ts">
	import { untrack } from 'svelte';
	import * as Select from '$lib/components/ui/select';
	import { m } from '$lib/paraglide/messages';
	import {
		LICENSE_FORM_MODES,
		licenseForMode,
		licenseName,
		type LicenseFormMode
	} from '$lib/utils/content-license';

	/**
	 * Shared license picker. The parent wraps this in a <form> that posts to
	 * `?/saveLicense` (site settings) or `?/<license action>` (editors); the
	 * single `licenseMode` field is what `readSiteLicenseForm` /
	 * `readLicenseOverrideForm` parse. `Select.Root` supplies that hidden input
	 * because the visible control is a button, not a native <select>.
	 */
	interface Props {
		/** Current form mode; the parent maps its stored value to one. */
		mode: LicenseFormMode;
		/** Editors offer "inherit"; the site settings page does not. */
		allowInherit?: boolean;
	}

	let { mode: initialMode, allowInherit = false }: Props = $props();

	const uid = $props.id();

	let mode = $state<LicenseFormMode>(untrack(() => initialMode));

	function options(modes: readonly LicenseFormMode[]) {
		return modes.flatMap((entry) => {
			const license = licenseForMode(entry);
			return license ? [{ mode: entry, label: licenseName(license) }] : [];
		});
	}

	const ccOptions = options(LICENSE_FORM_MODES.filter((entry) => entry.startsWith('cc:')));
	const spdxOptions = options(LICENSE_FORM_MODES.filter((entry) => entry.startsWith('spdx:')));

	const inheritOption = $derived({
		mode: 'inherit' as LicenseFormMode,
		label: m.admin_license_mode_inherit()
	});
	const offOption = $derived({ mode: 'off' as LicenseFormMode, label: m.admin_license_mode_off() });
	const cc0Option = { mode: 'cc0' as LicenseFormMode, label: 'CC0 1.0' };
	const reservedOption = $derived({
		mode: 'reserved' as LicenseFormMode,
		label: m.content_license_reserved()
	});

	const selectedLabel = $derived(
		[
			...(allowInherit ? [inheritOption] : []),
			offOption,
			...ccOptions,
			cc0Option,
			...spdxOptions,
			reservedOption
		].find((option) => option.mode === mode)?.label ?? offOption.label
	);
</script>

<div class="grid grid-cols-[6.5rem_minmax(0,1fr)] items-center gap-2">
	<label for={`license-mode-${uid}`} class="text-xs text-muted-foreground">
		{m.admin_license_mode()}
	</label>
	<Select.Root type="single" name="licenseMode" bind:value={mode as never}>
		<Select.Trigger id={`license-mode-${uid}`} class="w-full">
			<span class="min-w-0 flex-1 truncate">{selectedLabel}</span>
		</Select.Trigger>
		<Select.Content>
			{#if allowInherit}
				<Select.Item value="inherit">{inheritOption.label}</Select.Item>
			{/if}
			<Select.Item value="off">{offOption.label}</Select.Item>
			<Select.Group>
				<Select.Label class="mt-1">{m.admin_license_group_cc()}</Select.Label>
				{#each ccOptions as option (option.mode)}
					<Select.Item value={option.mode}>{option.label}</Select.Item>
				{/each}
				<Select.Item value={cc0Option.mode}>{cc0Option.label}</Select.Item>
			</Select.Group>
			<Select.Group>
				<Select.Label class="mt-1">{m.admin_license_group_osi()}</Select.Label>
				{#each spdxOptions as option (option.mode)}
					<Select.Item value={option.mode}>{option.label}</Select.Item>
				{/each}
			</Select.Group>
			<Select.Item value="reserved">{reservedOption.label}</Select.Item>
		</Select.Content>
	</Select.Root>
</div>
