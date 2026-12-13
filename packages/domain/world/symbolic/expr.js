/**
 * EXPRESSIONS (docs/computer-use.md § skills and frozen chains): the typed operation language of a skill's `<step expr="…">`
 * and of the programs the inductor writes. One expression is an operation applied to expressions, a name, or a
 * literal:
 *
 *   mul(x, 2)      map(xs, add(it, 1))      count(filter(lines(file.text), contains(it, "error")))      [1, 2, "a"]
 *
 * A name is a binding of the skill (a slot, a step's `as`); `a.b.0` reads into it. `it` is the element inside `map`,
 * `filter`, `all` and `any`. Each operation is total over its types or throws: nothing is coerced.
 *
 * `OPS` is the one table. An operation with `sig` entries is typed, and the inductor may use it (./induce.js); one
 * without is for skills only. Pure.
 */

const num = v => { if (typeof v !== 'number' || !Number.isFinite(v)) throw Error(`expected a number, not ${show(v)}`); return v; };
const str = v => { if (typeof v !== 'string') throw Error(`expected text, not ${show(v)}`); return v; };
const list = v => { if (!Array.isArray(v)) throw Error(`expected a list, not ${show(v)}`); return v; };
const int = v => { if (!Number.isInteger(num(v))) throw Error(`expected a whole number, not ${v}`); return v; };
const show = v => { const s = JSON.stringify(v); return s === undefined ? String(v) : s.length > 60 ? s.slice(0, 57) + '…' : s; };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const finite = v => { if (!Number.isFinite(v)) throw Error('the result is not a finite number'); return v; };
const order = (a, b) => typeof a === 'number' && typeof b === 'number' ? a - b : String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0;

/** Types of the typed operations: num, str, bool, nums (a list of numbers), strs (a list of text). */
export const TYPES = ['num', 'str', 'bool', 'nums', 'strs'];
/** The type of a value, or null when it has none of them (an empty list is both list types: the caller says which). */
export function typeOf(v) {
    if (typeof v === 'number' && Number.isFinite(v)) return 'num';
    if (typeof v === 'string') return 'str';
    if (typeof v === 'boolean') return 'bool';
    if (Array.isArray(v) && v.length && v.every(x => typeof x === 'number' && Number.isFinite(x))) return 'nums';
    if (Array.isArray(v) && v.length && v.every(x => typeof x === 'string')) return 'strs';
    return null;
}

/**
 * name → { fn(...args), sig?: [[argTypes, returnType]], lambda?: true (the last argument is an expression over `it`),
 * optional?: how many more arguments it takes than `fn.length` counts }.
 * A lambda operation's fn takes (list, f) where f(element) evaluates the expression.
 */
