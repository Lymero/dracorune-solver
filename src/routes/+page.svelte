<script lang="ts">
	import { onMount } from 'svelte';
	import ResultsPanel from '#lib/components/ResultsPanel.svelte';
	import ItemPicker from '#lib/components/ItemPicker.svelte';
	import { allocationTotalCost, statPoints } from '#lib/core/character.ts';
	import { defaultQuery, sanitizeQuery, type SolveQuery, type Target, type TargetStat } from '#lib/core/query.ts';
	import type { SolveResult } from '#lib/core/solve.ts';
	import type { ExoOffer } from '#lib/core/exo.ts';
	import { buildToText } from '#lib/exportText.ts';
	import { spellAtLevel, spellsForBreed } from '#lib/core/spells.ts';
	import { CHARACTERISTICS, STAT_KEYS, type StatKey } from '#lib/core/stats.ts';
	import type { GameData } from '#lib/core/types.ts';
	import { loadGameData } from '#lib/data.ts';
	import { statLabels, t, tr } from '#lib/i18n/index.ts';
	import { decodeQuery, encodeQuery } from '#lib/share.ts';
	import { cancelSolve, runSolve } from '#lib/solverClient.ts';

	let data = $state<GameData | null>(null);
	let loadError = $state('');
	let query = $state<SolveQuery>(defaultQuery());
	let weightRows = $state<Array<{ stat: StatKey; value: number }>>([]);
	let solving = $state(false);
	let progress = $state('');
	let result = $state<SolveResult | null>(null);
	let solveError = $state('');
	let copied = $state(false);
	let stopped = $state(false);
	let elapsedMs = $state(0);

	const targetStats: Array<{ value: TargetStat; label: string }> = [
		{ value: 'resPctAll', label: 'Rés. % (tous éléments)' },
		{ value: 'resFixedAll', label: 'Rés. fixes (tous éléments)' },
		...STAT_KEYS.map((k) => ({ value: k as TargetStat, label: statLabels[k] }))
	];
	const targetLabel = (s: TargetStat) => targetStats.find((x) => x.value === s)?.label ?? s;

	const breeds = $derived(data ? [...data.breeds].sort((a, b) => tr(a.name).localeCompare(tr(b.name))) : []);
	const spells = $derived(
		data
			? spellsForBreed(data.spells, query.character.breedId, query.character.level).sort((a, b) =>
					tr(a.name).localeCompare(tr(b.name))
				)
			: []
	);
	const hasCombo = $derived((query.combo ?? []).length > 0);

	function addSpell() {
		const used = new Set((query.combo ?? []).map((e) => e.spellId));
		const next = spells.find((s) => !used.has(s.id)) ?? spells[0];
		if (next) query.combo = [...(query.combo ?? []), { spellId: next.id, casts: 1 }];
	}
	const pointsLeft = $derived(statPoints(query.character.level) - allocationTotalCost(query.character.allocation));

	onMount(() => {
		const m = /[#&]q=([^&]+)/.exec(location.hash);
		const fromUrl = m ? decodeQuery(m[1]) : null;
		if (fromUrl) query = fromUrl; // already sanitized (old links included)
		weightRows = Object.entries(query.weights).map(([stat, value]) => ({ stat: stat as StatKey, value: value ?? 0 }));
		loadGameData()
			.then((d) => (data = d))
			.catch(() => (loadError = t.dataMissing));
	});

	function syncWeights() {
		const w: Partial<Record<StatKey, number>> = {};
		for (const r of weightRows) if (r.value) w[r.stat] = (w[r.stat] ?? 0) + Number(r.value);
		query.weights = w;
	}

	function addTarget(tg: Target) {
		query.targets = [...query.targets, tg];
	}

	function addExo(ex: ExoOffer) {
		const list = query.exos ?? [];
		const same = list.find((e) => e.stat === ex.stat && e.value === ex.value);
		if (same) same.count += ex.count;
		else query.exos = [...list, ex];
	}

	// Spells of another class (after a class change) can't be cast: drop them right away.
	$effect(() => {
		const ids = new Set(spells.map((s) => s.id));
		if (data && (query.combo ?? []).some((e) => !ids.has(e.spellId)))
			query.combo = (query.combo ?? []).filter((e) => ids.has(e.spellId));
	});

	const noObjective = $derived(!hasCombo && !weightRows.some((w) => Number(w.value)));

	async function solve() {
		if (!data || solving) return;
		syncWeights();
		query = sanitizeQuery($state.snapshot(query));
		history.replaceState(null, '', `#q=${encodeQuery($state.snapshot(query))}`);
		solving = true;
		stopped = false;
		solveError = '';
		progress = '';
		result = null;
		const t0 = Date.now();
		elapsedMs = 0;
		const tick = setInterval(() => (elapsedMs = Date.now() - t0), 250);
		try {
			result = await runSolve(
				$state.snapshot(query),
				(m) => (progress = m),
				(snapshot) => (result = snapshot)
			);
		} catch (e) {
			solveError = e instanceof Error ? e.message : String(e);
		} finally {
			clearInterval(tick);
			solving = false;
		}
	}

	function stop() {
		stopped = true;
		cancelSolve();
	}

	async function exportBuild(index: number) {
		const b = result?.builds[index];
		if (!b) return;
		const breed = data?.breeds.find((x) => x.id === query.character.breedId);
		const link = `${location.origin}${location.pathname}#q=${encodeQuery($state.snapshot(query))}`;
		await navigator.clipboard?.writeText(buildToText(b, { title: t.exportTitle(tr(breed?.name), query.character.level), link }));
	}

	async function share() {
		syncWeights();
		const url = `${location.origin}${location.pathname}#q=${encodeQuery($state.snapshot(query))}`;
		history.replaceState(null, '', url);
		await navigator.clipboard?.writeText(url);
		copied = true;
		setTimeout(() => (copied = false), 1500);
	}

	function reset() {
		if (solving) stop();
		query = defaultQuery();
		weightRows = [];
		result = null;
		solveError = '';
		history.replaceState(null, '', location.pathname);
	}
</script>

<svelte:head>
	<title>{t.appTitle}</title>
</svelte:head>

<header>
	<div>
		<h1>🐉 {t.appTitle}</h1>
		<p>{t.appSubtitle}</p>
	</div>
	{#if data}
		<small class="muted">{t.data(data.items.length, new Date(data.fetchedAt).toLocaleDateString('fr-FR'))}</small>
	{/if}
</header>

{#if loadError}
	<div class="error">{loadError}</div>
{:else if !data}
	<p class="muted center">{t.loadingData}</p>
{:else}
	<main>
		<form class="panel" onsubmit={(e) => (e.preventDefault(), solve())}>
			<fieldset>
				<legend>{t.character}</legend>
				<div class="row">
					<label>
						{t.breed}
						<select bind:value={query.character.breedId}>
							{#each breeds as b (b.id)}
								<option value={b.id}>{tr(b.name)}</option>
							{/each}
						</select>
					</label>
					<label class="small">
						{t.level}
						<input type="number" min="1" max="200" bind:value={query.character.level} />
					</label>
				</div>
				<label class="check"><input type="checkbox" bind:checked={query.character.scrolls} /> {t.scrolls}</label>
				<div class="row">
					<label class="check">
						<input type="radio" name="alloc" value={true} bind:group={query.character.autoAllocate} />
						{t.autoAllocate}
					</label>
					<label class="check">
						<input type="radio" name="alloc" value={false} bind:group={query.character.autoAllocate} />
						{t.manualAllocate}
					</label>
				</div>
				{#if !query.character.autoAllocate}
					<div class="alloc">
						{#each CHARACTERISTICS as c (c)}
							<label>
								{statLabels[c]}
								<input type="number" min="0" bind:value={query.character.allocation[c]} placeholder="0" />
							</label>
						{/each}
					</div>
					<small class:bad={pointsLeft < 0} class="muted">{pointsLeft} {t.pointsLeft}</small>
				{/if}
			</fieldset>

			<fieldset>
				<legend>{t.constraints}</legend>
				<p class="help">{t.constraintsHelp}</p>
				<div class="presets">
					<button type="button" onclick={() => (addTarget({ stat: 'ap', op: '>=', value: 12 }), addTarget({ stat: 'mp', op: '>=', value: 6 }))}>12 PA 6 PM</button>
					<button type="button" onclick={() => addTarget({ stat: 'resPctAll', op: '>=', value: 30 })}>30 % rés. partout</button>
					<button type="button" onclick={() => addTarget({ stat: 'range', op: '>=', value: 6 })}>6 PO</button>
				</div>
				{#if query.targets.length}
					<div class="target head" aria-hidden="true">
						<span class="grow">{t.colStat}</span>
						<span class="op"></span>
						<span class="num">{t.colValue}</span>
						<span class="num small-num" title={t.importanceHelp}>{t.importance} ⓘ</span>
						<span class="icon-space"></span>
					</div>
				{/if}
				{#each query.targets as tg, i (i)}
					<div class="target">
						<select bind:value={tg.stat} aria-label="Caractéristique">
							{#each targetStats as s (s.value)}
								<option value={s.value}>{s.label}</option>
							{/each}
						</select>
						<select bind:value={tg.op} aria-label="Opérateur" class="op">
							<option value=">=">≥</option>
							<option value="<=">≤</option>
							<option value="=">=</option>
						</select>
						<input type="number" bind:value={tg.value} aria-label="Valeur" class="num" />
						<input type="number" min="0" step="0.5" bind:value={tg.weight} placeholder="1" title={t.importance} aria-label={t.importance} class="num small-num" />
						<button type="button" class="icon" aria-label="Supprimer" onclick={() => (query.targets = query.targets.filter((_, j) => j !== i))}>×</button>
					</div>
				{/each}
				<button type="button" class="link" onclick={() => addTarget({ stat: 'vitality', op: '>=', value: 3000 })}>+ {t.addConstraint}</button>
			</fieldset>

			<fieldset>
				<legend>{t.exos}</legend>
				<p class="help">{t.exosHelp}</p>
				<div class="presets">
					<button type="button" onclick={() => addExo({ stat: 'ap', value: 1, count: 1 })}>+1 PA</button>
					<button type="button" onclick={() => addExo({ stat: 'mp', value: 1, count: 1 })}>+1 PM</button>
					<button type="button" onclick={() => addExo({ stat: 'range', value: 1, count: 1 })}>+1 PO</button>
					<button type="button" onclick={() => addExo({ stat: 'crit', value: 4, count: 1 })}>+4 % crit.</button>
				</div>
				{#each query.exos ?? [] as ex, i (i)}
					<div class="target">
						<select bind:value={ex.stat} aria-label="Caractéristique">
							{#each STAT_KEYS as k (k)}
								<option value={k}>{statLabels[k]}</option>
							{/each}
						</select>
						<input type="number" bind:value={ex.value} aria-label="Valeur" class="num" />
						<span class="muted">×</span>
						<input type="number" min="1" max="15" bind:value={ex.count} title={t.exoCount} aria-label={t.exoCount} class="num small-num" />
						<button type="button" class="icon" aria-label="Supprimer" onclick={() => (query.exos = (query.exos ?? []).filter((_, j) => j !== i))}>×</button>
					</div>
				{/each}
				<button type="button" class="link" onclick={() => addExo({ stat: 'vitality', value: 100, count: 1 })}>+ {t.addExo}</button>
			</fieldset>

			<fieldset>
				<legend>{t.objective}</legend>
				<span class="sub">{t.spellCombo}</span>
				<p class="help">{t.spellComboHelp}</p>
				{#each query.combo ?? [] as entry, i (i)}
					{@const sd = data.spells.find((s) => s.id === entry.spellId)}
					{@const g = sd ? spellAtLevel(sd, query.character.level) : undefined}
					<div class="target">
						<select bind:value={entry.spellId} aria-label={t.spell}>
							{#each spells as s (s.id)}
								<option value={s.id}>{tr(s.name)}</option>
							{/each}
						</select>
						<span class="muted">×</span>
						<input type="number" min="1" max="20" bind:value={entry.casts} title={t.casts} aria-label={t.casts} class="num small-num" />
						<button type="button" class="icon" aria-label="Supprimer" onclick={() => (query.combo = (query.combo ?? []).filter((_, j) => j !== i))}>×</button>
					</div>
					{#if g}
						<small class="muted spell-info">
							{g.apCost} PA · crit. de base {g.critChance} % ·
							{g.normal.map((l) => `${l.min === l.max ? l.min : `${l.min}–${l.max}`} ${l.element}`).join(', ')}
						</small>
					{/if}
				{/each}
				<button type="button" class="link" disabled={!spells.length} onclick={addSpell}>+ {t.addSpell}</button>
				{#if hasCombo}
					<div class="row">
						<label>
							{t.range}
							<select bind:value={query.range}>
								<option value="ranged">{t.ranged}</option>
								<option value="melee">{t.melee}</option>
							</select>
						</label>
						<label>
							{t.critMode}
							<select bind:value={query.critMode}>
								<option value="expected">{t.critExpected}</option>
								<option value="normal">{t.critNormal}</option>
								<option value="critical">{t.critCritical}</option>
							</select>
						</label>
					</div>
				{/if}
				<p class="help">{t.weightsHelp}</p>
				{#each weightRows as w, i (i)}
					<div class="target">
						<select bind:value={w.stat} aria-label="Caractéristique">
							{#each STAT_KEYS as k (k)}
								<option value={k}>{statLabels[k]}</option>
							{/each}
						</select>
						<input type="number" step="0.1" bind:value={w.value} aria-label="Poids" class="num" />
						<button type="button" class="icon" aria-label="Supprimer" onclick={() => (weightRows = weightRows.filter((_, j) => j !== i))}>×</button>
					</div>
				{/each}
				<button type="button" class="link" onclick={() => (weightRows = [...weightRows, { stat: 'vitality', value: 0.1 }])}>+ {t.addWeight}</button>
				{#if hasCombo && weightRows.length}
					<label class="small">
						{t.damageWeight}
						<input type="number" step="0.1" bind:value={query.damageWeight} />
					</label>
				{/if}
			</fieldset>

			<fieldset>
				<legend>{t.options}</legend>
				<label class="check"><input type="checkbox" bind:checked={query.allowDracorunes} /> {t.allowDracorunes}</label>
				<div class="row">
					<label>
						{t.rolls}
						<select bind:value={query.rollMode}>
							<option value="max">{t.rollMax}</option>
							<option value="avg">{t.rollAvg}</option>
							<option value="min">{t.rollMin}</option>
						</select>
					</label>
					<label class="small">
						{t.alternatives}
						<input type="number" min="0" max="5" bind:value={query.alternatives} />
					</label>
					<label class="small">
						{t.timeLimit}
						<input type="number" min="3" max="600" bind:value={query.timeLimit} />
					</label>
				</div>
				<span class="sub">{t.lockedItems}</span>
				<ItemPicker items={data.items} bind:selected={query.lockedItems} />
				<span class="sub">{t.excludedItems}</span>
				<ItemPicker items={data.items} bind:selected={query.excludedItems} />
			</fieldset>

			<div class="actions">
				{#if noObjective}<p class="help hint">{t.noObjective}</p>{/if}
				<div class="buttons">
					{#if solving}
						<button type="button" class="primary" onclick={stop}>{t.cancel}</button>
					{:else}
						<button type="submit" class="primary">{t.solve}</button>
					{/if}
					<button type="button" onclick={share}>{copied ? t.copied : t.share}</button>
					<button type="button" class="link" onclick={reset}>{t.reset}</button>
				</div>
			</div>
		</form>

		<ResultsPanel
			{result}
			{solving}
			{progress}
			{elapsedMs}
			budgetS={query.timeLimit ?? 20}
			{stopped}
			error={solveError}
			onStop={stop}
			onExport={exportBuild}
			level={query.character.level}
			rollMode={query.rollMode}
			scrolls={query.character.scrolls}
		/>
	</main>
{/if}

<style>
	:global(:root) {
		--bg: #12141a;
		--panel: #1b1e27;
		--border: #2c3140;
		--chip: #262b38;
		--text: #e6e8ee;
		--muted: #9aa1b2;
		--accent: #f0b429;
		--ok: #4cc38a;
		--ko: #f2555a;
		color-scheme: dark;
	}
	:global(body) {
		margin: 0;
		background: var(--bg);
		color: var(--text);
		font-family: system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif;
		font-size: 15px;
	}
	:global(input, select, button) {
		font: inherit;
		color: inherit;
		background: var(--chip);
		border: 1px solid var(--border);
		border-radius: 6px;
		padding: 5px 8px;
		min-width: 0;
		max-width: 100%;
		box-sizing: border-box;
	}
	:global(button) {
		cursor: pointer;
	}
	header {
		display: flex;
		justify-content: space-between;
		align-items: end;
		padding: 16px 24px 8px;
		gap: 12px;
		flex-wrap: wrap;
	}
	h1 {
		margin: 0;
		font-size: 1.5rem;
	}
	header p {
		margin: 2px 0 0;
		color: var(--muted);
	}
	main {
		display: grid;
		grid-template-columns: minmax(340px, 440px) minmax(0, 1fr);
		gap: 16px;
		padding: 8px 24px 24px;
		align-items: start;
	}
	@media (max-width: 900px) {
		main {
			/* minmax(0, …): long option texts must not widen the page past the screen */
			grid-template-columns: minmax(0, 1fr);
			padding: 8px;
		}
	}
	:global(.panel) {
		background: var(--panel);
		border: 1px solid var(--border);
		border-radius: 12px;
		padding: 14px 16px;
	}
	fieldset {
		min-width: 0;
		border: none;
		border-bottom: 1px solid var(--border);
		margin: 0 0 12px;
		padding: 0 0 12px;
		display: flex;
		flex-direction: column;
		gap: 8px;
	}
	legend {
		font-weight: 700;
		margin-bottom: 6px;
		color: var(--accent);
	}
	label {
		display: flex;
		flex-direction: column;
		gap: 3px;
		font-size: 0.85rem;
		color: var(--muted);
		flex: 1;
	}
	label.check {
		flex-direction: row;
		align-items: center;
		gap: 6px;
		color: var(--text);
		flex: none;
	}
	label.small {
		max-width: 130px;
		min-width: 70px;
	}
	label {
		min-width: 0;
	}
	.row {
		display: flex;
		gap: 10px;
		flex-wrap: wrap;
	}
	.alloc {
		display: grid;
		grid-template-columns: repeat(3, 1fr);
		gap: 6px;
	}
	.alloc input {
		width: 100%;
		box-sizing: border-box;
	}
	.target {
		display: flex;
		gap: 6px;
		align-items: center;
	}
	.target select:first-child,
	.target .grow {
		flex: 1;
		min-width: 0;
	}
	.target.head {
		font-size: 0.75rem;
		color: var(--muted);
		margin-bottom: -4px;
	}
	.target.head span {
		padding: 0 2px;
	}
	.icon-space {
		width: 30px;
		flex: none;
	}
	.op {
		width: 52px;
	}
	.target > * {
		min-width: 0;
		box-sizing: border-box;
	}
	.num {
		width: 72px;
	}
	.small-num {
		width: 48px;
	}
	.icon {
		padding: 2px 9px;
	}
	.link {
		background: none;
		border: none;
		color: var(--accent);
		padding: 2px 0;
		align-self: flex-start;
	}
	.presets {
		display: flex;
		gap: 6px;
		flex-wrap: wrap;
	}
	.presets button {
		font-size: 0.8rem;
		border-radius: 999px;
	}
	.sub {
		font-size: 0.85rem;
		color: var(--muted);
	}
	.help {
		margin: 0;
		font-size: 0.8rem;
		color: var(--muted);
	}
	/* Always reachable: the form is long. */
	.actions {
		position: sticky;
		bottom: 0;
		margin: 0 -16px -14px;
		padding: 10px 16px 12px;
		background: var(--panel);
		border-top: 1px solid var(--border);
		border-radius: 0 0 12px 12px;
		z-index: 2;
	}
	.buttons {
		display: flex;
		gap: 8px;
		align-items: center;
	}
	.hint {
		margin-bottom: 8px;
	}
	.primary {
		background: var(--accent);
		color: #1b1300;
		border: none;
		font-weight: 700;
		padding: 8px 20px;
	}
	.muted {
		color: var(--muted);
	}
	.center {
		text-align: center;
	}
	.bad {
		color: var(--ko);
	}
	.error {
		margin: 24px;
		padding: 12px;
		border-radius: 8px;
		background: color-mix(in srgb, var(--ko) 20%, transparent);
	}
</style>
