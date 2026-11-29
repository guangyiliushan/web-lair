<script lang="ts">
	import type { PageProps } from './$types';
	import { m } from '$lib/paraglide/messages';
	import { page } from '$app/state';
	import { enhance } from '$app/forms';
	import { SvelteMap } from 'svelte/reactivity';
	import { Badge } from '$lib/components/ui/badge';
	import { Button } from '$lib/components/ui/button';
	import { Input } from '$lib/components/ui/input';
	import { RUN_LABELS, maintenanceFlash, runStatusVariant } from './maintenance-form-utils';
	import * as Empty from '$lib/components/ui/empty';

	/**
	 * /admin/maintenance: the scripts surface. Each card carries its schedules
	 * and its most recent run, so "did the run I just triggered work" is
	 * answered in place instead of by scrolling down to the ledger.
	 */

	let { data }: PageProps = $props();

	interface ActionForm {
		status?: number;
		error?: string;
		queued?: boolean;
		name?: string;
		deduplicated?: boolean;
		scheduleChanged?: boolean;
		scheduleAction?: string;
		enabled?: boolean;
		watermarkReset?: boolean;
	}

	const form = $derived(page.form as ActionForm | null | undefined);
	const flash = $derived(maintenanceFlash(form));

	const schedulesByJob = $derived.by(() => {
		const map = new SvelteMap<string, PageProps['data']['schedules']>();
		for (const row of data.schedules) {
			const list = map.get(row.job) ?? [];
			list.push(row);
			map.set(row.job, list);
		}
		return map;
	});

	/** Client-side filter: the whole registry is already in memory, so a
	 * server round trip per search would buy nothing. */
	let scriptQuery = $state('');
	const visibleScripts = $derived.by(() => {
		const query = scriptQuery.trim().toLowerCase();
		if (query === '') return data.scripts;
		return data.scripts.filter((script) => script.name.toLowerCase().includes(query));
	});
</script>

<svelte:head>
	<title>{m.admin_nav_maintenance()} - Lair Admin</title>
</svelte:head>

