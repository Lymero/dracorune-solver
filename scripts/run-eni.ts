import { readFileSync, writeFileSync } from 'node:fs';
import highsLoader from 'highs';
import { sanitizeQuery } from '#lib/core/query.ts';
import { solveQuery } from '#lib/core/solve.ts';
import { localRunner, type HighsInstance } from '#lib/core/highsRunner.ts';
import { dofusbookUrl } from '#lib/dofusbook.ts';
import { buildToText } from '#lib/exportText.ts';

const data = JSON.parse(readFileSync('static/data/game.json', 'utf8'));
// WEAPON="apCost|critChance|critBonus|elem:min-max,elem:min-max" adds one weapon hit to the combo.
// EXTRA="spellId:casts,..." are the spells cast with it.
let weaponCombo: Array<{ spellId: number; casts: number }> | undefined;
if (process.env.WEAPON) {
	const [ap, cc, cb, lines] = process.env.WEAPON.split('|');
	const normal = lines.split(',').map((x) => {
		const [element, r] = x.split(':');
		const [min, max] = r.split('-').map(Number);
		return { element, min, max, kind: 'damage' };
	});
	const critical = normal.map((l) => ({ ...l, min: l.min + Number(cb), max: l.max + Number(cb) }));
	data.spells.push({ id: 999999, weapon: true, name: { fr: 'Coup d\'arme', en: 'Weapon hit' }, breedId: 7, grades: [{ level: 1, apCost: Number(ap), critChance: Number(cc), normal, critical }] });
	const extra = (process.env.EXTRA ?? '').split(',').filter(Boolean).map((x) => { const [id, c] = x.split(':').map(Number); return { spellId: id, casts: c }; });
weaponCombo = [{ spellId: 999999, casts: Number(process.env.CASTS ?? 1) }, ...extra];
}
const time = Number(process.argv[2] ?? 120);
const q = sanitizeQuery({
	character: { level: 200, breedId: 7, scrolls: true, allocation: {}, autoAllocate: true },
	targets: [
		{ stat: 'ap', op: '>=', value: 12 },
		{ stat: 'mp', op: '>=', value: Number(process.env.MP ?? 6) },
		{ stat: 'range', op: '>=', value: Number(process.env.RANGE ?? 5) },
		...(process.env.VIT ? [{ stat: 'vitality' as const, op: '>=' as const, value: Number(process.env.VIT) }] : [])
	],
	excludedItems: (process.env.EXCL ?? '').split(',').filter(Boolean).map(Number),
	lockedItems: (process.env.LOCK ?? '').split(',').filter(Boolean).map(Number),
	weights: {},
	combo: weaponCombo ?? [
		{ spellId: 25861, casts: 1 }, // Chœur Strident 5 PA
		{ spellId: 25860, casts: 1 }, // Mot Turbulent 4 PA
		{ spellId: 25856, casts: 1 } // Vacarme 3 PA
	],
	range: (process.env.RANGEKIND as 'melee' | 'ranged') ?? 'ranged',
	critMode: 'expected',
	rollMode: 'max',
	allowDracorunes: false,
	exos: [
		{ stat: 'ap', value: 1, count: 1 },
		{ stat: 'mp', value: 1, count: 1 }
	],
	alternatives: 0,
	critStep: process.env.CRITSTEP ? Number(process.env.CRITSTEP) : undefined,
	timeLimit: time
});
const runner = localRunner(() => highsLoader() as unknown as Promise<HighsInstance>);
const r = await solveQuery(data, q, runner, (m) => console.error('·', m));
console.error(r.status, r.info, r.message ?? '');
const b = r.builds[0];
if (!b) process.exit(1);
const link = dofusbookUrl(b, 200, 'max', true);
const txt = buildToText(b, { title: 'Eniripsa Feu 200', link });
console.log(txt);
console.log(JSON.stringify({ totals: b.evaluation.totals ?? b.evaluation, score: b.score, allocation: b.allocation }).slice(0, 3000));
writeFileSync(process.argv[3] ?? '/home/user/run/out.json', JSON.stringify({ link, txt, status: r.status, info: r.info }));
