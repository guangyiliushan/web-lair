<script lang="ts">
	import type { PageProps } from './$types';
	import { m } from '$lib/paraglide/messages';

	/**
	 * /admin/debug: read-only deployment facts. Each card is one subsystem and
	 * says "unavailable" rather than hiding the card when its read degraded -
	 * a missing row IS the diagnosis.
	 */
	let { data }: PageProps = $props();

	const migrations = $derived.by(() => {
		const status = data.database;
		if (!status) return '';
		const { applied, expected, upToDate } = status.migrations;
		const counts = expected === null ? `${applied}` : `${applied} / ${expected}`;
		const state =
			upToDate === true
				? ` · ${m.admin_debug_db_up_to_date()}`
				: upToDate === false
					? ` · ${m.admin_debug_db_pending()}`
					: '';
		return `${counts}${state}`;
	});
</script>

{#snippet row(label: string, value: string)}
	<div class="flex items-baseline justify-between gap-4 border-b py-2 last:border-0">
		<dt class="text-sm text-muted-foreground">{label}</dt>
		<dd class="font-mono text-sm">{value}</dd>
	</div>
{/snippet}

<svelte:head>
	<title>{m.admin_debug_title()} - Lair Admin</title>
</svelte:head>

<div class="space-y-4 p-4 sm:p-6 lg:p-8">
	<div>
		<h1 class="text-2xl font-semibold tracking-tight">{m.admin_debug_title()}</h1>
		<p class="text-sm text-muted-foreground">{m.admin_debug_desc()}</p>
	</div>

	<div class="grid gap-4 lg:grid-cols-2">
		<section class="rounded-xl border bg-background p-6">
			<h3 class="text-sm font-semibold">{m.admin_debug_app_section()}</h3>
			<dl class="mt-2">
				{@render row(m.admin_debug_version(), data.app.version)}
				{@render row(m.admin_debug_runtime(), data.app.runtime)}
			</dl>
		</section>

		<section class="rounded-xl border bg-background p-6">
			<h3 class="text-sm font-semibold">{m.admin_debug_db_section()}</h3>
			{#if data.database}
				<dl class="mt-2">
					{@render row(
						m.admin_debug_db_mode(),
						data.database.mode === 'local'
							? m.admin_debug_db_mode_local()
							: m.admin_debug_db_mode_external()
					)}
					{@render row(m.admin_debug_db_host(), data.database.displayHost)}
					{@render row(m.admin_debug_db_name(), data.database.database || '—')}
					{@render row(m.admin_debug_db_ssl(), data.database.sslMode ?? '—')}
					{@render row(m.admin_debug_db_migrations(), migrations)}
				</dl>
			{:else}
				<p class="mt-2 text-sm text-muted-foreground">{m.admin_debug_not_available()}</p>
			{/if}
		</section>

		<section class="rounded-xl border bg-background p-6">
			<h3 class="text-sm font-semibold">{m.admin_debug_jobs_section()}</h3>
			{#if data.jobs}
				<dl class="mt-2">
					{@render row(m.admin_debug_jobs_scripts(), `${data.jobs.scripts}`)}
					{@render row(m.admin_debug_jobs_runs(), `${data.jobs.runs.total}`)}
					{@render row(m.admin_debug_jobs_queued(), `${data.jobs.runs.queued}`)}
					{@render row(m.admin_debug_jobs_running(), `${data.jobs.runs.running}`)}
					{@render row(m.admin_debug_jobs_failed(), `${data.jobs.runs.failed}`)}
				</dl>
			{:else}
				<p class="mt-2 text-sm text-muted-foreground">{m.admin_debug_not_available()}</p>
			{/if}
		</section>

		<section class="rounded-xl border bg-background p-6">
			<h3 class="text-sm font-semibold">{m.admin_debug_storage_section()}</h3>
			{#if data.storage}
				<dl class="mt-2">
					{@render row(
						m.admin_debug_storage_driver(),
						data.storage.providerType
							? `${data.storage.driver} (${data.storage.providerType})`
							: data.storage.driver
					)}
					{@render row(m.admin_debug_storage_fingerprint(), data.storage.fingerprint)}
					{@render row(m.admin_debug_storage_activated(), data.storage.activatedAt ?? '—')}
				</dl>
			{:else}
				<p class="mt-2 text-sm text-muted-foreground">{m.admin_debug_not_available()}</p>
			{/if}
		</section>
	</div>
</div>
