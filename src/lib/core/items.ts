import type { StatVec } from './stats';
import type { Item, ItemSet, RollMode, StatLine } from './types';

export function rollLine(line: StatLine, mode: RollMode): number {
	const lo = Math.min(line.min, line.max);
	const hi = Math.max(line.min, line.max);
	// "max" = the most favourable roll: highest bonus, smallest malus.
	if (mode === 'max') return hi;
	if (mode === 'min') return lo;
	return Math.floor((lo + hi) / 2);
}

export function resolveItemStats(item: Item, mode: RollMode): StatVec {
	const out: StatVec = {};
	for (const l of item.lines) {
		const v = rollLine(l, mode);
		if (v === 0) continue;
		const next = (out[l.stat] ?? 0) + v;
		if (next === 0) delete out[l.stat];
		else out[l.stat] = next;
	}
	return out;
}

/** Set bonus for k worn items of the set (bonuses are not cumulative across thresholds). */
export function setBonus(set: ItemSet, count: number): StatVec {
	if (count <= 0) return {};
	const idx = Math.min(count, set.bonuses.length - 1);
	return set.bonuses[idx] ?? {};
}

/** Two copies of the same ring are allowed only if the ring is not part of a set. */
export function maxCopies(item: Item): number {
	return item.slot === 'ring' && item.setId === undefined ? 2 : 1;
}
