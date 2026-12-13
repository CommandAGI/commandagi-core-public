/**
 * The ladder view of a program (docs/plc.md § ladder): each rung is a network of contacts in series (AND) and in
 * parallel branches (OR) between the rails, ending in its coil. Pure.
 *
 *   ladder   { name, vars, rungs: [{ net, coil: { kind: 'coil' | 'set' | 'reset' | 'timer', name } }] }
 *   net      { kind: 'contact', name, nc: boolean, q: boolean }   normally open, or normally closed (nc); q: a timer's Q
 *            { kind: 'const', value }                              TRUE is a plain wire, FALSE an open gap
 *            { kind: 'series' | 'parallel', items: [net] }
 *            { kind: 'not', item: net }                            the item, then an inverting NOT contact, boxed
 *
 * `fromLadder(toLadder(p))` is `p`, and an edit made to the ladder (a contact turned from NO to NC, a branch added)
 * reads back as the program it draws.
 */
import { canonical, check, evaluate, norm } from './ir.js';
import { printTime } from './st.js';

function toNet(e) {
    switch (e.op) {
        case 'var': return { kind: 'contact', name: e.name, nc: false, q: false };
        case 'q': return { kind: 'contact', name: e.name, nc: false, q: true };
        case 'const': return { kind: 'const', value: e.value };
        case 'and': return { kind: 'series', items: e.args.map(toNet) };
        case 'or': return { kind: 'parallel', items: e.args.map(toNet) };
        case 'not':
            if (e.a.op === 'var' || e.a.op === 'q')
                return { kind: 'contact', name: e.a.name, nc: true, q: e.a.op === 'q' };
            return { kind: 'not', item: toNet(e.a) };
    }
}

function fromNet(n) {
    switch (n.kind) {
        case 'contact': { const leaf = { op: n.q ? 'q' : 'var', name: n.name }; return n.nc ? { op: 'not', a: leaf } : leaf; }
        case 'const': return { op: 'const', value: !!n.value };
        case 'series': return norm({ op: 'and', args: n.items.map(fromNet) });
        case 'parallel': return norm({ op: 'or', args: n.items.map(fromNet) });
        case 'not': return { op: 'not', a: fromNet(n.item) };
    }
    throw new Error(`unknown ladder element ${n.kind}`);
}

/** A program → its ladder. */
export function toLadder(program) {
    return {
        name: program.name,
        vars: program.vars.map(x => ({ ...x })),
        rungs: program.rungs.map(r => ({ net: toNet(norm(r.expr)), coil: { ...r.out } })),
    };
}

/** A ladder → the checked program it draws, in canonical form. */
export function fromLadder(ladder) {
    return check(canonical({
        name: ladder.name,
        vars: ladder.vars.map(x => ({ ...x })),
        rungs: ladder.rungs.map(r => ({ out: { ...r.coil }, expr: fromNet(r.net) })),
    }));
}

/** The element at a path (`[rung, i, j, …]`: indices into series and parallel items; a NOT's item is 0). */
export function ladderAt(ladder, path) {
    let n = ladder.rungs[path[0]]?.net;
    for (const i of path.slice(1))
        n = n?.kind === 'not' ? (i === 0 ? n.item : undefined) : n?.items?.[i];
    return n ?? null;
}

/** The ladder with the contact at `path` turned from normally open to normally closed, or back (a new ladder). */
export function flipContact(ladder, path) {
    const copy = structuredClone(ladder);
    const n = ladderAt(copy, path);
    if (n?.kind !== 'contact')
        throw new Error(`no contact at ${path.join('.')}`);
    n.nc = !n.nc;
    return copy;
}

// ── drawing ───────────────────────────────────────────────────────────────────────────────────────────────────────

const RH = 58, BR = 14, RAIL = 22, COIL_W = 118, GAP = 10, CHAR = 7.4;
const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const label = n => (n.q ? `${n.name}.Q` : n.name);

