/**
 * Integer program for one solve.
 *
 * Variables
 *   x{i}      number of copies of candidate variant i (0/1, or 0..2 for set-less rings)
 *   y{s}_{k}  1 if exactly k items of set s are worn
 *   z{n}      1 if the conditions (one OR-clause) of an item are enforced
 *   a_{c}_{t} characteristic points bought in cost tier t (when auto-allocating)
 *   s_{stat}  total value of a stat (free variable, defined by an equality)
 *   p{n}      slack of a soft target (closest-match mode)
 *
 * Spell damage is linear in stats for a fixed crit chance c. The % multipliers (Dommages sorts,
 * distance/mêlée) are linearized around the previous solution (first-order Taylor), which the
 * orchestrator iterates; final builds are always re-evaluated with the exact formula.
 */
import { COST_TIERS, nakedStats, statPoints, valueForPoints } from './character';
import { expectedDamageLinear, type LinearExpr } from './damage';
import { LpBuilder, type Term } from './lp';
import type { Prepared } from './prepare';
import type { SolveQuery } from './query';
import { CHARACTERISTICS, type Characteristic, type StatKey, type StatVec } from './stats';
import { SLOT_CAPACITY, type SlotKind } from './types';

export interface TaylorPoint {
	/** Expected damage before multipliers at the linearization point. */
	E0: number;
	/** % Dommages sorts at the point. */
	m1: number;
	/** % Dommages distance or mêlée at the point. */
	m2: number;
}

export interface ModelOptions {
	/** Crit chance (0..1) used in the damage objective. */
	critLevel: number;
	/** Minimum value of the Critique stat (to guarantee critLevel). */
	critMin?: number;
	taylor: TaylorPoint;
	mode: 'hard' | 'minPenalty' | 'penaltyCapped';
	penaltyCap?: number;
	/** Previous solutions to exclude: lists of [varName, value]. */
	cuts?: Array<Array<[string, number]>>;
}

export interface BuiltModel {
	lp: string;
	xVars: Array<{ name: string; cand: number }>;
	allocVars: Array<{ name: string; char: Characteristic }>;
	penaltyVars: Array<{ name: string; target: number }>;
	damageExpr?: LinearExpr;
	objectiveConstant: number;
}

const statVar = (k: StatKey) => `s_${k}`;

export function modelStats(prep: Prepared): StatKey[] {
	return [...prep.directions.keys()];
}

/** Rough lower/upper bounds of each stat, for big-M constants. */
function statBounds(prep: Prepared, query: SolveQuery, stats: StatKey[]) {
	const naked = nakedStats(query.character.level, query.character.scrolls);
	const points = statPoints(query.character.level);
	const bySlot = new Map<SlotKind, { hi: StatVec; lo: StatVec }>();
	for (const c of prep.candidates) {
		const slot = c.variant.item.slot;
		if (!bySlot.has(slot)) bySlot.set(slot, { hi: {}, lo: {} });
		const b = bySlot.get(slot)!;
		for (const k of stats) {
			const v = c.variant.stats[k] ?? 0;
			if (v > (b.hi[k] ?? 0)) b.hi[k] = v;
			if (v < (b.lo[k] ?? 0)) b.lo[k] = v;
		}
	}
	const ub: StatVec = {};
	const lb: StatVec = {};
	for (const k of stats) {
		let hi = naked[k] ?? 0;
		let lo = naked[k] ?? 0;
		if ((CHARACTERISTICS as readonly string[]).includes(k)) {
			hi += query.character.autoAllocate
				? valueForPoints(k as Characteristic, points)
				: (query.character.allocation[k as Characteristic] ?? 0);
			if (!query.character.autoAllocate) lo += query.character.allocation[k as Characteristic] ?? 0;
		}
		for (const [slot, b] of bySlot) {
			hi += SLOT_CAPACITY[slot] * (b.hi[k] ?? 0);
			lo += SLOT_CAPACITY[slot] * (b.lo[k] ?? 0);
		}
		for (const set of prep.sets.values()) {
			let shi = 0;
			let slo = 0;
			for (const bonus of set.bonuses) {
				shi = Math.max(shi, bonus[k] ?? 0);
				slo = Math.min(slo, bonus[k] ?? 0);
			}
			hi += shi;
			lo += slo;
		}
		ub[k] = hi;
		lb[k] = lo;
	}
	return { ub, lb };
}

