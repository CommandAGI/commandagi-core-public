/**
 * KiCad's s-expressions, both ways. A list is an array whose first element is its tag; a quoted string is a `Q`, every
 * other atom (a number, `yes`, `smd`) is a plain string. Pure. The board and schematic generators (eda.js) use it to
 * instantiate KiCad library parts, and tests use it to read KiCad's own output.
 */
export class Q {
    constructor(s) { this.s = String(s); }
    toString() { return this.s; }
}
export const q = s => new Q(s);
export function parseSexpr(text) {
    let i = 0;
    const ws = () => { while (i < text.length && /\s/.test(text[i]))
        i++; };
    function node() {
        ws();
        if (text[i] === '(') {
            i++;
            const list = [];
            for (;;) {
                ws();
                if (i >= text.length)
                    throw Error('unterminated list');
                if (text[i] === ')') {
                    i++;
                    return list;
                }
                list.push(node());
            }
        }
        if (text[i] === '"') {
            let s = '';
            for (i++; i < text.length && text[i] !== '"'; i++) {
                if (text[i] === '\\') {
                    i++;
                    s += text[i] === 'n' ? '\n' : text[i];
                }
                else
                    s += text[i];
            }
            if (i >= text.length)
                throw Error('unterminated string');
            i++;
            return new Q(s);
        }
        const start = i;
        while (i < text.length && !/[\s()]/.test(text[i]))
            i++;
        if (start === i)
            throw Error(`unexpected ${text[i]} at ${i}`);
        return text.slice(start, i);
    }
    ws();
    const out = node();
    ws();
    if (i < text.length)
        throw Error('text after the expression');
    return out;
}
const quote = s => `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n')}"`;
const atom = a => a instanceof Q ? quote(a.s) : String(a);
/** KiCad's layout: a list of atoms stays on one line, a list with lists inside breaks one child per line, tab-indented. */
export function stringifySexpr(list, depth = 0) {
    if (!Array.isArray(list))
        return atom(list);
    if (list.every(a => !Array.isArray(a)))
        return `(${list.map(atom).join(' ')})`;
    const pad = '\t'.repeat(depth + 1), head = [];
    let k = 0;
    while (k < list.length && !Array.isArray(list[k]))
        head.push(atom(list[k++]));
    return `(${head.join(' ')}\n${list.slice(k).map(c => pad + (Array.isArray(c) ? stringifySexpr(c, depth + 1) : atom(c))).join('\n')}\n${'\t'.repeat(depth)})`;
}
/** The child lists with a tag. */
export const kids = (list, tag) => list.filter(c => Array.isArray(c) && c[0] === tag);
export const kid = (list, tag) => list.find(c => Array.isArray(c) && c[0] === tag);
/** A tag's value(s) as text ("smd", 1.6 → "1.6"): the atoms after the tag. */
export const values = (list, tag) => (kid(list, tag) ?? []).slice(1).map(String);
