/**
 * Parser for DofusDB item criteria ("criterions"), e.g. "CA>100&CP<12" or "(PG=8|PG=9)&PL>50".
 *
 * Supported atoms:
 *   CS/CI/CC/CA/CV/CW  total Force/Intelligence/Chance/Agilité/Vitalité/Sagesse
 *   Cs/Ci/Cc/Ca/Cv/Cw  base characteristic (scrolls + points, without items)
 *   CP / CM            total PA / PM
 *   PL                 character level
 *   PG                 breed (class) id
 *   pk                 number of set bonuses worn ("Bonus de panoplies < 2" on trophies): each set
 *                      worn with n >= 2 items counts n - 1. Not a stat: see setBonusLimit.
 * Anything else (quests, alignment, subscription, ...) is considered satisfied.
 */
import type { StatKey } from './stats';

export type CmpOp = '>' | '<' | '=' | '!';

export interface StatAtom {
	kind: 'stat';
	stat: StatKey;
	base: boolean;
	op: CmpOp;
	value: number;
}
interface LevelAtom {
	kind: 'level';
	op: CmpOp;
	value: number;
}
interface BreedAtom {
	kind: 'breed';
	op: CmpOp;
	value: number;
}
interface SetBonusAtom {
	kind: 'setBonus';
	op: CmpOp;
	value: number;
}
interface UnknownAtom {
	kind: 'unknown';
	raw: string;
}
export type Atom = StatAtom | LevelAtom | BreedAtom | SetBonusAtom | UnknownAtom;

export type CondNode =
	| { type: 'atom'; atom: Atom }
	| { type: 'and'; children: CondNode[] }
	| { type: 'or'; children: CondNode[] };

const STAT_CODES: Record<string, StatKey> = {
	S: 'strength',
	I: 'intelligence',
	C: 'chance',
	A: 'agility',
	V: 'vitality',
	W: 'wisdom'
};

export function parseAtom(raw: string): Atom {
	const m = /^([A-Za-z]{2})([<>=!~])(-?\d+)/.exec(raw.trim());
	if (!m) return { kind: 'unknown', raw };
	const [, code, opRaw, val] = m;
	const op = (opRaw === '~' ? '=' : opRaw) as CmpOp;
	const value = Number(val);
	if (code[0] === 'C') {
		const c = code[1];
		if (c === 'P') return { kind: 'stat', stat: 'ap', base: false, op, value };
		if (c === 'M') return { kind: 'stat', stat: 'mp', base: false, op, value };
		const stat = STAT_CODES[c.toUpperCase()];
		if (stat) return { kind: 'stat', stat, base: c === c.toLowerCase(), op, value };
	}
	if (code === 'PL') return { kind: 'level', op, value };
	if (code === 'PG') return { kind: 'breed', op, value };
	if (code === 'pk') return { kind: 'setBonus', op, value };
	return { kind: 'unknown', raw };
}

export function parseCriteria(input: string | undefined | null): CondNode | null {
	if (!input || !input.trim()) return null;
	let i = 0;
	const s = input;
	function parseOr(): CondNode {
		const children = [parseAnd()];
		while (s[i] === '|') {
			i++;
			children.push(parseAnd());
		}
		return children.length === 1 ? children[0] : { type: 'or', children };
	}
	function parseAnd(): CondNode {
		const children = [parseFactor()];
		while (s[i] === '&') {
			i++;
			children.push(parseFactor());
		}
		return children.length === 1 ? children[0] : { type: 'and', children };
	}
	function parseFactor(): CondNode {
		if (s[i] === '(') {
			i++;
			const n = parseOr();
			if (s[i] === ')') i++;
			return n;
		}
		let j = i;
		while (j < s.length && !'&|()'.includes(s[j])) j++;
		const raw = s.slice(i, j);
		i = j;
		return { type: 'atom', atom: parseAtom(raw) };
	}
	return parseOr();
}

export function compare(lhs: number, op: CmpOp, rhs: number): boolean {
	switch (op) {
		case '>':
			return lhs > rhs;
		case '<':
			return lhs < rhs;
		case '=':
			return lhs === rhs;
		case '!':
			return lhs !== rhs;
	}
}

export interface CondContext {
	level: number;
	breedId: number;
}

/**
 * Reduce a criteria tree to disjunctive normal form over stat atoms, after evaluating level,
 * breed and unknown atoms.
 *  - null      -> always satisfied
 *  - []        -> never satisfiable (e.g. wrong class)
 *  - [[a,b],[c]] -> (a AND b) OR c
 */
export function toStatDnf(node: CondNode | null, ctx: CondContext): StatAtom[][] | null {
	if (!node) return null;
	const r = dnf(node, ctx);
	if (r === true) return null;
	if (r === false) return [];
	return r;
}

type Dnf = true | false | StatAtom[][];

function dnf(node: CondNode, ctx: CondContext): Dnf {
	if (node.type === 'atom') {
		const a = node.atom;
		switch (a.kind) {
			case 'unknown':
			case 'setBonus': // handled by setBonusLimit
				return true;
			case 'level':
				return compare(ctx.level, a.op, a.value);
			case 'breed':
				return compare(ctx.breedId, a.op, a.value);
			case 'stat':
				return [[a]];
		}
	}
	if (node.type === 'or') {
		const out: StatAtom[][] = [];
		for (const c of node.children) {
			const r = dnf(c, ctx);
			if (r === true) return true;
			if (r === false) continue;
			out.push(...r);
		}
		return out.length ? out : false;
	}
	// and
	let acc: StatAtom[][] = [[]];
	for (const c of node.children) {
		const r = dnf(c, ctx);
		if (r === false) return false;
		if (r === true) continue;
		const next: StatAtom[][] = [];
		for (const a of acc) for (const b of r) next.push([...a, ...b]);
		acc = next;
		if (acc.length > 16) acc = acc.slice(0, 16); // safety cap, never hit with real data
	}
	if (acc.length === 1 && acc[0].length === 0) return true;
	return acc;
}

/**
 * Most set bonuses an item allows (from "pk<N" / "pk=N" atoms that always apply, i.e. reached
 * from the root through AND only). undefined = no limit.
 */
export function setBonusLimit(node: CondNode | null): number | undefined {
	if (!node) return undefined;
	if (node.type === 'or') return undefined;
	if (node.type === 'and') {
		const ls = node.children.map(setBonusLimit).filter((l): l is number => l !== undefined);
		return ls.length ? Math.min(...ls) : undefined;
	}
	const a = node.atom;
	if (a.kind !== 'setBonus') return undefined;
	if (a.op === '<') return Math.max(0, a.value - 1);
	if (a.op === '=') return a.value;
	return undefined;
}

/** Set bonuses worn: n - 1 for each set worn with n >= 2 items. */
export function setBonusCount(counts: Iterable<number>): number {
	let n = 0;
	for (const c of counts) n += Math.max(0, c - 1);
	return n;
}

/** Check a DNF against concrete stats. */
export function checkDnf(
	d: StatAtom[][] | null,
	total: (stat: StatKey, base: boolean) => number
): boolean {
	if (d === null) return true;
	return d.some((clause) => clause.every((a) => compare(total(a.stat, a.base), a.op, a.value)));
}
