/**
 * Structured Text (IEC 61131-3), the subset a program's IR holds (docs/plc.md § structured text): VAR_INPUT,
 * VAR_OUTPUT and VAR blocks of BOOL, TON and TOF; `x := expr;` (a coil); `IF expr THEN x := TRUE; END_IF;` (set) and
 * `:= FALSE` (reset); `T(IN := expr, PT := T#2s);` (a timer's rung); expressions of AND (&), OR, NOT, parentheses,
 * TRUE, FALSE, names and `T.Q`. Keywords are read in any case. Pure.
 *
 * `printST` writes the canonical text: a program read back from it is the same IR, and comments are not kept.
 */
import { PlcError, check, norm } from './ir.js';

const KEYWORDS = new Set(['PROGRAM', 'END_PROGRAM', 'VAR', 'VAR_INPUT', 'VAR_OUTPUT', 'END_VAR', 'BOOL', 'TON', 'TOF',
    'IF', 'THEN', 'END_IF', 'AND', 'OR', 'NOT', 'TRUE', 'FALSE', 'IN', 'PT', 'Q']);
const UNIT_MS = { d: 86400000, h: 3600000, m: 60000, s: 1000, ms: 1 };

function tokenize(text) {
    const out = [];
    let i = 0, line = 1, col = 1;
    const step = n => { for (let k = 0; k < n; k++) { if (text[i] === '\n') { line++; col = 1; } else col++; i++; } };
    while (i < text.length) {
        const c = text[i], rest = text.slice(i);
        if (/\s/.test(c)) { step(1); continue; }
        if (rest.startsWith('(*')) {
            const end = text.indexOf('*)', i + 2);
            if (end < 0)
                throw new PlcError('a comment (* is never closed', { line, col });
            step(end + 2 - i);
            continue;
        }
        if (rest.startsWith('//')) { const end = text.indexOf('\n', i); step((end < 0 ? text.length : end) - i); continue; }
        const at = { line, col };
        let m;
        if ((m = /^(?:T|TIME)#((?:\d+(?:\.\d+)?(?:ms|d|h|m|s))+)/i.exec(rest))) {
            let ms = 0;
            for (const [, n, u] of m[1].toLowerCase().matchAll(/(\d+(?:\.\d+)?)(ms|d|h|m|s)/g))
                ms += Number(n) * UNIT_MS[u];
            out.push({ t: 'time', v: Math.round(ms), at });
            step(m[0].length);
            continue;
        }
        if ((m = /^[A-Za-z_][A-Za-z0-9_]*/.exec(rest))) {
            const up = m[0].toUpperCase();
            out.push(KEYWORDS.has(up) ? { t: 'kw', v: up, at, raw: m[0] } : { t: 'id', v: m[0], at });
            step(m[0].length);
            continue;
        }
        if (rest.startsWith(':=')) { out.push({ t: 'op', v: ':=', at }); step(2); continue; }
        if ('();:,.&'.includes(c)) { out.push({ t: 'op', v: c, at }); step(1); continue; }
        throw new PlcError(`unexpected "${c}"`, at);
    }
    out.push({ t: 'end', v: 'end of text', at: { line, col } });
    return out;
}

/** Structured text → a checked program in canonical form. A fault throws a PlcError whose `at` is { line, col }. */
export function parseST(text) {
    const toks = tokenize(String(text ?? ''));
    let p = 0;
    const peek = () => toks[p];
    const is = (t, v) => toks[p].t === t && (v === undefined || toks[p].v === v);
    const take = (t, v, what) => {
        if (!is(t, v))
            throw new PlcError(`expected ${what ?? v ?? t}, found ${toks[p].t === 'end' ? 'the end' : `"${toks[p].raw ?? toks[p].v}"`}`, toks[p].at);
        return toks[p++];
    };
    const program = { name: 'Main', vars: [], rungs: [] };
    const decl = new Map();
    let named = false;
    if (is('kw', 'PROGRAM')) { p++; program.name = take('id', undefined, 'the program\'s name').v; named = true; }
    // declarations
    while (is('kw', 'VAR') || is('kw', 'VAR_INPUT') || is('kw', 'VAR_OUTPUT')) {
        const kind = { VAR: 'memory', VAR_INPUT: 'input', VAR_OUTPUT: 'output' }[toks[p++].v];
        while (!is('kw', 'END_VAR')) {
            const names = [take('id', undefined, 'a name')];
            while (is('op', ',')) { p++; names.push(take('id', undefined, 'a name')); }
            take('op', ':');
            const type = peek();
            if (!(type.t === 'kw' && ['BOOL', 'TON', 'TOF'].includes(type.v)))
                throw new PlcError(`a variable is BOOL, TON or TOF, not "${type.raw ?? type.v}"`, type.at);
            p++;
            take('op', ';');
            for (const n of names) {
                if (decl.has(n.v))
                    throw new PlcError(`${n.v} is declared twice`, n.at);
                const x = { name: n.v, kind, type: type.v };
                decl.set(n.v, x);
                program.vars.push(x);
            }
        }
        p++;
    }
    const expr = () => {
        const args = [and()];
        while (is('kw', 'OR')) { p++; args.push(and()); }
        return args.length === 1 ? args[0] : { op: 'or', args };
    };
    const and = () => {
        const args = [unary()];
        while (is('kw', 'AND') || is('op', '&')) { p++; args.push(unary()); }
        return args.length === 1 ? args[0] : { op: 'and', args };
    };
    const unary = () => {
        if (is('kw', 'NOT')) { p++; return { op: 'not', a: unary() }; }
        if (is('op', '(')) { p++; const e = expr(); take('op', ')'); return e; }
        if (is('kw', 'TRUE') || is('kw', 'FALSE')) return { op: 'const', value: toks[p++].v === 'TRUE' };
        const id = take('id', undefined, 'a name, TRUE, FALSE, NOT or (');
        const x = decl.get(id.v);
        if (!x)
            throw new PlcError(`${id.v} is not declared`, id.at);
        if (is('op', '.')) {
            p++;
            const f = take('kw', 'Q', 'Q');
            if (x.type === 'BOOL')
                throw new PlcError(`${id.v} is not a timer; it has no Q`, f.at);
            return { op: 'q', name: id.v };
        }
        if (x.type !== 'BOOL')
            throw new PlcError(`read the timer ${id.v} as ${id.v}.Q`, id.at);
        return { op: 'var', name: id.v };
    };
    const target = (timer = false) => {
        const id = take('id', undefined, 'a name');
        const x = decl.get(id.v);
        if (!x)
            throw new PlcError(`${id.v} is not declared`, id.at);
        if (!timer && x.type !== 'BOOL')
            throw new PlcError(`${id.v} is a ${x.type}: call it, ${id.v}(IN := …, PT := …);`, id.at);
        if (x.kind === 'input')
            throw new PlcError(`${id.v} is an input; the program cannot write it`, id.at);
        return x;
    };
    while (!is('end') && !is('kw', 'END_PROGRAM')) {
        if (is('kw', 'IF')) {
            p++;
            const cond = expr();
            take('kw', 'THEN');
            const x = target();
            take('op', ':=');
            const value = peek();
            if (!(value.t === 'kw' && (value.v === 'TRUE' || value.v === 'FALSE')))
                throw new PlcError('inside IF a coil is set (:= TRUE) or reset (:= FALSE)', value.at);
            p++;
            take('op', ';');
            take('kw', 'END_IF');
            if (is('op', ';')) p++;
            program.rungs.push({ out: { kind: value.v === 'TRUE' ? 'set' : 'reset', name: x.name }, expr: norm(cond) });
            continue;
        }
        const id = toks[p];
        if (id.t === 'id' && decl.get(id.v) && decl.get(id.v).type !== 'BOOL') {
            const x = target(true);
            take('op', '(');
            let input = null;
            for (;;) {
                const k = take('kw', undefined, 'IN or PT');
                take('op', ':=');
                if (k.v === 'IN') input = expr();
                else if (k.v === 'PT') x.pt = take('time', undefined, 'a time such as T#2s').v;
                else throw new PlcError(`a timer takes IN and PT, not ${k.raw}`, k.at);
                if (is('op', ',')) { p++; continue; }
                break;
            }
            take('op', ')');
            take('op', ';');
            if (!input)
                throw new PlcError(`${x.name} needs IN := …`, id.at);
            program.rungs.push({ out: { kind: 'timer', name: x.name }, expr: norm(input) });
            continue;
        }
        const x = target();
        take('op', ':=');
        const e = expr();
        take('op', ';');
        program.rungs.push({ out: { kind: 'coil', name: x.name }, expr: norm(e) });
    }
    if (named || is('kw', 'END_PROGRAM')) {
        take('kw', 'END_PROGRAM');
        if (is('op', ';')) p++;
    }
    take('end', undefined, 'the end of the program');
    return check(program);
}

const PREC = { or: 1, and: 2, not: 3 };
/** One expression as structured text, with only the parentheses its precedence needs. */
export function printExpr(e, outer = 0) {
    switch (e.op) {
        case 'var': return e.name;
        case 'q': return `${e.name}.Q`;
        case 'const': return e.value ? 'TRUE' : 'FALSE';
        case 'not': return `NOT ${printExpr(e.a, PREC.not)}`;
    }
    const s = e.args.map(a => printExpr(a, PREC[e.op])).join(e.op === 'and' ? ' AND ' : ' OR ');
    return PREC[e.op] < outer ? `(${s})` : s;
}

export const printTime = ms => (ms % 1000 === 0 ? `T#${ms / 1000}s` : `T#${ms}ms`);

/** A program as canonical structured text. */
export function printST(program) {
    const lines = [`PROGRAM ${program.name}`];
    for (const [kind, head] of [['input', 'VAR_INPUT'], ['output', 'VAR_OUTPUT'], ['memory', 'VAR']]) {
        const vars = program.vars.filter(x => x.kind === kind);
        if (!vars.length)
            continue;
        lines.push(head, ...vars.map(x => `    ${x.name} : ${x.type};`), 'END_VAR');
    }
    lines.push('');
    for (const r of program.rungs) {
        const e = printExpr(r.expr);
        if (r.out.kind === 'coil')
            lines.push(`${r.out.name} := ${e};`);
        else if (r.out.kind === 'set' || r.out.kind === 'reset')
            lines.push(`IF ${e} THEN ${r.out.name} := ${r.out.kind === 'set' ? 'TRUE' : 'FALSE'}; END_IF;`);
        else
            lines.push(`${r.out.name}(IN := ${e}, PT := ${printTime(program.vars.find(x => x.name === r.out.name).pt)});`);
    }
    lines.push('END_PROGRAM', '');
    return lines.join('\n');
}
