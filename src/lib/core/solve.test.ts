/**
 * End-to-end solver tests: the HiGHS result is compared with an exhaustive brute force over
 * every legal combination of the fixture items and all their Dracorune variants.
 */
import highsLoader from 'highs';
import { describe, expect, it } from 'vitest';
import { dracoruneVariants } from './dracorune';
import { assignExos, exoEligible, normalizeExos, type ExoOffer } from './exo';
import { evaluateBuild } from './evaluate';
import { maxCopies, resolveItemStats } from './items';
import { defaultQuery, type SolveQuery } from './query';
import { solveQuery } from './solve';
import { localRunner, type HighsInstance } from './highsRunner';
import { fixtureData } from './test-fixtures';
import { resolveCombo } from './prepare';
import { SLOT_CAPACITY, type ItemVariant, type SlotKind } from './types';
import type { StatKey } from './stats';

const getHighs = localRunner(() => highsLoader() as unknown as Promise<HighsInstance>);

function allVariants(allow: boolean, excluded: number[] = []): ItemVariant[] {
	const out: ItemVariant[] = [];
	for (const item of fixtureData.items) {
		if (excluded.includes(item.id)) continue;
		const stats = resolveItemStats(item, 'max');
		out.push({ item, key: String(item.id), stats });
		if (allow) out.push(...dracoruneVariants(item, stats));
	}
	return out;
}

/** Every legal way to fill one slot kind. */
function slotOptions(vs: ItemVariant[], slot: SlotKind): ItemVariant[][] {
	const list = vs.filter((v) => v.item.slot === slot);
	const cap = SLOT_CAPACITY[slot];
	const res: ItemVariant[][] = [];
	const rec = (start: number, cur: ItemVariant[]) => {
		res.push([...cur]);
		if (cur.length === cap) return;
		for (let i = start; i < list.length; i++) {
			const v = list[i];
			const sameItem = cur.filter((c) => c.item.id === v.item.id).length;
			if (sameItem >= maxCopies(v.item)) continue;
			cur.push(v);
			rec(i, cur); // i (not i+1): the same variant may be taken twice when copies allow
			cur.pop();
		}
	};
	rec(0, []);
	// remove duplicates where the same variant was picked twice but copies=1
	return res.filter((combo) => {
		const counts = new Map<number, number>();
		for (const v of combo) counts.set(v.item.id, (counts.get(v.item.id) ?? 0) + 1);
		return combo.every((v) => (counts.get(v.item.id) ?? 0) <= maxCopies(v.item));
	});
}

/** Every way to place the exos (each unit on a distinct eligible item, or not at all). */
function exoPlacements(build: ItemVariant[], exos: ExoOffer[]): ItemVariant[][] {
	const units = exos.flatMap((e) => Array.from({ length: e.count }, () => e));
	const out: ItemVariant[][] = [];
	const rec = (u: number, cur: ItemVariant[]) => {
		if (u === units.length) return void out.push(cur);
		rec(u + 1, cur);
		const e = units[u];
		cur.forEach((v, i) => {
			if (v.exo || !exoEligible(v.item, e.stat)) return;
			const next = [...cur];
			next[i] = { ...v, exo: { stat: e.stat, value: e.value }, stats: { ...v.stats, [e.stat]: (v.stats[e.stat] ?? 0) + e.value } };
			rec(u + 1, next);
		});
	};
	rec(0, build);
	return out;
}

function bruteForce(query: SolveQuery) {
	const vs = allVariants(query.allowDracorunes, query.excludedItems);
	const slots = [...new Set(vs.map((v) => v.item.slot))];
	const options = slots.map((s) => slotOptions(vs, s));
	const sets = new Map(fixtureData.sets.map((s) => [s.id, s]));
	const spell = resolveCombo(fixtureData, query);
	let best = -Infinity;
	let bestAp = -Infinity;
	const rec = (i: number, cur: ItemVariant[]) => {
		if (i === options.length) {
			for (const build of exoPlacements(cur, normalizeExos(query.exos))) leaf(build);
			return;
		}
		for (const o of options[i]) rec(i + 1, [...cur, ...o]);
	};
	const leaf = (cur: ItemVariant[]) => {
		{
			const ev = evaluateBuild(cur, sets, query.character, query.character.allocation, query.targets, spell, query.range);
			if (ev.unmetConditions.length) return;
			bestAp = Math.max(bestAp, ev.total.ap ?? 0);
			if (!ev.targets.every((t) => t.met)) return;
			let s = 0;
			for (const [k, w] of Object.entries(query.weights)) s += (w ?? 0) * (ev.total[k as StatKey] ?? 0);
			if (ev.damage) s += (query.damageWeight ?? 1) * ev.damage.expected;
			best = Math.max(best, s);
		}
	};
	rec(0, []);
	return { best, bestAp };
}