function size(n) {
    switch (n.kind) {
        case 'contact': return { w: Math.max(76, label(n).length * CHAR + 18), h: 1 };
        case 'const': return { w: 44, h: 1 };
        case 'series': {
            const s = n.items.map(size);
            return { w: s.length ? s.reduce((a, b) => a + b.w, 0) : 36, h: Math.max(1, ...s.map(x => x.h)) };
        }
        case 'parallel': {
            const s = n.items.map(size);
            return { w: Math.max(36, ...s.map(x => x.w)) + 2 * BR, h: Math.max(1, s.reduce((a, b) => a + b.h, 0)) };
        }
        case 'not': { const s = size(n.item); return { w: s.w + 62 + 2 * 6, h: s.h }; }
    }
}

/** A conductor's value in a state (does it pass power when power reaches it). */
const conducts = (n, state) => (n.kind === 'contact' ? evaluate(n.nc ? { op: 'not', a: { op: n.q ? 'q' : 'var', name: n.name } } : { op: n.q ? 'q' : 'var', name: n.name }, state) : n.value);

/** Draws `n` with its top row's wire at y + RH/2, from x; returns whether power leaves it. */
function draw(n, x, y, power, path, out, state) {
    const cy = y + RH / 2, w = size(n).w;
    const wire = (x1, x2, yy, on) => out.push(`<path class="plc-wire${on ? ' is-on' : ''}" d="M${x1} ${yy}H${x2}"/>`);
    switch (n.kind) {
        case 'contact': {
            const pass = state ? conducts(n, state) : false, on = power && pass, mid = x + w / 2;
            wire(x, mid - 7, cy, power);
            wire(mid + 7, x + w, cy, on);
            out.push(`<g class="plc-contact${n.nc ? ' plc-nc' : ''}${pass ? ' plc-closed' : ''}${on ? ' is-on' : ''}" data-plc-path="${path.join('.')}" data-plc-contact="${esc(n.name)}" data-plc-name="${esc(n.name)}"${n.q ? ' data-plc-q=""' : ''} tabindex="0" role="button" aria-label="${esc(label(n))}${n.nc ? ' NC' : ' NO'}">`
                + `<rect class="plc-hit" x="${x + 2}" y="${y + 4}" width="${w - 4}" height="${RH - 8}" fill="transparent" stroke="none"/>`
                + `<path d="M${mid - 7} ${cy - 11}V${cy + 11}M${mid + 7} ${cy - 11}V${cy + 11}${n.nc ? `M${mid - 11} ${cy + 11}L${mid + 11} ${cy - 11}` : ''}"/>`
                + `<text class="plc-label" x="${mid}" y="${cy - 17}" text-anchor="middle">${esc(label(n))}</text></g>`);
            return on;
        }
        case 'const': {
            const on = power && n.value;
            if (n.value) wire(x, x + w, cy, power);
            else { wire(x, x + 14, cy, power); wire(x + w - 14, x + w, cy, false); }
            out.push(`<text class="plc-label plc-dim" x="${x + w / 2}" y="${cy - 17}" text-anchor="middle">${n.value ? 'TRUE' : 'FALSE'}</text>`);
            return on;
        }
        case 'series': {
            if (!n.items.length) { wire(x, x + w, cy, power); return power; }
            let px = x, p = power;
            n.items.forEach((it, i) => { p = draw(it, px, y, p, [...path, i], out, state); px += size(it).w; });
            return p;
        }
        case 'parallel': {
            let py = y, any = false;
            const rows = [];
            n.items.forEach((it, i) => {
                const s = size(it);
                wire(x, x + BR, py + RH / 2, power);
                const o = draw(it, x + BR, py, power, [...path, i], out, state);
                wire(x + BR + s.w, x + w - BR, py + RH / 2, o);
                wire(x + w - BR, x + w, py + RH / 2, o);
                rows.push({ y: py + RH / 2, o });
                any ||= o;
                py += s.h * RH;
            });
            if (rows.length > 1) {
                const last = rows.at(-1).y;
                out.push(`<path class="plc-wire${power ? ' is-on' : ''}" d="M${x} ${cy}V${last}"/>`);
                out.push(`<path class="plc-wire${any ? ' is-on' : ''}" d="M${x + w} ${cy}V${last}"/>`);
            }
            if (!rows.length) wire(x, x + w, cy, false);
            return any;
        }
        case 'not': {
            const s = size(n.item);
            out.push(`<rect class="plc-group" x="${x + 3}" y="${y + 3}" width="${w - 6}" height="${s.h * RH - 6}" fill="none" stroke-dasharray="3 4"/>`);
            wire(x, x + 6, cy, power);
            const inner = draw(n.item, x + 6, y, power, [...path, 0], out, state);
            const nx = x + 6 + s.w, mid = nx + 31, on = power && !inner;
            wire(nx, mid - 15, cy, inner);
            wire(mid + 15, x + w, cy, on);
            out.push(`<g class="plc-not${on ? ' is-on' : ''}"><path d="M${mid - 15} ${cy - 11}V${cy + 11}M${mid + 15} ${cy - 11}V${cy + 11}"/>`
                + `<text class="plc-label" x="${mid}" y="${cy + 4}" text-anchor="middle">NOT</text></g>`);
            return on;
        }
    }
}

