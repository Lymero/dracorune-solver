import { describe, expect, it } from 'vitest';
import { applyEbene } from './core/dracorune';
import { dofusbookMissing, dofusbookToken, dofusbookUrl, DOFUSBOOK_IMPORT_URL } from './dofusbook';
import { item } from './core/test-fixtures';
import type { ItemVariant } from './core/types';

const v = (id: number, slot: Parameters<typeof item>[1]): ItemVariant => ({ item: item(id, slot, []), key: String(id), stats: {} });

/** Minimal MessagePack decoder for the token (arrays and integers). */
function decode(token: string): unknown {
	const b = Array.from(atob(token), (c) => c.charCodeAt(0));
	let p = 0;
	const u = (n: number) => {
		let x = 0;
		for (let i = 0; i < n; i++) x = x * 256 + b[p++];
		return x;
	};
	const read = (): unknown => {
		const t = b[p++];
		if (t < 0x80) return t;
		if (t >= 0xe0) return t - 256;
		if ((t & 0xf0) === 0x90) return Array.from({ length: t & 0x0f }, read);
		if (t === 0xdc) return Array.from({ length: u(2) }, read);
		if (t === 0xcc) return u(1);
		if (t === 0xcd) return u(2);
		if (t === 0xce) return u(4);
		if (t === 0xd0) return ((u(1) + 0x80) % 0x100) - 0x80;
		if (t === 0xd1) return ((u(2) + 0x8000) % 0x10000) - 0x8000;
		throw new Error(`unexpected byte ${t}`);
	};
	return read();
}

describe('DofusBook import link', () => {
	it('lists the item ids in DofusBook slot-group order', () => {
		const variants = [v(8231, 'weapon'), v(100, 'ring'), v(70000, 'cape'), v(101, 'ring'), v(7754, 'dofus')];
		const [, , level, flags, counts, ids] = decode(dofusbookToken({ variants }, 200)) as number[][];
		expect(level).toBe(200);
		expect(flags).toBe(0);
		// cape, hat, belt, boots, amulet, rings, dofus, shield, weapon, pet
		expect(counts).toEqual([1, 0, 0, 0, 0, 2, 1, 0, 1, 0]);
		expect(ids).toEqual([70000, 100, 101, 7754, 8231]);
	});

	it('puts the characteristic points in the Base column', () => {
		const [, points] = decode(dofusbookToken({ variants: [], allocation: { vitality: 300, agility: 100 } }, 200)) as number[][];
		expect(points.length).toBe(51);
		expect(points.slice(0, 6)).toEqual([300, 0, 0, 0, 0, 100]);
	});

	it('carries Dracorunes and exos as global smithmagic on top of the character stats', () => {
		const shield = item(1, 'shield', [{ stat: 'chance', min: 80, max: 80 }]);
		const hat = item(2, 'hat', [{ stat: 'vitality', min: 300, max: 300 }]);
		const variants: ItemVariant[] = [
			{ item: shield, key: '1:ebene::', rune: { rune: 'ebene' }, stats: applyEbene({ chance: 80 })! },
			{ item: hat, key: '2+exo', exo: { stat: 'ap', value: 1 }, stats: { vitality: 300, ap: 1 } }
		];
		const [caracs] = decode(dofusbookToken({ variants }, 200)) as number[][];
		expect(caracs[0]).toBe(1050); // Vitalité: the character's own, unchanged
		expect(caracs[4]).toBe(-80); // Chance removed by Ébène
		expect(caracs[21]).toBe(56); // Puissance added
		expect(caracs[6]).toBe(8); // 7 PA + the exo
		expect(caracs[7]).toBe(3);
		expect(dofusbookMissing({ variants })).toEqual([]);
	});

	it('adds the scrolls to each characteristic', () => {
		const [caracs] = decode(dofusbookToken({ variants: [] }, 200, 'max', true)) as number[][];
		expect(caracs.slice(0, 6)).toEqual([1150, 100, 100, 100, 100, 100]);
		expect(caracs[6]).toBe(7);
	});

	it('builds a link to the Dofus-Stuffer import page', () => {
		const url = dofusbookUrl({ variants: [v(1, 'hat')] }, 200);
		expect(url.startsWith(`${DOFUSBOOK_IMPORT_URL}?stuff=`)).toBe(true);
		expect(new URL(url).searchParams.get('stuff')).toBe(dofusbookToken({ variants: [v(1, 'hat')] }, 200));
	});
});
