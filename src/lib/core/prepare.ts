/**
 * Candidate generation: filters items, resolves rolls, expands Dracorune variants and removes
 * variants that can never be part of an optimal build (safe dominance pruning).
 */
import { DERIVED_STATS } from './character';
import { parseCriteria, setBonusLimit, toStatDnf, type StatAtom } from './conditions';
import { comboDamageStats, comboLinear, critLevels, type Combo, type CritLevel } from './damage';
import { dracoruneVariants, type VariantFilter } from './dracorune';
import { maxCopies, resolveItemStats } from './items';
import { spellAtLevel } from './spells';
import { expandTargets, type ExpandedTarget, type SolveQuery } from './query';
import {
	ELEMENT_DAMAGE,
	ELEMENT_RES_FIXED,
	ELEMENT_RES_PCT,
	ELEMENT_STAT,
	ELEMENTS,
	MAIN_ELEMENTS,
	type Element,
	type MainElement,
	type StatKey,
	type StatVec
} from './stats';
import { SLOT_CAPACITY, type GameData, type Item, type ItemSet, type ItemVariant, type Spell } from './types';

/** +1: more is always better, -1: less is always better, 0: both directions matter. */
export type Direction = 1 | -1 | 0;

export interface Candidate {
	variant: ItemVariant;
	dnf: StatAtom[][] | null;
	copies: number;
	/** Most set bonuses the item allows when worn ("Bonus de panoplies < 2"). */
	maxSetBonus?: number;
}

export type { CritLevel } from './damage';
export { critLevels } from './damage';

export interface Prepared {
	candidates: Candidate[];
	levels: CritLevel[];
	sets: Map<number, ItemSet>;
	/** Spells whose damage is maximized (with their casts); undefined when none. */
	combo?: Combo;
	targets: ExpandedTarget[];
	/** Stats that matter for the objective/targets/conditions, with their direction. */
	directions: Map<StatKey, Direction>;
	removedByDominance: number;
	totalVariants: number;
}

function mergeDir(map: Map<StatKey, Direction>, k: StatKey, d: Direction) {
	const prev = map.get(k);
	if (prev === undefined) map.set(k, d);
	else if (prev !== d) map.set(k, 0);
}

export function computeDirections(
	query: SolveQuery,
	combo: Combo | undefined,
	targets: ExpandedTarget[],
	dnfs: Iterable<StatAtom[][] | null>
): Map<StatKey, Direction> {
	const dirs = new Map<StatKey, Direction>();
	for (const [k, w] of Object.entries(query.weights)) {
		if (!w) continue;
		mergeDir(dirs, k as StatKey, w > 0 ? 1 : -1);
	}
	if (combo && (query.damageWeight ?? 1) !== 0) {
		for (const k of comboDamageStats(combo, query.range)) mergeDir(dirs, k, 1);
	}
	for (const t of targets) mergeDir(dirs, t.stat, t.op === '>=' ? 1 : t.op === '<=' ? -1 : 0);
	// Item conditions: "more" helps satisfy ">" conditions. "<" conditions are only common for
	// PA/PM (CP<12, CM<6); for other stats they are so rare (a handful of items) that letting
	// them block dominance pruning would cost far more than it could ever gain. The model still
	// enforces every condition exactly; this only affects which variants are pruned upfront.
	for (const dnf of dnfs) {
		if (!dnf) continue;
		for (const clause of dnf)
			for (const a of clause) {
				if (a.base) continue; // base characteristics do not depend on items
				if (a.op === '>') mergeDir(dirs, a.stat, 1);
				else if (a.stat === 'ap' || a.stat === 'mp') mergeDir(dirs, a.stat, a.op === '<' ? -1 : 0);
			}
	}
	// Tacle comes partly from Agilité, etc.: a characteristic matters when what it adds does.
	for (const d of DERIVED_STATS) {
		const dir = dirs.get(d.stat);
		if (dir !== undefined) mergeDir(dirs, d.from, dir);
	}
	return dirs;
}

