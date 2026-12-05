<script lang="ts">
	import { m } from '$lib/paraglide/messages';
	import type { LegalOperator } from '$lib/utils/site-legal';

	interface Props {
		operator: LegalOperator;
		/** Shown when no field is configured; pages can phrase the gap precisely. */
		emptyMessage?: string;
	}

	let { operator, emptyMessage = m.legal_imprint_not_configured() }: Props = $props();

	const has = (value: string) => value.trim() !== '';
	const hasAddress = $derived(operator.addressLines.some((line) => line.trim() !== ''));
	const hasAny = $derived(
		has(operator.legalName) ||
			hasAddress ||
			has(operator.email) ||
			has(operator.phone) ||
			has(operator.website) ||
			has(operator.registerCourt) ||
			has(operator.registerNumber) ||
			has(operator.vatId) ||
			has(operator.supervisoryAuthority) ||
			has(operator.responsiblePerson)
	);
</script>

{#if hasAny}
	<address class="not-italic" lang={operator.lang || undefined}>
		<dl class="grid gap-3 text-sm sm:grid-cols-[10rem_minmax(0,1fr)]">
			{#if has(operator.legalName)}
				<div class="contents">
					<dt class="text-muted-foreground">{m.legal_operator_name()}</dt>
					<dd>
						{operator.legalName}
						{#if has(operator.displayName) && operator.displayName !== operator.legalName}
							<span class="text-muted-foreground">({operator.displayName})</span>
						{/if}
					</dd>
				</div>
			{/if}
			{#if hasAddress}
				<div class="contents">
					<dt class="text-muted-foreground">{m.legal_operator_address()}</dt>
					<dd>
						{#each operator.addressLines as line, index (index)}
							{#if line.trim() !== ''}
								<span class="block">{line}</span>
							{/if}
						{/each}
					</dd>
				</div>
			{/if}
			{#if has(operator.email)}
				<div class="contents">
					<dt class="text-muted-foreground">{m.legal_operator_email()}</dt>
					<dd>
						<a
							href="mailto:{operator.email}"
							class="underline underline-offset-4 transition-colors hover:text-foreground"
						>
							{operator.email}
						</a>
					</dd>
				</div>
			{/if}
			{#if has(operator.phone)}
				<div class="contents">
					<dt class="text-muted-foreground">{m.legal_operator_phone()}</dt>
					<dd>
						<a
							href="tel:{operator.phone}"
							class="underline underline-offset-4 transition-colors hover:text-foreground"
						>
							{operator.phone}
						</a>
					</dd>
				</div>
			{/if}
			{#if has(operator.website)}
				<div class="contents">
					<dt class="text-muted-foreground">{m.legal_operator_website()}</dt>
					<dd>
						<a
							href={operator.website}
							target="_blank"
							rel="noopener noreferrer"
							class="underline underline-offset-4 transition-colors hover:text-foreground"
						>
							{operator.website}
						</a>
					</dd>
				</div>
			{/if}
			{#if has(operator.registerCourt)}
				<div class="contents">
					<dt class="text-muted-foreground">{m.legal_operator_register_court()}</dt>
					<dd>{operator.registerCourt}</dd>
				</div>
			{/if}
			{#if has(operator.registerNumber)}
				<div class="contents">
					<dt class="text-muted-foreground">{m.legal_operator_register_number()}</dt>
					<dd>{operator.registerNumber}</dd>
				</div>
			{/if}
			{#if has(operator.vatId)}
				<div class="contents">
					<dt class="text-muted-foreground">{m.legal_operator_vat()}</dt>
					<dd>{operator.vatId}</dd>
				</div>
			{/if}
			{#if has(operator.supervisoryAuthority)}
				<div class="contents">
					<dt class="text-muted-foreground">{m.legal_operator_supervisory()}</dt>
					<dd>{operator.supervisoryAuthority}</dd>
				</div>
			{/if}
			{#if has(operator.responsiblePerson)}
				<div class="contents">
					<dt class="text-muted-foreground">{m.legal_operator_responsible()}</dt>
					<dd>{operator.responsiblePerson}</dd>
				</div>
			{/if}
		</dl>
	</address>
{:else}
	<p class="text-sm text-muted-foreground">{emptyMessage}</p>
{/if}
