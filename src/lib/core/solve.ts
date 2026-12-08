/**
 * Orchestrates the solves for one query:
 *   1. hard targets; if infeasible, minimize the weighted shortfall ("closest match"), then
 *      maximize the objective among builds with that minimal shortfall;
 *   2. one solve per crit level (expected-damage mode), each refined by re-linearizing the
 *      % damage multipliers around the previous solution;
 *   3. the best build by EXACT evaluation wins, then alternatives are found with no-good cuts.
 */
import { evalLinear } from './damage';
import { evaluateBuild, type BuildEvaluation } from './evaluate';
import { buildModel, type BuiltModel, type ModelOptions, type TaylorPoint } from './model';
import { prepare, type Prepared } from './prepare';
import type { SolveQuery } from './query';
import type { Characteristic, StatKey } from './stats';
import type { GameData, ItemVariant } from './types';

export interface HighsColumn {
	Primal: number;
}
export interface HighsResultLike {
	Status: string;
	ObjectiveValue: number;
	Columns: Record<string, HighsColumn>;
}
export interface HighsLike {
	solve(lp: string, options?: Record<string, unknown>): HighsResultLike;
}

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

const FEASIBLE = new Set(['Optimal', 'Time limit reached', 'Iteration limit reached', 'Target for objective reached', 'Bound on objective reached']);

function hasSolution(r: HighsResultLike, model: BuiltModel) {
	void model;
	return FEASIBLE.has(r.Status) && r.Columns && Object.keys(r.Columns).length > 0;
}

interface Picked {
	variants: ItemVariant[];
	allocation: Partial<Record<Characteristic, number>>;
	cut: Array<[string, number]>;
	signature: string;
}

function extract(r: HighsResultLike, model: BuiltModel, prep: Prepared): Picked {
	const variants: ItemVariant[] = [];
	const cut: Array<[string, number]> = [];
	for (const { name, cand } of model.xVars) {
		const v = Math.round(r.Columns[name]?.Primal ?? 0);
		if (v <= 0) continue;
		cut.push([name, v]);
		for (let i = 0; i < v; i++) variants.push(prep.candidates[cand].variant);
	}
	const allocation: Partial<Record<Characteristic, number>> = {};
	for (const { name, char } of model.allocVars) {
		const v = Math.round(r.Columns[name]?.Primal ?? 0);
		if (v > 0) allocation[char] = (allocation[char] ?? 0) + v;
	}
	const signature = cut.map(([n, v]) => `${n}*${v}`).join(',');
	return { variants, allocation, cut, signature };
}

function exactScore(query: SolveQuery, ev: BuildEvaluation): number {
	let s = 0;
	for (const [k, w] of Object.entries(query.weights)) s += (w ?? 0) * (ev.total[k as StatKey] ?? 0);
	if (ev.damage) s += (query.damageWeight ?? 1) * ev.damage.expected;
	return s;
}

