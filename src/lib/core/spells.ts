import type { Breed, I18nText, Spell, SpellDamageLine } from './types';

/** One grade (rank) of a spell. */
export interface SpellGrade {
	level: number; // minimum character level
	apCost: number;
	critChance: number;
	normal: SpellDamageLine[];
	critical: SpellDamageLine[];
}

/** Spell as stored in static/data, with all its grades. */
export interface SpellData {
	id: number;
	name: I18nText;
	breedId: number;
	grades: SpellGrade[];
	weapon?: boolean;
}

/** Highest grade usable at `level`, flattened into a Spell. */
export function spellAtLevel(s: SpellData, level: number): Spell | undefined {
	const usable = s.grades.filter((g) => g.level <= level && g.normal.length > 0);
	const g = usable[usable.length - 1];
	if (!g) return undefined;
	return { id: s.id, name: s.name, breedId: s.breedId, ...g, ...(s.weapon ? { weapon: true } : {}) };
}

export function spellsForBreed(all: SpellData[], breedId: number, level: number): SpellData[] {
	return all.filter((s) => s.breedId === breedId && spellAtLevel(s, level));
}

export type { Breed };