export const OPS = Object.freeze({
    // numbers
    add: { fn: (a, b) => finite(num(a) + num(b)), sig: [[['num', 'num'], 'num']] },
    sub: { fn: (a, b) => finite(num(a) - num(b)), sig: [[['num', 'num'], 'num']] },
    mul: { fn: (a, b) => finite(num(a) * num(b)), sig: [[['num', 'num'], 'num']] },
    div: { fn: (a, b) => { if (num(b) === 0) throw Error('division by zero'); return finite(num(a) / b); }, sig: [[['num', 'num'], 'num']] },
    mod: { fn: (a, b) => { if (num(b) === 0) throw Error('division by zero'); return finite(((num(a) % b) + b) % b); }, sig: [[['num', 'num'], 'num']] },
    neg: { fn: a => -num(a), sig: [[['num'], 'num']] },
    abs: { fn: a => Math.abs(num(a)), sig: [[['num'], 'num']] },
    min: { fn: (a, b) => Math.min(num(a), num(b)), sig: [[['num', 'num'], 'num']] },
    max: { fn: (a, b) => Math.max(num(a), num(b)), sig: [[['num', 'num'], 'num']] },
    round: { optional: 1, fn: (a, places = 0) => { const k = 10 ** int(places); return Math.round(num(a) * k) / k; } },
    // comparisons and logic
    eq: { fn: (a, b) => same(a, b), sig: [[['num', 'num'], 'bool'], [['str', 'str'], 'bool']] },
    lt: { fn: (a, b) => num(a) < num(b), sig: [[['num', 'num'], 'bool']] },
    gt: { fn: (a, b) => num(a) > num(b), sig: [[['num', 'num'], 'bool']] },
    le: { fn: (a, b) => num(a) <= num(b) },
    ge: { fn: (a, b) => num(a) >= num(b) },
    not: { fn: a => { if (typeof a !== 'boolean') throw Error(`expected true or false, not ${show(a)}`); return !a; }, sig: [[['bool'], 'bool']] },
    and: { fn: (a, b) => a === true && b === true },
    or: { fn: (a, b) => a === true || b === true },
    if: { fn: (c, a, b) => c === true ? a : b, sig: [[['bool', 'num', 'num'], 'num'], [['bool', 'str', 'str'], 'str']] },
    // text
    concat: { fn: (a, b) => Array.isArray(a) ? [...a, ...list(b)] : str(a) + str(b), sig: [[['str', 'str'], 'str'], [['nums', 'nums'], 'nums'], [['strs', 'strs'], 'strs']] },
    upper: { fn: a => str(a).toUpperCase(), sig: [[['str'], 'str']] },
    lower: { fn: a => str(a).toLowerCase(), sig: [[['str'], 'str']] },
    trim: { fn: a => str(a).trim(), sig: [[['str'], 'str']] },
    split: { fn: (a, sep) => { if (!str(sep)) throw Error('split needs a separator'); return str(a).split(sep); }, sig: [[['str', 'str'], 'strs']] },
    join: { fn: (a, sep) => list(a).map(x => typeof x === 'string' ? x : show(x)).join(str(sep)), sig: [[['strs', 'str'], 'str']] },
    words: { fn: a => str(a).split(/\s+/).filter(Boolean), sig: [[['str'], 'strs']] },
    lines: { fn: a => str(a).split(/\r?\n/).filter(l => l.trim()) },
    chars: { fn: a => [...str(a)], sig: [[['str'], 'strs']] },
    contains: { fn: (a, b) => Array.isArray(a) ? a.some(x => same(x, b)) : str(a).includes(str(b)), sig: [[['str', 'str'], 'bool']] },
    starts: { fn: (a, b) => str(a).startsWith(str(b)), sig: [[['str', 'str'], 'bool']] },
    ends: { fn: (a, b) => str(a).endsWith(str(b)), sig: [[['str', 'str'], 'bool']] },
    replace: { fn: (a, b, c) => str(a).split(str(b)).join(str(c)) },
    text: { fn: a => typeof a === 'string' ? a : show(a), sig: [[['num'], 'str']] },
    number: { fn: a => { const n = Number(str(a).trim()); if (!str(a).trim() || !Number.isFinite(n)) throw Error(`${show(a)} is not a number`); return n; }, sig: [[['str'], 'num']] },
    json: { fn: a => JSON.parse(str(a)) },
    // lists
    len: { fn: a => typeof a === 'string' ? [...a].length : list(a).length, sig: [[['str'], 'num'], [['nums'], 'num'], [['strs'], 'num']] },
    count: { fn: a => list(a).length },
    sum: { fn: a => finite(list(a).reduce((n, x) => n + num(x), 0)), sig: [[['nums'], 'num']] },
    product: { fn: a => finite(list(a).reduce((n, x) => n * num(x), 1)), sig: [[['nums'], 'num']] },
    least: { fn: a => { if (!list(a).length) throw Error('an empty list has no least'); return [...a].sort(order)[0]; }, sig: [[['nums'], 'num']] },
    most: { fn: a => { if (!list(a).length) throw Error('an empty list has no most'); return [...a].sort(order).at(-1); }, sig: [[['nums'], 'num']] },
    mean: { fn: a => { if (!list(a).length) throw Error('an empty list has no mean'); return finite(a.reduce((n, x) => n + num(x), 0) / a.length); } },
    sort: { fn: a => [...list(a)].sort(order), sig: [[['nums'], 'nums'], [['strs'], 'strs']] },
    reverse: { fn: a => typeof a === 'string' ? [...a].reverse().join('') : [...list(a)].reverse(), sig: [[['str'], 'str'], [['nums'], 'nums'], [['strs'], 'strs']] },
    unique: { fn: a => list(a).filter((x, i) => a.findIndex(y => same(x, y)) === i), sig: [[['nums'], 'nums'], [['strs'], 'strs']] },
    first: { fn: a => { if (!list(a).length) throw Error('an empty list has no first'); return a[0]; }, sig: [[['nums'], 'num'], [['strs'], 'str']] },
    last: { fn: a => { if (!list(a).length) throw Error('an empty list has no last'); return a.at(-1); }, sig: [[['nums'], 'num'], [['strs'], 'str']] },
    rest: { fn: a => list(a).slice(1), sig: [[['nums'], 'nums'], [['strs'], 'strs']] },
    at: { fn: (a, i) => { const v = (typeof a === 'string' ? [...a] : list(a))[int(i)]; if (v === undefined) throw Error(`no element ${i}`); return v; }, sig: [[['nums', 'num'], 'num'], [['strs', 'num'], 'str']] },
    take: { fn: (a, n) => list(a).slice(0, Math.max(0, int(n))), sig: [[['nums', 'num'], 'nums'], [['strs', 'num'], 'strs']] },
    range: { fn: n => { if (int(n) < 0 || n > 10000) throw Error('range is 0 to 10000'); return Array.from({ length: n }, (_, i) => i); } },
    get: { fn: (o, key) => { const v = o?.[key]; if (v === undefined) throw Error(`no ${show(key)} in ${show(o)}`); return v; } },
    keys: { fn: o => { if (!o || typeof o !== 'object' || Array.isArray(o)) throw Error(`expected an object, not ${show(o)}`); return Object.keys(o); } },
    // over each element (`it`)
    map: { lambda: true, fn: (a, f) => list(a).map(f), sig: [[['nums', 'num'], 'nums'], [['strs', 'str'], 'strs'], [['strs', 'num'], 'nums'], [['nums', 'str'], 'strs']] },
    filter: { lambda: true, fn: (a, f) => list(a).filter(x => f(x) === true), sig: [[['nums', 'bool'], 'nums'], [['strs', 'bool'], 'strs']] },
    all: { lambda: true, fn: (a, f) => list(a).every(x => f(x) === true) },
    any: { lambda: true, fn: (a, f) => list(a).some(x => f(x) === true) },
});