/**
 * What dominance pruning must preserve: the value of every objective the model may use, and
 * every stat used in a constraint.
 */
export function dominanceSpec(
	query: SolveQuery,
	combo: Combo | undefined,
	targets: ExpandedTarget[],
	levels: CritLevel[],
	dnfs: Array<StatAtom[][] | null>
): DominanceSpec {
	const objectives: StatVec[] = [];
	const dw = query.damageWeight ?? 1;
	// a weight on Tacle is also a weight on Agilité (1/10), etc.
	const expanded: StatVec = { ...query.weights };
	for (const d of DERIVED_STATS) {
		const w = query.weights[d.stat];
		if (w) expanded[d.from] = (expanded[d.from] ?? 0) + w * (d.div ? 1 / d.div : (d.mul ?? 1));
	}
	const weights = Object.entries(expanded).filter(([, w]) => w);
	if (combo && dw) {
		for (const l of levels) {
			const coef: StatVec = {};
			for (const [k, v] of Object.entries(comboLinear(combo, l).coef))
				coef[k as StatKey] = (coef[k as StatKey] ?? 0) + dw * (v ?? 0);
			for (const [k, w] of weights) coef[k as StatKey] = (coef[k as StatKey] ?? 0) + (w ?? 0);
			objectives.push(coef);
		}
	} else if (weights.length) {
		objectives.push(Object.fromEntries(weights) as StatVec);
	}
	// Conditions of other items (CA>299, …) are deliberately NOT dimensions here, except PA/PM:
	// they would forbid pruning any elemental Dracorune variant and multiply the model size.
	// The model still enforces every condition, so builds stay valid; in rare cases a variant
	// that would only have helped meet another item's condition is pruned.
	const apMpConditions = dnfs.map((d) => d && d.map((cl) => cl.filter((a) => a.stat === 'ap' || a.stat === 'mp')));
	const noObjective: SolveQuery = { ...query, weights: {}, damageWeight: 0 };
	const dims = computeDirections(noObjective, undefined, targets, apMpConditions);
	if (combo && dw) {
		mergeDir(dims, 'spellDmgPct', 1);
		if (combo.some(({ spell }) => spell.weapon)) mergeDir(dims, 'weaponDmgPct', 1);
		mergeDir(dims, query.range === 'melee' ? 'meleeDmgPct' : 'rangedDmgPct', 1);
	}
	if (levels.some((l) => (l.critMin ?? 0) > 0)) mergeDir(dims, 'crit', 1);
	return { objectives, dims };
}

/** Which Dracorune variants are worth generating for these directions. */
export function variantFilterFor(dirs: Map<StatKey, Direction>): VariantFilter {
	const wants = (k: StatKey) => dirs.has(k);
	const elementTargets: MainElement[] = MAIN_ELEMENTS.filter(
		(e) => wants(ELEMENT_STAT[e]) || wants(ELEMENT_DAMAGE[e])
	);
	const resTargets: Element[] = MAIN_ELEMENTS.filter(
		(e) => wants(ELEMENT_RES_PCT[e]) || wants(ELEMENT_RES_FIXED[e])
	);
	// Converting away from an element matters when that element is unwanted too, but a
	// conversion into an irrelevant element is equivalent to dropping the line, which is never
	// better than the best relevant conversion unless the source is harmful (direction -1).
	const harmful = (keys: StatKey[]) => keys.some((k) => dirs.has(k) && dirs.get(k) !== 1);
	const elemHarmful = harmful(
		MAIN_ELEMENTS.flatMap((e) => [ELEMENT_STAT[e], ELEMENT_DAMAGE[e]]).concat(['neutralDamage'])
	);
	const resHarmful = harmful(ELEMENTS.flatMap((e) => [ELEMENT_RES_PCT[e], ELEMENT_RES_FIXED[e]]));
	return {
		elementTargets: elemHarmful ? MAIN_ELEMENTS : elementTargets,
		resTargets: resHarmful ? [...MAIN_ELEMENTS] : resTargets,
		ebene: wants('power') || wants('damage') || elemHarmful
	};
}

