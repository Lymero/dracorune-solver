import { describe, expect, it } from 'vitest';
import { evaluateBuild } from '#lib/core/evaluate.ts';
import { resolveItemStats } from '#lib/core/items.ts';
import { fixtureData } from '#lib/core/test-fixtures.ts';
import type { ItemVariant } from '#lib/core/types.ts';
import { buildToText } from './exportText.ts';

describe('buildToText', () => {
	it('lists items by slot with Dracorune and exo, points and totals', () => {
		const byId = (id: number) => fixtureData.items.find((i) => i.id === id)!;
		const v = (id: number): ItemVariant => ({ item: byId(id), key: String(id), stats: resolveItemStats(byId(id), 'max') });
		const variants: ItemVariant[] = [
			v(20),
			{ ...v(1), rune: { rune: 'ebene' } },
			{ ...v(10), exo: { stat: 'ap', value: 1 }, stats: { ...v(10).stats, ap: 1 } }
		];
		const character = { level: 200, breedId: 17, scrolls: true, allocation: {}, autoAllocate: true };
		const evaluation = evaluateBuild(variants, new Map(), character, { agility: 100 }, [], undefined, 'ranged');
		const txt = buildToText({ variants, allocation: { agility: 100 }, evaluation, score: 0 }, { title: 'Stuff', link: 'https://x/#q=1' });
		const lines = txt.split('\n');
		expect(lines[0]).toBe('Stuff');
		expect(lines[2]).toMatch(/^Amulette : Objet 1 \(niv\. 200\) — Dracorune Ébène$/);
		expect(lines[3]).toMatch(/^Anneau : Objet 10 .* — Exo à faire \+1 PA$/);
		expect(lines[4]).toMatch(/^Bottes : Objet 20/);
		expect(txt).toContain('Points investis : 100 Agilité');
		expect(txt).toMatch(/Total : 9 PA/);
		expect(txt.endsWith('https://x/#q=1')).toBe(true);
	});
});