export const EXPR_LIMITS = Object.freeze({ maxLength: 2000, maxDepth: 32, maxSteps: 200000 });

/** Parse an expression → its tree: { lit } | { ref: [segments] } | { op, args } | { list: [trees] }. */
export function parseExpr(text) {
    const src = String(text ?? '');
    if (!src.trim()) throw Error('an expression is empty');
    if (src.length > EXPR_LIMITS.maxLength) throw Error(`an expression is at most ${EXPR_LIMITS.maxLength} characters`);
    let i = 0;
    const fail = why => { throw Error(`expression "${src.length > 80 ? src.slice(0, 77) + '…' : src}": ${why} (at ${i + 1})`); };
    const ws = () => { while (/\s/.test(src[i] ?? '')) i++; };
    const one = depth => {
        if (depth > EXPR_LIMITS.maxDepth) fail('it nests too deep');
        ws();
        const c = src[i];
        if (c === undefined) fail('it ends early');
        if (c === '"') {
            const m = /^"(?:[^"\\]|\\.)*"/.exec(src.slice(i));
            if (!m) fail('a string does not end');
            i += m[0].length;
            try { return { lit: JSON.parse(m[0]) }; } catch { fail('not a string'); }
        }
        if (c === '[') {
            i++;
            const items = [];
            for (ws(); src[i] !== ']';) {
                items.push(one(depth + 1));
                ws();
                if (src[i] === ',') i++;
                else if (src[i] !== ']') fail('a list is [a, b]');
                ws();
            }
            i++;
            return { list: items };
        }
        const n = /^-?\d+(\.\d+)?/.exec(src.slice(i));
        if (n) { i += n[0].length; return { lit: Number(n[0]) }; }
        const w = /^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z0-9_]+)*/.exec(src.slice(i));
        if (!w) fail(`${c} is not read`);
        i += w[0].length;
        ws();
        if (src[i] !== '(') {
            if (w[0] === 'true' || w[0] === 'false') return { lit: w[0] === 'true' };
            if (w[0] === 'null') return { lit: null };
            return { ref: w[0].split('.') };
        }
        if (!Object.prototype.hasOwnProperty.call(OPS, w[0])) fail(`${w[0]} is not an operation (${Object.keys(OPS).join(', ')})`);
        i++;
        const args = [];
        for (ws(); src[i] !== ')';) {
            args.push(one(depth + 1));
            ws();
            if (src[i] === ',') i++;
            else if (src[i] !== ')') fail(`${w[0]}(…) does not close`);
            ws();
        }
        i++;
        const op = OPS[w[0]], least = op.fn.length, most = least + (op.optional ?? 0);
        if (args.length > most || args.length < least) fail(`${w[0]} takes ${least === most ? least : `${least} or ${most}`} argument${most === 1 ? '' : 's'}, not ${args.length}`);
        return { op: w[0], args };
    };
    const tree = one(0);
    ws();
    if (i < src.length) fail(`${src[i]} follows the expression`);
    return tree;
}

