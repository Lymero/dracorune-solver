import { describe, expect, it } from 'vitest';
import { dofusbookToken, dofusbookUrl, DOFUSBOOK_IMPORT_URL } from './dofusbook';
import { item } from './core/test-fixtures';
import type { ItemVariant } from './core/types';

const v = (id: number, slot: Parameters<typeof item>[1]): ItemVariant => ({ item: item(id, slot, []), key: String(id), stats: {} });

/** Bytes of the token, decoded. */
const bytes = (token: string) => Array.from(atob(token), (c) => c.charCodeAt(0));

describe('DofusBook import link', () => {
	it('encodes [caracs, points, level, flags, counts, ids] as msgpack, slot groups in DofusBook order', () => {
		const build = [v(8231, 'weapon'), v(100, 'ring'), v(70000, 'cape'), v(101, 'ring'), v(7754, 'dofus')];
		const b = bytes(dofusbookToken(build, 200));
		const zeros = [0xdc, 0, 51, ...new Array(51).fill(0)];
		expect(b).toEqual([
			0x96,
			...zeros,
			...zeros,
			0xcc, 200, // level
			0, // flags
			0x9a, 1, 0, 0, 0, 0, 2, 1, 0, 1, 0, // cape, hat, belt, boots, amulet, rings, dofus, shield, weapon, pet
			0x95, 0xce, 0, 1, 0x11, 0x70, 100, 101, 0xcd, 0x1e, 0x4a, 0xcd, 0x20, 0x27 // 70000, 100, 101, 7754, 8231
		]);
	});

	it('builds a URL-safe link to the Dofus-Stuffer import page', () => {
		const url = dofusbookUrl([v(1, 'hat')], 200);
		expect(url.startsWith(`${DOFUSBOOK_IMPORT_URL}?stuff=`)).toBe(true);
		const token = new URL(url).searchParams.get('stuff')!;
		expect(token).toBe(dofusbookToken([v(1, 'hat')], 200));
	});
});