function baseQuery(over: Partial<SolveQuery>): SolveQuery {
	const q = defaultQuery();
	return {
		...q,
		character: { level: 200, breedId: 17, scrolls: true, allocation: {}, autoAllocate: false },
		targets: [],
		alternatives: 0,
		...over
	};
}

describe('solver vs brute force', () => {
	it('maximizes weighted stats exactly, with set bonuses, conditions and Dracorunes', async () => {
		const q = baseQuery({
			weights: { agility: 1, vitality: 0.1, airDamage: 5 },
			targets: [
				{ stat: 'ap', op: '>=', value: 9 },
				{ stat: 'mp', op: '>=', value: 5 }
			]
		});
		const res = await solveQuery(fixtureData, q, getHighs);
		const bf = bruteForce(q);
		expect(res.status).toBe('optimal');
		expect(res.builds[0].evaluation.unmetConditions).toEqual([]);
		expect(res.builds[0].score).toBeCloseTo(bf.best, 6);
	});

	it('counts what characteristics add (Tacle per 10 Agilité, floored) like the evaluation', async () => {
		const q = baseQuery({
			weights: { lock: 1, prospecting: 0.5, airDamage: 0.1 },
			targets: [{ stat: 'ap', op: '>=', value: 9 }]
		});
		const res = await solveQuery(fixtureData, q, getHighs);
		const bf = bruteForce(q);
		const total = res.builds[0].evaluation.total;
		expect(total.lock).toBe(Math.floor((total.agility ?? 0) / 10));
		expect(res.builds[0].score).toBeCloseTo(bf.best, 6);
	});

	it('same without Dracorunes', async () => {
		const q = baseQuery({
			allowDracorunes: false,
			weights: { strength: 1, earthResPct: 3 },
			targets: [{ stat: 'mp', op: '>=', value: 5 }]
		});
		const res = await solveQuery(fixtureData, q, getHighs);
		const bf = bruteForce(q);
		expect(res.builds[0].score).toBeCloseTo(bf.best, 6);
	});

	it('maximizes a combo of spells with their casts (within flooring error)', async () => {
		const q = baseQuery({
			combo: [
				{ spellId: 900, casts: 2 },
				{ spellId: 901, casts: 1 }
			],
			targets: [{ stat: 'ap', op: '>=', value: 8 }],
			// Dofus 30 needs Agilité > 150: a known limit of the pruning (README) would show here
			excludedItems: [30]
		});
		const res = await solveQuery(fixtureData, q, getHighs);
		const bf = bruteForce(q);
		expect(res.status).toBe('optimal');
		const dmg = res.builds[0].evaluation.damage!;
		expect(dmg.spells.map((x) => [x.spell.id, x.casts])).toEqual([[900, 2], [901, 1]]);
		expect(dmg.expected).toBeCloseTo(2 * dmg.spells[0].result.expected + dmg.spells[1].result.expected, 9);
		// 2 casts x (1 line normal + 1 line crit) + 4 lines: a few points of flooring at most
		expect(res.builds[0].score).toBeGreaterThanOrEqual(bf.best - 8);
		expect(res.builds[0].score).toBeLessThanOrEqual(bf.best + 1e-9);
	});

	it('maximizes multi-element spell damage (within flooring error)', async () => {
		const q = baseQuery({
			spellId: 901,
			targets: [{ stat: 'ap', op: '>=', value: 8 }]
		});
		const res = await solveQuery(fixtureData, q, getHighs);
		const bf = bruteForce(q);
		expect(res.status).toBe('optimal');
		// 4 damage lines, each floored once: at most 4 points of difference
		expect(res.builds[0].score).toBeGreaterThanOrEqual(bf.best - 4);
		expect(res.builds[0].score).toBeLessThanOrEqual(bf.best + 1e-9);
	});

	it('maximizes expected damage of a crit spell (crit grid)', async () => {
		const q = baseQuery({ spellId: 900, critMode: 'expected' });
		const res = await solveQuery(fixtureData, q, getHighs);
		const bf = bruteForce(q);
		expect(res.builds[0].score).toBeGreaterThanOrEqual(bf.best * 0.97);
	});

	it('falls back to the closest build when targets are impossible', async () => {
		const q = baseQuery({ targets: [{ stat: 'ap', op: '>=', value: 20 }], weights: { agility: 1 } });
		const res = await solveQuery(fixtureData, q, getHighs);
		const bf = bruteForce({ ...q, targets: [] });
		expect(res.status).toBe('closest');
		const ap = res.builds[0].evaluation.targets[0];
		expect(ap.met).toBe(false);
		expect(ap.actual).toBe(bf.bestAp);
	});

	it('returns distinct alternatives sorted by score', async () => {
		const q = baseQuery({ weights: { agility: 1 }, alternatives: 3 });
		const res = await solveQuery(fixtureData, q, getHighs);
		expect(res.builds.length).toBeGreaterThan(1);
		const sigs = res.builds.map((b) => b.variants.map((v) => v.key).sort().join());
		expect(new Set(sigs).size).toBe(sigs.length);
		for (let i = 1; i < res.builds.length; i++)
			expect(res.builds[i].score).toBeLessThanOrEqual(res.builds[i - 1].score + 1e-9);
	});

	it('honours locked and excluded items', async () => {
		const q = baseQuery({ weights: { agility: 1 }, lockedItems: [20], excludedItems: [1] });
		const res = await solveQuery(fixtureData, q, getHighs);
		const ids = res.builds[0].variants.map((v) => v.item.id);
		expect(ids).toContain(20);
		expect(ids).not.toContain(1);
	});
});

