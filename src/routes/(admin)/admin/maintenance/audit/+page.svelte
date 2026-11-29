<script lang="ts">
	import type { PageProps } from './$types';
	import { m } from '$lib/paraglide/messages';
	import { Badge } from '$lib/components/ui/badge';
	import * as Table from '$lib/components/ui/table';
	import { ListTable, listColumnClass } from '$lib/components/admin/list-table';
	import { cn } from '$lib/utils';
	import * as Empty from '$lib/components/ui/empty';
	import { auditCols, auditColumns } from './columns';

	/**
	 * /admin/maintenance/audit: the job / schedule audit trail, rendered with
	 * the shared admin list surface so its head, typography and responsive
	 * column dropping match every other admin table.
	 */

	let { data }: PageProps = $props();
</script>

<svelte:head>
	<title>{`${m.admin_nav_maintenance()} · ${m.admin_maintenance_audit()}`} - Lair Admin</title>
</svelte:head>

<div class="flex min-h-0 flex-1 flex-col">
	<div class="min-h-0 flex-1 overflow-auto">
		<div class="p-4 sm:p-6">
			<h2 class="mb-4 text-sm font-semibold">{m.admin_maintenance_audit()}</h2>
			<ListTable
				columns={auditColumns}
				rows={data.activities}
				rowKey={(activity) => activity.id}
				label={m.admin_maintenance_audit()}
			>
				{#snippet row(activity)}
					<Table.Cell
						class={cn(listColumnClass(auditCols.created), 'text-xs text-muted-foreground')}
					>
						<span class="block truncate">{activity.createdLabel}</span>
					</Table.Cell>
					<Table.Cell class={cn(listColumnClass(auditCols.event), 'overflow-hidden')}>
						<Badge variant="outline" class="max-w-full">
							<span class="min-w-0 truncate">{activity.event}</span>
						</Badge>
					</Table.Cell>
					<Table.Cell class={listColumnClass(auditCols.payload)}>
						<span class="block truncate font-mono text-xs text-muted-foreground">
							{activity.payload ? JSON.stringify(activity.payload) : '—'}
						</span>
					</Table.Cell>
				{/snippet}

				{#snippet empty()}
					<Empty.Root class="gap-1 border-0 p-3">
						<Empty.Description class="text-xs">{m.admin_maintenance_no_audit()}</Empty.Description>
					</Empty.Root>
				{/snippet}
			</ListTable>
			{#if data.auditTruncated}
				<p class="mt-2 text-xs text-muted-foreground">
					{m.admin_maintenance_audit_cap({ count: data.auditPageSize })}
				</p>
			{/if}
		</div>
	</div>
</div>
