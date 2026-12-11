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
	/** Finer crit search: try a crit level every `critStep` % (slower; default: 25 % steps, at most 6 levels). */
	critStep?: number;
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

/** A real number (an emptied number field gives null or '', which Number() turns into 0). */
const isNum = (v: unknown) => v !== null && v !== '' && v !== undefined && Number.isFinite(Number(v));
const num = (v: unknown, def: number, min: number, max: number) =>
	isNum(v) ? Math.min(max, Math.max(min, Number(v))) : def;
const int = (v: unknown, def: number, min: number, max: number) => Math.round(num(v, def, min, max));
const list = <T>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);

/**
 * Makes any query safe to solve: fills missing fields (old or hand-edited links), clamps
 * numbers (an emptied number field is null) and drops incomplete rows.
 */
export function sanitizeQuery(raw: Partial<SolveQuery> | null | undefined): SolveQuery {
	const d = defaultQuery();
	const q = { ...d, ...(raw ?? {}) } as SolveQuery;
	const ch = { ...d.character, ...(raw?.character ?? {}) };
	ch.level = int(ch.level, 200, 1, 200);
	ch.breedId = int(ch.breedId, d.character.breedId, 1, 1000);
	ch.allocation = ch.allocation && typeof ch.allocation === 'object' ? ch.allocation : {};
	for (const [k, v] of Object.entries(ch.allocation)) (ch.allocation as Record<string, number>)[k] = int(v, 0, 0, 2000);
	const combo = list<{ spellId: number; casts: number }>(raw?.combo)
		.filter((e) => e && isNum(e.spellId))
		.map((e) => ({ spellId: Number(e.spellId), casts: int(e.casts, 1, 1, 50) }));
	if (!combo.length && raw?.spellId !== undefined && raw.spellId !== null) combo.push({ spellId: Number(raw.spellId), casts: 1 });
	return {
		...q,
		character: ch,
		targets: list<Target>(raw?.targets ?? d.targets)
			.filter((t) => t && t.stat && isNum(t.value))
			.map((t) => ({ ...t, value: Number(t.value), weight: t.weight === undefined || t.weight === null ? undefined : num(t.weight, 1, 0, 100) })),
		weights: Object.fromEntries(
			Object.entries(q.weights ?? {}).filter(([, w]) => isNum(w) && Number(w) !== 0).map(([k, w]) => [k, Number(w)])
		),
		spellId: undefined,
		combo,
		damageWeight: num(q.damageWeight, 1, -1000, 1000),
		lockedItems: list<number>(q.lockedItems).filter(isNum),
		excludedItems: list<number>(q.excludedItems).filter(isNum),
		exos: list<ExoOffer>(q.exos)
			.filter((e) => e && e.stat && isNum(e.value) && Number(e.value) !== 0)
			.map((e) => ({ stat: e.stat, value: Number(e.value), count: int(e.count, 1, 1, 15) })),
		alternatives: int(q.alternatives, 2, 0, 5),
		critStep: isNum(q.critStep) && Number(q.critStep) > 0 ? int(q.critStep, 5, 1, 25) : undefined,
		timeLimit: int(q.timeLimit, 20, 3, 3600)
	};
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
