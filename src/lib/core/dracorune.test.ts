import { describe, expect, it } from 'vitest';
import {
	applyEbene,
	applyElementalRune,
	applyIvoire,
	dracoruneVariants,
	isDracoruneForbiddenSetName
} from './dracorune';
import { item } from './test-fixtures';

describe('elemental Dracorunes', () => {
	it('moves the characteristic and the matching damage together (Force + Terre -> Agilité + Air)', () => {
		const out = applyElementalRune({ strength: 100, earthDamage: 10, vitality: 300 }, 'earth', 'air');
		expect(out).toEqual({ agility: 100, airDamage: 10, vitality: 300 });
	});

	it('moves only the line that exists', () => {
		expect(applyElementalRune({ chance: 80 }, 'water', 'fire')).toEqual({ intelligence: 80 });
		expect(applyElementalRune({ waterDamage: 12 }, 'water', 'fire')).toEqual({ fireDamage: 12 });
	});

	it('cannot convert into an element already on the item (Force + Agilité item)', () => {
		expect(applyElementalRune({ strength: 50, agility: 50 }, 'earth', 'air')).toBeNull();
		// a damage line also counts as presence
		expect(applyElementalRune({ strength: 50, airDamage: 5 }, 'earth', 'air')).toBeNull();
	});

	it('cannot convert an element that is not on the item', () => {
		expect(applyElementalRune({ strength: 50 }, 'fire', 'air')).toBeNull();
	});

	it('Anneau Tique: Émeraude blocked while Air damage exists, allowed once it is removed', () => {
		const tique = { intelligence: 60, fireDamage: 8, airDamage: 5 };
		expect(applyElementalRune(tique, 'fire', 'air')).toBeNull();
		const smithed = { intelligence: 60, fireDamage: 8 };
		expect(applyElementalRune(smithed, 'fire', 'air')).toEqual({ agility: 60, airDamage: 8 });
	});

	it('moves negative values too', () => {
		expect(applyElementalRune({ strength: -100, vitality: 200 }, 'earth', 'water')).toEqual({
			chance: -100,
			vitality: 200
		});
	});
});

describe('Dracorune Ivoire', () => {
	it('moves both % and fixed resistance of one element', () => {
		expect(applyIvoire({ earthResPct: 7, earthRes: 10, critRes: 5 }, 'earth', 'air')).toEqual({
			airResPct: 7,
			airRes: 10,
			critRes: 5
		});
	});
	it('never touches Neutral resistances, as source or target', () => {
		expect(applyIvoire({ neutralResPct: 7, neutralRes: 10 }, 'neutral', 'air')).toBeNull();
		expect(applyIvoire({ earthResPct: 7 }, 'earth', 'neutral')).toBeNull();
		// a Neutral line does not block converting another element
		expect(applyIvoire({ neutralResPct: 5, earthResPct: 7 }, 'earth', 'fire')).toEqual({ neutralResPct: 5, fireResPct: 7 });
	});
	it('refuses an element already present', () => {
		expect(applyIvoire({ earthResPct: 7, fireResPct: 5 }, 'earth', 'fire')).toBeNull();
	});
	it('moves negative resistances', () => {
		expect(applyIvoire({ earthRes: -5 }, 'earth', 'air')).toEqual({ airRes: -5 });
	});
});

describe('Dracorune Ébène', () => {
	it('uses the highest value, not the sum (100 Force + 100 Chance -> 70 Puissance)', () => {
		expect(applyEbene({ strength: 100, chance: 100 })).toEqual({ power: 70 });
	});

	it('patch-note example: 100 Force, 10 Terre, 50 Chance, 5 Eau -> 70 Puissance and 7 Dommages', () => {
		expect(applyEbene({ strength: 100, earthDamage: 10, chance: 50, waterDamage: 5 })).toEqual({
			power: 70,
			damage: 7
		});
	});

	it('keeps negative lines and ignores them in the conversion', () => {
		expect(applyEbene({ agility: 80, intelligence: -100, vitality: 250 })).toEqual({
			power: 56,
			intelligence: -100,
			vitality: 250
		});
	});

	it('adds to existing Puissance / Dommages lines', () => {
		expect(applyEbene({ agility: 100, power: 10, damage: 2, airDamage: 10 })).toEqual({
			power: 80,
			damage: 9
		});
	});

	it('does nothing on items without positive elemental lines', () => {
		expect(applyEbene({ vitality: 300, strength: -50 })).toBeNull();
	});
});

describe('variant generation', () => {
	it('lists every legal conversion once', () => {
		const it_ = item(1, 'ring', []);
		const vs = dracoruneVariants(it_, { strength: 50, earthDamage: 5, earthResPct: 5 });
		const keys = vs.map((v) => v.key).sort();
		expect(keys).toEqual(
			[
				'1:pourpre:earth:fire',
				'1:turquoise:earth:water',
				'1:emeraude:earth:air',
				'1:ivoire:earth:fire',
				'1:ivoire:earth:water',
				'1:ivoire:earth:air',
				'1:ebene::'
			].sort()
		);
	});

	it('respects forbidden sets', () => {
		expect(isDracoruneForbiddenSetName('Panoplie Volkorne')).toBe(true);
		expect(isDracoruneForbiddenSetName('Panoplie Boréale')).toBe(true);
		expect(isDracoruneForbiddenSetName('Panoplie du Nocturlabe')).toBe(true);
		expect(isDracoruneForbiddenSetName('Panoplie du Comte Harebourg')).toBe(false);
		const it_ = item(1, 'ring', [], { noDracorune: true });
		expect(dracoruneVariants(it_, { strength: 50 })).toEqual([]);
	});

	it('only applies to items with a smithmagic job', () => {
		expect(dracoruneVariants(item(1, 'dofus', []), { strength: 50 })).toEqual([]);
		expect(dracoruneVariants(item(1, 'pet', []), { strength: 50 })).toEqual([]);
		expect(dracoruneVariants(item(1, 'hat', []), { strength: 50 }).length).toBeGreaterThan(0);
	});

	it('applies to shields (Façomage): Quatre-feuilles 80 Chance -> 56 Puissance with Ébène', () => {
		const ebene = dracoruneVariants(item(1, 'shield', []), { chance: 80 }).find((v) => v.rune?.rune === 'ebene');
		expect(ebene?.stats.chance ?? 0).toBe(0);
		expect(ebene?.stats.power).toBe(56);
	});

	it('filters targets', () => {
		const it_ = item(1, 'ring', []);
		const vs = dracoruneVariants(it_, { strength: 50, earthResPct: 5 }, { elementTargets: ['air'], resTargets: [], ebene: false });
		expect(vs.map((v) => v.key)).toEqual(['1:emeraude:earth:air']);
	});
});
