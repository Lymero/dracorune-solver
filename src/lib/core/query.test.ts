import { describe, expect, it } from 'vitest';
import { defaultQuery, sanitizeQuery } from './query';
import { decodeQuery, encodeQuery } from '../share';

describe('sanitizeQuery', () => {
	it('fills missing fields and turns an old single-spell link into a combo', () => {
		const q = sanitizeQuery({ spellId: 14342, targets: [{ stat: 'ap', op: '>=', value: 12 }] } as never);
		expect(q.combo).toEqual([{ spellId: 14342, casts: 1 }]);
		expect(q.spellId).toBeUndefined();
		expect(q.exos).toEqual([]);
		expect(q.character).toEqual(defaultQuery().character);
	});

	it('clamps numbers and drops incomplete rows (emptied fields are null)', () => {
		const q = sanitizeQuery({
			...defaultQuery(),
			character: { ...defaultQuery().character, level: 999 },
			targets: [{ stat: 'ap', op: '>=', value: null as never }, { stat: 'mp', op: '>=', value: 6 }],
			combo: [{ spellId: 1, casts: 0 }],
			exos: [{ stat: 'ap', value: 1, count: null as never }, { stat: 'mp', value: 0, count: 1 }],
			timeLimit: null as never,
			alternatives: 99
		});
		expect(q.character.level).toBe(200);
		expect(q.targets).toEqual([{ stat: 'mp', op: '>=', value: 6, weight: undefined }]);
		expect(q.combo).toEqual([{ spellId: 1, casts: 1 }]);
		expect(q.exos).toEqual([{ stat: 'ap', value: 1, count: 1 }]);
		expect(q.timeLimit).toBe(20);
		expect(q.alternatives).toBe(5);
	});

	it('survives a round trip through a share link, and rejects garbage', () => {
		const q = sanitizeQuery({ ...defaultQuery(), combo: [{ spellId: 5, casts: 2 }] });
		expect(decodeQuery(encodeQuery(q))).toEqual(q);
		expect(decodeQuery('%%%')).toBeNull();
	});
});

describe('combo with the same spell twice', () => {
	it('merges the rows into one entry with the casts added (no duplicate rows in the results)', async () => {
		const { resolveCombo } = await import('./prepare');
		const { fixtureData } = await import('./test-fixtures');
		const q = { ...defaultQuery(), combo: [{ spellId: 900, casts: 1 }, { spellId: 901, casts: 1 }, { spellId: 900, casts: 2 }] };
		const combo = resolveCombo(fixtureData, q)!;
		expect(combo.map((c) => [c.spell.id, c.casts])).toEqual([
			[900, 3],
			[901, 1]
		]);
	});
});
