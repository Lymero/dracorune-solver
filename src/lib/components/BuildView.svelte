<script lang="ts">
	import type { SolvedBuild } from '#lib/core/solve.ts';
	import { STAT_KEYS, type StatKey, type StatVec } from '#lib/core/stats.ts';
	import { SLOT_KINDS, type ItemVariant } from '#lib/core/types.ts';
	import { elementLabels, runeLabels, slotLabels, statLabels, t, tr } from '#lib/i18n/index.ts';

	let { build }: { build: SolvedBuild } = $props();

	const ev = $derived(build.evaluation);
	const sorted = $derived(
		[...build.variants].sort(
			(a, b) => SLOT_KINDS.indexOf(a.item.slot) - SLOT_KINDS.indexOf(b.item.slot) || a.item.id - b.item.id
		)
	);

	function runeText(v: ItemVariant): string | null {
		if (!v.rune) return null;
		if (v.rune.rune === 'ebene') return t.ebeneDesc;
		return t.runeFromTo(runeLabels[v.rune.rune], elementLabels[v.rune.from!], elementLabels[v.rune.to!]);
	}

	function statList(s: StatVec): Array<[StatKey, number]> {
		return STAT_KEYS.filter((k) => (s[k] ?? 0) !== 0).map((k) => [k, s[k]!]);
	}

	const fmt = (n: number) => Math.round(n).toLocaleString('fr-FR');
	const fmtSigned = (n: number) => (n > 0 ? '+' : '') + fmt(n);
	const unmet = $derived(new Set(ev.unmetConditions));
</script>