/**
 * Dominance signature of a candidate. `ge` entries must be >= to dominate (objective values
 * and stats where more is better, negated stats where less is better); `eq` entries must be
 * equal (stats where both directions matter).
 */
interface Signature {
	ge: number[];
	eq: number[];
	sum: number;
}

export interface DominanceSpec {
	/** Linear objectives the model may use (one per crit level), as coefficients per stat. */
	objectives: StatVec[];
	/** Stats that appear in constraints (targets, conditions, crit, multipliers). */
	dims: Map<StatKey, Direction>;
}

function signature(c: Candidate, spec: DominanceSpec): Signature {
	const st = c.variant.stats;
	const ge: number[] = [];
	const eq: number[] = [];
	for (const obj of spec.objectives) {
		let v = 0;
		for (const k in obj) v += (obj[k as StatKey] ?? 0) * (st[k as StatKey] ?? 0);
		ge.push(v);
	}
	for (const [k, d] of spec.dims) {
		const v = st[k] ?? 0;
		if (d === 0) eq.push(v);
		else ge.push(d * v);
	}
	return { ge, eq, sum: ge.reduce((x, y) => x + y, 0) };
}

function isDominated(a: Signature, b: Signature, tieBreak: boolean): boolean {
	let strictly = false;
	for (let i = 0; i < a.eq.length; i++) if (a.eq[i] !== b.eq[i]) return false;
	for (let i = 0; i < a.ge.length; i++) {
		if (a.ge[i] < b.ge[i] - 1e-9) return false;
		if (a.ge[i] > b.ge[i] + 1e-9) strictly = true;
	}
	return strictly || tieBreak;
}

/** "Free" items have no set and no condition, so they can always replace another one. */
function isFree(c: Candidate, locked: Set<number>) {
	return (
		c.variant.item.setId === undefined && c.dnf === null && c.maxSetBonus === undefined && !locked.has(c.variant.item.id)
	);
}

function canReplace(a: Candidate, b: Candidate): boolean {
	const ia = a.variant.item;
	const ib = b.variant.item;
	if (ia.twoHanded && !ib.twoHanded) return false;
	if (ia.prysmaradite && !ib.prysmaradite) return false;
	return true;
}

export function pruneDominated(
	cands: Candidate[],
	spec: DominanceSpec,
	locked: Set<number>
): Candidate[] {
	const sigs = new Map<Candidate, Signature>(cands.map((c) => [c, signature(c, spec)]));
	const bySlot = new Map<string, Candidate[]>();
	for (const c of cands) {
		const s = c.variant.item.slot;
		if (!bySlot.has(s)) bySlot.set(s, []);
		bySlot.get(s)!.push(c);
	}
	const out: Candidate[] = [];
	for (const [slot, list] of bySlot) {
		const cap = SLOT_CAPACITY[slot as keyof typeof SLOT_CAPACITY];
		const sorted = list
			.map((c, i) => ({ c, i, s: sigs.get(c)!.sum }))
			.sort((x, y) => y.s - x.s || x.i - y.i);
		const keptFree: Candidate[] = [];
		const keptSameItem = new Map<number, Candidate[]>();
		for (const { c } of sorted) {
			const id = c.variant.item.id;
			if (locked.has(id)) {
				out.push(c);
				continue;
			}
			// 1) dominated by another variant of the same item (same set, same conditions)
			const same = keptSameItem.get(id) ?? [];
			if (same.some((o) => isDominated(sigs.get(o)!, sigs.get(c)!, true))) continue;
			// 2) dominated by enough free items to fill the slot. Set items are never pruned this
			//    way because their set bonus is not part of their own stats.
			let capacity = 0;
			if (c.variant.item.setId !== undefined) {
				out.push(c);
				same.push(c);
				keptSameItem.set(id, same);
				continue;
			}
			const seen = new Set<number>();
			for (const f of keptFree) {
				if (seen.has(f.variant.item.id) || !canReplace(f, c)) continue;
				if (isDominated(sigs.get(f)!, sigs.get(c)!, true)) {
					seen.add(f.variant.item.id);
					capacity += f.copies;
					if (capacity >= cap) break;
				}
			}
			if (capacity >= cap) continue;
			out.push(c);
			same.push(c);
			keptSameItem.set(id, same);
			if (isFree(c, locked)) keptFree.push(c);
		}
	}
	return out;
}

