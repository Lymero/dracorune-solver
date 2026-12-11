import type { Element, StatKey, StatVec } from './stats';

export type Lang = 'fr' | 'en';
export type I18nText = Partial<Record<Lang, string>> & { fr: string };

export const SLOT_KINDS = [
	'amulet',
	'weapon',
	'ring',
	'belt',
	'boots',
	'shield',
	'hat',
	'cape',
	'pet',
	'dofus'
] as const;
export type SlotKind = (typeof SLOT_KINDS)[number];

/** How many items of a slot kind can be worn at once. */
export const SLOT_CAPACITY: Record<SlotKind, number> = {
	amulet: 1,
	weapon: 1,
	ring: 2,
	belt: 1,
	boots: 1,
	shield: 1,
	hat: 1,
	cape: 1,
	pet: 1,
	dofus: 6
};

/** One effect line of an item, as a roll range. */
export interface StatLine {
	stat: StatKey;
	min: number;
	max: number;
}

/** Normalized item, as stored in static/data/items.json. */
export interface Item {
	id: number;
	name: I18nText;
	level: number;
	typeId: number;
	slot: SlotKind;
	setId?: number;
	/** Raw DofusDB criterion string, e.g. "CA>100&CP<12". */
	criteria?: string;
	twoHanded?: boolean;
	/** Prysmaradites: at most one can be worn. */
	prysmaradite?: boolean;
	/** Items of Volkorne/Boréale/Nocturlabe sets cannot be draconized. */
	noDracorune?: boolean;
	iconId?: number;
	lines: StatLine[];
}

export interface ItemSet {
	id: number;
	name: I18nText;
	items: number[];
	/** bonuses[k] = total bonus when k items of the set are worn (not cumulative). */
	bonuses: StatVec[];
}

export type DamageEffectKind = 'damage' | 'steal';

export interface SpellDamageLine {
	element: Element;
	min: number;
	max: number;
	kind: DamageEffectKind;
}

/** A spell at one grade, ready for damage computations. */
export interface Spell {
	id: number;
	name: I18nText;
	breedId: number;
	level: number; // min player level for this grade
	apCost: number;
	critChance: number; // base crit probability (%), 0 = cannot crit
	normal: SpellDamageLine[];
	critical: SpellDamageLine[];
	/** A weapon hit: Puissance (armes) adds to Puissance, % dommages d'armes replaces % dommages sorts. */
	weapon?: boolean;
}

export interface Breed {
	id: number;
	name: I18nText;
}

export interface GameData {
	version: string;
	fetchedAt: string;
	items: Item[];
	sets: ItemSet[];
	spells: import('./spells').SpellData[];
	breeds: Breed[];
}

export type RollMode = 'max' | 'avg' | 'min';

export type DracoruneKind = 'ocre' | 'pourpre' | 'turquoise' | 'emeraude' | 'ivoire' | 'ebene';

export interface RuneApplication {
	rune: DracoruneKind;
	from?: Element;
	to?: Element;
}

/** An item with rolls resolved and optionally a Dracorune applied. */
export interface ItemVariant {
	item: Item;
	key: string; // unique key "itemId" or "itemId:rune:from:to"
	rune?: RuneApplication;
	/** Exo/over placed on this item by the solver. */
	exo?: { stat: StatKey; value: number };
	stats: StatVec;
}
