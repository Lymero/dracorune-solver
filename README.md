# Dracorune Solver

A Dofus build optimizer that runs entirely in your browser. You give it targets ("12 PA, 6 PM,
1500 Agilité, 30 % résistances partout") and/or a spell to maximize ("Torrent Arcanique"), and it
finds the stuff that does it best, **Dracorunes included**: it tells you which item to draconize
and with which rune.

- **Integer-programming solver**: the build is an integer program solved by [HiGHS](https://highs.dev)
  (compiled to WebAssembly, in a Web Worker). Slots, unique rings and Dofus, set bonuses,
  item conditions (`CA>100`, `CP<12`, trophies' "Bonus de panoplies < 2", …), two-handed weapons, characteristic points, locked and
  excluded items are all constraints of the model.
- **Closest match**: if the targets can't all be met, it returns the build that misses them by
  the least (weighted), and shows what is missing ("PA 11 / 12").
- **French by default** (app and item names), with English names already in the data.
- **Static site**: no server, nothing to pay for hosting, builds are shareable by URL.

## Requirements

- [Node.js](https://nodejs.org) **22.17 or newer** (`node -v` to check)
- npm (comes with Node)

## Run it

```bash
git clone https://github.com/Lymero/dracorune-solver.git
cd dracorune-solver
npm install
npm run dev
```

Then open <http://localhost:5173>.

The item data (`static/data/game.json`) is committed, so this works without downloading
anything else. To refresh it after a patch, see below.

## Commands

| Command | What it does |
| --- | --- |
| `npm run dev` | Development server with hot reload on <http://localhost:5173> |
| `npm test` | Unit tests (formulas, Dracorune rules, set bonuses, data parsing, solver vs brute force) |
| `npm run fetch-data` | Downloads items, sets, spells and classes from [DofusDB](https://dofusdb.fr) into `static/data/game.json` (a few seconds) |
| `npm run build` | Production build into `build/` (plain static files, host them anywhere) |
| `npm run preview` | Serves the production build on <http://localhost:4173> |
| `npm run check` | Type-checks the Svelte and TypeScript code |

`npm run fetch-data -- --out other.json` writes the data somewhere else, and the
`DOFUSDB_API` environment variable points the script at another DofusDB mirror.

## How it works

```
scripts/fetch-data.ts   DofusDB API  ──►  static/data/game.json   (run once per patch)
scripts/normalize.ts    raw documents ──► compact items / sets / spells (unit-tested)

src/lib/core/           pure TypeScript, no UI, fully unit-tested
  stats.ts              stat keys, DofusDB characteristic ids, elements
  dracorune.ts          Dracorune rules (Ocre/Pourpre/Turquoise/Émeraude, Ivoire, Ébène)
  damage.ts             spell damage formula (+ its linear form for the solver)
  conditions.ts         item conditions parser (CA>100&CP<12, PG=8, PL>50, pk<2…)
  character.ts          base stats, characteristic point costs, scrolls
  prepare.ts            candidates: filtering, rolls, Dracorune variants, dominance pruning
  model.ts              the integer program (CPLEX LP text for HiGHS)
  solve.ts              orchestration: time budget, crit levels, local search, closest match, alternatives
  highsRunner.ts        one HiGHS solve (warm start, streamed solutions)
  evaluate.ts           exact evaluation of a build (totals, sets, damage, conditions)
src/lib/worker/         Web Workers: the search, and each HiGHS solve (stopped if it overruns)
src/routes/+page.svelte the UI
src/lib/components/            ResultsPanel (live progress, results), BuildView, ItemPicker
src/lib/dofusbook.ts           "Ouvrir dans DofusBook" import link
src/lib/exportText.ts          text export (full detail)
src/lib/share.ts               share links (query in the URL hash, sanitized on load)
```

### The model in one paragraph

Every item, and every legal Dracorune variant of it, is a 0/1 variable (0..2 for rings that
are not part of a set, since you can wear two of them). Set bonuses use one binary per
"k items of this set worn" (Dofus set bonuses are per threshold, not cumulative). Each stat is
a linear sum of these, plus the naked character, scrolls and characteristic points (bought in
1/2/3/4-point tiers), plus what characteristics add: Tacle and Fuite +1 per 10 Agilité, Esquive
and Retrait PA/PM +1 per 10 Sagesse, Prospection +1 per 10 Chance (floors modelled exactly with
one integer each), Pods +5 per Force, Initiative +1 per Force/Intelligence/Chance/Agilité
(totals checked against DofusBook). Item conditions are big-M constraints that only apply when the item is
worn. "Bonus de panoplies < 2" counts n − 1 per set worn with n ≥ 2 items, so a trophy with it
allows at most one set of 2 items. Spell damage per hit is `base × (100 + carac + puissance) / 100 + dommages + dommages
élément (+ dommages critiques)`, which is linear in item stats. Crit chance multiplies damage,
so the solver runs once per crit level (base, 25 %, 50 %, 75 %, 100 %) with "Critique ≥ level"
as a constraint and keeps the best. The `% dommages sorts` and `% distance / mêlée` multipliers
are linearized around the previous solution and re-solved. Every final build is re-scored with
the exact formula (with the in-game rounding).

### Dracorune rules implemented

From the 3.8 patch notes, including the 2 December clarifications:

- **Ocre / Pourpre / Turquoise / Émeraude** (Force / Intelligence / Chance / Agilité) move one
  element's characteristic **and** damage line to the rune's element. Not allowed if the target
  element is already on the item (characteristic or damage, positive or negative). Negative
  lines are moved too.
- **Ivoire** moves one element's % and fixed resistances to any element not already on the item.
  Neutral resistances can't be converted, and nothing can be converted into Neutral.
- **Ébène** removes positive elemental characteristics and damage and adds
  `Puissance = 70 % of the highest characteristic` and `Dommages = 70 % of the highest damage`.
  Negative lines stay.
- One rune per item; Volkorne, Boréale and Nocturlabe items can't be draconized.

Two points the patch notes don't settle, made explicit in `src/lib/core/dracorune.ts`: Ébène
rounds down, and it counts Neutral damage as elemental damage.

### Spell combos

"Sorts à maximiser" takes one spell or several, each with a number of casts. The objective is the
sum of casts × expected damage. Each spell keeps its own base crit chance: a crit level of the
solver is "Critique ≥ N", and each spell then crits with min(100 %, its base crit + N).

### Exos and overs

In "Exos et overs disponibles" you list the exos/overs you can make (`+1 PA ×2`, `+1 PO`,
`+4 % Critique`, …). The solver decides which items get them, one per item: PA, PM, PO and
summons only on an item that has no line of that stat, never on Dofus, trophies, pets, mounts or
shields. In the model, one integer per exo kind counts how many are used, and for every subset of
kinds the exos used are at most the worn items that can take one of them (Hall's condition), so a
placement always exists; it is computed afterwards by bipartite matching. An exo only counts if
its stat is in a constraint or the objective.

### Time budget

"Temps max" is the budget for the whole search (20 s by default). The search runs in steps:

1. a quick model without set bonuses and without Dracorunes, for a first valid build (or the
   closest one when the targets can't all be met);
2. the full model, warm-started from the best build so far, once per crit level;
3. a local search that re-optimizes two slot kinds at a time (everything else fixed to the best
   build's items), exactly and with set bonuses;
4. alternatives, if asked for.

The best build found so far is always kept, and the page shows it when the budget runs out. HiGHS
sometimes stays in one step far past its time limit, so each solve runs in its own worker that is
stopped when its time is up. With large models (all Dracorunes, many targets) the result is good
but not proven optimal: the page says so, and a bigger budget usually finds better builds.

### Opening a build in DofusBook

"Ouvrir dans DofusBook" opens DofusBook's Dofus-Stuffer import page
(`https://www.dofusbook.net/fr/equipement/dofus-stuffer/objets?stuff=…`) in your own browser,
pre-filled with the items, the characteristic points and the scrolls. DofusBook has no field for
"this ring has a Dracorune", so what Dracorunes and exos change is summed into DofusBook's
"Forgemagie globale". The totals match; "Copier le détail" says which item carries what. Save the
stuff from DofusBook to keep it in your account. No DofusBook login goes through this site.

## Known limits (v1)

- On large queries the result is the best found within the time budget, not always the proven
  optimum (see above). Small or tightly constrained queries are solved exactly.
- To keep the model small, variants that are worse on every stat that matters are removed before
  solving. Conditions of other items (`CA>300`, …) are not taken into account there, except PA/PM,
  so in rare cases a variant that would only have helped meet another item's condition is removed.
- Exos make the model harder: on big stat-target queries, give the search more time (e.g. 60 s)
  to see them used. An item that would only be worth wearing because it can take an exo may be
  removed before solving.
- Dracorunes are never applied to Dofus, trophies, prysmaradites, pets or mounts. Shields can
  receive one, since they are smithmagicked with Façomage.
- Items no player can use (game-master items, items reserved to one named character) are left out
  of the data.
- Tests and scripts run HiGHS in-process (Node), where an overrunning solve can't be stopped: a
  query there can take longer than its budget. The website is not affected.

- Item rolls are "perfect" (or average/minimum), no exos or overs.
- Spells that hit "in the best element" or have damage that scales with in-fight states are
  computed from their base damage lines only. Torrent Arcanique, for example, is computed
  without its combination bonuses.
- Weapon hits are not computed (weapons are chosen for their stats).
- Damage over time (poisons) is ignored.
- Item conditions are checked against your total stats, including the item itself.