<div class="build">
	{#if ev.damage}
		{@const dmg = ev.damage}
		<section class="damage">
			{#each dmg.spells as d (d.spell.id)}
				<h3>{t.damage} · {tr(d.spell.name)}{d.casts > 1 ? ` × ${d.casts}` : ''}</h3>
				<div class="dmg-grid">
					<div>
						<span class="label">{t.normalHit}</span>
						<strong>{fmt(d.result.normal.min)} – {fmt(d.result.normal.max)}</strong>
					</div>
					<div>
						<span class="label">{t.criticalHit}</span>
						<strong>{fmt(d.result.critical.min)} – {fmt(d.result.critical.max)}</strong>
					</div>
					<div>
						<span class="label">{t.critChance}</span>
						<strong>{Math.round(d.result.critChance * 100)} %</strong>
					</div>
					<div>
						<span class="label">{t.expected}{d.casts > 1 ? ` (× ${d.casts})` : ''}</span>
						<strong class:accent={dmg.spells.length === 1}>{fmt(d.result.expected * d.casts)}</strong>
					</div>
				</div>
			{/each}
			{#if dmg.spells.length > 1}
				<div class="combo-total">
					<span class="label">{t.comboTotal}</span>
					<strong class="accent">{fmt(dmg.expected)}</strong>
				</div>
			{/if}
		</section>
	{/if}

	{#if ev.targets.length}
		<section>
			<h3>{t.targets}</h3>
			<ul class="targets">
				{#each ev.targets as tg, i (i)}
					<li class:ok={tg.met} class:ko={!tg.met}>
						<span>{tg.met ? '✓' : '✗'} {statLabels[tg.stat]} {tg.op === '>=' ? '≥' : tg.op === '<=' ? '≤' : '='} {tg.value}</span>
						<span>
							{fmt(tg.actual)}
							{#if !tg.met}
								<small>
									({tg.actual < tg.value ? `${t.missing} ${fmt(tg.value - tg.actual)}` : `${fmt(tg.actual - tg.value)} ${t.excess}`})
								</small>
							{/if}
						</span>
					</li>
				{/each}
			</ul>
		</section>
	{/if}

	<section>
		<h3>{t.items}</h3>
		<ul class="items">
			{#each sorted as v, i (v.key + i)}
				<li class:unmet={unmet.has(v.item.id)}>
					<div class="item-head">
						<span class="slot">{slotLabels[v.item.slot]}</span>
						<span class="name">{tr(v.item.name)}</span>
						<span class="lvl">niv. {v.item.level}</span>
					</div>
					{#if runeText(v)}
						<div class="rune">🐉 {runeText(v)}</div>
					{/if}
					{#if v.exo}
						<div class="rune exo">✨ {t.exoTag} : {fmtSigned(v.exo.value)} {statLabels[v.exo.stat]}</div>
					{/if}
					<div class="item-stats">
						{#each statList(v.stats) as [k, val] (k)}
							<span class:neg={val < 0}>{fmtSigned(val)} {statLabels[k]}</span>
						{/each}
					</div>
					{#if unmet.has(v.item.id)}
						<div class="warn">{t.conditionsUnmet} : {v.item.criteria}</div>
					{/if}
				</li>
			{/each}
		</ul>
	</section>

	{#if ev.setCounts.length}
		<section>
			<h3>{t.sets}</h3>
			<ul class="sets">
				{#each ev.setCounts as s (s.set.id)}
					<li>
						<strong>{tr(s.set.name)}</strong> ({s.count}/{s.set.items.length})
						<div class="item-stats">
							{#each statList(s.bonus) as [k, val] (k)}
								<span class:neg={val < 0}>{fmtSigned(val)} {statLabels[k]}</span>
							{/each}
						</div>
					</li>
				{/each}
			</ul>
		</section>
	{/if}

	{#if Object.keys(ev.allocation).length}
		<section>
			<h3>{t.allocation} ({ev.pointsUsed}/{ev.pointsAvailable})</h3>
			<div class="item-stats">
				{#each statList(ev.allocation) as [k, val] (k)}
					<span>{fmt(val)} {statLabels[k]}</span>
				{/each}
			</div>
		</section>
	{/if}

	<section>
		<h3>{t.totals}</h3>
		<div class="totals">
			{#each statList(ev.total) as [k, val] (k)}
				<div class:neg={val < 0}><span>{statLabels[k]}</span><strong>{fmt(val)}</strong></div>
			{/each}
		</div>
	</section>
</div>

<style>
	.build section {
		margin-bottom: 1.2rem;
	}
	h3 {
		font-size: 0.95rem;
		text-transform: uppercase;
		letter-spacing: 0.04em;
		color: var(--muted);
		margin: 0 0 0.5rem;
	}
	.dmg-grid {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(130px, 1fr));
		gap: 8px;
	}
	.dmg-grid > div {
		background: var(--chip);
		border-radius: 8px;
		padding: 8px 10px;
		display: flex;
		flex-direction: column;
	}
	.label {
		font-size: 0.8rem;
		color: var(--muted);
	}
	.accent {
		color: var(--accent);
		font-size: 1.3rem;
	}
	ul {
		list-style: none;
		padding: 0;
		margin: 0;
	}
	.targets li {
		display: flex;
		justify-content: space-between;
		padding: 3px 0;
		border-bottom: 1px dashed var(--border);
	}
	.ok {
		color: var(--ok);
	}
	.ko {
		color: var(--ko);
	}
	.items li {
		padding: 8px 0;
		border-bottom: 1px solid var(--border);
	}
	.items li.unmet {
		background: color-mix(in srgb, var(--ko) 10%, transparent);
	}
	.item-head {
		display: flex;
		gap: 8px;
		align-items: baseline;
	}
	.slot {
		font-size: 0.75rem;
		color: var(--muted);
		min-width: 120px;
	}
	.name {
		font-weight: 600;
		flex: 1;
	}
	.lvl {
		font-size: 0.8rem;
		color: var(--muted);
	}
	.combo-total {
		display: flex;
		justify-content: space-between;
		align-items: baseline;
		margin-top: 0.6rem;
		padding-top: 0.5rem;
		border-top: 1px solid var(--border, #333);
		font-size: 1.1rem;
	}
	.damage h3 + .dmg-grid {
		margin-bottom: 0.6rem;
	}
	.rune {
		margin: 4px 0 0 128px;
		font-size: 0.85rem;
		color: var(--accent);
	}
	.item-stats {
		display: flex;
		flex-wrap: wrap;
		gap: 4px 12px;
		font-size: 0.82rem;
		margin-top: 4px;
	}
	.items .item-stats {
		margin-left: 128px;
	}
	.neg {
		color: var(--ko);
	}
	.warn {
		color: var(--ko);
		font-size: 0.8rem;
		margin-left: 128px;
	}
	.sets li {
		margin-bottom: 6px;
	}
	.totals {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(190px, 1fr));
		gap: 2px 16px;
		font-size: 0.88rem;
	}
	.totals div {
		display: flex;
		justify-content: space-between;
		border-bottom: 1px dotted var(--border);
		padding: 2px 0;
	}
	@media (max-width: 700px) {
		.rune,
		.items .item-stats,
		.warn {
			margin-left: 0;
		}
		.slot {
			min-width: 0;
		}
	}
</style>
