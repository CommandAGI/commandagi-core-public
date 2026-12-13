/**
 * The logic view of a program (docs/plc.md § logic): IEC 61131-3's function block diagram. Each rung is one network:
 * a tree of AND (&), OR (≥1) and NOT (1, with the negation circle) blocks from the variables it reads, wired into its
 * output — a coil (=), a set (S), a reset (R) or a timer block (TON, TOF). Pure.
 *
 *   logic    { name, vars, networks: [{ out: { kind, name }, root: id, nodes: [node] }] }
 *   node     { id, type: 'var' | 'q' | 'const' | 'and' | 'or' | 'not', name?, value?, inputs: [id] }
 *
 * `fromLogic(toLogic(p))` is `p`; an edit to a block (AND turned to OR) reads back as the program it draws.
 */
import { canonical, check, evaluate, norm } from './ir.js';
import { printTime } from './st.js';

function network(r) {
    const nodes = [];
    const add = e => {
        const id = `n${nodes.length}`, node = { id, type: e.op, inputs: [] };
        nodes.push(node);
        if (e.op === 'var' || e.op === 'q') node.name = e.name;
        else if (e.op === 'const') node.value = e.value;
        else if (e.op === 'not') node.inputs.push(add(e.a));
        else node.inputs.push(...e.args.map(add));
        return id;
    };
    const root = add(norm(r.expr));
    return { out: { ...r.out }, root, nodes };
}

/** A program → its function block diagram. */
export function toLogic(program) {
    return { name: program.name, vars: program.vars.map(x => ({ ...x })), networks: program.rungs.map(network) };
}

function exprOf(net, id, seen = new Set()) {
    const n = net.nodes.find(x => x.id === id);
    if (!n)
        throw new Error(`no block ${id}`);
    if (seen.has(id))
        throw new Error(`block ${id} feeds itself`);
    const inner = new Set(seen).add(id), ins = n.inputs.map(i => exprOf(net, i, inner));
    switch (n.type) {
        case 'var': case 'q': return { op: n.type, name: n.name };
        case 'const': return { op: 'const', value: !!n.value };
        case 'not': return { op: 'not', a: ins[0] };
        case 'and': case 'or': return norm({ op: n.type, args: ins });
    }
    throw new Error(`unknown block ${n.type}`);
}

/** A function block diagram → the checked program it draws, in canonical form. */
export function fromLogic(logic) {
    return check(canonical({
        name: logic.name,
        vars: logic.vars.map(x => ({ ...x })),
        rungs: logic.networks.map(net => ({ out: { ...net.out }, expr: exprOf(net, net.root) })),
    }));
}

/** The diagram with block `id` of network `n` turned from AND to OR, or back (a new diagram). */
export function flipGate(logic, n, id) {
    const copy = structuredClone(logic);
    const node = copy.networks[n]?.nodes.find(x => x.id === id);
    if (node?.type !== 'and' && node?.type !== 'or')
        throw new Error(`no AND or OR block ${id} in network ${n + 1}`);
    node.type = node.type === 'and' ? 'or' : 'and';
    return copy;
}

// ── drawing ───────────────────────────────────────────────────────────────────────────────────────────────────────

const ROW = 30, PIN = 18, BOX = 46, COL = 92, GAP = 22, CHAR = 7.4, OUT_W = 120;
const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const SYMBOL = { and: '&', or: '≥1', not: '1' };
const leafLabel = n => (n.type === 'q' ? `${n.name}.Q` : n.type === 'const' ? (n.value ? 'TRUE' : 'FALSE') : n.name);

function nodeValue(net, n, state) {
    const e = exprOf(net, n.id);
    return evaluate(e, state);
}

/** The function block diagram of a program as an SVG string. With a state, wires carrying TRUE and outputs that are on
 *  take the class `is-on`. */
