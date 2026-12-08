import type { CharacterBase } from './character';
import type { RangeKind } from './damage';
import { ELEMENT_RES_PCT, ELEMENT_RES_FIXED, ELEMENTS, type StatKey, type StatVec } from './stats';
import type { RollMode } from './types';
import type { ExoOffer } from './exo';

export type TargetOp = '>=' | '<=' | '=';
/** Pseudo-stats expanded into one target per element. */
export type TargetStat = StatKey | 'resPctAll' | 'resFixedAll';

export interface Target {
	stat: TargetStat;
	op: TargetOp;
	value: number;
	/** Importance when the targets cannot all be met (default 1). */
	weight?: number;
}

export type CritMode = 'expected' | 'normal' | 'critical';

export interface SolveQuery {
	character: CharacterBase;
	targets: Target[];
	/** Objective weight per point of stat (e.g. { vitality: 0.1, agility: 1 }). */
	weights: StatVec;
	/** Single spell to maximize (kept for old links; `combo` wins when set). */
	spellId?: number;
	/** Spells to maximize together, each with its number of casts. */
	combo?: Array<{ spellId: number; casts: number }>;
	/** Weight of one point of expected spell damage in the objective (default 1). */
	damageWeight?: number;
	range: RangeKind;
	critMode: CritMode;
	rollMode: RollMode;
	allowDracorunes: boolean;
	lockedItems: number[];
	excludedItems: number[];
	/** Number of alternative builds to compute after the best one. */
	alternatives: number;
	/**
	 * Set items below this level are ignored (set items cannot be pruned by dominance because of
	 * their set bonus, so low-level sets would otherwise bloat the model). Set-less items are
	 * always considered.
	 */
	minSetItemLevel?: number;
	/** Exos/overs the player can make; the solver places them (one per item). */
	exos?: ExoOffer[];
	/** Total time budget in seconds (the best build found so far is returned when it runs out). */
	timeLimit?: number;
}

export interface ExpandedTarget {
	stat: StatKey;
	op: TargetOp;
	value: number;
	weight: number;
	/** Index of the user target it comes from. */
	source: number;
}

export function expandTargets(targets: Target[]): ExpandedTarget[] {
	const out: ExpandedTarget[] = [];
	targets.forEach((t, i) => {
		const weight = t.weight ?? 1;
		if (t.stat === 'resPctAll' || t.stat === 'resFixedAll') {
			const map = t.stat === 'resPctAll' ? ELEMENT_RES_PCT : ELEMENT_RES_FIXED;
			for (const e of ELEMENTS) out.push({ stat: map[e], op: t.op, value: t.value, weight, source: i });
		} else out.push({ stat: t.stat, op: t.op, value: t.value, weight, source: i });
	});
	return out;
}

export function defaultQuery(): SolveQuery {
	return {
		character: {
			level: 200,
			breedId: 17,
			scrolls: true,
			allocation: {},
			autoAllocate: true
		},
		targets: [
			{ stat: 'ap', op: '>=', value: 12 },
			{ stat: 'mp', op: '>=', value: 6 }
		],
		weights: {},
		spellId: undefined,
		damageWeight: 1,
		range: 'ranged',
		critMode: 'expected',
		rollMode: 'max',
		allowDracorunes: true,
		lockedItems: [],
		excludedItems: [],
		alternatives: 2,
		exos: [],
		combo: [],
		timeLimit: 20
	};
}
