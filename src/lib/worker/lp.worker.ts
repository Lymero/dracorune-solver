/// <reference lib="webworker" />
// Runs single HiGHS solves for lpWorkerRunner. Kept separate from the orchestrating worker so a
// solve that overruns its time limit can be killed without losing the search state.
import highsLoader from 'highs';
import wasmUrl from 'highs/runtime?url';
import { runLp, type HighsInstance, type LpRun } from '#lib/core/highsRunner.ts';

export type LpRequest = { id: number; lp: string; timeLimit: number; gap?: number; start?: Map<string, number> };
export type LpResponse =
	| { type: 'incumbent'; id: number; values: Map<string, number>; objective: number }
	| { type: 'result'; id: number; result: LpRun }
	| { type: 'error'; id: number; message: string };

const load = () =>
	highsLoader({ locateFile: (f: string) => (f.endsWith('.wasm') ? wasmUrl : f) }) as unknown as Promise<HighsInstance>;
let highs = load();

self.onmessage = async (ev: MessageEvent<LpRequest>) => {
	const { id, lp, timeLimit, gap, start } = ev.data;
	const post = (m: LpResponse) => (self as unknown as Worker).postMessage(m);
	const opts = {
		timeLimit,
		gap,
		start,
		onIncumbent: (values: Map<string, number>, objective: number) => post({ type: 'incumbent', id, values, objective })
	};
	try {
		let result: LpRun;
		try {
			result = runLp(await highs, lp, opts);
		} catch {
			highs = load();
			result = runLp(await highs, lp, opts);
		}
		post({ type: 'result', id, result });
	} catch (e) {
		post({ type: 'error', id, message: e instanceof Error ? e.message : String(e) });
	}
};