describe('trophies with "Bonus de panoplies < 2"', () => {
	it('never wear a set with 3 items next to such a trophy', async () => {
		const trophy = { id: 32, name: { fr: 'Trophée test' }, level: 150, typeId: 151, slot: 'dofus' as const, lines: [{ stat: 'strength' as const, min: 200, max: 200 }], criteria: 'pk<2' };
		const data = { ...fixtureData, items: [...fixtureData.items, trophy] };
		const free = await solveQuery(data, baseQuery({ weights: { strength: 1, mp: 100 }, excludedItems: [32] }), getHighs);
		// without the trophy, the best build wears the 3 set items
		expect(free.builds[0].evaluation.setCounts.find((c) => c.set.id === 100)?.count).toBe(3);
		const res = await solveQuery(data, baseQuery({ weights: { strength: 1, mp: 100 }, lockedItems: [32] }), getHighs);
		const b = res.builds[0];
		expect(b.variants.map((v) => v.item.id)).toContain(32);
		expect(b.evaluation.unmetConditions).toEqual([]);
		expect(b.evaluation.setCounts.find((c) => c.set.id === 100)?.count ?? 0).toBeLessThanOrEqual(2);
	});
});

describe('characteristic allocation', () => {
	it('spends points with increasing costs', async () => {
		const q = baseQuery({
			character: { level: 200, breedId: 17, scrolls: false, allocation: {}, autoAllocate: true },
			weights: { agility: 1 },
			excludedItems: fixtureData.items.map((i) => i.id)
		});
		const res = await solveQuery(fixtureData, q, getHighs);
		expect(res.builds[0].allocation.agility).toBe(398);
		expect(res.builds[0].evaluation.pointsUsed).toBeLessThanOrEqual(995);
	});
});

describe('exos and overs', () => {
	it('only on items without a line of that stat, never on Dofus', () => {
		const [amuAp, , , , , ringAp, bootsMp] = fixtureData.items;
		expect(exoEligible(amuAp, 'ap')).toBe(false);
		expect(exoEligible(amuAp, 'mp')).toBe(true);
		expect(exoEligible(ringAp, 'crit')).toBe(true);
		expect(exoEligible(bootsMp, 'mp')).toBe(false);
		expect(exoEligible(fixtureData.items.find((i) => i.slot === 'dofus')!, 'range')).toBe(false);
	});

	it('assigns one exo per item by matching', () => {
		const vs = allVariants(false).filter((v) => [1, 10, 20].includes(v.item.id));
		// amulet 1 has PA and boots 20 have PM: the PA exo must go on the boots or the ring,
		// the PM exo on the amulet or the ring.
		const out = assignExos(vs, [{ stat: 'ap', value: 1, count: 1 }, { stat: 'mp', value: 1, count: 2 }], [1, 2]);
		expect(out.filter((v) => v.exo).length).toBe(3);
		for (const v of out) if (v.exo) expect(exoEligible(v.item, v.exo.stat)).toBe(true);
	});

	it('solver places exos optimally (vs brute force)', async () => {
		const q = baseQuery({
			allowDracorunes: false,
			weights: { agility: 1, airDamage: 5 },
			targets: [
				{ stat: 'ap', op: '>=', value: 10 },
				{ stat: 'mp', op: '>=', value: 6 }
			],
			exos: [
				{ stat: 'ap', value: 1, count: 1 },
				{ stat: 'mp', value: 1, count: 1 },
				{ stat: 'agility', value: 20, count: 1 }
			]
		});
		const res = await solveQuery(fixtureData, q, getHighs);
		const bf = bruteForce(q);
		expect(bf.best).toBeGreaterThan(-Infinity);
		expect(res.status).toBe('optimal');
		expect(res.builds[0].score).toBeCloseTo(bf.best, 6);
		const placed = res.builds[0].variants.filter((v) => v.exo);
		for (const v of placed) expect(exoEligible(v.item, v.exo!.stat)).toBe(true);
		// at most what was offered (two copies of the same ring are two items, each may get one)
		for (const e of q.exos!) expect(placed.filter((v) => v.exo!.stat === e.stat).length).toBeLessThanOrEqual(e.count);
	});
});
