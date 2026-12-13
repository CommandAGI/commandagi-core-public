/**
 * A PLC program's one form (docs/plc.md): the IR the three views (structured text, logic, ladder) are made from and
 * read back into. Pure: no DOM, no network.
 *
 *   program  { name, vars: [var], rungs: [rung] }
 *   var      { name, kind: 'input' | 'output' | 'memory', type: 'BOOL' | 'TON' | 'TOF', pt?: ms (a timer's preset) }
 *   rung     { out: { kind: 'coil' | 'set' | 'reset' | 'timer', name }, expr }
 *   expr     { op: 'var', name } | { op: 'q', name } (a timer's Q) | { op: 'const', value: boolean }
 *            | { op: 'not', a } | { op: 'and' | 'or', args: [expr, expr, …] }
 *
 * The rungs run in their order, once per scan, each reading the values the rungs before it wrote (IEC 61131-3's
 * sequential execution). A coil writes its expression; S writes TRUE when its expression holds and R writes FALSE.
 */

export class PlcError extends Error {
    constructor(message, at = null) {
        super(at ? `${at.line}:${at.col}: ${message}` : message);
        this.at = at;
    }
}

export const v = name => ({ op: 'var', name });
export const q = name => ({ op: 'q', name });
export const not = a => ({ op: 'not', a });
export const and = (...args) => norm({ op: 'and', args });
export const or = (...args) => norm({ op: 'or', args });

/** The canonical expression: nested ANDs (ORs) in an AND (OR) are flattened and a one-term AND or OR is its term, so
 *  every view reads back to the same tree. Double negation is kept: it is what the author wrote. */
export function norm(e) {
    if (e.op === 'not')
        return { op: 'not', a: norm(e.a) };
    if (e.op !== 'and' && e.op !== 'or')
        return { ...e };
    const args = [];
    for (const a of e.args.map(norm))
        a.op === e.op ? args.push(...a.args) : args.push(a);
    if (args.length === 0)
        return { op: 'const', value: e.op === 'and' };
    return args.length === 1 ? args[0] : { op: e.op, args };
}

export const timerTypes = new Set(['TON', 'TOF']);
export const isTimer = (program, name) => timerTypes.has(program.vars.find(x => x.name === name)?.type);

/** Every name an expression reads (variables and timers), in reading order, once each. */
export function reads(e, out = []) {
    if (e.op === 'var' || e.op === 'q')
        out.includes(e.name) || out.push(e.name);
    else if (e.op === 'not')
        reads(e.a, out);
    else if (e.args)
        e.args.forEach(a => reads(a, out));
    return out;
}

/** The program held to its declarations: every name is declared, a timer is read only through Q and driven only as a
 *  timer, an input is never written. Throws a PlcError naming the first fault; returns the program. */
export function check(program) {
    const decl = new Map();
    for (const x of program.vars) {
        if (decl.has(x.name))
            throw new PlcError(`${x.name} is declared twice`);
        decl.set(x.name, x);
    }
    program.rungs.forEach((r, i) => {
        const at = `rung ${i + 1}`;
        const o = decl.get(r.out.name);
        if (!o)
            throw new PlcError(`${at}: ${r.out.name} is not declared`);
        if (r.out.kind === 'timer' ? !timerTypes.has(o.type) : o.type !== 'BOOL')
            throw new PlcError(`${at}: ${r.out.name} is a ${o.type}, not ${r.out.kind === 'timer' ? 'a timer' : 'a BOOL'}`);
        if (o.kind === 'input')
            throw new PlcError(`${at}: ${r.out.name} is an input; the program cannot write it`);
        for (const n of reads(r.expr)) {
            if (!decl.has(n))
                throw new PlcError(`${at}: ${n} is not declared`);
        }
        (function walk(e) {
            if (e.op === 'var' && timerTypes.has(decl.get(e.name).type))
                throw new PlcError(`${at}: read the timer ${e.name} as ${e.name}.Q`);
            if (e.op === 'q' && !timerTypes.has(decl.get(e.name).type))
                throw new PlcError(`${at}: ${e.name} is not a timer; it has no Q`);
            if (e.op === 'not')
                walk(e.a);
            e.args?.forEach(walk);
        })(r.expr);
    });
    for (const x of program.vars)
        if (timerTypes.has(x.type) && !(x.pt >= 0))
            throw new PlcError(`${x.name}: a timer needs a preset time (PT)`);
    return program;
}

/** The program in canonical form: expressions normalized, so two views of one program compare equal. */
export const canonical = program => ({
    name: program.name,
    vars: program.vars.map(x => ({ ...x })),
    rungs: program.rungs.map(r => ({ out: { ...r.out }, expr: norm(r.expr) })),
});

// ── running it ─────────────────────────────────────────────────────────────────────────────────────────────────────

/** A program's state before its first scan: every BOOL false, every timer reset. */
export function initialState(program) {
    const vals = {}, timers = {};
    for (const x of program.vars) {
        if (timerTypes.has(x.type))
            timers[x.name] = { in: false, q: false, et: 0 };
        else
            vals[x.name] = false;
    }
    return { vals, timers };
}

/** An expression's value in a state. */
export function evaluate(e, state) {
    switch (e.op) {
        case 'var': return !!state.vals[e.name];
        case 'q': return !!state.timers[e.name]?.q;
        case 'const': return e.value;
        case 'not': return !evaluate(e.a, state);
        case 'and': return e.args.every(a => evaluate(a, state));
        case 'or': return e.args.some(a => evaluate(a, state));
    }
    throw new PlcError(`unknown expression ${e.op}`);
}

/** One scan: the inputs are read in, then every rung runs in order. `dtMs` is the time since the last scan; a timer
 *  adds it when its rung runs. Returns the next state (the given one is not changed). */
export function scan(program, state, inputs = {}, dtMs = 0) {
    const s = { vals: { ...state.vals }, timers: Object.fromEntries(Object.entries(state.timers).map(([k, t]) => [k, { ...t }])) };
    for (const x of program.vars)
        if (x.kind === 'input' && x.name in inputs)
            s.vals[x.name] = !!inputs[x.name];
    for (const r of program.rungs) {
        const val = evaluate(r.expr, s), name = r.out.name;
        if (r.out.kind === 'coil')
            s.vals[name] = val;
        else if (r.out.kind === 'set') {
            if (val)
                s.vals[name] = true;
        }
        else if (r.out.kind === 'reset') {
            if (val)
                s.vals[name] = false;
        }
        else {
            const decl = program.vars.find(x => x.name === name), t = s.timers[name];
            if (decl.type === 'TON') {
                t.et = val ? Math.min(t.et + dtMs, decl.pt) : 0;
                t.q = val && t.et >= decl.pt;
            }
            else {
                if (val) { t.q = true; t.et = 0; }
                else if (t.q) { t.et = Math.min(t.et + dtMs, decl.pt); t.q = t.et < decl.pt; }
            }
            t.in = val;
        }
    }
    return s;
}