export async function solveQuery(
	data: GameData,
	query: SolveQuery,
	getHighs: () => Promise<HighsLike>,
	onProgress: ProgressFn = () => {}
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
	if (query.spellId !== undefined && !prep.spell) {
		return { status: 'error', builds: [], info: info(), message: 'Sort introuvable dans les données.' };
	}

	let highs = await getHighs();
	const options = {
		output_flag: false,
		time_limit: query.timeLimit ?? 20,
		mip_rel_gap: 1e-4
	};
	const run = async (model: BuiltModel): Promise<HighsResultLike> => {
		solves++;
		try {
			const r = highs.solve(model.lp, options);
			if (r.Status === 'Time limit reached') timeLimited = true;
			return r;
		} catch (e) {
			// The WASM heap can get corrupted after a crash: reload once and retry.
			highs = await getHighs();
			return highs.solve(model.lp, options);
		}
	};

	const evaluate = (p: Picked): SolvedBuild => {
		const evaluation = evaluateBuild(
			p.variants,
			prep.sets,
			query.character,
			query.character.autoAllocate ? p.allocation : query.character.allocation,
			query.targets,
			prep.spell,
			query.range
		);
		return {
			variants: p.variants,
			allocation: evaluation.allocation,
			evaluation,
			score: exactScore(query, evaluation)
		};
	};

	// Crit levels to try.
	const spell = prep.spell;
	let levels: Array<{ c: number; critMin?: number }> = [{ c: 0 }];
	if (spell && spell.critChance > 0 && spell.critical.length) {
		const base = spell.critChance / 100;
		if (query.critMode === 'critical') levels = [{ c: 1 }];
		else if (query.critMode === 'normal') levels = [{ c: 0 }];
		else {
			const grid = [base, 0.25, 0.5, 0.75, 1].filter((c, i, a) => c >= base && a.indexOf(c) === i);
			levels = grid.map((c) => ({ c, critMin: Math.ceil(c * 100 - spell.critChance - 1e-9) }));
		}
	}
	const zeroTaylor: TaylorPoint = { E0: 0, m1: 0, m2: 0 };
	const hasMultipliers = !!spell && (prep.directions.has('spellDmgPct') || prep.directions.has('rangedDmgPct') || prep.directions.has('meleeDmgPct'));

	// Phase 1: feasibility of hard targets (with the first crit level).
	let mode: ModelOptions['mode'] = 'hard';
	let penaltyCap: number | undefined;
	onProgress('Recherche d’un stuff qui respecte les contraintes…');
	{
		const m = buildModel(prep, query, { critLevel: levels[0].c, taylor: zeroTaylor, mode: 'hard' });
		const r = await run(m);
		if (!hasSolution(r, m)) {
			if (prep.targets.length === 0) {
				return { status: 'infeasible', builds: [], info: info(), message: 'Aucun stuff possible avec ces objets verrouillés/exclus.' };
			}
			onProgress('Contraintes impossibles : recherche du stuff le plus proche…');
			const mp = buildModel(prep, query, { critLevel: levels[0].c, taylor: zeroTaylor, mode: 'minPenalty' });
			const rp = await run(mp);
			if (!hasSolution(rp, mp)) {
				return { status: 'infeasible', builds: [], info: info(), message: 'Aucun stuff possible (objets verrouillés incompatibles ?).' };
			}
			mode = 'penaltyCapped';
			penaltyCap = rp.ObjectiveValue * (1 + 1e-6) + 1e-6;
		}
	}

	// Phase 2: optimize for each crit level, re-linearizing multipliers.
	let best: { build: SolvedBuild; opts: ModelOptions } | undefined;
	for (const [li, level] of levels.entries()) {
		let taylor = zeroTaylor;
		let lastSig = '';
		const iters = hasMultipliers ? 3 : 1;
		for (let it = 0; it < iters; it++) {
			onProgress(
				levels.length > 1
					? `Optimisation (critique ${Math.round(level.c * 100)} %, ${li + 1}/${levels.length})…`
					: 'Optimisation…'
			);
			const opts: ModelOptions = { critLevel: level.c, critMin: level.critMin, taylor, mode, penaltyCap };
			const m = buildModel(prep, query, opts);
			const r = await run(m);
			if (!hasSolution(r, m)) break; // e.g. crit level unreachable together with targets
			const picked = extract(r, m, prep);
			const build = evaluate(picked);
			if (!best || build.score > best.build.score + 1e-9) best = { build, opts };
			if (!m.damageExpr || picked.signature === lastSig) break;
			lastSig = picked.signature;
			taylor = {
				E0: evalLinear(m.damageExpr, build.evaluation.total),
				m1: build.evaluation.total.spellDmgPct ?? 0,
				m2: (query.range === 'melee' ? build.evaluation.total.meleeDmgPct : build.evaluation.total.rangedDmgPct) ?? 0
			};
		}
	}
	if (!best) return { status: 'infeasible', builds: [], info: info(), message: 'Aucune solution trouvée.' };

	// Phase 3: alternatives.
	const builds = [best.build];
	const cuts: Array<Array<[string, number]>> = [];
	const firstModel = buildModel(prep, query, best.opts);
	const sigOf = (b: SolvedBuild) => b.variants.map((v) => v.key).sort().join(',');
	const seen = new Set([sigOf(best.build)]);
	cuts.push(cutFor(best.build, firstModel, prep));
	for (let a = 0; a < query.alternatives; a++) {
		onProgress(`Recherche d’alternatives (${a + 1}/${query.alternatives})…`);
		const m = buildModel(prep, query, { ...best.opts, cuts });
		const r = await run(m);
		if (!hasSolution(r, m)) break;
		const picked = extract(r, m, prep);
		cuts.push(picked.cut);
		const b = evaluate(picked);
		const sig = sigOf(b);
		if (seen.has(sig)) continue;
		seen.add(sig);
		builds.push(b);
	}
	builds.sort((x, y) => y.score - x.score);

	const allMet = builds[0].evaluation.targets.every((t) => t.met);
	return {
		status: mode === 'hard' && allMet ? 'optimal' : 'closest',
		builds,
		info: info()
	};
}

function cutFor(build: SolvedBuild, model: BuiltModel, prep: Prepared): Array<[string, number]> {
	const counts = new Map<string, number>();
	for (const v of build.variants) counts.set(v.key, (counts.get(v.key) ?? 0) + 1);
	const out: Array<[string, number]> = [];
	for (const { name, cand } of model.xVars) {
		const n = counts.get(prep.candidates[cand].variant.key);
		if (n) out.push([name, n]);
	}
	return out;
}