<div class="flex min-h-0 flex-1 flex-col">
	<!-- The scripts surface has no visible page heading (the filter row is the
	     first element); the h1 keeps the document outline complete for
	     assistive tech without adding a visual row. -->
	<h1 class="sr-only">{m.admin_nav_maintenance()}</h1>
	{#if flash}
		<div
			class="shrink-0 border-b px-4 py-2 text-sm {flash.kind === 'error'
				? 'bg-destructive/10 text-destructive'
				: 'bg-muted/50 text-foreground'}"
			data-slot="maintenance-flash"
			role="status"
		>
			{flash.text}
		</div>
	{/if}

	<div class="min-h-0 flex-1 overflow-auto">
		<div class="p-4 sm:p-6">
			<div class="mb-4 flex flex-wrap items-center gap-3">
				<Input
					class="h-8 w-56 text-xs"
					placeholder={m.admin_maintenance_filter_ph()}
					aria-label={m.admin_maintenance_filter_ph()}
					bind:value={scriptQuery}
				/>
				<!-- Total only: the long "registry ∪ user layer" copy moved to the
				     README/script-source docs. While filtering, matched/total. -->
				<span class="ml-auto text-xs text-muted-foreground tabular-nums">
					{visibleScripts.length === data.scripts.length
						? data.scripts.length
						: `${visibleScripts.length}/${data.scripts.length}`}
				</span>
				<Button variant="outline" size="sm" href="/admin/maintenance/new"
					>{m.admin_maintenance_new_script()}</Button
				>
			</div>

			{#if visibleScripts.length === 0}
				<Empty.Root class="gap-1 border-0 p-6">
					<Empty.Description class="text-xs">{m.admin_common_no_search_results()}</Empty.Description
					>
				</Empty.Root>
			{:else}
				<div class="grid gap-4 lg:grid-cols-2">
					{#each visibleScripts as script (script.name)}
						{@const rows = schedulesByJob.get(script.name) ?? []}
						<div class="min-w-0 rounded-xl border bg-background p-4" data-slot="script-card">
							<div class="flex items-start justify-between gap-2">
								<div class="min-w-0">
									<div class="flex flex-wrap items-center gap-2">
										<span class="truncate font-mono text-sm font-semibold">{script.name}</span>
										<Badge variant="outline"
											>{script.source === 'user'
												? m.admin_maintenance_source_user()
												: m.admin_maintenance_source_builtin()}</Badge
										>
										{#if script.forked}<Badge variant="secondary"
												>{m.admin_maintenance_forked()}</Badge
											>{/if}
										{#if script.hasUpdate}<Badge>{m.admin_maintenance_has_update()}</Badge>{/if}
										{#if script.dismissed}<Badge variant="outline"
												>{m.admin_maintenance_dismissed()}</Badge
											>{/if}
									</div>
									<p class="mt-1 line-clamp-2 text-xs text-muted-foreground">
										{script.description}
									</p>
									{#if script.lastRun}
										<a
											href={`/admin/maintenance/runs?job=${encodeURIComponent(script.name)}`}
											title={m.admin_maintenance_open_runs()}
											class="mt-2 inline-flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground"
										>
											<span>{m.admin_maintenance_last_run()}</span>
											<Badge variant={runStatusVariant(script.lastRun.status)}>
												{RUN_LABELS[script.lastRun.status]?.() ?? script.lastRun.status}
											</Badge>
											<span>{script.lastRun.relativeLabel}</span>
										</a>
									{:else}
										<p class="mt-2 text-xs text-muted-foreground">
											{m.admin_maintenance_never_run()}
										</p>
									{/if}
								</div>
								<div class="flex shrink-0 items-center gap-1">
									<form method="POST" action="?/run" use:enhance>
										<input type="hidden" name="name" value={script.name} />
										<Button
											type="submit"
											variant="outline"
											size="sm"
											disabled={!script.manual}
											title={script.manual ? undefined : m.admin_maintenance_manual_blocked()}
										>
											{m.admin_maintenance_run_now()}
										</Button>
									</form>
									<Button
										variant="ghost"
										size="sm"
										href={`/admin/maintenance/${encodeURIComponent(script.name)}`}
									>
										{m.admin_common_edit()}
									</Button>
								</div>
							</div>

							<div class="mt-3 border-t pt-3">
								{#if rows.length === 0}
									<Empty.Root class="gap-1 border-0 p-3">
										<Empty.Description class="text-xs"
											>{m.admin_maintenance_no_schedule()}</Empty.Description
										>
									</Empty.Root>
								{:else}
									<ul class="space-y-2">
										{#each rows as sched (sched.id)}
											<li class="min-w-0 text-xs" data-slot="schedule-row">
												<div class="flex flex-wrap items-center gap-2">
													<code class="rounded bg-muted px-1.5 py-0.5 font-mono"
														>{sched.cronExpr}</code
													>
													<span class="text-muted-foreground">{sched.tz}</span>
													<Badge variant={sched.isEnabled ? 'default' : 'outline'}>
														{sched.isEnabled ? m.admin_common_enable() : m.admin_common_disable()}
													</Badge>
													<span class="text-muted-foreground"
														>{m.admin_maintenance_water_level()}{sched.lastDueLabel ?? '—'}</span
													>
													<span class="ml-auto flex items-center gap-1">
														<form method="POST" action="?/scheduleToggle" use:enhance>
															<input type="hidden" name="id" value={sched.id} />
															<input
																type="hidden"
																name="enabled"
																value={sched.isEnabled ? 'false' : 'true'}
															/>
															<Button type="submit" variant="ghost" size="sm">
																{sched.isEnabled
																	? m.admin_common_disable()
																	: m.admin_common_enable()}
															</Button>
														</form>
														<form method="POST" action="?/scheduleDelete" use:enhance>
															<input type="hidden" name="id" value={sched.id} />
															<Button
																type="submit"
																variant="ghost"
																size="sm"
																class="text-destructive"
															>
																{m.admin_common_delete()}
															</Button>
														</form>
													</span>
												</div>
												<details>
													<summary class="mt-1 cursor-pointer text-muted-foreground select-none">
														{m.admin_maintenance_edit_schedule()}
													</summary>
													<form
														method="POST"
														action="?/scheduleUpdate"
														class="mt-2 flex flex-wrap items-end gap-2"
														use:enhance
													>
														<input type="hidden" name="id" value={sched.id} />
														<label class="grid gap-1 text-xs text-muted-foreground">
															{m.admin_maintenance_cron()}
															<Input
																name="cron_expr"
																value={sched.cronExpr}
																class="h-8 w-44 font-mono text-xs"
															/>
														</label>
														<label class="grid gap-1 text-xs text-muted-foreground">
															{m.admin_maintenance_timezone()}
															<Input name="tz" value={sched.tz} class="h-8 w-44 text-xs" />
														</label>
														<Button type="submit" size="sm" variant="outline"
															>{m.admin_maintenance_save_schedule()}</Button
														>
													</form>
												</details>
											</li>
										{/each}
									</ul>
								{/if}
								<details class="mt-2">
									<summary class="cursor-pointer text-xs text-muted-foreground select-none">
										{m.admin_maintenance_add_schedule()}
									</summary>
									<form
										method="POST"
										action="?/scheduleCreate"
										class="mt-2 flex flex-wrap items-end gap-2"
										use:enhance
									>
										<input type="hidden" name="job" value={script.name} />
										<label class="grid gap-1 text-xs text-muted-foreground">
											{m.admin_maintenance_cron()}
											<Input
												name="cron_expr"
												placeholder="0 4 * * *"
												class="h-8 w-44 font-mono text-xs"
											/>
										</label>
										<label class="grid gap-1 text-xs text-muted-foreground">
											{m.admin_maintenance_timezone()}
											<Input name="tz" value={data.siteTz} class="h-8 w-44 text-xs" />
										</label>
										<Button type="submit" size="sm" variant="outline">{m.admin_common_add()}</Button
										>
									</form>
								</details>
							</div>
							{#if script.scheduleHint}
								<p class="mt-2 text-[11px] text-muted-foreground">
									{m.admin_maintenance_suggested({ hint: script.scheduleHint })}
								</p>
							{/if}
						</div>
					{/each}
				</div>
			{/if}
		</div>
	</div>
</div>
