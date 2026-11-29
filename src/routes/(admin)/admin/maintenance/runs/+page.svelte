<script lang="ts">
	import type { PageProps } from './$types';
	import { m } from '$lib/paraglide/messages';
	import { page } from '$app/state';
	import { invalidateAll } from '$app/navigation';
	import { enhance } from '$app/forms';
	import { Badge } from '$lib/components/ui/badge';
	import { Button } from '$lib/components/ui/button';
	import { RefreshButton } from '$lib/components/admin/refresh-button';
	import {
		RUN_LABELS,
		RUN_STATUSES,
		runDurationLabel,
		runStatusVariant,
		typecheckLabel,
		typecheckVariant
	} from '../maintenance-form-utils';
	import * as Empty from '$lib/components/ui/empty';

	/**
	 * /admin/maintenance/runs: the run ledger with its filters and the latest
	 * `jobs.typecheck` summary. Its own route, so the ledger opens at the top
	 * instead of below the script cards.
	 */

	let { data }: PageProps = $props();

	const formError = $derived((page.form as { error?: string } | null | undefined)?.error ?? null);
</script>

<svelte:head>
	<title>{`${m.admin_nav_maintenance()} · ${m.admin_maintenance_ledger()}`} - Lair Admin</title>
</svelte:head>

<div class="flex min-h-0 flex-1 flex-col">
	{#if formError}
		<div
			class="shrink-0 border-b bg-destructive/10 px-4 py-2 text-sm text-destructive"
			data-slot="maintenance-flash"
			role="status"
		>
			{formError}
		</div>
	{/if}

	<div class="min-h-0 flex-1 overflow-auto">
		<div class="space-y-4 p-4 sm:p-6">
			<div class="flex items-center justify-between gap-2">
				<h2 class="text-sm font-semibold">{m.admin_maintenance_ledger()}</h2>
				<div class="flex items-center gap-2">
					<form method="POST" action="?/typecheck" use:enhance>
						<Button type="submit" variant="outline" size="sm"
							>{m.admin_maintenance_run_typecheck()}</Button
						>
					</form>
					<RefreshButton size="sm" onclick={() => invalidateAll()} />
				</div>
			</div>

			{#if data.typecheck}
				<div class="rounded-lg border p-3 text-xs" data-slot="typecheck-summary">
					<div class="flex flex-wrap items-center gap-2">
						<span class="font-medium">{m.admin_maintenance_last_typecheck()}</span>
						<Badge variant={typecheckVariant(data.typecheck)}>
							{typecheckLabel(data.typecheck)}
						</Badge>
						<span class="text-muted-foreground">
							{data.typecheck.createdLabel} · {data.typecheck.summary?.files ??
								'—'}{m.admin_maintenance_tc_files()}{data.typecheck.summary?.errors ??
								'—'}{m.admin_maintenance_tc_errors()}{data.typecheck.summary?.timedOut
								? m.admin_maintenance_tc_timed_out()
								: ''}
						</span>
					</div>
					{#if data.typecheck.summary?.runnerError}
						<p class="mt-1 text-destructive">
							{m.admin_maintenance_runner_label()}{data.typecheck.summary.runnerError}
						</p>
					{/if}
					{#if data.typecheck.error}
						<p class="mt-1 text-destructive">
							{m.admin_maintenance_error_label()}{data.typecheck.error}
						</p>
					{/if}
					{#if (data.typecheck.summary?.issues ?? []).length > 0}
						{#each (data.typecheck.summary?.issues ?? []).slice(0, 10) as issue, index (index)}
							<p class="mt-1 font-mono text-[11px] break-all text-muted-foreground">
								{issue.file}{issue.line !== null
									? `:${issue.line}${issue.column !== null ? `:${issue.column}` : ''}`
									: ''} — {issue.message}
							</p>
						{/each}
						{#if (data.typecheck.summary?.issues ?? []).length > 10}
							<p class="mt-1 text-muted-foreground">
								{m.admin_maintenance_tc_issues({
									count: data.typecheck.summary?.issues?.length ?? 0
								})}
							</p>
						{/if}
					{/if}
				</div>
			{:else}
				<p class="text-xs text-muted-foreground">
					{m.admin_maintenance_tc_none()}
				</p>
			{/if}

			<form method="GET" class="flex flex-wrap items-end gap-3">
				<label class="grid gap-1 text-xs text-muted-foreground">
					{m.admin_maintenance_job()}
					<select
						name="job"
						class="h-8 rounded-lg border border-input bg-transparent px-2.5 text-xs text-foreground"
					>
						<option value="" selected={data.filters.job === ''}>{m.admin_media_filter_all()}</option
						>
						{#each data.jobOptions as name (name)}
							<option value={name} selected={data.filters.job === name}>{name}</option>
						{/each}
					</select>
				</label>
				<label class="grid gap-1 text-xs text-muted-foreground">
					{m.admin_common_status()}
					<select
						name="status"
						class="h-8 rounded-lg border border-input bg-transparent px-2.5 text-xs text-foreground"
					>
						<option value="" selected={data.filters.status === ''}
							>{m.admin_media_filter_all()}</option
						>
						{#each RUN_STATUSES as status (status)}
							<option value={status} selected={data.filters.status === status}
								>{RUN_LABELS[status]?.() ?? status}</option
							>
						{/each}
					</select>
				</label>
				<Button type="submit" variant="outline" size="sm">{m.admin_media_filter()}</Button>
				<Button variant="ghost" size="sm" href="/admin/maintenance/runs"
					>{m.admin_common_clear()}</Button
				>
			</form>

			{#if data.runs.length === 0}
				<Empty.Root class="gap-1 border-0 p-3">
					<Empty.Description class="text-xs">{m.admin_maintenance_no_runs()}</Empty.Description>
				</Empty.Root>
			{:else}
				<div class="overflow-x-auto rounded-lg border">
					<div class="min-w-176">
						<div
							class="grid grid-cols-[10rem_1fr_5rem_6rem_4.5rem_1.25rem] items-center gap-2 border-b bg-muted/30 px-3 py-2 text-[11px] font-medium text-muted-foreground"
						>
							<span>{m.admin_maintenance_col_time()}</span>
							<span>{m.admin_maintenance_job()}</span>
							<span>{m.admin_maintenance_col_trigger()}</span>
							<span>{m.admin_common_status()}</span>
							<span class="text-right">{m.admin_maintenance_col_duration()}</span>
							<span aria-hidden="true"></span>
						</div>
						{#each data.runs as run (run.id)}
							<details class="group border-b last:border-b-0" data-slot="run-row">
								<summary
									class="grid cursor-pointer grid-cols-[10rem_1fr_5rem_6rem_4.5rem_1.25rem] items-center gap-2 px-3 py-2 text-xs hover:bg-muted/50"
									title={m.admin_maintenance_expand()}
								>
									<span class="truncate text-muted-foreground">{run.createdLabel}</span>
									<span class="truncate font-mono">{run.job}</span>
									<span class="text-muted-foreground">{run.trigger}</span>
									<Badge variant={runStatusVariant(run.status)} class="w-fit">
										{RUN_LABELS[run.status]?.() ?? run.status}
									</Badge>
									<span class="text-right text-muted-foreground">{runDurationLabel(run)}</span>
									<span
										aria-hidden="true"
										class="text-center text-muted-foreground transition-transform group-open:rotate-90"
										>▸</span
									>
								</summary>
								<div class="space-y-1 border-t bg-muted/30 px-3 py-2 text-[11px]">
									<p>
										{m.admin_maintenance_id_label()}<code class="break-all">{run.id}</code>
									</p>
									<p>
										{m.admin_maintenance_source_hash_label()}<code class="break-all"
											>{run.sourceHash ?? '—'}</code
										>
									</p>
									{#if run.result}
										<p>
											{m.admin_maintenance_result_label()}<code class="break-all"
												>{JSON.stringify(run.result)}</code
											>
										</p>
									{/if}
									{#if run.error}
										<p class="text-destructive">{m.admin_maintenance_error_label()}{run.error}</p>
									{/if}
								</div>
							</details>
						{/each}
					</div>
				</div>
			{/if}
			{#if data.runsTruncated}
				<p class="text-xs text-muted-foreground">
					{m.admin_maintenance_runs_cap({ count: data.runPageSize })}
				</p>
			{/if}
		</div>
	</div>
</div>
