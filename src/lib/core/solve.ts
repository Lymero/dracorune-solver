/**
 * Orchestrates the solves for one query.
 *
 *  1. A fast model WITHOUT set bonuses gives a first build (hard targets; if they are
 *     impossible, the weighted shortfall is minimized first: "closest match").
 *  2. The full model (with set bonuses) is warm-started from the best build so far. Set bonuses
 *     make the integer program much harder, so this solve is bounded by the time limit and
 *     its incumbent is used if the limit is hit.
 *  3. In expected-damage mode this is repeated per crit level (with "Critique >= level"), and
 *     the % damage multipliers are re-linearized around the solution.
 *  4. Every build is scored with the exact formula; the best wins. Alternatives come from
 *     no-good cuts.
 */
import { CHARACTERISTICS, type Characteristic, type StatKey } from './stats';
import { COST_TIERS } from './character';
import { checkDnf } from './conditions';
import { comboPreMultiplier } from './damage';
import { evaluateBuild, type BuildEvaluation } from './evaluate';
import type { LpRun, LpRunner } from './highsRunner';
import { assignExos } from './exo';
import { buildModel, type BuiltModel, type ModelOptions, type TaylorPoint } from './model';
import { prepare, wantsDamage, type CritLevel, type Prepared } from './prepare';
import type { SolveQuery } from './query';
import { SLOT_KINDS, type GameData, type ItemVariant, type SlotKind } from './types';

export interface SolvedBuild {
	variants: ItemVariant[];
	allocation: Partial<Record<Characteristic, number>>;
	evaluation: BuildEvaluation;
	/** Exact objective: sum(weights * stats) + damageWeight * expected damage. */
	score: number;
}

export type SolveStatus = 'optimal' | 'closest' | 'infeasible' | 'error';

export interface SolveResult {
	status: SolveStatus;
	builds: SolvedBuild[];
	info: {
		candidates: number;
		variants: number;
		pruned: number;
		solves: number;
		ms: number;
		timeLimited: boolean;
	};
	message?: string;
}

export type ProgressFn = (msg: string) => void;
/** Receives the best result found so far, each time it improves. */
export type SnapshotFn = (r: SolveResult) => void;

interface Picked {
	variants: ItemVariant[];
	allocation: Partial<Record<Characteristic, number>>;
	counts: Map<number, number>; // candidate index -> copies
}

function extract(r: LpRun, model: BuiltModel, prep: Prepared): Picked {
	const variants: ItemVariant[] = [];
	const counts = new Map<number, number>();
	for (const { name, cand } of model.xVars) {
		const v = Math.round(r.values.get(name) ?? 0);
		if (v <= 0) continue;
		counts.set(cand, v);
		for (let i = 0; i < v; i++) variants.push(prep.candidates[cand].variant);
	}
	const allocation: Partial<Record<Characteristic, number>> = {};
	for (const { name, char } of model.allocVars) {
		const v = Math.round(r.values.get(name) ?? 0);
		if (v > 0) allocation[char] = (allocation[char] ?? 0) + v;
	}
	const exos = model.exoVars.map((e) => e.offer);
	const exoCounts = model.exoVars.map((e) => Math.round(r.values.get(e.name) ?? 0));
	return { variants: exoCounts.some((n) => n > 0) ? assignExos(variants, exos, exoCounts) : variants, allocation, counts };
}

const signature = (p: Picked) =>
	[...p.counts]
		.sort((a, b) => a[0] - b[0])
		.map(([c, v]) => `${c}*${v}`)
		.join(',');

/** Above this many candidates, modelling every set bonus at once makes HiGHS stall for minutes. */
const EXACT_SETS_MAX_CANDIDATES = 2500;

const setsOf = (...builds: Array<{ variants: ItemVariant[] } | undefined>) => {
	const ids = new Set<number>();
	for (const b of builds) for (const v of b?.variants ?? []) if (v.item.setId !== undefined) ids.add(v.item.setId);
	return ids;
};

