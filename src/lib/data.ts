import { asset } from '$app/paths';
import type { GameData } from '#lib/core/types.ts';

let cache: Promise<GameData> | undefined;

export function dataUrl(): string {
	return (asset as (file: string) => string)('/data/game.json');
}

export function loadGameData(): Promise<GameData> {
	cache ??= fetch(dataUrl()).then((r) => {
		if (!r.ok) throw new Error(`HTTP ${r.status}`);
		return r.json() as Promise<GameData>;
	});
	return cache;
}

export function normalizeSearch(s: string): string {
	return s
		.normalize('NFD')
		.replace(/[̀-ͯ]/g, '')
		.toLowerCase();
}
