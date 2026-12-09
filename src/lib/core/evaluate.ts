/** Exact evaluation of a build: totals with set bonuses, conditions, targets and damage. */
import {
	allocationStats,
	allocationTotalCost,
	derivedStats,
	nakedStats,
	statPoints,
	type CharacterBase
} from './character';
import { checkDnf, parseCriteria, setBonusCount, setBonusLimit, toStatDnf } from './conditions';
import { comboDamage, type Combo, type ComboDamage, type RangeKind } from './damage';
import { setBonus } from './items';
import { expandTargets, type Target } from './query';
import { CHARACTERISTICS, addInto, type Characteristic, type StatKey, type StatVec } from './stats';
import type { ItemSet, ItemVariant } from './types';

export interface TargetReport {
	stat: StatKey;
	op: Target['op'];
	value: number;
	actual: number;
	met: boolean;
	source: number;
}

export interface BuildEvaluation {
	total: StatVec;
	setCounts: Array<{ set: ItemSet; count: number; bonus: StatVec }>;
	allocation: Partial<Record<Characteristic, number>>;
	pointsUsed: number;
	pointsAvailable: number;
	unmetConditions: number[]; // item ids
	targets: TargetReport[];
	damage?: ComboDamage;
}

export function evaluateBuild(
	variants: ItemVariant[],
	sets: Map<number, ItemSet>,
	character: CharacterBase,
	allocation: Partial<Record<Characteristic, number>>,
	targets: Target[],
	combo: Combo | undefined,
	range: RangeKind
): BuildEvaluation {
	const total: StatVec = {};
	const baseChars: StatVec = {};
	addInto(total, nakedStats(character.level, character.scrolls));
	addInto(total, allocationStats(allocation));
	for (const c of CHARACTERISTICS) baseChars[c] = total[c] ?? 0;

	const counts = new Map<number, Set<number>>();
	for (const v of variants) {
		addInto(total, v.stats);
		const sid = v.item.setId;
		if (sid !== undefined) {
			if (!counts.has(sid)) counts.set(sid, new Set());
			counts.get(sid)!.add(v.item.id);
		}
	}
	const setCounts: BuildEvaluation['setCounts'] = [];
	for (const [sid, ids] of counts) {
		const set = sets.get(sid);
		if (!set) continue;
		const bonus = setBonus(set, ids.size);
		addInto(total, bonus);
		setCounts.push({ set, count: ids.size, bonus });
	}
	addInto(total, derivedStats(total));

	const ctx = { level: character.level, breedId: character.breedId };
	const unmet: number[] = [];
	const bonusesWorn = setBonusCount([...counts.values()].map((ids) => ids.size));
	for (const v of variants) {
		const tree = parseCriteria(v.item.criteria);
		const dnf = toStatDnf(tree, ctx);
		const limit = setBonusLimit(tree);
		const ok =
			checkDnf(dnf, (stat, base) => (base ? (baseChars[stat] ?? 0) : (total[stat] ?? 0))) &&
			(limit === undefined || bonusesWorn <= limit);
		if (!ok && !unmet.includes(v.item.id)) unmet.push(v.item.id);
	}

	const reports: TargetReport[] = expandTargets(targets).map((t) => {
		const actual = total[t.stat] ?? 0;
		const met =
			t.op === '>=' ? actual >= t.value : t.op === '<=' ? actual <= t.value : actual === t.value;
		return { stat: t.stat, op: t.op, value: t.value, actual, met, source: t.source };
	});

	return {
		total,
		setCounts,
		allocation,
		pointsUsed: allocationTotalCost(allocation),
		pointsAvailable: statPoints(character.level),
		unmetConditions: unmet,
		targets: reports,
		damage: combo ? comboDamage(combo, total, { range }) : undefined
	};
}
