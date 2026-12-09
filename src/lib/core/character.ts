import { CHARACTERISTICS, type Characteristic, type StatKey, type StatVec } from './stats';

export interface CharacterBase {
	level: number;
	breedId: number;
	/** Scrolls (+100 in each characteristic, the in-game maximum). */
	scrolls: boolean;
	/** Points spent manually; ignored when the solver allocates points itself. */
	allocation: Partial<Record<Characteristic, number>>;
	autoAllocate: boolean;
}

export const SCROLL_VALUE = 100;

/**
 * Stats the characteristics add on top of items (game rules, checked against DofusBook):
 * Tacle/Fuite +1 per 10 Agilité, Esquive and Retrait PA/PM +1 per 10 Sagesse, Prospection +1
 * per 10 Chance (each floored), Pods +5 per Force, Initiative +1 per Force, Intelligence,
 * Chance and Agilité.
 */
export interface DerivedStat {
	stat: StatKey;
	from: Characteristic;
	/** floor(from / div) when set, else from × mul. */
	div?: number;
	mul?: number;
}
export const DERIVED_STATS: DerivedStat[] = [
	{ stat: 'lock', from: 'agility', div: 10 },
	{ stat: 'dodge', from: 'agility', div: 10 },
	{ stat: 'apParry', from: 'wisdom', div: 10 },
	{ stat: 'mpParry', from: 'wisdom', div: 10 },
	{ stat: 'apReduction', from: 'wisdom', div: 10 },
	{ stat: 'mpReduction', from: 'wisdom', div: 10 },
	{ stat: 'prospecting', from: 'chance', div: 10 },
	{ stat: 'pods', from: 'strength', mul: 5 },
	{ stat: 'initiative', from: 'strength', mul: 1 },
	{ stat: 'initiative', from: 'intelligence', mul: 1 },
	{ stat: 'initiative', from: 'chance', mul: 1 },
	{ stat: 'initiative', from: 'agility', mul: 1 }
];

/** What the characteristics of `total` add (to add once, after items and set bonuses). */
export function derivedStats(total: StatVec): StatVec {
	const out: StatVec = {};
	for (const d of DERIVED_STATS) {
		const v = total[d.from] ?? 0;
		const add = d.div ? Math.floor(v / d.div) : v * (d.mul ?? 1);
		if (add) out[d.stat] = (out[d.stat] ?? 0) + add;
	}
	return out;
}

/** Characteristic points available: 5 per level after level 1. */
export function statPoints(level: number): number {
	return Math.max(0, (level - 1) * 5);
}

/**
 * Cost tiers for characteristic points: [upTo, costPerPoint]. Points beyond the last bound
 * cost the last price. Vitality is 1:1, Wisdom 3:1, other characteristics 1/2/3/4 per
 * 100 points.
 */
export const COST_TIERS: Record<Characteristic, Array<[number, number]>> = {
	vitality: [[Infinity, 1]],
	wisdom: [[Infinity, 3]],
	strength: [
		[100, 1],
		[200, 2],
		[300, 3],
		[Infinity, 4]
	],
	intelligence: [
		[100, 1],
		[200, 2],
		[300, 3],
		[Infinity, 4]
	],
	chance: [
		[100, 1],
		[200, 2],
		[300, 3],
		[Infinity, 4]
	],
	agility: [
		[100, 1],
		[200, 2],
		[300, 3],
		[Infinity, 4]
	]
};

/** Points needed to put `value` into a characteristic. */
export function allocationCost(c: Characteristic, value: number): number {
	let cost = 0;
	let prev = 0;
	for (const [upTo, price] of COST_TIERS[c]) {
		if (value <= prev) break;
		const n = Math.min(value, upTo) - prev;
		cost += n * price;
		prev = upTo;
	}
	return cost;
}

/** Highest value reachable in a characteristic with `points`. */
export function valueForPoints(c: Characteristic, points: number): number {
	let value = 0;
	let prev = 0;
	let left = points;
	for (const [upTo, price] of COST_TIERS[c]) {
		const room = upTo - prev;
		const n = Math.min(room, Math.floor(left / price));
		value += n;
		left -= n * price;
		if (n < room) break;
		prev = upTo;
	}
	return value;
}

/** Stats of the naked character (no items, no allocated points). */
export function nakedStats(level: number, scrolls: boolean): StatVec {
	const s: StatVec = {
		ap: level >= 100 ? 7 : 6,
		mp: 3,
		summons: 1,
		prospecting: 100,
		pods: 1000
	};
	if (scrolls) for (const c of CHARACTERISTICS) s[c] = (s[c] ?? 0) + SCROLL_VALUE;
	return s;
}

export function allocationStats(alloc: Partial<Record<Characteristic, number>>): StatVec {
	const s: StatVec = {};
	for (const c of CHARACTERISTICS) if (alloc[c]) s[c] = alloc[c];
	return s;
}

export function allocationTotalCost(alloc: Partial<Record<Characteristic, number>>): number {
	return CHARACTERISTICS.reduce((acc, c) => acc + allocationCost(c, alloc[c] ?? 0), 0);
}
