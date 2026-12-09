/**
 * Dracorune rules (Dofus 3.8 patch notes, incl. the 2 December clarifications).
 *
 * - Elemental runes (Ocre = Force/Terre, Pourpre = Intelligence/Feu, Turquoise = Chance/Eau,
 *   Émeraude = Agilité/Air) move ONE source element (its characteristic line AND its damage
 *   line, whichever exist) to the rune's element. The target element must not already be on
 *   the item. Negative lines are moved too.
 * - Ivoire moves one resistance element (both % and fixed lines) to any element that is not
 *   already on the item. Critical/push/ranged/melee resistances are not affected, and neither
 *   are Neutral resistances: Neutral is neither a source nor a target (confirmed in game).
 * - Ébène removes every POSITIVE elemental characteristic and damage line and replaces them by
 *   a single Puissance line = 70 % of the highest characteristic, and a single Dommages line =
 *   70 % of the highest elemental damage. Negative lines are kept as they are.
 * - What counts is the item's actual lines (e.g. an item whose Air damage was removed by
 *   classic smithmagic can receive Émeraude): we work on the resolved stat vector.
 * - One rune per item. Volkorne, Boréale and Nocturlabe items cannot be draconized.
 */
import {
	ELEMENT_DAMAGE,
	ELEMENT_RES_FIXED,
	ELEMENT_RES_PCT,
	ELEMENT_STAT,
	ELEMENTS,
	MAIN_ELEMENTS,
	type Element,
	type MainElement,
	type StatKey,
	type StatVec
} from './stats';
import type { DracoruneKind, Item, ItemVariant, RuneApplication } from './types';

export const ELEMENTAL_RUNE_TARGET: Record<'ocre' | 'pourpre' | 'turquoise' | 'emeraude', MainElement> =
	{
		ocre: 'earth',
		pourpre: 'fire',
		turquoise: 'water',
		emeraude: 'air'
	};

export const RUNE_FOR_ELEMENT: Record<MainElement, DracoruneKind> = {
	earth: 'ocre',
	fire: 'pourpre',
	water: 'turquoise',
	air: 'emeraude'
};

/** Ébène multiplies the highest value by this factor. */
export const EBENE_FACTOR = 0.7;

/**
 * Whether Neutral damage counts as "elemental damage" for Ébène. The patch notes say
 * "tous les dommages élémentaires"; Neutral is an element of damage in Dofus, so we include it.
 */
export const EBENE_INCLUDES_NEUTRAL_DAMAGE = true;

/** Rounding applied to Ébène results (patch-note examples are exact, so this is a guess). */
export function ebeneRound(v: number): number {
	return Math.floor(v * EBENE_FACTOR + 1e-9);
}

const NO_DRACORUNE_SET_WORDS = ['volkorne', 'boréale', 'boreale', 'nocturlabe'];

export function isDracoruneForbiddenSetName(setNameFr: string | undefined): boolean {
	if (!setNameFr) return false;
	const n = setNameFr.toLowerCase();
	return NO_DRACORUNE_SET_WORDS.some((w) => n.includes(w));
}

const nz = (v: StatVec, k: StatKey) => (v[k] ?? 0) !== 0;

/** Main elements present on the item (characteristic or damage line, positive or negative). */
export function presentMainElements(stats: StatVec): MainElement[] {
	return MAIN_ELEMENTS.filter((e) => nz(stats, ELEMENT_STAT[e]) || nz(stats, ELEMENT_DAMAGE[e]));
}

/** Resistance elements present on the item (% or fixed line). */
export function presentResElements(stats: StatVec): Element[] {
	return ELEMENTS.filter((e) => nz(stats, ELEMENT_RES_PCT[e]) || nz(stats, ELEMENT_RES_FIXED[e]));
}

function move(stats: StatVec, from: StatKey, to: StatKey) {
	const v = stats[from] ?? 0;
	delete stats[from];
	if (v !== 0) stats[to] = (stats[to] ?? 0) + v;
}

/** Apply an elemental rune converting `from` into `to`. Returns null if not allowed. */
export function applyElementalRune(
	stats: StatVec,
	from: MainElement,
	to: MainElement
): StatVec | null {
	if (from === to) return null;
	const present = presentMainElements(stats);
	if (!present.includes(from) || present.includes(to)) return null;
	const out: StatVec = { ...stats };
	move(out, ELEMENT_STAT[from], ELEMENT_STAT[to]);
	move(out, ELEMENT_DAMAGE[from], ELEMENT_DAMAGE[to]);
	return out;
}

