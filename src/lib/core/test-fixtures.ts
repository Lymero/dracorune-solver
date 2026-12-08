/** Small hand-made dataset used by the unit tests (stats loosely inspired by real items). */
import type { GameData, Item, ItemSet, Spell, StatLine } from './types';
import type { SpellData } from './spells';
import type { StatKey } from './stats';

const L = (stat: StatKey, min: number, max = min): StatLine => ({ stat, min, max });

export function item(id: number, slot: Item['slot'], lines: StatLine[], extra: Partial<Item> = {}): Item {
	return { id, name: { fr: `Objet ${id}` }, level: 200, typeId: 0, slot, lines, ...extra };
}

export const fixtureItems: Item[] = [
	// amulets
	item(1, 'amulet', [L('agility', 60, 80), L('ap', 1), L('airDamage', 10, 15)]),
	item(2, 'amulet', [L('strength', 90, 100), L('earthDamage', 15, 20), L('mp', 1)], { setId: 100 }),
	// rings
	item(10, 'ring', [L('agility', 40, 50), L('crit', 3, 4)]),
	item(11, 'ring', [L('intelligence', 50, 60), L('fireDamage', 8, 10), L('airDamage', 5, 6)]),
	item(12, 'ring', [L('strength', 50, 60), L('earthResPct', 5, 7), L('earthRes', 10)], { setId: 100 }),
	item(13, 'ring', [L('agility', 20, 30), L('ap', 1)], { criteria: 'CP<12' }),
	// boots
	item(20, 'boots', [L('mp', 1), L('chance', 70, 80), L('waterDamage', 10, 12)]),
	item(21, 'boots', [L('mp', 1), L('agility', 30, 40), L('intelligence', -40, -30)], { setId: 100 }),
	// dofus
	item(30, 'dofus', [L('ap', 1), L('power', 30, 40)], { criteria: 'CA>150' }),
	item(31, 'dofus', [L('mp', 1), L('critDamage', 10)])
];

export const fixtureSets: ItemSet[] = [
	{
		id: 100,
		name: { fr: 'Panoplie Test' },
		items: [2, 12, 21],
		bonuses: [{}, {}, { ap: 1, strength: 30 }, { ap: 1, mp: 1, strength: 60, airDamage: 10 }]
	}
];

export const airSpell: Spell = {
	id: 900,
	name: { fr: 'Rafale test' },
	breedId: 17,
	level: 1,
	apCost: 3,
	critChance: 15,
	normal: [{ element: 'air', min: 20, max: 24, kind: 'damage' }],
	critical: [{ element: 'air', min: 24, max: 28, kind: 'damage' }]
};

export const multiSpell: Spell = {
	id: 901,
	name: { fr: 'Torrent test' },
	breedId: 17,
	level: 1,
	apCost: 3,
	critChance: 0,
	normal: [
		{ element: 'air', min: 10, max: 10, kind: 'damage' },
		{ element: 'earth', min: 10, max: 10, kind: 'damage' },
		{ element: 'fire', min: 10, max: 10, kind: 'damage' },
		{ element: 'water', min: 10, max: 10, kind: 'damage' }
	],
	critical: []
};

function toData(s: Spell): SpellData {
	const { id, name, breedId, ...grade } = s;
	return { id, name, breedId, grades: [grade] };
}

export const fixtureData: GameData = {
	version: 'test',
	fetchedAt: '2026-12-08T00:00:00Z',
	items: fixtureItems,
	sets: fixtureSets,
	spells: [airSpell, multiSpell].map(toData),
	breeds: [{ id: 17, name: { fr: 'Huppermage' } }]
};
