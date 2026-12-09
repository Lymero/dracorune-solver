import { describe, expect, it } from 'vitest';
import { allocationCost, derivedStats, nakedStats, statPoints, valueForPoints } from './character';
import { checkDnf, parseCriteria, setBonusCount, setBonusLimit, toStatDnf } from './conditions';
import { critAt, critLevels, evalLinear, expectedDamageLinear, lineHit, spellDamage } from './damage';
import { evaluateBuild } from './evaluate';
import { resolveItemStats, rollLine, setBonus } from './items';
import { airSpell, fixtureItems, fixtureSets, multiSpell } from './test-fixtures';
import type { StatVec } from './stats';

describe('damage formula', () => {
	const line = { element: 'air' as const, min: 20, max: 24, kind: 'damage' as const };

	it('base x (100 + carac + puissance) / 100 + dommages + dommages élément', () => {
		const stats: StatVec = { agility: 900, power: 100, damage: 20, airDamage: 30 };
		// 20 * 1100 / 100 = 220, + 50 flat
		expect(lineHit(line, 20, stats, false, { range: 'ranged' })).toBe(270);
	});

	it('adds Dommages critiques only on crit', () => {
		const stats: StatVec = { agility: 900, power: 100, damage: 20, airDamage: 30, critDamage: 40 };
		expect(lineHit(line, 20, stats, false, { range: 'ranged' })).toBe(270);
		expect(lineHit(line, 20, stats, true, { range: 'ranged' })).toBe(310);
	});

	it('uses the right characteristic per element (Force for neutral and earth)', () => {
		const stats: StatVec = { strength: 100, agility: 500 };
		expect(lineHit({ ...line, element: 'neutral' }, 10, stats, false, { range: 'ranged' })).toBe(20);
		expect(lineHit({ ...line, element: 'earth' }, 10, stats, false, { range: 'ranged' })).toBe(20);
		expect(lineHit({ ...line, element: 'air' }, 10, stats, false, { range: 'ranged' })).toBe(60);
	});

	it('applies % sorts and % distance/mêlée as multipliers', () => {
		const stats: StatVec = { agility: 100, spellDmgPct: 10, rangedDmgPct: 20, meleeDmgPct: 50 };
		// 20 * 200 / 100 = 40 -> *1.1 = 44 -> *1.2 = 52.8 -> 52
		expect(lineHit(line, 20, stats, false, { range: 'ranged' })).toBe(52);
		// 44 * 1.5 = 66
		expect(lineHit(line, 20, stats, false, { range: 'melee' })).toBe(66);
	});

	it('floors negative scaling at zero', () => {
		expect(lineHit(line, 20, { agility: -300 }, false, { range: 'ranged' })).toBe(0);
	});

	it('expected damage mixes normal and crit with capped crit chance', () => {
		const stats: StatVec = { agility: 100, crit: 95 };
		const r = spellDamage(airSpell, stats, { range: 'ranged' });
		expect(r.critChance).toBe(1);
		expect(r.expected).toBe(r.critical.avg);
		const r2 = spellDamage(airSpell, { agility: 100, crit: 35 }, { range: 'ranged' });
		expect(r2.critChance).toBeCloseTo(0.5);
		expect(r2.expected).toBeCloseTo((r2.normal.avg + r2.critical.avg) / 2);
	});

	it('the linear model matches the exact formula when nothing is floored', () => {
		const stats: StatVec = { agility: 900, power: 100, damage: 20, airDamage: 30, critDamage: 40, crit: 35 };
		const exact = spellDamage(airSpell, stats, { range: 'ranged' });
		const lin = evalLinear(expectedDamageLinear(airSpell, exact.critChance), stats);
		expect(lin).toBeCloseTo(exact.expected, 6);
	});

	it('multi-element spells sum every element line', () => {
		const stats: StatVec = { agility: 100, strength: 200, intelligence: 300, chance: 400, damage: 5 };
		const r = spellDamage(multiSpell, stats, { range: 'ranged' });
		// 10*2 + 10*3 + 10*4 + 10*5 + 4*5 = 160
		expect(r.normal.avg).toBe(160);
		expect(evalLinear(expectedDamageLinear(multiSpell, 0), stats)).toBe(160);
	});
});

describe('characteristic points', () => {
	it('costs 1/2/3/4 points per 100 for elemental characteristics', () => {
		expect(allocationCost('agility', 100)).toBe(100);
		expect(allocationCost('agility', 200)).toBe(300);
		expect(allocationCost('agility', 300)).toBe(600);
		expect(allocationCost('agility', 398)).toBe(992);
		expect(allocationCost('vitality', 995)).toBe(995);
		expect(allocationCost('wisdom', 100)).toBe(300);
	});
	it('inverts the cost', () => {
		expect(statPoints(200)).toBe(995);
		expect(valueForPoints('agility', 995)).toBe(398);
		expect(valueForPoints('vitality', 995)).toBe(995);
		expect(valueForPoints('wisdom', 995)).toBe(331);
	});
	it('naked character', () => {
		expect(nakedStats(200, true)).toMatchObject({ ap: 7, mp: 3, agility: 100, vitality: 100 });
		expect(nakedStats(50, false).ap).toBe(6);
	});
});

