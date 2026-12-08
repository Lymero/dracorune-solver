/// <reference lib="webworker" />
import highsLoader from 'highs';
import wasmUrl from 'highs/runtime?url';
import { solveQuery, type HighsLike } from '#lib/core/solve.ts';
import type { SolveQuery } from '#lib/core/query.ts';
import type { GameData } from '#lib/core/types.ts';

export type WorkerRequest = { type: 'solve'; id: number; query: SolveQuery; dataUrl: string };
export type WorkerResponse =
	| { type: 'progress'; id: number; message: string }
	| { type: 'done'; id: number; result: Awaited<ReturnType<typeof solveQuery>> }
	| { type: 'error'; id: number; message: string };

let dataPromise: Promise<GameData> | undefined;
let dataPromiseUrl = '';

function loadData(url: string) {
	if (!dataPromise || dataPromiseUrl !== url) {
		dataPromiseUrl = url;
		dataPromise = fetch(url).then((r) => {
			if (!r.ok) throw new Error(`HTTP ${r.status}`);
			return r.json();
		});
	}
	return dataPromise;
}

const getHighs = () =>
	highsLoader({ locateFile: (f: string) => (f.endsWith('.wasm') ? wasmUrl : f) }) as unknown as Promise<HighsLike>;

self.onmessage = async (ev: MessageEvent<WorkerRequest>) => {
	const msg = ev.data;
	if (msg.type !== 'solve') return;
	const post = (r: WorkerResponse) => (self as unknown as Worker).postMessage(r);
	try {
		const data = await loadData(msg.dataUrl);
		const result = await solveQuery(data, msg.query, getHighs, (message) =>
			post({ type: 'progress', id: msg.id, message })
		);
		post({ type: 'done', id: msg.id, result });
	} catch (e) {
		post({ type: 'error', id: msg.id, message: e instanceof Error ? e.message : String(e) });
	}
};
