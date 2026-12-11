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
	opts: DamageOptions,
	weapon = false
): number {
	const carac = g(stats, ELEMENT_STAT[line.element]);
	const scale = Math.max(0, 100 + carac + g(stats, 'power') + (weapon ? g(stats, 'weaponPower') : 0));
	const flat =
		g(stats, 'damage') + g(stats, ELEMENT_DAMAGE[line.element]) + (crit ? g(stats, 'critDamage') : 0);
	let hit = Math.floor((base * scale) / 100 + flat + 1e-9);
	hit = Math.max(0, hit);
	hit = Math.floor((hit * Math.max(0, 100 + g(stats, weapon ? 'weaponDmgPct' : 'spellDmgPct'))) / 100 + 1e-9);
	const rangePct = opts.range === 'melee' ? g(stats, 'meleeDmgPct') : g(stats, 'rangedDmgPct');
	hit = Math.floor((hit * Math.max(0, 100 + rangePct)) / 100 + 1e-9);
	return hit;
}

function linesRange(
	lines: SpellDamageLine[],
	stats: StatVec,
	crit: boolean,
	opts: DamageOptions,
	weapon = false
): HitRange {
	let min = 0;
	let max = 0;
	for (const l of lines) {
		const lo = Math.min(l.min, l.max);
		const hi = Math.max(l.min, l.max);
		min += lineHit(l, lo, stats, crit, opts, weapon);
		max += lineHit(l, hi, stats, crit, opts, weapon);
	}
	return { min, max, avg: (min + max) / 2 };
}

export function critChance(spell: Spell, stats: StatVec): number {
	if (spell.critChance <= 0 || spell.critical.length === 0) return 0;
	return Math.min(1, Math.max(0, (spell.critChance + g(stats, 'crit')) / 100));
}

export function spellDamage(spell: Spell, stats: StatVec, opts: DamageOptions): SpellDamageResult {
	const normal = linesRange(spell.normal, stats, false, opts, spell.weapon);
	const critical = spell.critical.length
		? linesRange(spell.critical, stats, true, opts, spell.weapon)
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

function linesLinear(lines: SpellDamageLine[], crit: boolean, weight: number, e: LinearExpr, weapon = false) {
	for (const l of lines) {
		const avg = (l.min + l.max) / 2;
		e.constant += weight * avg;
		addCoef(e, ELEMENT_STAT[l.element], (weight * avg) / 100);
		addCoef(e, 'power', (weight * avg) / 100);
		if (weapon) addCoef(e, 'weaponPower', (weight * avg) / 100);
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
	linesLinear(spell.normal, false, 1 - crit, e, spell.weapon);
	if (crit > 0) linesLinear(spell.critical, true, crit, e, spell.weapon);
	return e;
}

export function evalLinear(e: LinearExpr, stats: StatVec): number {
	let v = e.constant;
	for (const k in e.coef) v += (e.coef[k as StatKey] ?? 0) * g(stats, k as StatKey);
	return v;
}

/** Stats that influence a spell's damage. */
export function damageStats(spell: Spell, range: RangeKind): StatKey[] {
	const set = new Set<StatKey>(['power', 'damage', spell.weapon ? 'weaponDmgPct' : 'spellDmgPct']);
	if (spell.weapon) set.add('weaponPower');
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

// ---------------------------------------------------------------- combos

/** Several spells, each cast a number of times per turn/rotation. */
export interface ComboEntry {
	spell: Spell;
	casts: number;
}
export type Combo = ComboEntry[];

export interface ComboDamage {
	spells: Array<{ spell: Spell; casts: number; result: SpellDamageResult }>;
	/** Sum over spells of casts × expected damage. */
	expected: number;
}

export const canCrit = (spell: Spell) => spell.critChance > 0 && spell.critical.length > 0;

/**
 * A crit level of the solver: "Critique >= critMin" is enforced, and each spell is assumed to
 * crit with min(1, (its base crit + critMin) / 100). With `fixed`, every spell that can crit is
 * assumed to crit with that chance instead (crit modes "normal" = 0 and "critical" = 1).
 */
export interface CritLevel {
	/** Enforced in the model: Critique >= critMin. */
	critMin: number;
	/**
	 * Critique assumed for the crit chances when higher than critMin, e.g. because a target
	 * already asks for "Critique >= 89" (not enforced again here: the target does that).
	 */
	assumed?: number;
	fixed?: number;
}

export function critAt(spell: Spell, level: CritLevel): number {
	if (!canCrit(spell)) return 0;
	if (level.fixed !== undefined) return level.fixed;
	return Math.min(1, (spell.critChance + Math.max(level.critMin, level.assumed ?? 0)) / 100);
}

export function comboDamage(combo: Combo, stats: StatVec, opts: DamageOptions): ComboDamage {
	const spells = combo.map(({ spell, casts }) => ({ spell, casts, result: spellDamage(spell, stats, opts) }));
	return { spells, expected: spells.reduce((s, x) => s + x.casts * x.result.expected, 0) };
}

/** Linear expected combo damage (before % multipliers) at a crit level. */
export function comboLinear(combo: Combo, level: CritLevel): LinearExpr {
	const out: LinearExpr = { constant: 0, coef: {} };
	for (const { spell, casts } of combo) {
		const e = expectedDamageLinear(spell, critAt(spell, level));
		out.constant += casts * e.constant;
		for (const [k, v] of Object.entries(e.coef)) addCoef(out, k as StatKey, casts * (v ?? 0));
	}
	return out;
}

/** Expected combo damage before % multipliers, with the build's actual crit chances. */
export function comboPreMultiplier(combo: Combo, stats: StatVec): number {
	let v = 0;
	for (const { spell, casts } of combo) v += casts * evalLinear(expectedDamageLinear(spell, critChance(spell, stats)), stats);
	return v;
}

export function comboDamageStats(combo: Combo, range: RangeKind): StatKey[] {
	return [...new Set(combo.flatMap(({ spell }) => damageStats(spell, range)))];
}

/** Crit levels the solver tries for a combo, depending on the crit mode. */
export function critLevels(
	combo: Combo | undefined,
	mode: 'expected' | 'normal' | 'critical',
	/** Critique the targets already require (levels below it are pointless). */
	floor = 0,
	/** Finer search: also try every `step` % of crit chance per spell, and up to `max` levels. */
	fine?: { step: number; max: number }
): CritLevel[] {
	const critting = (combo ?? []).filter(({ spell }) => canCrit(spell));
	if (!critting.length) return [{ critMin: 0 }];
	if (mode === 'critical') return [{ critMin: 0, fixed: 1 }];
	if (mode === 'normal') return [{ critMin: 0, fixed: 0 }];
	const mins = new Set<number>([0]);
	for (const { spell } of critting)
		for (const c of fine ? Array.from({ length: Math.floor(100 / fine.step) }, (_, i) => ((i + 1) * fine.step) / 100) : [0.25, 0.5, 0.75, 1]) {
			const m = Math.ceil(c * 100 - spell.critChance - 1e-9);
			if (m > 0) mins.add(m);
		}
	let list = [...mins].filter((m) => m === 0 || m > floor).sort((a, b) => a - b);
	// all spells already crit every time at the floor: one level is enough
	if (critting.every(({ spell }) => spell.critChance + floor >= 100)) list = [0];
	const cap = fine?.max ?? 6;
	if (list.length > cap) {
		const last = list.length - 1;
		list = [...new Set(Array.from({ length: cap }, (_, i) => list[Math.round((i * last) / (cap - 1))]))];
	}
	return list.map((critMin) => (critMin === 0 && floor > 0 ? { critMin, assumed: floor } : { critMin }));
}
