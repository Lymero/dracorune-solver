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
import { COST_TIERS, DERIVED_STATS, nakedStats, statPoints, valueForPoints } from './character';
import { exoEligible, normalizeExos, type ExoOffer } from './exo';
import { comboLinear, type LinearExpr } from './damage';
import { LpBuilder, type Term } from './lp';
import type { CritLevel, Prepared } from './prepare';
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
	/**
	 * Crit levels. With one level, its crit chance is used directly. With several, the model
	 * picks one (binary per level, "Critique >= level" enforced) and gets that level's damage.
	 */
	levels: CritLevel[];
	taylor: TaylorPoint;
	mode: 'hard' | 'minPenalty' | 'penaltyCapped';
	/** Ignore set bonuses (much easier model, used to get a fast warm start). */
	noSets?: boolean;
	/** Only model the bonuses of these sets (others still count in the exact evaluation). */
	setIds?: ReadonlySet<number>;
	/** Forbid Dracorune variants (smaller model, used to get a fast warm start). */
	noRunes?: boolean;
	penaltyCap?: number;
	/** Previous solutions to exclude: lists of [varName, value]. */
	cuts?: Array<Array<[string, number]>>;
}

export interface BuiltModel {
	lp: string;
	xVars: Array<{ name: string; cand: number }>;
	allocVars: Array<{ name: string; char: Characteristic }>;
	penaltyVars: Array<{ name: string; target: number }>;
	setVars: Array<{ setId: number; prefix: string; K: number }>;
	condVars: Array<{ itemId: number; clauses: string[] }>;
	damageExpr?: LinearExpr;
	objectiveConstant: number;
	/** Exo kinds in the model, with the integer variable counting how many are used. */
	exoVars: Array<{ name: string; offer: ExoOffer }>;
	/** floor(characteristic / div) integer variables (Tacle from Agilité, …). */
	derivedVars: Array<{ name: string; from: Characteristic; div: number }>;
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
		for (const e of normalizeExos(query.exos)) {
			if (e.stat !== k) continue;
			if (e.value > 0) hi += e.value * e.count;
			else lo += e.value * e.count;
		}
		ub[k] = hi;
		lb[k] = lo;
	}
	for (const d of DERIVED_STATS) {
		if (ub[d.stat] === undefined || ub[d.from] === undefined) continue;
		const f = d.div ? 1 / d.div : (d.mul ?? 1);
		ub[d.stat]! += Math.max(0, Math.ceil(ub[d.from]! * f));
		lb[d.stat]! += Math.min(0, Math.floor((lb[d.from] ?? 0) * f));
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
		if (opts.noRunes && c.variant.rune) lp.addVar(name, 'integer', 0, 0);
		else if (c.copies > 1) lp.addVar(name, 'integer', 0, c.copies);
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

	// --- exos/overs: e_j = how many of kind j are used. One per item, eligible items only:
	// by Hall's theorem a placement exists iff, for every subset J of kinds, the exos of J are
	// at most the worn items eligible for some kind of J.
	const exoVars: BuiltModel['exoVars'] = [];
	normalizeExos(query.exos)
		.filter((e) => statSet.has(e.stat))
		.forEach((offer) => {
			const name = `e${exoVars.length}`;
			lp.addVar(name, 'integer', 0, offer.count);
			statTerms.get(offer.stat)!.push([-offer.value, name]);
			exoVars.push({ name, offer });
		});
	for (let mask = 1; mask < 1 << exoVars.length; mask++) {
		const kinds = exoVars.filter((_, j) => mask & (1 << j));
		const terms: Term[] = kinds.map((k) => [1, k.name] as Term);
		prep.candidates.forEach((c, i) => {
			if (kinds.some((k) => exoEligible(c.variant.item, k.offer.stat))) terms.push([-1, `x${i}`]);
		});
		lp.addConstraint(terms, '<=', 0, 'exo');
	}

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
	const setVars: BuiltModel['setVars'] = [];
	for (const [sid, set] of opts.noSets ? [] : prep.sets) {
		if (opts.setIds && !opts.setIds.has(sid)) continue;
		const members = new Map<number, number[]>(); // item id -> candidate indices
		prep.candidates.forEach((c, i) => {
			if (c.variant.item.setId !== sid) return;
			const id = c.variant.item.id;
			if (!members.has(id)) members.set(id, []);
			members.get(id)!.push(i);
		});
		if (members.size < 2) continue;
		// Most items of a set that can be worn together (slot capacities).
		const perSlot = new Map<SlotKind, number>();
		for (const idx of members.values()) {
			const slot = prep.candidates[idx[0]].variant.item.slot;
			perSlot.set(slot, (perSlot.get(slot) ?? 0) + 1);
		}
		let wearable = 0;
		for (const [slot, n] of perSlot) wearable += Math.min(n, SLOT_CAPACITY[slot]);
		const K = Math.min(wearable, members.size);
		if (K < 2) continue;
		const bonusAt = (k: number) => set.bonuses[Math.min(k, set.bonuses.length - 1)] ?? {};
		const relevant = Array.from({ length: K }, (_, i) => bonusAt(i + 1)).some((b) =>
			Object.keys(b).some((st) => statSet.has(st as StatKey))
		);
		if (!relevant) continue;
		// w_k = 1 if at least k items of the set are worn (w_1 >= w_2 >= ...), so the bonus is
		// sum_k (B_k - B_{k-1}) w_k and the count is sum_k w_k.
		const s = yCount++;
		setVars.push({ setId: sid, prefix: `w${s}_`, K });
		const count: Term[] = [];
		for (let k = 1; k <= K; k++) {
			const name = `w${s}_${k}`;
			lp.addVar(name, 'binary');
			count.push([1, name]);
			if (k > 1) lp.addConstraint([[1, name], [-1, `w${s}_${k - 1}`]], '<=', 0, 'set');
			const cur = bonusAt(k);
			const prev = bonusAt(k - 1);
			for (const st of new Set([...Object.keys(cur), ...Object.keys(prev)])) {
				const key = st as StatKey;
				const d = (cur[key] ?? 0) - (prev[key] ?? 0);
				if (d && statSet.has(key)) statTerms.get(key)!.push([-d, name]);
			}
		}
		for (const idx of members.values()) for (const i of idx) count.push([-1, `x${i}`]);
		lp.addConstraint(count, '=', 0, 'set');
	}

	// --- what characteristics add (Tacle from Agilité, …). Floors are exact: q = floor(c / 10)
	// with c - 9 <= 10 q <= c.
	const derivedVars: BuiltModel['derivedVars'] = [];
	for (const d of DERIVED_STATS) {
		if (!statSet.has(d.stat) || !statSet.has(d.from)) continue;
		if (d.div) {
			let q = derivedVars.find((v) => v.from === d.from && v.div === d.div)?.name;
			if (!q) {
				q = `dq_${d.from}_${d.div}`;
				lp.addVar(q, 'integer', -Infinity, Infinity);
				lp.addConstraint([[d.div, q], [-1, statVar(d.from)]], '<=', 0, 'der');
				lp.addConstraint([[d.div, q], [-1, statVar(d.from)]], '>=', -(d.div - 1), 'der');
				derivedVars.push({ name: q, from: d.from, div: d.div });
			}
			statTerms.get(d.stat)!.push([-1, q]);
		} else statTerms.get(d.stat)!.push([-(d.mul ?? 1), statVar(d.from)]);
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
	const condVars: BuiltModel['condVars'] = [];
	for (const [itemId, idx] of byItem) {
		const cand = prep.candidates[idx[0]];
		if (!cand.dnf) continue;
		const zs: Term[] = [];
		const cv = { itemId, clauses: [] as string[] };
		condVars.push(cv);
		for (const clause of cand.dnf) {
			const z = `z${zCount++}`;
			lp.addVar(z, 'binary');
			cv.clauses.push(z);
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

	// --- "Bonus de panoplies < N" (trophies): b_s >= (items of set s) - 1, and wearing such an
	// item caps sum(b_s). Independent of whether set bonuses are in the model.
	const limited = [...byItem].filter(([, idx]) => prep.candidates[idx[0]].maxSetBonus !== undefined);
	if (limited.length) {
		const bySet = new Map<number, number[]>();
		prep.candidates.forEach((c, i) => {
			const sid = c.variant.item.setId;
			if (sid === undefined) return;
			if (!bySet.has(sid)) bySet.set(sid, []);
			bySet.get(sid)!.push(i);
		});
		const bTerms: Term[] = [];
		for (const [sid, idx] of bySet) {
			if (new Set(idx.map((i) => prep.candidates[i].variant.item.id)).size < 2) continue;
			const b = lp.addVar(`pk${sid}`, 'continuous', 0, Infinity);
			lp.addConstraint([[1, b], ...idx.map((i) => [-1, `x${i}`] as Term)], '>=', -1, 'pkset');
			bTerms.push([1, b]);
		}
		const M = 16; // at most 16 items worn
		if (bTerms.length)
			for (const [, idx] of limited) {
				const limit = prep.candidates[idx[0]].maxSetBonus!;
				lp.addConstraint([...bTerms, ...idx.map((i) => [M, `x${i}`] as Term)], '<=', limit + M, 'pk');
			}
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
		if (prep.combo && dw) {
			const combo = prep.combo;
			const { E0, m1, m2 } = opts.taylor;
			const A0 = 1 + m1 / 100;
			const B0 = 1 + m2 / 100;
			const rangeStat: StatKey = query.range === 'melee' ? 'meleeDmgPct' : 'rangedDmgPct';
			// f(level) = dw * [A0 B0 E_level(x) + E0 B0 (m1 - m1_0)/100 + E0 A0 (m2 - m2_0)/100]
			const objectiveFor = (level: CritLevel): LinearExpr => {
				const e = comboLinear(combo, level);
				const out: LinearExpr = { constant: dw * A0 * B0 * e.constant, coef: {} };
				for (const [st, v] of Object.entries(e.coef)) out.coef[st as StatKey] = dw * A0 * B0 * (v ?? 0);
				if (E0 > 0) {
					out.coef.spellDmgPct = (out.coef.spellDmgPct ?? 0) + (dw * E0 * B0) / 100;
					out.coef[rangeStat] = (out.coef[rangeStat] ?? 0) + (dw * E0 * A0) / 100;
					out.constant -= (dw * E0 * B0 * m1) / 100 + (dw * E0 * A0 * m2) / 100;
				}
				return out;
			};
			const levels: CritLevel[] = opts.levels.length ? opts.levels : [{ critMin: 0 }];
			damageExpr = comboLinear(combo, levels[0]);
			if (levels.length === 1) {
				const f = objectiveFor(levels[0]);
				const cm = levels[0].critMin ?? 0;
				if (cm > 0 && statSet.has('crit')) lp.addConstraint([[1, statVar('crit')]], '>=', cm, 'crit');
				lp.addObjectiveConstant(f.constant);
				for (const [st, c] of Object.entries(f.coef))
					if (c && statSet.has(st as StatKey)) lp.addObjective(c, statVar(st as StatKey));
			} else {
				const pick: Term[] = [];
				const critTerms: Term[] = [];
				levels.forEach((l, i) => {
					const tv = lp.addVar(`t${i}`, 'binary');
					pick.push([1, tv]);
					if (l.critMin) critTerms.push([-l.critMin, tv]);
					const f = objectiveFor(l);
					let M = Math.abs(f.constant);
					for (const [st, c] of Object.entries(f.coef)) {
						const k = st as StatKey;
						M += Math.abs(c ?? 0) * Math.max(Math.abs(ub[k] ?? 0), Math.abs(lb[k] ?? 0));
					}
					M = M * 1.1 + 100;
					const zv = lp.addVar(`dz${i}`, 'continuous', -M, M);
					// z <= f(x) + M (1 - t)
					const terms: Term[] = [[1, zv], [M, tv]];
					for (const [st, c] of Object.entries(f.coef))
						if (c && statSet.has(st as StatKey)) terms.push([-c, statVar(st as StatKey)]);
					lp.addConstraint(terms, '<=', f.constant + M, 'dmg');
					// z <= M t
					lp.addConstraint([[1, zv], [-M, tv]], '<=', 0, 'dmg');
					lp.addObjective(1, zv);
				});
				lp.addConstraint(pick, '=', 1, 'lvl');
				if (critTerms.length && statSet.has('crit'))
					lp.addConstraint([[1, statVar('crit')], ...critTerms], '>=', 0, 'crit');
			}
		}
	}

	return {
		lp: lp.toString(),
		xVars,
		allocVars,
		penaltyVars,
		setVars,
		condVars,
		derivedVars,
		damageExpr,
		objectiveConstant: lp.objectiveConstant,
		exoVars
	};
}
