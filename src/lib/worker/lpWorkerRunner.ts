import type { LpRun, LpRunner } from '#lib/core/highsRunner.ts';
import type { LpRequest, LpResponse } from './lp.worker.ts';

/**
 * Runs each solve in a dedicated worker. HiGHS sometimes stays in one blocking step far past its
 * time limit; then the worker is killed and the last solution it streamed is used, so every
 * solve really ends within its limit (plus a short grace period).
 */
export function lpWorkerRunner(makeWorker: () => Worker, graceMs = 1000): LpRunner {
	let worker: Worker | undefined;
	let nextId = 1;
	return (lp, opts) =>
		new Promise<LpRun>((resolve) => {
			const w = (worker ??= makeWorker());
			const id = nextId++;
			let last: { values: Map<string, number>; objective: number } | undefined;
			let settled = false;
			const fromLast = (): LpRun =>
				last
					? { status: 'feasible', objective: last.objective, values: last.values, timeLimited: true }
					: { status: 'none', objective: NaN, values: new Map(), timeLimited: true };
			const kill = () => {
				w.terminate();
				if (worker === w) worker = undefined;
			};
			const settle = (r: LpRun) => {
				if (settled) return;
				settled = true;
				clearTimeout(timer);
				w.removeEventListener('message', onMessage);
				w.removeEventListener('error', onError);
				resolve(r);
			};
			const timer = setTimeout(() => {
				kill();
				settle(fromLast());
			}, opts.timeLimit * 1000 + graceMs);
			const onMessage = (ev: MessageEvent<LpResponse>) => {
				const m = ev.data;
				if (m.id !== id) return;
				if (m.type === 'incumbent') {
					last = { values: m.values, objective: m.objective };
					opts.onIncumbent?.(m.values, m.objective);
				} else if (m.type === 'result') settle(m.result);
				else {
					kill();
					settle(fromLast());
				}
			};
			const onError = () => {
				kill();
				settle(fromLast());
			};
			w.addEventListener('message', onMessage);
			w.addEventListener('error', onError);
			const req: LpRequest = { id, lp, timeLimit: opts.timeLimit, gap: opts.gap, start: opts.start };
			w.postMessage(req);
		});
}