describe('conditions', () => {
	const ctx = { level: 200, breedId: 8 };
	it('parses AND/OR with stat atoms', () => {
		const d = toStatDnf(parseCriteria('CA>100&CP<12'), ctx)!;
		expect(d).toHaveLength(1);
		expect(d[0].map((a) => [a.stat, a.op, a.value])).toEqual([
			['agility', '>', 100],
			['ap', '<', 12]
		]);
	});
	it('evaluates class and level atoms', () => {
		expect(toStatDnf(parseCriteria('PG=8'), ctx)).toBeNull();
		expect(toStatDnf(parseCriteria('PG=9'), ctx)).toEqual([]);
		expect(toStatDnf(parseCriteria('(PG=9|PG=8)&CS>50'), ctx)).toHaveLength(1);
		expect(toStatDnf(parseCriteria('PL>250'), ctx)).toEqual([]);
	});
	it('ignores unknown atoms', () => {
		expect(toStatDnf(parseCriteria('Qa=1234'), ctx)).toBeNull();
	});
	it('distinguishes base (lowercase) from total characteristics', () => {
		const d = toStatDnf(parseCriteria('Ca>100'), ctx)!;
		expect(d[0][0].base).toBe(true);
		expect(checkDnf(d, (s, base) => (base ? 50 : 500))).toBe(false);
	});
});

describe('items and sets', () => {
	it('rolls favourable values in max mode, incl. maluses', () => {
		expect(rollLine({ stat: 'initiative', min: -401, max: -500 }, 'max')).toBe(-401);
		expect(rollLine({ stat: 'vitality', min: 301, max: 350 }, 'max')).toBe(350);
		expect(rollLine({ stat: 'vitality', min: 301, max: 350 }, 'min')).toBe(301);
		expect(rollLine({ stat: 'vitality', min: 301, max: 350 }, 'avg')).toBe(325);
	});

	it('set bonuses are per threshold, not cumulative', () => {
		const s = fixtureSets[0];
		expect(setBonus(s, 1)).toEqual({});
		expect(setBonus(s, 2)).toEqual({ ap: 1, strength: 30 });
		expect(setBonus(s, 3)).toEqual({ ap: 1, mp: 1, strength: 60, airDamage: 10 });
	});

	it('evaluates totals with set bonuses and conditions', () => {
		const pick = (id: number) => {
			const it = fixtureItems.find((i) => i.id === id)!;
			return { item: it, key: String(id), stats: resolveItemStats(it, 'max') };
		};
		const ev = evaluateBuild(
			[pick(2), pick(12), pick(21), pick(30)],
			new Map(fixtureSets.map((s) => [s.id, s])),
			{ level: 200, breedId: 17, scrolls: true, allocation: { agility: 0 }, autoAllocate: false },
			{},
			[{ stat: 'ap', op: '>=', value: 9 }],
			undefined,
			'ranged'
		);
		// 7 base + 1 (dofus 30) + 1 (set 3 items)
		expect(ev.total.ap).toBe(9);
		expect(ev.total.mp).toBe(3 + 1 + 1 + 1);
		expect(ev.total.strength).toBe(100 + 100 + 60 + 60);
		// Dofus 30 needs CA>150: 100 (scroll) + 40 (boots) = 140 -> unmet
		expect(ev.unmetConditions).toEqual([30]);
		expect(ev.targets[0].met).toBe(true);
	});
});

describe('crit levels', () => {
	const combo = [{ spell: airSpell, casts: 1 }]; // base crit 15 %
	it('tries a grid of Critique thresholds', () => {
		expect(critLevels(combo, 'expected').map((l) => l.critMin)).toEqual([0, 10, 35, 60, 85]);
	});
	it('uses a Critique target as the floor of the assumed crit chance', () => {
		const levels = critLevels(combo, 'expected', 50);
		expect(levels).toEqual([{ critMin: 0, assumed: 50 }, { critMin: 60 }, { critMin: 85 }]);
		expect(critAt(airSpell, levels[0])).toBeCloseTo(0.65, 9);
		// 15 + 85 >= 100: one level is enough
		expect(critLevels(combo, 'expected', 85)).toEqual([{ critMin: 0, assumed: 85 }]);
	});
});

describe('set-bonus condition (pk)', () => {
	it('reads "Bonus de panoplies < 2" as at most 1 set bonus, and keeps it out of the stat DNF', () => {
		expect(setBonusLimit(parseCriteria('pk<2'))).toBe(1);
		expect(setBonusLimit(parseCriteria('pk<2&CA>100'))).toBe(1);
		expect(setBonusLimit(parseCriteria('pk<2|CA>100'))).toBeUndefined();
		expect(setBonusLimit(parseCriteria('PK>49999'))).toBeUndefined();
		expect(toStatDnf(parseCriteria('pk<2'), { level: 200, breedId: 1 })).toBeNull();
	});
	it('counts n - 1 bonuses per set', () => {
		expect(setBonusCount([1, 1, 1])).toBe(0);
		expect(setBonusCount([2])).toBe(1);
		expect(setBonusCount([3])).toBe(2);
		expect(setBonusCount([2, 2])).toBe(2);
	});
});

describe('stats from characteristics', () => {
	it('match DofusBook: 460 Agilité -> 46 Tacle/Fuite, 150 Sagesse -> 15 Esquive/Retrait, 100 Force -> 500 Pods', () => {
		const d = derivedStats({ agility: 460, wisdom: 150, strength: 100, chance: 105, intelligence: 10 });
		expect(d.lock).toBe(46);
		expect(d.dodge).toBe(46);
		expect(d.apParry).toBe(15);
		expect(d.mpReduction).toBe(15);
		expect(d.prospecting).toBe(10);
		expect(d.pods).toBe(500);
		expect(d.initiative).toBe(460 + 100 + 105 + 10);
	});
});