export function buildModel(prep: Prepared, query: SolveQuery, opts: ModelOptions): BuiltModel {
	const lp = new LpBuilder();
	const stats = modelStats(prep);
	const statSet = new Set(stats);
	const naked = nakedStats(query.character.level, query.character.scrolls);
	const ch = query.character;

	// --- item variables
	const xVars: BuiltModel['xVars'] = [];
	const byItem = new Map<number, number[]>();
	prep.candidates.forEach((c, i) => {
		const name = `x${i}`;
		if (c.copies > 1) lp.addVar(name, 'integer', 0, c.copies);
		else lp.addVar(name, 'binary');
		xVars.push({ name, cand: i });
		const id = c.variant.item.id;
		if (!byItem.has(id)) byItem.set(id, []);
		byItem.get(id)!.push(i);
	});

	// --- stat variables (defined first so constraints can reference them)
	for (const k of stats) lp.addVar(statVar(k), 'continuous', -Infinity, Infinity);
	const statTerms = new Map<StatKey, Term[]>(stats.map((k) => [k, [[1, statVar(k)]]]));
	const statConst = new Map<StatKey, number>(stats.map((k) => [k, naked[k] ?? 0]));

	prep.candidates.forEach((c, i) => {
		for (const [k, v] of Object.entries(c.variant.stats)) {
			if (!v || !statSet.has(k as StatKey)) continue;
			statTerms.get(k as StatKey)!.push([-v, `x${i}`]);
		}
	});

	// --- characteristic points
	const allocVars: BuiltModel['allocVars'] = [];
	const baseTerms = new Map<Characteristic, Term[]>();
	const baseConst = new Map<Characteristic, number>();
	for (const c of CHARACTERISTICS) {
		baseConst.set(c, naked[c] ?? 0);
		baseTerms.set(c, []);
	}
	if (ch.autoAllocate) {
		const costTerms: Term[] = [];
		for (const c of CHARACTERISTICS) {
			if (!statSet.has(c)) continue;
			let prev = 0;
			COST_TIERS[c].forEach(([upTo, price], t) => {
				const name = `a_${c}_${t}`;
				lp.addVar(name, 'integer', 0, upTo === Infinity ? Infinity : upTo - prev);
				allocVars.push({ name, char: c });
				costTerms.push([price, name]);
				statTerms.get(c)!.push([-1, name]);
				baseTerms.get(c)!.push([1, name]);
				prev = upTo;
			});
		}
		if (costTerms.length) lp.addConstraint(costTerms, '<=', statPoints(ch.level), 'pts');
	} else {
		for (const c of CHARACTERISTICS) {
			const v = ch.allocation[c] ?? 0;
			baseConst.set(c, (baseConst.get(c) ?? 0) + v);
			if (statSet.has(c)) statConst.set(c, (statConst.get(c) ?? 0) + v);
		}
	}

	// --- sets
	let yCount = 0;
	for (const [sid, set] of prep.sets) {
		const members = new Map<number, number[]>(); // item id -> candidate indices
		prep.candidates.forEach((c, i) => {
			if (c.variant.item.setId !== sid) return;
			const id = c.variant.item.id;
			if (!members.has(id)) members.set(id, []);
			members.get(id)!.push(i);
		});
		if (members.size < 2) continue;
		const maxK = Math.min(members.size, set.bonuses.length - 1);
		const relevant = set.bonuses.some((b, k) => k <= maxK && Object.keys(b).some((s) => statSet.has(s as StatKey)));
		if (!relevant) continue;
		const s = yCount++;
		const one: Term[] = [];
		const count: Term[] = [];
		for (let k = 0; k <= members.size; k++) {
			const name = `y${s}_${k}`;
			lp.addVar(name, 'binary');
			one.push([1, name]);
			count.push([k, name]);
			const bonus = set.bonuses[Math.min(k, set.bonuses.length - 1)] ?? {};
			if (k === 0) continue;
			for (const [st, v] of Object.entries(bonus)) {
				if (v && statSet.has(st as StatKey)) statTerms.get(st as StatKey)!.push([-v, name]);
			}
		}
		lp.addConstraint(one, '=', 1, 'set');
		for (const idx of members.values()) for (const i of idx) count.push([-1, `x${i}`]);
		lp.addConstraint(count, '=', 0, 'set');
	}

	// --- stat definitions
	for (const k of stats) lp.addConstraint(statTerms.get(k)!, '=', statConst.get(k)!, 'st');

	// --- slots, copies, special rules
	const slots = new Map<SlotKind, Term[]>();
	const twoHandedOrShield: Term[] = [];
	const prysma: Term[] = [];
	prep.candidates.forEach((c, i) => {
		const it = c.variant.item;
		if (!slots.has(it.slot)) slots.set(it.slot, []);
		slots.get(it.slot)!.push([1, `x${i}`]);
		if (it.twoHanded || it.slot === 'shield') twoHandedOrShield.push([1, `x${i}`]);
		if (it.prysmaradite) prysma.push([1, `x${i}`]);
	});
	for (const [slot, terms] of slots) lp.addConstraint(terms, '<=', SLOT_CAPACITY[slot], 'slot');
	if (twoHandedOrShield.some(([, n]) => prep.candidates[Number(n.slice(1))].variant.item.twoHanded))
		lp.addConstraint(twoHandedOrShield, '<=', 1, 'twoh');
	if (prysma.length > 1) lp.addConstraint(prysma, '<=', 1, 'prysma');
	for (const [id, idx] of byItem) {
		const copies = prep.candidates[idx[0]].copies;
		if (idx.length > 1)
			lp.addConstraint(
				idx.map((i) => [1, `x${i}`] as Term),
				'<=',
				copies,
				'copy'
			);
		if (query.lockedItems.includes(id))
			lp.addConstraint(
				idx.map((i) => [1, `x${i}`] as Term),
				'>=',
				1,
				'lock'
			);
	}

	// --- item conditions (big-M, gated by z)
	const { ub, lb } = statBounds(prep, query, stats);
	let zCount = 0;
	for (const [, idx] of byItem) {
		const cand = prep.candidates[idx[0]];
		if (!cand.dnf) continue;
		const zs: Term[] = [];
		for (const clause of cand.dnf) {
			const z = `z${zCount++}`;
			lp.addVar(z, 'binary');
			zs.push([cand.copies, z]);
			for (const atom of clause) {
				if (atom.op === '!') continue;
				let terms: Term[];
				let cst: number;
				let lo: number;
				let hi: number;
				if (atom.base) {
					const c = atom.stat as Characteristic;
					terms = [...baseTerms.get(c)!];
					cst = baseConst.get(c)!;
					lo = cst;
					hi = cst + (ch.autoAllocate ? valueForPoints(c, statPoints(ch.level)) : 0);
				} else {
					terms = [[1, statVar(atom.stat)]];
					cst = 0;
					lo = lb[atom.stat] ?? 0;
					hi = ub[atom.stat] ?? 0;
				}
				// stat >= v  <=>  terms + cst >= v - M (1 - z)
				if (atom.op === '>' || atom.op === '=') {
					const v = atom.op === '>' ? atom.value + 1 : atom.value;
					const M = Math.max(0, v - lo);
					if (M > 0) lp.addConstraint([...terms, [-M, z]], '>=', v - cst - M, 'cond');
				}
				if (atom.op === '<' || atom.op === '=') {
					const v = atom.op === '<' ? atom.value - 1 : atom.value;
					const M = Math.max(0, hi - v);
					if (M > 0) lp.addConstraint([...terms, [M, z]], '<=', v - cst + M, 'cond');
				}
			}
		}
		// worn => one clause enforced
		lp.addConstraint([...idx.map((i) => [1, `x${i}`] as Term), ...zs.map(([c, z]) => [-c, z] as Term)], '<=', 0, 'condg');
	}

	// --- targets
	const penaltyVars: BuiltModel['penaltyVars'] = [];
	const penaltyTerms: Term[] = [];
	prep.targets.forEach((t, ti) => {
		const sv = statVar(t.stat);
		const scale = (100 * t.weight) / Math.max(1, Math.abs(t.value));
		const soft = opts.mode !== 'hard';
		const addSoft = (dir: 1 | -1) => {
			const p = `p${penaltyVars.length}`;
			lp.addVar(p, 'continuous', 0, Infinity);
			penaltyVars.push({ name: p, target: ti });
			penaltyTerms.push([scale, p]);
			return p;
		};
		if (t.op === '>=' || t.op === '=') {
			if (soft) lp.addConstraint([[1, sv], [1, addSoft(1)]], '>=', t.value, 'tgt');
			else lp.addConstraint([[1, sv]], '>=', t.value, 'tgt');
		}
		if (t.op === '<=' || t.op === '=') {
			if (soft) lp.addConstraint([[1, sv], [-1, addSoft(-1)]], '<=', t.value, 'tgt');
			else lp.addConstraint([[1, sv]], '<=', t.value, 'tgt');
		}
	});
	if (opts.mode === 'penaltyCapped' && penaltyTerms.length)
		lp.addConstraint(penaltyTerms, '<=', opts.penaltyCap ?? 0, 'pen');

	if (opts.critMin !== undefined && opts.critMin > 0 && statSet.has('crit'))
		lp.addConstraint([[1, statVar('crit')]], '>=', opts.critMin, 'crit');

	// --- no-good cuts
	for (const cut of opts.cuts ?? []) {
		// the previous picks cannot all be taken again
		const total = cut.reduce((a, [, v]) => a + v, 0);
		if (cut.length && cut.every(([n]) => lp.hasVar(n)))
			lp.addConstraint(cut.map(([n]) => [1, n] as Term), '<=', total - 1, 'cut');
	}

	// --- objective
	let damageExpr: LinearExpr | undefined;
	if (opts.mode === 'minPenalty') {
		lp.sense = 'min';
		for (const [c, n] of penaltyTerms) lp.addObjective(c, n);
	} else {
		lp.sense = 'max';
		for (const [k, w] of Object.entries(query.weights)) {
			if (w && statSet.has(k as StatKey)) lp.addObjective(w, statVar(k as StatKey));
		}
		const dw = query.damageWeight ?? 1;
		if (prep.spell && dw) {
			damageExpr = expectedDamageLinear(prep.spell, opts.critLevel);
			const { E0, m1, m2 } = opts.taylor;
			const A0 = 1 + m1 / 100;
			const B0 = 1 + m2 / 100;
			const k = dw * A0 * B0;
			lp.addObjectiveConstant(k * damageExpr.constant);
			for (const [st, c] of Object.entries(damageExpr.coef)) {
				if (c) lp.addObjective(k * c, statVar(st as StatKey));
			}
			if (E0 > 0) {
				const rangeStat: StatKey = query.range === 'melee' ? 'meleeDmgPct' : 'rangedDmgPct';
				lp.addObjective((dw * E0 * B0) / 100, statVar('spellDmgPct'));
				lp.addObjective((dw * E0 * A0) / 100, statVar(rangeStat));
				lp.addObjectiveConstant(-(dw * E0 * B0 * m1) / 100 - (dw * E0 * A0 * m2) / 100);
			}
		}
	}

	return {
		lp: lp.toString(),
		xVars,
		allocVars,
		penaltyVars,
		damageExpr,
		objectiveConstant: lp.objectiveConstant
	};
}
