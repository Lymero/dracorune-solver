/**
 * Plain-text export of a build: the full detail (who wears which Dracorune and exo), to share it
 * in a chat or keep next to DofusBook.
 */
import type { SolvedBuild } from '#lib/core/solve.ts';
import { ELEMENTS, ELEMENT_RES_PCT, type StatKey } from '#lib/core/stats.ts';
import { SLOT_KINDS, type ItemVariant } from '#lib/core/types.ts';
import { elementLabels, runeLabels, slotLabels, statLabels, t, tr } from '#lib/i18n/index.ts';

const fmt = (n: number) => Math.round(n).toLocaleString('fr-FR');
const signed = (n: number) => (n > 0 ? '+' : '') + fmt(n);

function runeText(v: ItemVariant): string | undefined {
	if (!v.rune) return undefined;
	if (v.rune.rune === 'ebene') return runeLabels.ebene;
	return `${runeLabels[v.rune.rune]} (${elementLabels[v.rune.from!]} → ${elementLabels[v.rune.to!]})`;
}

/** Stats shown in the summary line, in this order, when not zero. */
const SUMMARY: StatKey[] = ['ap', 'mp', 'range', 'vitality', 'strength', 'intelligence', 'chance', 'agility', 'power', 'crit', 'summons'];

export function buildToText(build: SolvedBuild, opts: { title: string; link?: string }): string {
	const lines: string[] = [opts.title, ''];
	const sorted = [...build.variants].sort(
		(a, b) => SLOT_KINDS.indexOf(a.item.slot) - SLOT_KINDS.indexOf(b.item.slot) || a.item.id - b.item.id
	);
	for (const v of sorted) {
		const extra = [runeText(v), v.exo ? `${t.exoTag} ${signed(v.exo.value)} ${statLabels[v.exo.stat]}` : undefined].filter(Boolean);
		lines.push(`${slotLabels[v.item.slot]} : ${tr(v.item.name)} (niv. ${v.item.level})${extra.length ? ' — ' + extra.join(' — ') : ''}`);
	}
	const ev = build.evaluation;
	const points = Object.entries(ev.allocation)
		.filter(([, n]) => n)
		.map(([c, n]) => `${fmt(n!)} ${statLabels[c as StatKey]}`);
	if (points.length) lines.push('', `${t.pointsLine} : ${points.join(', ')}`);
	const total = SUMMARY.filter((k) => ev.total[k]).map((k) => `${fmt(ev.total[k]!)} ${statLabels[k]}`);
	lines.push(`${t.totalLine} : ${total.join(', ')}`);
	const res = ELEMENTS.map((e) => ELEMENT_RES_PCT[e]).map((k) => `${fmt(ev.total[k] ?? 0)} ${statLabels[k]}`);
	lines.push(`${t.resLine} : ${res.join(', ')}`);
	if (ev.damage) {
		const parts = ev.damage.spells.map((d) => `${tr(d.spell.name)}${d.casts > 1 ? ` × ${d.casts}` : ''} ${fmt(d.result.expected * d.casts)}`);
		lines.push(`${t.damage} : ${parts.join(', ')}${ev.damage.spells.length > 1 ? ` — ${t.comboTotal} ${fmt(ev.damage.expected)}` : ''}`);
	}
	if (opts.link) lines.push('', opts.link);
	return lines.join('\n');
}
