/** Tiny builder for CPLEX-LP text, the format HiGHS reads. */

export type Sense = '<=' | '>=' | '=';
export type VarType = 'continuous' | 'integer' | 'binary';
export type Term = [coef: number, name: string];

interface VarDef {
	type: VarType;
	lb: number;
	ub: number;
}

function fmt(n: number): string {
	if (Number.isInteger(n)) return String(n);
	return Number(n.toPrecision(12)).toString();
}

export class LpBuilder {
	vars = new Map<string, VarDef>();
	private rows: string[] = [];
	private objective: Map<string, number> = new Map();
	private objConstant = 0;
	sense: 'max' | 'min' = 'max';
	private rowCount = 0;

	addVar(name: string, type: VarType, lb = 0, ub = type === 'binary' ? 1 : Infinity): string {
		this.vars.set(name, { type, lb, ub });
		return name;
	}

	hasVar(name: string) {
		return this.vars.has(name);
	}

	addObjective(coef: number, name: string) {
		if (!coef) return;
		this.objective.set(name, (this.objective.get(name) ?? 0) + coef);
	}

	addObjectiveConstant(c: number) {
		this.objConstant += c;
	}

	get objectiveConstant() {
		return this.objConstant;
	}

	addConstraint(terms: Term[], sense: Sense, rhs: number, label = 'c') {
		const merged = new Map<string, number>();
		for (const [c, n] of terms) if (c) merged.set(n, (merged.get(n) ?? 0) + c);
		const list = [...merged].filter(([, c]) => Math.abs(c) > 1e-12);
		if (list.length === 0) return; // trivially satisfied or not; caller's responsibility
		const name = `${label}${this.rowCount++}`;
		this.rows.push(` ${name}: ${this.expr(list)} ${sense} ${fmt(rhs)}`);
	}

	private expr(list: Array<[string, number]>): string {
		const parts: string[] = [];
		list.forEach(([n, c], i) => {
			const sign = c < 0 ? '-' : '+';
			const abs = Math.abs(c);
			const term = `${sign} ${abs === 1 ? '' : fmt(abs) + ' '}${n}`;
			parts.push(i % 8 === 7 ? term + '\n  ' : term);
		});
		return parts.join(' ');
	}

	toString(): string {
		const out: string[] = [];
		out.push(this.sense === 'max' ? 'Maximize' : 'Minimize');
		const obj = [...this.objective].filter(([, c]) => Math.abs(c) > 1e-12);
		// HiGHS needs at least one term; a zero-coefficient term is fine.
		const firstVar = this.vars.keys().next().value as string;
		out.push(` obj: ${obj.length ? this.expr(obj) : `0 ${firstVar}`}`);
		out.push('Subject To');
		out.push(...this.rows);
		out.push('Bounds');
		const generals: string[] = [];
		const binaries: string[] = [];
		for (const [n, v] of this.vars) {
			if (v.type === 'binary') {
				binaries.push(n);
				continue;
			}
			if (v.type === 'integer') generals.push(n);
			const lb = v.lb === -Infinity ? '-inf' : fmt(v.lb);
			const ub = v.ub === Infinity ? '+inf' : fmt(v.ub);
			if (v.lb === -Infinity && v.ub === Infinity) out.push(` ${n} free`);
			else out.push(` ${lb} <= ${n} <= ${ub}`);
		}
		if (generals.length) {
			out.push('General');
			for (let i = 0; i < generals.length; i += 20) out.push(' ' + generals.slice(i, i + 20).join(' '));
		}
		if (binaries.length) {
			out.push('Binary');
			for (let i = 0; i < binaries.length; i += 20) out.push(' ' + binaries.slice(i, i + 20).join(' '));
		}
		out.push('End');
		return out.join('\n');
	}
}