/** The ladder of a program as an SVG string. With a state, closed contacts, energized wires and coils that are on take
 *  the class `is-on`. Colours come from the page (currentColor and classes). */
export function ladderSvg(program, state = null, { title = `${program.name}: ladder diagram` } = {}) {
    const ladder = toLadder(program), out = [];
    const nets = ladder.rungs.map(r => size(r.net));
    const netW = Math.max(120, ...nets.map(s => s.w));
    const W = RAIL + netW + COIL_W + RAIL;
    let y = 0;
    ladder.rungs.forEach((r, i) => {
        const h = nets[i].h * RH, cy = y + RH / 2;
        out.push(`<g class="plc-rung" data-plc-rung="${i}">`);
        out.push(`<text class="plc-num" x="${RAIL - 8}" y="${cy - 14}" text-anchor="end">${i + 1}</text>`);
        const p = draw(r.net, RAIL, y, !!state, [i], out, state);
        const x0 = RAIL + nets[i].w, cx = RAIL + netW + COIL_W / 2;
        const c = r.coil, half = c.kind === 'timer' ? 26 : 14;
        out.push(`<path class="plc-wire${p ? ' is-on' : ''}" d="M${x0} ${cy}H${cx - half}M${cx + half} ${cy}H${W - RAIL}"/>`);
        const lit = state && (c.kind === 'timer' ? state.timers[c.name]?.q : state.vals[c.name]);
        if (c.kind === 'timer') {
            const pt = ladder.vars.find(x => x.name === c.name)?.pt ?? 0;
            out.push(`<g class="plc-coil plc-timer${lit ? ' is-on' : ''}"><rect x="${cx - 26}" y="${cy - 14}" width="52" height="28" fill="none"/>`
                + `<text class="plc-label" x="${cx}" y="${cy + 4}" text-anchor="middle">${esc(ladder.vars.find(x => x.name === c.name)?.type ?? 'TON')}</text>`
                + `<text class="plc-label" x="${cx}" y="${cy - 20}" text-anchor="middle">${esc(c.name)}</text>`
                + `<text class="plc-label plc-dim" x="${cx}" y="${cy + 30}" text-anchor="middle">PT ${esc(printTime(pt))}</text></g>`);
        }
        else {
            const mark = { coil: '', set: 'S', reset: 'R' }[c.kind];
            out.push(`<g class="plc-coil${lit ? ' is-on' : ''}" data-plc-coil="${esc(c.name)}"><path d="M${cx - 8} ${cy - 13}Q${cx - 16} ${cy} ${cx - 8} ${cy + 13}M${cx + 8} ${cy - 13}Q${cx + 16} ${cy} ${cx + 8} ${cy + 13}"/>`
                + (mark ? `<text class="plc-label" x="${cx}" y="${cy + 4}" text-anchor="middle">${mark}</text>` : '')
                + `<text class="plc-label" x="${cx}" y="${cy - 19}" text-anchor="middle">${esc(c.name)}</text></g>`);
        }
        out.push('</g>');
        y += h + GAP;
    });
    const H = Math.max(RH, y - GAP);
    const rails = `<path class="plc-rail" d="M${RAIL} 0V${H}M${W - RAIL} 0V${H}"/>`;
    return `<svg class="plc-svg plc-ladder" viewBox="-4 -4 ${W + 8} ${H + 8}" width="${W + 8}" height="${H + 8}" role="img" aria-label="${esc(title)}" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" font-size="12">${rails}${out.join('').replaceAll('<text ', '<text fill="currentColor" stroke="none" ')}</svg>`;
}
