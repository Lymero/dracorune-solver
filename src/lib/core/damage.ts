/**
 * Spell damage formulas.
 *
 * Per damage line (element e, base roll b):
 *   hit = floor( b * max(0, 100 + Carac_e + Puissance) / 100 + Dommages + Dommages_e [+ Dommages critiques] )
 *   hit = floor( hit * (100 + %Dommages sorts) / 100 )
 *   hit = floor( hit * (100 + %Dommages distance | %Dommages mêlée) / 100 )
 * Carac_e is Force for Neutre and Terre, Intelligence for Feu, Chance for Eau, Agilité for Air.
 * Crit chance = base crit of the spell + Critique, capped to [0, 100] %. Spells with 0 base crit
 * cannot crit.
 *
 * Everything before the % multipliers is linear in item stats, which is what lets the solver
 * maximize damage exactly (see model.ts for how crit chance and % multipliers are handled).
 */
import { ELEMENT_DAMAGE, ELEMENT_STAT, type StatKey, type StatVec } from './stats';
import type { Spell, SpellDamageLine } from './types';

export type RangeKind = 'ranged' | 'melee';

export interface DamageOptions {
	range: RangeKind;
}

export interface HitRange {
	min: number;
	max: number;
	avg: number;
}

export interface SpellDamageResult {
	normal: HitRange;
	critical: HitRange;
	critChance: number; // 0..1
	expected: number;
}

const g = (s: StatVec, k: StatKey) => s[k] ?? 0;

export function lineHit(
	line: SpellDamageLine,
	base: number,
	stats: StatVec,
	crit: boolean,
	opts: DamageOptions
): number {
	const carac = g(stats, ELEMENT_STAT[line.element]);
	const scale = Math.max(0, 100 + carac + g(stats, 'power'));
	const flat =
		g(stats, 'damage') + g(stats, ELEMENT_DAMAGE[line.element]) + (crit ? g(stats, 'critDamage') : 0);
	let hit = Math.floor((base * scale) / 100 + flat + 1e-9);
	hit = Math.max(0, hit);
	hit = Math.floor((hit * Math.max(0, 100 + g(stats, 'spellDmgPct'))) / 100 + 1e-9);
	const rangePct = opts.range === 'melee' ? g(stats, 'meleeDmgPct') : g(stats, 'rangedDmgPct');
	hit = Math.floor((hit * Math.max(0, 100 + rangePct)) / 100 + 1e-9);
	return hit;
}

function linesRange(
	lines: SpellDamageLine[],
	stats: StatVec,
	crit: boolean,
	opts: DamageOptions
): HitRange {
	let min = 0;
	let max = 0;
	for (const l of lines) {
		const lo = Math.min(l.min, l.max);
		const hi = Math.max(l.min, l.max);
		min += lineHit(l, lo, stats, crit, opts);
		max += lineHit(l, hi, stats, crit, opts);
	}
	return { min, max, avg: (min + max) / 2 };
}

export function critChance(spell: Spell, stats: StatVec): number {
	if (spell.critChance <= 0 || spell.critical.length === 0) return 0;
	return Math.min(1, Math.max(0, (spell.critChance + g(stats, 'crit')) / 100));
}

export function spellDamage(spell: Spell, stats: StatVec, opts: DamageOptions): SpellDamageResult {
	const normal = linesRange(spell.normal, stats, false, opts);
	const critical = spell.critical.length
		? linesRange(spell.critical, stats, true, opts)
		: { ...normal };
	const c = critChance(spell, stats);
	return { normal, critical, critChance: c, expected: (1 - c) * normal.avg + c * critical.avg };
}

/** Linear expression: constant + sum(coef[stat] * stat). */
export interface LinearExpr {
	constant: number;
	coef: StatVec;
}

function addCoef(e: LinearExpr, k: StatKey, v: number) {
	e.coef[k] = (e.coef[k] ?? 0) + v;
}

function linesLinear(lines: SpellDamageLine[], crit: boolean, weight: number, e: LinearExpr) {
	for (const l of lines) {
		const avg = (l.min + l.max) / 2;
		e.constant += weight * avg;
		addCoef(e, ELEMENT_STAT[l.element], (weight * avg) / 100);
		addCoef(e, 'power', (weight * avg) / 100);
		addCoef(e, 'damage', weight);
		addCoef(e, ELEMENT_DAMAGE[l.element], weight);
		if (crit) addCoef(e, 'critDamage', weight);
	}
}

/**
 * Expected average damage before % multipliers and floors, for a FIXED crit chance c (0..1):
 *   (1 - c) * normal + c * critical
 * This is linear in the stats.
 */
export function expectedDamageLinear(spell: Spell, c: number): LinearExpr {
	const e: LinearExpr = { constant: 0, coef: {} };
	const crit = spell.critical.length ? c : 0;
	linesLinear(spell.normal, false, 1 - crit, e);
	if (crit > 0) linesLinear(spell.critical, true, crit, e);
	return e;
}

export function evalLinear(e: LinearExpr, stats: StatVec): number {
	let v = e.constant;
	for (const k in e.coef) v += (e.coef[k as StatKey] ?? 0) * g(stats, k as StatKey);
	return v;
}

/** Stats that influence a spell's damage. */
export function damageStats(spell: Spell, range: RangeKind): StatKey[] {
	const set = new Set<StatKey>(['power', 'damage', 'spellDmgPct']);
	set.add(range === 'melee' ? 'meleeDmgPct' : 'rangedDmgPct');
	for (const l of [...spell.normal, ...spell.critical]) {
		set.add(ELEMENT_STAT[l.element]);
		set.add(ELEMENT_DAMAGE[l.element]);
	}
	if (spell.critChance > 0 && spell.critical.length) {
		set.add('crit');
		set.add('critDamage');
	}
	return [...set];
}