function exactScore(query: SolveQuery, ev: BuildEvaluation): number {
	let s = 0;
	for (const [k, w] of Object.entries(query.weights)) s += (w ?? 0) * (ev.total[k as StatKey] ?? 0);
	if (ev.damage) s += (query.damageWeight ?? 1) * ev.damage.expected;
	return s;
}

/** Integer values of a model's columns that reproduce a known build (partial MIP start). */
function startFor(
	build: Picked & { evaluation: BuildEvaluation },
	model: BuiltModel,
	prep: Prepared
): Map<string, number> {
	const start = new Map<string, number>();
	// Map the build's variants onto this model's candidates (by key, else another surviving
	// variant of the same item, which dominates the pruned one).
	const byKey = new Map(prep.candidates.map((c, i) => [c.variant.key, i]));
	const byItem = new Map<number, number[]>();
	prep.candidates.forEach((c, i) => {
		const id = c.variant.item.id;
		if (!byItem.has(id)) byItem.set(id, []);
		byItem.get(id)!.push(i);
	});
	/** The surviving variant of the same item that loses the least of the pruned one's stats. */
	const closest = (v: ItemVariant): number | undefined => {
		let bestI: number | undefined;
		let bestLoss = Infinity;
		for (const i of byItem.get(v.item.id) ?? []) {
			const st = prep.candidates[i].variant.stats;
			let loss = 0;
			for (const [k, x] of Object.entries(v.stats)) loss += Math.max(0, (x ?? 0) - (st[k as StatKey] ?? 0));
			if (loss < bestLoss) [bestI, bestLoss] = [i, loss];
		}
		return bestI;
	};
	const counts = new Map<number, number>();
	for (const v of build.variants) {
		const i = byKey.get(v.key) ?? closest(v);
		if (i !== undefined) counts.set(i, (counts.get(i) ?? 0) + 1);
	}
	for (const { name, cand } of model.xVars) start.set(name, counts.get(cand) ?? 0);
	// exos the build places (a start without them would miss the targets they reach)
	for (const { name, offer } of model.exoVars) {
		const n = build.variants.filter((v) => v.exo && v.exo.stat === offer.stat && v.exo.value === offer.value).length;
		start.set(name, Math.min(offer.count, n));
	}
	// floor(characteristic / 10) helpers
	for (const { name, from, div } of model.derivedVars)
		start.set(name, Math.floor((build.evaluation.total[from] ?? 0) / div));
	// characteristic points, cheapest tiers first
	const byChar = new Map<Characteristic, string[]>();
	for (const { name, char } of model.allocVars) {
		if (!byChar.has(char)) byChar.set(char, []);
		byChar.get(char)!.push(name);
	}
	for (const c of CHARACTERISTICS) {
		const names = byChar.get(c);
		if (!names) continue;
		let left = build.allocation[c] ?? 0;
		let prev = 0;
		COST_TIERS[c].forEach(([upTo], t) => {
			const n = Math.max(0, Math.min(left, upTo - prev));
			start.set(names[t], n);
			left -= n;
			prev = upTo;
		});
	}
	// set thresholds
	const setCount = new Map<number, Set<number>>();
	for (const v of build.variants) {
		const sid = v.item.setId;
		if (sid === undefined) continue;
		if (!setCount.has(sid)) setCount.set(sid, new Set());
		setCount.get(sid)!.add(v.item.id);
	}
	for (const sv of model.setVars) {
		const n = setCount.get(sv.setId)?.size ?? 0;
		for (let k = 1; k <= sv.K; k++) start.set(`${sv.prefix}${k}`, n >= k ? 1 : 0);
	}
	// conditions: enforce the first clause the build satisfies
	const total = build.evaluation.total;
	const worn = new Set(build.variants.map((v) => v.item.id));
	const dnfOf = new Map(prep.candidates.map((c) => [c.variant.item.id, c.dnf]));
	for (const cv of model.condVars) {
		const dnf = dnfOf.get(cv.itemId);
		let chosen = -1;
		if (worn.has(cv.itemId) && dnf) {
			chosen = dnf.findIndex((clause) => checkDnf([clause], (st) => total[st] ?? 0));
			if (chosen < 0) chosen = 0;
		}
		cv.clauses.forEach((z, i) => start.set(z, i === chosen ? 1 : 0));
	}
	return start;
}

