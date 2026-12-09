/**
 * DofusBook import link. DofusBook opens a pre-filled stuff from its "Dofus-Stuffer" import page:
 *   https://www.dofusbook.net/fr/equipement/dofus-stuffer/objets?stuff=<token>
 * where the token is base64(msgpack([caracs, points, level, flags, counts, ids])):
 * - caracs: 51 numbers, the character's stats outside items (CARAC_INDEX order). DofusBook
 *   shows caracs minus a level-200 character's own stats (7 PA, 3 PM, 1050 Vitalité…) as
 *   "Forgemagie globale": we put there what Dracorunes and exos change on the items,
 * - points: the characteristic points (Base column): Vitalité, Sagesse, Force, Intelligence,
 *   Chance, Agilité, then zeros,
 * - level: character level, flags: 0,
 * - counts: how many item ids each of the 10 slot groups holds, in this order:
 *   cape, hat, belt, boots, amulet, rings, dofus (incl. trophies and prysmaradites), shield,
 *   weapon, pet,
 * - ids: the Ankama item ids (DofusDB uses the same ids), group after group.
 * The link opens in the player's own browser, so the stuff is saved to their own DofusBook
 * account from there. Scrolls (parchemins) are 100 more in each characteristic's carac: DofusBook
 * then fills its Parcho column (when Dracorunes remove a characteristic it may show the same
 * total as smithmagic instead). Mapping checked against dofusbook.net on 2026-12-09.
 */
import { resolveItemStats } from '#lib/core/items.ts';
import type { Characteristic, StatKey, StatVec } from '#lib/core/stats.ts';
import type { ItemVariant, RollMode, SlotKind } from '#lib/core/types.ts';

export const DOFUSBOOK_IMPORT_URL = 'https://www.dofusbook.net/fr/equipement/dofus-stuffer/objets';

const GROUPS: SlotKind[] = ['cape', 'hat', 'belt', 'boots', 'amulet', 'ring', 'dofus', 'shield', 'weapon', 'pet'];
const CARAC_COUNT = 51;

/** Index of each stat in caracs (stats not listed, e.g. % Ré Sorts, cannot be carried). */
export const CARAC_INDEX: Partial<Record<StatKey, number>> = {
	vitality: 0, wisdom: 1, strength: 2, intelligence: 3, chance: 4, agility: 5,
	ap: 6, mp: 7, initiative: 8, prospecting: 9, range: 10, summons: 11,
	apReduction: 12, apParry: 13, mpReduction: 14, mpParry: 15, crit: 16, heals: 17,
	lock: 18, dodge: 19, damage: 20, power: 21, critDamage: 22, pods: 23,
	neutralDamage: 24, earthDamage: 25, fireDamage: 26, waterDamage: 27, airDamage: 28,
	reflect: 29, trapDamage: 30, trapPower: 31, pushDamage: 32,
	spellDmgPct: 33, weaponDmgPct: 34, meleeDmgPct: 35, rangedDmgPct: 36,
	neutralRes: 37, neutralResPct: 38, earthRes: 39, earthResPct: 40, fireRes: 41, fireResPct: 42,
	waterRes: 43, waterResPct: 44, airRes: 45, airResPct: 46, critRes: 47, pushRes: 48,
	rangedResPct: 49, meleeResPct: 50
};

/** The character's own stats, which DofusBook subtracts from caracs. */
function ownStats(level: number): StatVec {
	return { vitality: 55 + 5 * (level - 1), ap: level >= 100 ? 7 : 6, mp: 3, summons: 1, prospecting: 100, pods: 1000 };
}

const SCROLL = 100;
const POINT_ORDER: Characteristic[] = ['vitality', 'wisdom', 'strength', 'intelligence', 'chance', 'agility'];

/** What Dracorunes and exos change, summed over the build (item stats vs their plain roll). */
export function smithmagicDelta(variants: readonly ItemVariant[], rollMode: RollMode): StatVec {
	const out: StatVec = {};
	for (const v of variants) {
		if (!v.rune && !v.exo) continue;
		const base = resolveItemStats(v.item, rollMode);
		const keys = new Set([...Object.keys(base), ...Object.keys(v.stats)] as StatKey[]);
		for (const k of keys) {
			const d = (v.stats[k] ?? 0) - (base[k] ?? 0);
			if (d) out[k] = (out[k] ?? 0) + d;
		}
	}
	return out;
}

/** Minimal MessagePack encoder for what the token holds: arrays of integers. */
function msgpack(value: number | unknown[], out: number[] = []): number[] {
	if (Array.isArray(value)) {
		const n = value.length;
		if (n < 16) out.push(0x90 | n);
		else if (n < 0x10000) out.push(0xdc, n >> 8, n & 0xff);
		else out.push(0xdd, (n >>> 24) & 0xff, (n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff);
		for (const v of value) msgpack(v as number | unknown[], out);
		return out;
	}
	const v = Math.round(value);
	if (v < 0) {
		if (v >= -32) out.push(v & 0xff);
		else if (v >= -0x80) out.push(0xd0, v & 0xff);
		else if (v >= -0x8000) out.push(0xd1, (v >> 8) & 0xff, v & 0xff);
		else out.push(0xd2, (v >>> 24) & 0xff, (v >> 16) & 0xff, (v >> 8) & 0xff, v & 0xff);
	} else if (v < 0x80) out.push(v);
	else if (v < 0x100) out.push(0xcc, v);
	else if (v < 0x10000) out.push(0xcd, v >> 8, v & 0xff);
	else out.push(0xce, (v >>> 24) & 0xff, (v >> 16) & 0xff, (v >> 8) & 0xff, v & 0xff);
	return out;
}

function base64(bytes: number[]): string {
	let s = '';
	for (const b of bytes) s += String.fromCharCode(b);
	return btoa(s);
}

export interface DofusbookBuild {
	variants: readonly ItemVariant[];
	allocation?: Partial<Record<Characteristic, number>>;
}

export function dofusbookToken(build: DofusbookBuild, level: number, rollMode: RollMode = 'max', scrolls = false): string {
	const counts: number[] = [];
	const ids: number[] = [];
	for (const g of GROUPS) {
		const inGroup = build.variants.filter((v) => v.item.slot === g).map((v) => v.item.id);
		counts.push(inGroup.length);
		ids.push(...inGroup);
	}
	const caracs = new Array<number>(CARAC_COUNT).fill(0);
	const own = ownStats(level);
	const delta = smithmagicDelta(build.variants, rollMode);
	for (const [k, i] of Object.entries(CARAC_INDEX) as Array<[StatKey, number]>) caracs[i] = (own[k] ?? 0) + (delta[k] ?? 0);
	if (scrolls) POINT_ORDER.forEach((c, i) => (caracs[i] += SCROLL));
	const points = new Array<number>(CARAC_COUNT).fill(0);
	POINT_ORDER.forEach((c, i) => (points[i] = build.allocation?.[c] ?? 0));
	return base64(msgpack([caracs, points, level, 0, counts, ids]));
}

/** Stats changed by Dracorunes/exos that DofusBook cannot hold. */
export function dofusbookMissing(build: DofusbookBuild, rollMode: RollMode = 'max'): StatKey[] {
	return (Object.keys(smithmagicDelta(build.variants, rollMode)) as StatKey[]).filter((k) => CARAC_INDEX[k] === undefined);
}

export function dofusbookUrl(build: DofusbookBuild, level: number, rollMode: RollMode = 'max', scrolls = false): string {
	return `${DOFUSBOOK_IMPORT_URL}?stuff=${encodeURIComponent(dofusbookToken(build, level, rollMode, scrolls))}`;
}
