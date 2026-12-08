/**
 * Candidate generation: filters items, resolves rolls, expands Dracorune variants and removes
 * variants that can never be part of an optimal build (safe dominance pruning).
 */
import { parseCriteria, toStatDnf, type StatAtom } from './conditions';
import { damageStats } from './damage';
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
	type StatKey
} from './stats';
import { SLOT_CAPACITY, type GameData, type Item, type ItemSet, type ItemVariant, type Spell } from './types';

/** +1: more is always better, -1: less is always better, 0: both directions matter. */
export type Direction = 1 | -1 | 0;

export interface Candidate {
	variant: ItemVariant;
	dnf: StatAtom[][] | null;
	copies: number;
}

export interface Prepared {
	candidates: Candidate[];
	sets: Map<number, ItemSet>;
	spell?: Spell;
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
	spell: Spell | undefined,
	targets: ExpandedTarget[],
	dnfs: Iterable<StatAtom[][] | null>
): Map<StatKey, Direction> {
	const dirs = new Map<StatKey, Direction>();
	for (const [k, w] of Object.entries(query.weights)) {
		if (!w) continue;
		mergeDir(dirs, k as StatKey, w > 0 ? 1 : -1);
	}
	if (spell && (query.damageWeight ?? 1) !== 0) {
		for (const k of damageStats(spell, query.range)) mergeDir(dirs, k, 1);
	}
	for (const t of targets) mergeDir(dirs, t.stat, t.op === '>=' ? 1 : t.op === '<=' ? -1 : 0);
	for (const dnf of dnfs) {
		if (!dnf) continue;
		for (const clause of dnf)
			for (const a of clause) {
				if (a.base) continue; // base characteristics do not depend on items
				mergeDir(dirs, a.stat, a.op === '>' ? 1 : a.op === '<' ? -1 : 0);
			}
	}
	return dirs;
}

/** Which Dracorune variants are worth generating for these directions. */
export function variantFilterFor(dirs: Map<StatKey, Direction>): VariantFilter {
	const wants = (k: StatKey) => dirs.has(k);
	const elementTargets: MainElement[] = MAIN_ELEMENTS.filter(
		(e) => wants(ELEMENT_STAT[e]) || wants(ELEMENT_DAMAGE[e])
	);
	const resTargets: Element[] = ELEMENTS.filter(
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
		resTargets: resHarmful ? ELEMENTS : resTargets,
		ebene: wants('power') || wants('damage') || elemHarmful
	};
}

function isDominated(
	a: Candidate,
	b: Candidate,
	keys: StatKey[],
	dirs: Map<StatKey, Direction>,
	tieBreak: boolean
): boolean {
	let strictly = false;
	for (const k of keys) {
		const va = a.variant.stats[k] ?? 0;
		const vb = b.variant.stats[k] ?? 0;
		const d = dirs.get(k)!;
		if (d === 1) {
			if (va < vb) return false;
			if (va > vb) strictly = true;
		} else if (d === -1) {
			if (va > vb) return false;
			if (va < vb) strictly = true;
		} else if (va !== vb) return false;
	}
	return strictly || tieBreak;
}

/** "Free" items have no set and no condition, so they can always replace another one. */
function isFree(c: Candidate, locked: Set<number>) {
	return c.variant.item.setId === undefined && c.dnf === null && !locked.has(c.variant.item.id);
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
	dirs: Map<StatKey, Direction>,
	locked: Set<number>
): Candidate[] {
	const keys = [...dirs.keys()];
	const score = (c: Candidate) =>
		keys.reduce((acc, k) => acc + (dirs.get(k) || 0) * (c.variant.stats[k] ?? 0), 0);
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
			.map((c, i) => ({ c, i, s: score(c) }))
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
			if (same.some((o) => isDominated(o, c, keys, dirs, true))) continue;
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
				if (isDominated(f, c, keys, dirs, true)) {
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

export function prepare(data: GameData, query: SolveQuery): Prepared {
	const ch = query.character;
	const ctx = { level: ch.level, breedId: ch.breedId };
	const excluded = new Set(query.excludedItems);
	const locked = new Set(query.lockedItems);
	const spellData = query.spellId !== undefined ? data.spells.find((s) => s.id === query.spellId) : undefined;
	const spell = spellData ? spellAtLevel(spellData, ch.level) : undefined;
	const targets = expandTargets(query.targets);

	const base: Array<{ item: Item; dnf: StatAtom[][] | null }> = [];
	for (const item of data.items) {
		if (excluded.has(item.id) && !locked.has(item.id)) continue;
		if (item.level > ch.level && !locked.has(item.id)) continue;
		const dnf = toStatDnf(parseCriteria(item.criteria), ctx);
		if (dnf !== null && dnf.length === 0 && !locked.has(item.id)) continue; // wrong class etc.
		base.push({ item, dnf: dnf && dnf.length ? dnf : null });
	}

	const dirs = computeDirections(
		query,
		spell,
		targets,
		base.map((b) => b.dnf)
	);
	const filter = variantFilterFor(dirs);

	const all: Candidate[] = [];
	for (const { item, dnf } of base) {
		const stats = resolveItemStats(item, query.rollMode);
		const copies = maxCopies(item);
		all.push({ variant: { item, key: String(item.id), stats }, dnf, copies });
		if (query.allowDracorunes) {
			for (const v of dracoruneVariants(item, stats, filter)) all.push({ variant: v, dnf, copies });
		}
	}
	const kept = pruneDominated(all, dirs, locked);
	const sets = new Map(data.sets.map((s) => [s.id, s]));
	return {
		candidates: kept,
		sets,
		spell,
		targets,
		directions: dirs,
		removedByDominance: all.length - kept.length,
		totalVariants: all.length
	};
}