/** The spells to maximize: query.combo, or query.spellId cast once. Unknown spells are skipped. */
export function resolveCombo(data: GameData, query: SolveQuery): Combo | undefined {
	const wanted = query.combo?.length
		? query.combo.filter((e) => e.casts > 0)
		: query.spellId !== undefined
			? [{ spellId: query.spellId, casts: 1 }]
			: [];
	const combo: Combo = [];
	for (const { spellId, casts } of wanted) {
		const sd = data.spells.find((s) => s.id === spellId);
		const spell = sd ? spellAtLevel(sd, query.character.level) : undefined;
		if (!spell) continue;
		// the same spell twice in the list is one entry with more casts
		const same = combo.find((c) => c.spell.id === spell.id);
		if (same) same.casts += casts;
		else combo.push({ spell, casts });
	}
	return combo.length ? combo : undefined;
}

/** True when the query asks for spell damage. */
export const wantsDamage = (query: SolveQuery) =>
	!!(query.combo?.some((e) => e.casts > 0) || query.spellId !== undefined);

export function prepare(data: GameData, query: SolveQuery): Prepared {
	const ch = query.character;
	const ctx = { level: ch.level, breedId: ch.breedId };
	const excluded = new Set(query.excludedItems);
	const locked = new Set(query.lockedItems);
	const combo = resolveCombo(data, query);
	const targets = expandTargets(query.targets);

	const base: Array<{ item: Item; dnf: StatAtom[][] | null; maxSetBonus?: number }> = [];
	for (const item of data.items) {
		if (excluded.has(item.id) && !locked.has(item.id)) continue;
		if (item.level > ch.level && !locked.has(item.id)) continue;
		if (item.setId !== undefined && item.level < (query.minSetItemLevel ?? 0) && !locked.has(item.id)) continue;
		const tree = parseCriteria(item.criteria);
		const dnf = toStatDnf(tree, ctx);
		if (dnf !== null && dnf.length === 0 && !locked.has(item.id)) continue; // wrong class etc.
		base.push({ item, dnf: dnf && dnf.length ? dnf : null, maxSetBonus: setBonusLimit(tree) });
	}

	const dirs = computeDirections(
		query,
		combo,
		targets,
		base.map((b) => b.dnf)
	);
	const filter = variantFilterFor(dirs);

	const all: Candidate[] = [];
	for (const { item, dnf, maxSetBonus } of base) {
		const stats = resolveItemStats(item, query.rollMode);
		const copies = maxCopies(item);
		all.push({ variant: { item, key: String(item.id), stats }, dnf, copies, maxSetBonus });
		if (query.allowDracorunes) {
			for (const v of dracoruneVariants(item, stats, filter)) all.push({ variant: v, dnf, copies, maxSetBonus });
		}
	}
	// Critique a target already requires: crit chances are estimated from at least that.
	const critFloor = Math.max(0, ...targets.filter((t) => t.stat === 'crit' && t.op !== '<=').map((t) => t.value));
	const levels = critLevels(combo, query.critMode, critFloor, query.critStep ? { step: query.critStep, max: 40 } : undefined);
	const kept = pruneDominated(all, dominanceSpec(query, combo, targets, levels, base.map((b) => b.dnf)), locked);
	const sets = new Map(data.sets.map((s) => [s.id, s]));
	return {
		candidates: kept,
		levels,
		sets,
		combo,
		targets,
		directions: dirs,
		removedByDominance: all.length - kept.length,
		totalVariants: all.length
	};
}
