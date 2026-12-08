/**
 * Internal stat keys and their mapping to DofusDB "characteristic" ids.
 * Every computation in the app (solver, evaluation, Dracorunes) works on these keys.
 */

export const STAT_KEYS = [
	'vitality',
	'wisdom',
	'strength',
	'intelligence',
	'chance',
	'agility',
	'ap',
	'mp',
	'range',
	'summons',
	'crit',
	'power',
	'damage',
	'critDamage',
	'neutralDamage',
	'earthDamage',
	'fireDamage',
	'waterDamage',
	'airDamage',
	'pushDamage',
	'heals',
	'initiative',
	'prospecting',
	'pods',
	'lock',
	'dodge',
	'apReduction',
	'mpReduction',
	'apParry',
	'mpParry',
	'neutralResPct',
	'earthResPct',
	'fireResPct',
	'waterResPct',
	'airResPct',
	'neutralRes',
	'earthRes',
	'fireRes',
	'waterRes',
	'airRes',
	'critRes',
	'pushRes',
	'spellDmgPct',
	'weaponDmgPct',
	'rangedDmgPct',
	'meleeDmgPct',
	'spellResPct',
	'weaponResPct',
	'rangedResPct',
	'meleeResPct',
	'weaponPower',
	'trapDamage',
	'trapPower',
	'reflect'
] as const;

export type StatKey = (typeof STAT_KEYS)[number];

/** Sparse stat vector. Missing keys are 0. */
export type StatVec = Partial<Record<StatKey, number>>;

/** DofusDB characteristic id -> stat key. Ids not listed here are ignored. */
export const CHARACTERISTIC_TO_STAT: Record<number, StatKey> = {
	1: 'ap',
	10: 'strength',
	11: 'vitality',
	12: 'wisdom',
	13: 'chance',
	14: 'agility',
	15: 'intelligence',
	16: 'damage',
	18: 'crit',
	19: 'range',
	23: 'mp',
	25: 'power',
	26: 'summons',
	27: 'apParry',
	28: 'mpParry',
	31: 'weaponPower',
	33: 'earthResPct',
	34: 'fireResPct',
	35: 'waterResPct',
	36: 'airResPct',
	37: 'neutralResPct',
	40: 'pods',
	44: 'initiative',
	48: 'prospecting',
	49: 'heals',
	50: 'reflect',
	54: 'earthRes',
	55: 'fireRes',
	56: 'waterRes',
	57: 'airRes',
	58: 'neutralRes',
	69: 'trapPower',
	70: 'trapDamage',
	78: 'dodge',
	79: 'lock',
	82: 'apReduction',
	83: 'mpReduction',
	84: 'pushDamage',
	85: 'pushRes',
	86: 'critDamage',
	87: 'critRes',
	88: 'earthDamage',
	89: 'fireDamage',
	90: 'waterDamage',
	91: 'airDamage',
	92: 'neutralDamage',
	120: 'rangedDmgPct',
	121: 'rangedResPct',
	122: 'weaponDmgPct',
	123: 'spellDmgPct',
	124: 'meleeResPct',
	125: 'meleeDmgPct',
	141: 'spellResPct',
	142: 'weaponResPct'
};

export const ELEMENTS = ['neutral', 'earth', 'fire', 'water', 'air'] as const;
export type Element = (typeof ELEMENTS)[number];
/** The four "real" elements that have their own characteristic. */
export const MAIN_ELEMENTS = ['earth', 'fire', 'water', 'air'] as const;
export type MainElement = (typeof MAIN_ELEMENTS)[number];

/** Characteristic that scales damage of each element (neutral uses Force). */
export const ELEMENT_STAT: Record<Element, StatKey> = {
	neutral: 'strength',
	earth: 'strength',
	fire: 'intelligence',
	water: 'chance',
	air: 'agility'
};

export const ELEMENT_DAMAGE: Record<Element, StatKey> = {
	neutral: 'neutralDamage',
	earth: 'earthDamage',
	fire: 'fireDamage',
	water: 'waterDamage',
	air: 'airDamage'
};

export const ELEMENT_RES_PCT: Record<Element, StatKey> = {
	neutral: 'neutralResPct',
	earth: 'earthResPct',
	fire: 'fireResPct',
	water: 'waterResPct',
	air: 'airResPct'
};

export const ELEMENT_RES_FIXED: Record<Element, StatKey> = {
	neutral: 'neutralRes',
	earth: 'earthRes',
	fire: 'fireRes',
	water: 'waterRes',
	air: 'airRes'
};

/** Main characteristics, the ones you can put points into. */
export const CHARACTERISTICS = [
	'vitality',
	'wisdom',
	'strength',
	'intelligence',
	'chance',
	'agility'
] as const;
export type Characteristic = (typeof CHARACTERISTICS)[number];

export function addInto(target: StatVec, src: StatVec, factor = 1): StatVec {
	for (const k in src) {
		const key = k as StatKey;
		const v = (src[key] ?? 0) * factor;
		if (v === 0) continue;
		const next = (target[key] ?? 0) + v;
		if (next === 0) delete target[key];
		else target[key] = next;
	}
	return target;
}

export function get(v: StatVec, k: StatKey): number {
	return v[k] ?? 0;
}
