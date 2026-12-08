import type { SolveQuery } from '#lib/core/query.ts';
import type { SolveResult } from '#lib/core/solve.ts';
import { dataUrl } from '#lib/data.ts';
import type { WorkerRequest, WorkerResponse } from '#lib/worker/solver.worker.ts';

let worker: Worker | undefined;
let nextId = 1;
let stopCurrent: (() => void) | undefined;

function getWorker(): Worker {
	worker ??= new Worker(new URL('./worker/solver.worker.ts', import.meta.url), { type: 'module' });
	return worker;
}

function killWorker() {
	worker?.terminate();
	worker = undefined;
}

/**
 * Stops the running solve. The best build found so far (if any) is returned by the pending
 * runSolve() promise.
 */
export function cancelSolve() {
	stopCurrent?.();
}

/**
 * Runs a solve in the Web Worker. HiGHS can occasionally spend a long time in one blocking
 * step, so the time budget is enforced here: when it runs out, the worker is killed and the
 * best build it streamed so far is returned.
 */
export function runSolve(
	query: SolveQuery,
	onProgress: (m: string) => void,
	onSnapshot: (r: SolveResult) => void = () => {}
): Promise<SolveResult> {
	const w = getWorker();
	const id = nextId++;
	return new Promise((resolve, reject) => {
		let snapshot: SolveResult | undefined;
		let done = false;
		const finish = (r: SolveResult | Error) => {
			if (done) return;
			done = true;
			clearTimeout(timer);
			w.removeEventListener('message', onMessage);
			w.removeEventListener('error', onError);
			stopCurrent = undefined;
			if (r instanceof Error) reject(r);
			else resolve(r);
		};
		const stop = () => {
			killWorker();
			finish(snapshot ?? new Error('Arrêté avant d’avoir trouvé un stuff.'));
		};
		stopCurrent = stop;
		const budgetMs = ((query.timeLimit ?? 20) + 3) * 1000;
		const timer = setTimeout(stop, budgetMs);
		const onMessage = (ev: MessageEvent<WorkerResponse>) => {
			const m = ev.data;
			if (m.id !== id) return;
			if (m.type === 'progress') onProgress(m.message);
			else if (m.type === 'snapshot') {
				snapshot = m.result;
				onSnapshot(m.result);
			}
			else if (m.type === 'done') finish(m.result);
			else finish(new Error(m.message));
		};
		w.addEventListener('message', onMessage);
		const onError = (e: ErrorEvent) => {
			killWorker();
			finish(snapshot ?? new Error(e.message || 'Erreur du worker'));
		};
		w.addEventListener('error', onError);
		const req: WorkerRequest = {
			type: 'solve',
			id,
			query: JSON.parse(JSON.stringify(query)),
			dataUrl: new URL(dataUrl(), location.href).href
		};
		w.postMessage(req);
	});
}