export function logicSvg(program, state = null, { title = `${program.name}: function block diagram` } = {}) {
    const logic = toLogic(program), out = [];
    const leafW = Math.max(70, ...logic.networks.flatMap(net => net.nodes.filter(n => !n.inputs.length).map(n => leafLabel(n).length * CHAR + 16)));
    const parts = [];
    let maxW = 0;
    for (const [i, net] of logic.networks.entries()) {
        const byId = new Map(net.nodes.map(n => [n.id, n]));
        const height = new Map();
        const h = id => { if (height.has(id)) return height.get(id); const n = byId.get(id); const v = n.inputs.length ? 1 + Math.max(...n.inputs.map(h)) : 0; height.set(id, v); return v; };
        const top = h(net.root);
        // leaves take rows in reading order; a block sits at the middle of its inputs
        const pos = new Map();
        let row = 0;
        (function place(id) {
            const n = byId.get(id);
            if (!n.inputs.length) { pos.set(id, { y: row * ROW + ROW / 2 }); row++; return; }
            n.inputs.forEach(place);
            const ys = n.inputs.map(c => pos.get(c).y);
            const span = (n.inputs.length - 1) * PIN;
            pos.set(id, { y: Math.max((ys[0] + ys.at(-1)) / 2, span / 2 + 8) });
        })(net.root);
        const bh = n => Math.max(26, (n.inputs.length - 1) * PIN + 22);
        const rowsH = Math.max(row * ROW, ...[...pos.entries()].map(([id, p]) => p.y + bh(byId.get(id)) / 2 + 4));
        const x = n => (n.inputs.length ? leafW + (height.get(n.id) - 1) * COL + (COL - BOX) : 0);
        const right = n => (n.inputs.length ? x(n) + BOX + (n.type === 'not' ? 6 : 0) : leafW - 6);
        const outX = leafW + top * COL + 26;
        const p = [], val = n => (state ? nodeValue(net, n, state) : false);
        const wire = (x1, y1, x2, y2, on) => {
            const mx = x2 - 12;
            p.push(`<path class="plc-wire${on ? ' is-on' : ''}" d="M${x1} ${y1}H${mx}V${y2}H${x2}"/>`);
        };
        for (const n of net.nodes) {
            const { y } = pos.get(n.id);
            if (!n.inputs.length) {
                const input = n.type === 'var' && logic.vars.find(v => v.name === n.name)?.kind === 'input';
                p.push(`<g class="plc-in${val(n) ? ' is-on' : ''}" data-plc-name="${esc(n.name ?? '')}"${input ? ' tabindex="0" role="button"' : ''}>`
                    + `<rect class="plc-hit" x="0" y="${y - 12}" width="${leafW - 4}" height="24" fill="transparent" stroke="none"/>`
                    + `<text class="plc-label" x="${leafW - 10}" y="${y + 4}" text-anchor="end">${esc(leafLabel(n))}</text></g>`);
                continue;
            }
            const bx = x(n), hh = bh(n);
            const gate = n.type === 'and' || n.type === 'or';
            p.push(`<g class="plc-gate${val(n) ? ' is-on' : ''}" data-plc-net="${i}" data-plc-node="${n.id}"${gate ? ' tabindex="0" role="button"' : ''} aria-label="${n.type.toUpperCase()}">`
                + `<rect x="${bx}" y="${y - hh / 2}" width="${BOX}" height="${hh}"/>`
                + `<text class="plc-label" x="${bx + BOX / 2}" y="${y - hh / 2 + 15}" text-anchor="middle">${SYMBOL[n.type]}</text>`
                + (n.type === 'not' ? `<circle cx="${bx + BOX + 3}" cy="${y}" r="3"/>` : '') + '</g>');
            n.inputs.forEach((c, k) => {
                const child = byId.get(c), py = y - (n.inputs.length - 1) * PIN / 2 + k * PIN;
                wire(right(child), pos.get(c).y, bx, py, val(child));
            });
        }
        // the output
        const root = byId.get(net.root), ry = pos.get(net.root).y, on = val(root);
        const o = net.out;
        wire(right(root), ry, outX, ry, on);
        const lit = state && (o.kind === 'timer' ? state.timers[o.name]?.q : state.vals[o.name]);
        if (o.kind === 'timer') {
            const decl = logic.vars.find(v => v.name === o.name);
            p.push(`<g class="plc-out plc-timer${lit ? ' is-on' : ''}"><rect x="${outX}" y="${ry - 14}" width="64" height="44"/>`
                + `<text class="plc-label" x="${outX + 32}" y="${ry - 20}" text-anchor="middle">${esc(o.name)}</text>`
                + `<text class="plc-label" x="${outX + 32}" y="${ry + 2}" text-anchor="middle">${esc(decl?.type ?? 'TON')}</text>`
                + `<text class="plc-label plc-dim" x="${outX + 32}" y="${ry + 22}" text-anchor="middle">PT ${esc(printTime(decl?.pt ?? 0))}</text></g>`);
        }
        else {
            const mark = { coil: '=', set: 'S', reset: 'R' }[o.kind];
            p.push(`<g class="plc-out${lit ? ' is-on' : ''}" data-plc-coil="${esc(o.name)}"><rect x="${outX}" y="${ry - 13}" width="26" height="26"/>`
                + `<text class="plc-label" x="${outX + 13}" y="${ry + 4}" text-anchor="middle">${mark}</text>`
                + `<text class="plc-label" x="${outX + 34}" y="${ry + 4}">${esc(o.name)}</text></g>`);
        }
        const w = outX + Math.max(OUT_W, 40 + o.name.length * CHAR);
        maxW = Math.max(maxW, w);
        parts.push({ p, h: Math.max(rowsH, ry + 34) });
    }
    let y = 0;
    for (const [i, part] of parts.entries()) {
        out.push(`<g class="plc-network" data-plc-rung="${i}" transform="translate(0 ${y})"><text class="plc-num" x="-8" y="14" text-anchor="end">${i + 1}</text>${part.p.join('')}</g>`);
        y += part.h + GAP;
    }
    const H = Math.max(ROW, y - GAP);
    return `<svg class="plc-svg plc-logic" viewBox="-22 -4 ${maxW + 26} ${H + 8}" width="${maxW + 26}" height="${H + 8}" role="img" aria-label="${esc(title)}" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" font-size="12">${out.join('').replaceAll('<text ', '<text fill="currentColor" stroke="none" ')}</svg>`;
}
