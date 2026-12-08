/**
 * Exos and overs: extra stat lines added by forgemagie that the player can provide
 * ("+1 PA", "+1 PO", "+4 % Critique", …). One per item. The solver decides which items get them.
 */
import type { StatKey } from './stats';
import type { Item, ItemVariant } from './types';

export interface ExoOffer {
	stat: StatKey;
	value: number;
	/** How many of these the player can make. */
	count: number;
}

/** True exos: only possible on an item that has no line of that stat at all. */
export const EXO_ONLY_STATS: readonly StatKey[] = ['ap', 'mp', 'range', 'summons'];

/** Most distinct exo kinds handled at once (the model has one constraint per subset of kinds). */
export const MAX_EXO_KINDS = 6;

/** Items that can be forgemaged: not Dofus/trophies/prysmaradites, pets/mounts or shields. */
export function canExo(item: Item): boolean {
	return item.slot !== 'dofus' && item.slot !== 'pet' && item.slot !== 'shield' && !item.prysmaradite;
}

export function exoEligible(item: Item, stat: StatKey): boolean {
	if (!canExo(item)) return false;
	if (EXO_ONLY_STATS.includes(stat)) return !item.lines.some((l) => l.stat === stat);
	return true;
}

/** Merges duplicates, drops empty lines and keeps at most MAX_EXO_KINDS kinds. */
export function normalizeExos(exos: ExoOffer[] | undefined): ExoOffer[] {
	const byKey = new Map<string, ExoOffer>();
	for (const e of exos ?? []) {
		const count = Math.floor(e.count);
		if (!e.value || !(count > 0)) continue;
		const key = `${e.stat}:${e.value}`;
		const cur = byKey.get(key);
		if (cur) cur.count += count;
		else byKey.set(key, { stat: e.stat, value: e.value, count });
	}
	return [...byKey.values()].slice(0, MAX_EXO_KINDS);
}

/**
 * Places counts[j] exos of kind j on the worn items (one per item, eligible items only), by
 * bipartite matching. The model guarantees a placement exists (Hall's condition); if one can't
 * be completed, the remaining exos are left out.
 */
export function assignExos(variants: ItemVariant[], exos: ExoOffer[], counts: number[]): ItemVariant[] {
	const units: number[] = [];
	exos.forEach((_, j) => {
		for (let k = 0; k < (counts[j] ?? 0); k++) units.push(j);
	});
	const owner: Array<number | undefined> = variants.map(() => undefined); // item -> unit
	const tryUnit = (u: number, seen: Set<number>): boolean => {
		const e = exos[units[u]];
		for (let i = 0; i < variants.length; i++) {
			if (seen.has(i) || variants[i].exo || !exoEligible(variants[i].item, e.stat)) continue;
			seen.add(i);
			const prev = owner[i];
			if (prev === undefined || tryUnit(prev, seen)) {
				owner[i] = u;
				return true;
			}
		}
		return false;
	};
	units.forEach((_, u) => tryUnit(u, new Set()));
	return variants.map((v, i) => {
		const u = owner[i];
		if (u === undefined) return v;
		const e = exos[units[u]];
		return {
			...v,
			key: `${v.key}+exo:${e.stat}:${e.value}`,
			exo: { stat: e.stat, value: e.value },
			stats: { ...v.stats, [e.stat]: (v.stats[e.stat] ?? 0) + e.value }
		};
	});
}
