import type { SolveQuery } from '#lib/core/query.ts';
import type { SolveResult } from '#lib/core/solve.ts';
import { dataUrl } from '#lib/data.ts';
import type { WorkerRequest, WorkerResponse } from '#lib/worker/solver.worker.ts';

let worker: Worker | undefined;
let nextId = 1;

function getWorker(): Worker {
	worker ??= new Worker(new URL('./worker/solver.worker.ts', import.meta.url), { type: 'module' });
	return worker;
}

/** Stops the running solve (the worker is killed and recreated on the next call). */
export function cancelSolve() {
	worker?.terminate();
	worker = undefined;
}

export function runSolve(query: SolveQuery, onProgress: (m: string) => void): Promise<SolveResult> {
	const w = getWorker();
	const id = nextId++;
	return new Promise((resolve, reject) => {
		const onMessage = (ev: MessageEvent<WorkerResponse>) => {
			const m = ev.data;
			if (m.id !== id) return;
			if (m.type === 'progress') onProgress(m.message);
			else {
				w.removeEventListener('message', onMessage);
				if (m.type === 'done') resolve(m.result);
				else reject(new Error(m.message));
			}
		};
		w.addEventListener('message', onMessage);
		w.addEventListener('error', (e) => reject(new Error(e.message || 'Erreur du worker')), { once: true });
		const req: WorkerRequest = {
			type: 'solve',
			id,
			query: JSON.parse(JSON.stringify(query)),
			dataUrl: new URL(dataUrl(), location.href).href
		};
		w.postMessage(req);
	});
}
