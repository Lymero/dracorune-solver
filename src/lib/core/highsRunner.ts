/**
 * Runs one LP-format model with HiGHS' persistent API, which (unlike the one-shot `solve()`)
 * lets us pass a warm start and stop on a wall-clock limit from a callback.
 */
import type { Highs } from 'highs';

export interface LpRun {
	/** optimal: proven; feasible: stopped early with a solution; infeasible: proven; none: no solution found. */
	status: 'optimal' | 'feasible' | 'infeasible' | 'none';
	objective: number;
	values: Map<string, number>;
	timeLimited: boolean;
}

export interface RunOptions {
	timeLimit: number; // seconds
	gap?: number;
	/** Partial MIP start (integer columns by name); HiGHS completes and checks it. */
	start?: Map<string, number>;
	/** Called with every improving solution found during the solve. */
	onIncumbent?: (values: Map<string, number>, objective: number) => void;
}

/** Runs one model. The browser runs each solve in a worker it can kill (see lpWorkerRunner.ts). */
export type LpRunner = (lp: string, opts: RunOptions) => Promise<LpRun>;

export type HighsInstance = Pick<Highs, 'withModel' | 'constants'>;

export function runLp(highs: HighsInstance, lp: string, opts: RunOptions): LpRun {
	return highs.withModel((model) => {
		model.readModel({ format: 'lp', data: lp });
		model.options.set({
			output_flag: false,
			time_limit: opts.timeLimit,
			mip_rel_gap: opts.gap ?? 1e-4
		});
		if (opts.start && opts.start.size) {
			const indices: number[] = [];
			const values: number[] = [];
			for (const [name, v] of opts.start) {
				try {
					const i = model.getColByName(name);
					if (i >= 0) {
						indices.push(i);
						values.push(v);
					}
				} catch {
					// unknown column: ignore
				}
			}
			try {
				model.setSolution({ indices: Int32Array.from(indices), values: Float64Array.from(values) });
			} catch {
				// an unusable start is not an error
			}
		}
		const n = model.getDimensions().numCols;
		const names: string[] = [];
		for (let i = 0; i < n; i++) names.push(model.getColName(i));
		const t0 = Date.now();
		let found = false;
		let interrupted = false;
		const cb = highs.constants.callbackType;
		const res = model.run({
			[cb.mipImprovingSolution]: (e) => {
				found = true;
				const sol = e.data.mip_solution;
				if (opts.onIncumbent && sol) {
					const values = new Map<string, number>();
					for (let i = 0; i < names.length; i++) if (sol[i]) values.set(names[i], sol[i]);
					try {
						opts.onIncumbent(values, e.data.objective_function_value ?? NaN);
					} catch {
						// never let a listener break the solve
					}
				}
			},
			[cb.mipInterrupt]: (e) => {
				if (Date.now() - t0 > opts.timeLimit * 1000) {
					interrupted = true;
					e.interrupt();
				}
			}
		});
		const ms = highs.constants.modelStatus;
		const st = res.modelStatus;
		let hasPrimal = found;
		try {
			hasPrimal ||= Number(model.info.get('primal_solution_status')) === 2;
		} catch {
			// info unavailable
		}
		const values = new Map<string, number>();
		let status: LpRun['status'];
		if (st === ms.optimal) status = 'optimal';
		else if (st === ms.infeasible) status = 'infeasible';
		else status = hasPrimal ? 'feasible' : 'none';
		if (status === 'optimal' || status === 'feasible') {
			const col = model.getSolution().colValue;
			for (let i = 0; i < n; i++) values.set(names[i], col[i]);
		}
		return {
			status,
			objective: status === 'optimal' || status === 'feasible' ? model.getObjectiveValue() : NaN,
			values,
			timeLimited: interrupted || st === ms.timeLimit || st === ms.interrupted
		};
	});
}

/**
 * In-process runner (Node, tests). HiGHS' time limit is not always honoured here: a solve can
 * overrun it in one long blocking step.
 */
export function localRunner(getHighs: () => Promise<HighsInstance>): LpRunner {
	let highs: Promise<HighsInstance> | undefined;
	return async (lp, opts) => {
		highs ??= getHighs();
		try {
			return runLp(await highs, lp, opts);
		} catch {
			// The WASM heap can be corrupted after a crash: reload once and retry.
			highs = getHighs();
			return runLp(await highs, lp, opts);
		}
	};
}