export async function solveQuery(
	data: GameData,
	query: SolveQuery,
	runner: LpRunner,
	onProgress: ProgressFn = () => {},
	onSnapshot: SnapshotFn = () => {}
): Promise<SolveResult> {
	const t0 = Date.now();
	let solves = 0;
	let timeLimited = false;
	onProgress('Préparation des objets…');
	const prep = prepare(data, query);
	const info = () => ({
		candidates: prep.candidates.length,
		variants: prep.totalVariants,
		pruned: prep.removedByDominance,
		solves,
		ms: Date.now() - t0,
		timeLimited
	});
	if (wantsDamage(query) && !prep.combo) {
		return { status: 'error', builds: [], info: info(), message: 'Sort introuvable dans les données.' };
	}

	/** Total time budget (s). Each solve gets at most what is left. */
	const budget = query.timeLimit ?? 20;
	const remaining = () => Math.max(1, budget - (Date.now() - t0) / 1000);
	const run = async (
		model: BuiltModel,
		start?: Map<string, number>,
		cap = Infinity,
		onIncumbent?: (values: Map<string, number>) => void
	): Promise<LpRun> => {
		solves++;
		const r = await runner(model.lp, { timeLimit: Math.min(cap, remaining()), start, onIncumbent });
		if (r.timeLimited) timeLimited = true;
		return r;
	};
	const ok = (r: LpRun) => r.status === 'optimal' || r.status === 'feasible';

	const evaluate = (p: Picked) => {
		const evaluation = evaluateBuild(
			p.variants,
			prep.sets,
			query.character,
			query.character.autoAllocate ? p.allocation : query.character.allocation,
			query.targets,
			prep.combo,
			query.range
		);
		return { ...p, evaluation, score: exactScore(query, evaluation) };
	};
	type Evaluated = ReturnType<typeof evaluate>;

	let bestSoFar: Evaluated | undefined;
	const snapshotOf = (b: Evaluated): SolveResult => ({
		status: b.evaluation.targets.every((t) => t.met) && b.evaluation.unmetConditions.length === 0 ? 'optimal' : 'closest',
		builds: [{ variants: b.variants, allocation: b.evaluation.allocation, evaluation: b.evaluation, score: b.score }],
		info: { ...info(), timeLimited: true }
	});
	/** Feasible builds are compared by score; closest-match builds by shortfall first. */
	const better = (a: Evaluated, b: Evaluated | undefined) => {
		if (!b) return true;
		const miss = (x: Evaluated) => x.evaluation.targets.filter((t) => !t.met).length + x.evaluation.unmetConditions.length;
		if (miss(a) !== miss(b)) return miss(a) < miss(b);
		return a.score > b.score + 1e-9;
	};
	const offer = (b: Evaluated) => {
		if (b.evaluation.unmetConditions.length) return;
		if (better(b, bestSoFar)) {
			bestSoFar = b;
			onSnapshot(snapshotOf(b));
		}
	};
	const listen = (m: BuiltModel) => (values: Map<string, number>) =>
		offer(evaluate(extract({ status: 'feasible', objective: 0, values, timeLimited: false }, m, prep)));

	const combo = prep.combo;
	const zeroTaylor: TaylorPoint = { E0: 0, m1: 0, m2: 0 };
	const hasMultipliers =
		!!combo &&
		(prep.directions.has('spellDmgPct') || prep.directions.has('rangedDmgPct') || prep.directions.has('meleeDmgPct'));

	// Phase 1: a fast model (no set bonuses, no Dracorunes) gives a first valid build and tells
	// whether the targets look reachable. If it fails, minimize the weighted shortfall on the
	// full model, warm-started from the closest fast build ("closest match").
	const exactSets = prep.candidates.length <= EXACT_SETS_MAX_CANDIDATES;
	let mode: ModelOptions['mode'] = 'hard';
	let penaltyCap: number | undefined;
	const first: CritLevel[] = [prep.levels[0]];
	const fast = { noSets: true };
	const prepFast = query.allowDracorunes ? prepare(data, { ...query, allowDracorunes: false }) : prep;
	const listenFast = (m: BuiltModel) => (values: Map<string, number>) =>
		offer(evaluate(extract({ status: 'feasible', objective: 0, values, timeLimited: false }, m, prepFast)));
	onProgress('Recherche d’un premier stuff…');
	let seed: Evaluated | undefined;
	{
		const m = buildModel(prepFast, query, { levels: first, taylor: zeroTaylor, mode: 'hard', ...fast });
		let r: LpRun | undefined;
		if (m.exoVars.length) {
			// Exos make the first solution much slower to find: get one without them, then let the
			// model with exos start from it (it is valid there too, with no exo used).
			const m0 = buildModel(prepFast, { ...query, exos: [] }, { levels: first, taylor: zeroTaylor, mode: 'hard', ...fast });
			const r0 = await run(m0, undefined, budget / 3, listenFast(m0));
			if (r0.status === 'none') r = r0; // out of time: go straight to the closest match
			if (ok(r0)) {
				const s0 = evaluate(extract(r0, m0, prepFast));
				offer(s0);
				r = await run(m, startFor(s0, m, prepFast), budget / 4, listenFast(m));
				if (!ok(r)) r = r0;
			}
		}
		if (!r || r.status === 'infeasible') r = await run(m, undefined, budget / 3, listenFast(m));
		if (ok(r)) {
			seed = evaluate(extract(r, m, prepFast));
			offer(seed);
		} else {
			onProgress('Contraintes difficiles : recherche du stuff le plus proche…');
			const mf = buildModel(prepFast, query, { levels: first, taylor: zeroTaylor, mode: 'minPenalty', ...fast });
			const rf = await run(mf, undefined, budget / 4, listenFast(mf));
			const fastSeed = ok(rf) ? evaluate(extract(rf, mf, prepFast)) : undefined;
			const mp = buildModel(prep, query, {
				levels: first,
				taylor: zeroTaylor,
				mode: 'minPenalty',
				setIds: exactSets ? undefined : setsOf(fastSeed)
			});
			const rp = await run(mp, fastSeed ? startFor(fastSeed, mp, prep) : undefined, budget / 3, listen(mp));
			seed = ok(rp) ? evaluate(extract(rp, mp, prep)) : fastSeed;
			if (!seed) {
				const message = timeLimited
					? 'Aucun stuff trouvé dans le temps imparti : augmentez le temps max.'
					: 'Aucun stuff possible (objets imposés incompatibles ?).';
				return { status: 'infeasible', builds: [], info: info(), message };
			}
			// Same penalty as the model, computed exactly (a killed solve has no objective value).
			const total = seed.evaluation.total;
			let pen = 0;
			for (const t of prep.targets) {
				const v = total[t.stat] ?? 0;
				const short = t.op === '>=' ? t.value - v : t.op === '<=' ? v - t.value : Math.abs(v - t.value);
				if (short > 0) pen += (short * 100 * t.weight) / Math.max(1, Math.abs(t.value));
			}
			if (pen > 1e-6) {
				mode = 'penaltyCapped';
				penaltyCap = pen * (1 + 1e-6) + 1e-6;
			}
			offer(seed);
		}
	}

	// Phase 2: full model per crit level, warm-started, with multiplier refinement.
	let best: { build: Evaluated; opts: ModelOptions; model: BuiltModel } | undefined;
	const consider = (b: Evaluated, opts: ModelOptions, model: BuiltModel) => {
		if (!best || b.score > best.build.score + 1e-9) best = { build: b, opts, model };
	};
	let incumbent: Evaluated | undefined = seed;
	/** Time kept for the local search (phase 2b) and the alternatives (phase 3). */
	const tailShare = (exactSets ? 0.25 : 0.45) + (query.alternatives > 0 ? 0.15 : 0);
	const tStart2 = Date.now();
	const phase2Budget = (budget - (tStart2 - t0) / 1000) * (1 - tailShare);
	const lnsReserve = () => Math.max(0, remaining() - Math.max(0, phase2Budget - (Date.now() - tStart2) / 1000));
	for (const [li, level] of prep.levels.entries()) {
		let taylor = zeroTaylor;
		let lastSig = '';
		const iters = hasMultipliers ? 2 : 1;
		for (let it = 0; it < iters; it++) {
			onProgress(
				prep.levels.length > 1
					? `Optimisation (Critique ≥ ${level.critMin}, ${li + 1}/${prep.levels.length})…`
					: 'Optimisation…'
			);
			const share = Math.max(0.5, remaining() - lnsReserve()) / Math.max(1, (prep.levels.length - li) * iters - it);
			// Exact: all set bonuses in one model. Large instances: first without set bonuses (fast,
			// honours the time limit), then with the bonuses of the sets that build and the
			// incumbent actually use.
			const steps: Array<ReadonlySet<number> | undefined> = exactSets ? [undefined] : [new Set<number>(), undefined];
			let picked: Evaluated | undefined;
			for (const [si, step] of steps.entries()) {
				const setIds = exactSets ? undefined : (step ?? setsOf(picked, incumbent));
				const opts: ModelOptions = { levels: [level], taylor, mode, penaltyCap, setIds };
				const m = buildModel(prep, query, opts);
				const cap = steps.length === 1 ? share : share * (si === 0 ? 0.6 : 0.4);
				const r = await run(m, incumbent ? startFor(incumbent, m, prep) : undefined, cap, listen(m));
				if (!ok(r)) continue;
				const b = evaluate(extract(r, m, prep));
				offer(b);
				consider(b, opts, m);
				if (!picked || b.score > picked.score + 1e-9) picked = b;
				incumbent = best?.build ?? b;
			}
			if (!picked) break; // e.g. crit level unreachable together with the targets
			const sig = signature(picked);
			if (!combo || sig === lastSig) break;
			lastSig = sig;
			const tot = picked.evaluation.total;
			taylor = {
				E0: comboPreMultiplier(combo, tot),
				m1: tot.spellDmgPct ?? 0,
				m2: (query.range === 'melee' ? tot.meleeDmgPct : tot.rangedDmgPct) ?? 0
			};
		}
	}
	// Phase 2b: local search. Re-optimize a few slot kinds at a time, everything else kept to the
	// best build's items (with all their variants): small models that HiGHS solves exactly, set
	// bonuses included, which fixes what the time-limited big models missed.
	const altReserve = () => (query.alternatives > 0 ? budget * 0.15 : 0);
	if (!best && seed) {
		// The big models found nothing in time (they can stall on large instances): start the
		// local search from the first build, whose small models do add Dracorunes and set bonuses.
		const opts: ModelOptions = { levels: first, taylor: zeroTaylor, mode, penaltyCap };
		best = { build: seed, opts, model: buildModel(prep, query, opts) };
	}
	if (best && remaining() - altReserve() > 1) {
		onProgress('Amélioration locale…');
		const pairs: SlotKind[][] = [];
		for (let a = 0; a < SLOT_KINDS.length; a++)
			for (let b = a + 1; b < SLOT_KINDS.length; b++) pairs.push([SLOT_KINDS[a], SLOT_KINDS[b]]);
		let rnd = 12345;
		const next = () => (rnd = (rnd * 1103515245 + 12345) % 2147483648) / 2147483648;
		for (let i = pairs.length - 1; i > 0; i--) {
			const j = Math.floor(next() * (i + 1));
			[pairs[i], pairs[j]] = [pairs[j], pairs[i]];
		}
		let sinceImprove = 0;
		for (let k = 0; sinceImprove < pairs.length && remaining() - altReserve() > 1; k++) {
			const free = new Set(pairs[k % pairs.length]);
			const cur = (best as { build: Evaluated }).build;
			const keep = new Set(cur.variants.filter((v) => !free.has(v.item.slot)).map((v) => v.item.id));
			const sub: Prepared = {
				...prep,
				candidates: prep.candidates.filter((c) => free.has(c.variant.item.slot) || keep.has(c.variant.item.id))
			};
			const opts: ModelOptions = { ...(best as { opts: ModelOptions }).opts, setIds: undefined, cuts: undefined };
			const m = buildModel(sub, query, opts);
			const r = await run(m, startFor(cur, m, sub), Math.min(3, remaining() - altReserve()));
			sinceImprove++;
			if (!ok(r)) continue;
			const b = evaluate(extract(r, m, sub));
			offer(b);
			if (b.evaluation.unmetConditions.length === 0 && better(b, cur)) {
				best = { build: b, opts: { ...opts }, model: buildModel(prep, query, opts) };
				sinceImprove = 0;
			}
		}
	}
	if (seed && (!best || seed.score > best.build.score + 1e-9)) {
		// the set-less build is valid too (its set bonuses are counted by the exact evaluation)
		const opts: ModelOptions = { levels: first, taylor: zeroTaylor, mode, penaltyCap };
		best = { build: seed, opts, model: buildModel(prep, query, opts) };
	}
	if (!best) return { status: 'infeasible', builds: [], info: info(), message: 'Aucune solution trouvée.' };
	const winner = best as { build: Evaluated; opts: ModelOptions; model: BuiltModel };

	// Phase 3: alternatives (no-good cuts on the winning model).
	const builds: Evaluated[] = [winner.build];
	const cuts: Array<Array<[string, number]>> = [];
	const cutOf = (p: Picked, m: BuiltModel) =>
		m.xVars
			.filter(({ cand }) => p.counts.has(cand))
			.map(({ name, cand }) => [name, p.counts.get(cand)!] as [string, number]);
	const keyOf = (b: Evaluated) => b.variants.map((v) => v.key).sort().join(',');
	const seen = new Set([keyOf(winner.build)]);
	cuts.push(cutOf(winner.build, winner.model));
	for (let a = 0; a < query.alternatives; a++) {
		onProgress(`Recherche d’alternatives (${a + 1}/${query.alternatives})…`);
		const m = buildModel(prep, query, { ...winner.opts, cuts });
		if (remaining() <= 1.5) break;
		const r = await run(m, undefined, remaining() / (query.alternatives - a));
		if (!ok(r)) break;
		const b = evaluate(extract(r, m, prep));
		cuts.push(cutOf(b, m));
		const k = keyOf(b);
		if (seen.has(k)) continue;
		seen.add(k);
		// A time-limited solve can stop on a poor build: only keep real alternatives (no more
		// missed targets, no unmet condition, and at least half the best score).
		const miss = (x: Evaluated) => x.evaluation.targets.filter((t) => !t.met).length;
		const poor = winner.build.score > 0 && b.score < winner.build.score / 2;
		if (b.evaluation.unmetConditions.length || miss(b) > miss(winner.build) || poor) continue;
		builds.push(b);
	}
	builds.sort((x, y) => y.score - x.score);

	const allMet = builds[0].evaluation.targets.every((t) => t.met);
	return {
		status: allMet && builds[0].evaluation.unmetConditions.length === 0 ? 'optimal' : 'closest',
		builds: builds.map((b) => ({
			variants: b.variants,
			allocation: b.evaluation.allocation,
			evaluation: b.evaluation,
			score: b.score
		})),
		info: info()
	};
}