/** The text of a tree: `parseExpr(formatExpr(t))` is `t`. */
export function formatExpr(t) {
    if ('lit' in t) return JSON.stringify(t.lit);
    if (t.ref) return t.ref.join('.');
    if (t.list) return `[${t.list.map(formatExpr).join(', ')}]`;
    return `${t.op}(${t.args.map(formatExpr).join(', ')})`;
}

/** How many nodes a tree has (its size: what the inductor minimises). */
export const sizeOf = t => 'lit' in t || t.ref ? 1 : 1 + (t.list ?? t.args).reduce((n, a) => n + sizeOf(a), 0);

/** Evaluate a tree (or an expression's text) over bindings. Throws by name; never returns a value it did not compute. */
export function evaluate(expr, env = {}, budget = { steps: EXPR_LIMITS.maxSteps }) {
    const tree = typeof expr === 'string' ? parseExpr(expr) : expr;
    const run = (t, scope) => {
        if (--budget.steps < 0) throw Error(`the expression took more than ${EXPR_LIMITS.maxSteps} steps`);
        if ('lit' in t) return t.lit;
        if (t.list) return t.list.map(x => run(x, scope));
        if (t.ref) {
            const [head, ...path] = t.ref;
            if (!Object.prototype.hasOwnProperty.call(scope, head)) throw Error(`nothing is named ${head}${Object.keys(scope).length ? ` (there is ${Object.keys(scope).join(', ')})` : ''}`);
            let v = scope[head];
            for (const k of path) {
                const next = Array.isArray(v) && /^\d+$/.test(k) ? v[Number(k)] : v !== null && typeof v === 'object' && Object.prototype.hasOwnProperty.call(v, k) ? v[k] : undefined;
                if (next === undefined) throw Error(`${t.ref.join('.')}: no ${k}`);
                v = next;
            }
            return v;
        }
        const op = OPS[t.op];
        if (op.lambda) return op.fn(run(t.args[0], scope), it => run(t.args[1], { ...scope, it }));
        return op.fn(...t.args.map(a => run(a, scope)));
    };
    return run(tree, env);
}
