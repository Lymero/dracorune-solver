<script lang="ts">
	import type { SolveResult } from '#lib/core/solve.ts';
	import { dofusbookMissing, dofusbookUrl } from '#lib/dofusbook.ts';
	import type { RollMode } from '#lib/core/types.ts';
	import { statLabels, t } from '#lib/i18n/index.ts';
	import BuildView from './BuildView.svelte';

	let {
		result,
		solving,
		progress,
		elapsedMs,
		budgetS,
		stopped,
		error,
		onStop,
		onExport,
		level,
		rollMode,
		scrolls
	}: {
		/** Final result, or the best build so far while solving. */
		result: SolveResult | null;
		solving: boolean;
		progress: string;
		elapsedMs: number;
		budgetS: number;
		/** The user stopped the search early. */
		stopped: boolean;
		error: string;
		onStop: () => void;
		onExport: (buildIndex: number) => Promise<void>;
		/** Character level, for the DofusBook import. */
		level: number;
		rollMode: RollMode;
		scrolls: boolean;
	} = $props();

	let active = $state(0);
	let exported = $state(false);
	const missing = $derived(result?.builds[active] ? dofusbookMissing(result.builds[active], rollMode) : []);
	let panel: HTMLElement | undefined = $state();

	// A new search starts on the first build, and on phones the panel is below the form.
	$effect(() => {
		if (solving) {
			active = 0;
			if (panel && window.matchMedia('(max-width: 900px)').matches) panel.scrollIntoView({ behavior: 'smooth' });
		}
	});
	$effect(() => {
		if (result && active >= result.builds.length) active = 0;
	});

	const pct = $derived(Math.min(100, (elapsedMs / 1000 / Math.max(1, budgetS)) * 100));
	const fmtS = (ms: number) => `${Math.floor(ms / 1000)} s`;

	async function exportBuild() {
		await onExport(active);
		exported = true;
		setTimeout(() => (exported = false), 1500);
	}
</script>

<section class="panel results" bind:this={panel} aria-busy={solving}>
	<h2>{t.results}</h2>
	{#if solving}
		<div class="progress" role="status">
			<div class="bar" style:width="{pct}%"></div>
			<div class="progress-text">
				<span>{progress || t.solving}</span>
				<span class="muted">{fmtS(elapsedMs)} / {budgetS} s</span>
			</div>
		</div>
		{#if result}
			<div class="live">
				<span class="muted">{t.liveBest}</span>
				<button type="button" onclick={onStop}>{t.stopKeep}</button>
			</div>
		{/if}
	{/if}

	{#if error}
		<div class="status bad">{error}</div>
	{:else if !result}
		{#if !solving}<p class="muted">{t.noResults}</p>{/if}
	{:else}
		{#if !solving}
			<div class="status" class:ok={result.status === 'optimal'} class:warn={result.status === 'closest'} class:bad={result.status === 'infeasible' || result.status === 'error'}>
				{result.status === 'optimal' ? t.statusOptimal : result.status === 'closest' ? t.statusClosest : (result.message ?? t.statusInfeasible)}
			</div>
			{#if stopped}
				<div class="status warn">{t.stoppedEarly}</div>
			{:else if result.info.timeLimited}
				<div class="status warn">{t.timeLimited}</div>
			{/if}
			<small class="muted">{t.info(result.info.candidates, result.info.variants, result.info.solves, result.info.ms)}</small>
		{/if}
		{#if result.builds.length > 1}
			<div class="tabs" role="tablist">
				{#each result.builds as b, i (i)}
					<button type="button" role="tab" aria-selected={i === active} class:active={i === active} onclick={() => (active = i)}>
						{t.build} {i + 1}
						<small>{Math.round(b.score).toLocaleString('fr-FR')}</small>
					</button>
				{/each}
			</div>
		{/if}
		{#if result.builds[active]}
			{#if !solving}
				<div class="export">
					<a class="button primary" href={dofusbookUrl(result.builds[active], level, rollMode, scrolls)} target="_blank" rel="noopener noreferrer"
						>{t.openDofusbook}</a
					>
					<button type="button" onclick={exportBuild}>{exported ? t.exportCopied : t.exportDofusbook}</button>
					<small class="muted"
						>{t.exportHelp}{#if missing.length}
							{' '}{t.exportMissing(missing.map((k) => statLabels[k]).join(', '))}{/if}</small
					>
				</div>
			{/if}
			<div class:dim={solving}>
				<BuildView build={result.builds[active]} />
			</div>
		{/if}
	{/if}
</section>

<style>
	.results h2 {
		margin-top: 0;
	}
	/* Two columns: results stay in view while scrolling the long form. */
	@media (min-width: 901px) {
		.results {
			position: sticky;
			top: 8px;
			max-height: calc(100vh - 16px);
			overflow-y: auto;
			box-sizing: border-box;
		}
	}
	.progress {
		position: relative;
		overflow: hidden;
		border-radius: 8px;
		background: var(--chip);
		border: 1px solid var(--border);
		margin-bottom: 8px;
	}
	.bar {
		position: absolute;
		inset: 0 auto 0 0;
		background: color-mix(in srgb, var(--accent) 22%, transparent);
		transition: width 0.4s linear;
	}
	.progress-text {
		position: relative;
		display: flex;
		justify-content: space-between;
		gap: 12px;
		padding: 8px 12px;
	}
	.live {
		display: flex;
		justify-content: space-between;
		align-items: center;
		gap: 12px;
		margin-bottom: 10px;
		font-size: 0.9rem;
	}
	.dim {
		opacity: 0.85;
	}
	.status {
		padding: 8px 12px;
		border-radius: 8px;
		margin-bottom: 6px;
	}
	.status.ok {
		background: color-mix(in srgb, var(--ok) 18%, transparent);
	}
	.status.warn {
		background: color-mix(in srgb, var(--accent) 18%, transparent);
	}
	.status.bad {
		background: color-mix(in srgb, var(--ko) 18%, transparent);
	}
	.tabs {
		display: flex;
		gap: 6px;
		margin: 10px 0 14px;
		flex-wrap: wrap;
	}
	.tabs button {
		display: flex;
		flex-direction: column;
		align-items: center;
	}
	.tabs button.active {
		border-color: var(--accent);
		color: var(--accent);
	}
	.export {
		display: flex;
		gap: 0.75rem;
		align-items: center;
		flex-wrap: wrap;
		margin: 0.5rem 0 0.75rem;
	}
	.button.primary {
		display: inline-block;
		background: var(--accent);
		color: #1b1300;
		border-radius: 6px;
		font-weight: 700;
		padding: 6px 14px;
		text-decoration: none;
	}
	.button.primary:hover {
		filter: brightness(1.1);
	}
	.muted {
		color: var(--muted);
	}
</style>