/** Apply Ivoire converting resistances of `from` into `to`. Returns null if not allowed. */
export function applyIvoire(stats: StatVec, from: Element, to: Element): StatVec | null {
	if (from === to || from === 'neutral' || to === 'neutral') return null;
	const present = presentResElements(stats);
	if (!present.includes(from) || present.includes(to)) return null;
	const out: StatVec = { ...stats };
	move(out, ELEMENT_RES_PCT[from], ELEMENT_RES_PCT[to]);
	move(out, ELEMENT_RES_FIXED[from], ELEMENT_RES_FIXED[to]);
	return out;
}

/** Apply Ébène. Returns null if the item has no positive elemental line. */
export function applyEbene(stats: StatVec): StatVec | null {
	const statKeys = MAIN_ELEMENTS.map((e) => ELEMENT_STAT[e]);
	const dmgElements: Element[] = EBENE_INCLUDES_NEUTRAL_DAMAGE ? [...ELEMENTS] : [...MAIN_ELEMENTS];
	const dmgKeys = dmgElements.map((e) => ELEMENT_DAMAGE[e]);
	let maxStat = 0;
	let maxDmg = 0;
	const out: StatVec = { ...stats };
	for (const k of statKeys) {
		const v = out[k] ?? 0;
		if (v > 0) {
			maxStat = Math.max(maxStat, v);
			delete out[k];
		}
	}
	for (const k of dmgKeys) {
		const v = out[k] ?? 0;
		if (v > 0) {
			maxDmg = Math.max(maxDmg, v);
			delete out[k];
		}
	}
	if (maxStat === 0 && maxDmg === 0) return null;
	const p = ebeneRound(maxStat);
	const d = ebeneRound(maxDmg);
	if (p) out.power = (out.power ?? 0) + p;
	if (d) out.damage = (out.damage ?? 0) + d;
	return out;
}

/**
 * Dracorunes are applied in smithmagic workshops, so only items that have a smithmagic job can
 * receive one: no Dofus/trophies/prysmaradites or pets/mounts. Shields can (Façomage).
 */
export function canDraconize(item: Item): boolean {
	return item.slot !== 'dofus' && item.slot !== 'pet';
}

export interface VariantFilter {
	/** Elements an elemental rune may convert INTO (default: all). */
	elementTargets?: readonly MainElement[];
	/** Resistance elements Ivoire may convert INTO (default: all but Neutral). Empty = no Ivoire. */
	resTargets?: readonly Element[];
	/** Generate the Ébène variant (default true). */
	ebene?: boolean;
}

export function variantKey(item: Item, rune?: RuneApplication): string {
	if (!rune) return String(item.id);
	return [item.id, rune.rune, rune.from ?? '', rune.to ?? ''].join(':');
}

/**
 * All Dracorune variants of an item (excluding the untouched base variant), given its resolved
 * stats. Duplicated stat vectors are removed.
 */
export function dracoruneVariants(
	item: Item,
	stats: StatVec,
	filter: VariantFilter = {}
): ItemVariant[] {
	if (item.noDracorune || !canDraconize(item)) return [];
	const out: ItemVariant[] = [];
	const elementTargets = filter.elementTargets ?? MAIN_ELEMENTS;
	const resTargets = filter.resTargets ?? MAIN_ELEMENTS;

	for (const from of presentMainElements(stats)) {
		for (const to of elementTargets) {
			const s = applyElementalRune(stats, from, to);
			if (!s) continue;
			const rune: RuneApplication = { rune: RUNE_FOR_ELEMENT[to], from, to };
			out.push({ item, key: variantKey(item, rune), rune, stats: s });
		}
	}
	for (const from of presentResElements(stats)) {
		for (const to of resTargets) {
			const s = applyIvoire(stats, from, to);
			if (!s) continue;
			const rune: RuneApplication = { rune: 'ivoire', from, to };
			out.push({ item, key: variantKey(item, rune), rune, stats: s });
		}
	}
	if (filter.ebene !== false) {
		const s = applyEbene(stats);
		if (s) {
			const rune: RuneApplication = { rune: 'ebene' };
			out.push({ item, key: variantKey(item, rune), rune, stats: s });
		}
	}
	return out;
}
