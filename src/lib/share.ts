import { defaultQuery, type SolveQuery } from '#lib/core/query.ts';

export function encodeQuery(q: SolveQuery): string {
	const json = JSON.stringify(q);
	const bytes = new TextEncoder().encode(json);
	let bin = '';
	for (const b of bytes) bin += String.fromCharCode(b);
	return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function decodeQuery(s: string): SolveQuery | null {
	try {
		const b64 = s.replace(/-/g, '+').replace(/_/g, '/');
		const bin = atob(b64);
		const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
		const parsed = JSON.parse(new TextDecoder().decode(bytes));
		const d = defaultQuery();
		return { ...d, ...parsed, character: { ...d.character, ...parsed.character } };
	} catch {
		return null;
	}
}
