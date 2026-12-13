/**
 * A SEMANTIC DIFF OF A DESIGN BETWEEN TWO VERSIONS (docs/engineering.md § what changed between two versions).
 *
 * A text diff of a `.3d.tsx` says which line changed; an engineer asks what the change does: which bodies came or
 * went, how mass, volume and size moved, which faces moved and by how much, which parameters changed; for a circuit,
 * which parts came, went or changed a field, which nets gained or lost pins, which pins moved to another net, and how
 * the board's copper changed. This module compares two SUMMARIES of one design (`@commandagi/3d-core/design-summary`,
 * `@commandagi/app-eda/model/circuit-summary`): plain data, read from each version by the kernel or the circuit's
 * readers. It knows no file, no kernel and no document type.
 *
 *   designDiff(a, b)      → the diff (JSON): `a` is the version before, `b` the version after
 *   designDiffLines(diff) → the diff as lines a person reads (English: the command line, a release note, a readme)
 *   changeMarks(diff)     → what a viewport paints on version `b`: faces by body id and index, points where faces went
 *   beforeMarks(diff)     → what a picture paints on version `a`: the faces that are gone (`./design-diff-image.js`)
 *
 * FACES. A face has no identity across two rebuilds: its index is its place in its body's face list. Faces of one body
 * are matched by what they are: the same kind and the same normal. A face whose centre and area are the same (within
 * `tolerance`) is unchanged. Of the rest, faces of the same kind and normal are paired, the nearest centres and the
 * likest areas first: `moved` when its plane moved along its normal (a pocket made deeper, a plate made thinner), else `reshaped`
 * (the same plane, another outline: the side of a plate made thinner). Where the kernel names the feature that made a
 * face (`madeBy`, the observation's `origins`), only faces of one feature pair, and a face of `b` and a face of `a`
 * left over that one feature made, of one kind, are the same face `turned` (a chamfer whose angle changed: another
 * normal). What is left is `added` or `removed`.
 *
 * BODIES are matched by their `key` (the feature that started them), then by name. A mass is compared only when both
 * versions have one: a body with no material has no mass, and the total says how many bodies it could not weigh.
 * Pure: no DOM, no network, no files.
 */
const EPS = { position: 1e-3, area: 1e-4, normal: 1e-6, number: 1e-9 };
const same = (x, y) => JSON.stringify(x) === JSON.stringify(y);
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const len = v => Math.hypot(v[0], v[1], v[2]);
const r = (n, d = 6) => Number(Number(n).toFixed(d));
const change = (from, to) => ({ from, to, delta: r(to - from) });
const size = bb => [r(bb.max[0] - bb.min[0]), r(bb.max[1] - bb.min[1]), r(bb.max[2] - bb.min[2])];
/** The keys of two records, as added, removed and kept. */
function keys(a, b) {
    const ka = Object.keys(a ?? {}), kb = Object.keys(b ?? {});
    return { added: kb.filter(k => !(k in (a ?? {}))), removed: ka.filter(k => !(k in (b ?? {}))), kept: ka.filter(k => k in (b ?? {})) };
}
/** The fields of two records that differ: [{ field, from, to }] (a field one record lacks is undefined there). */
function fieldChanges(a, b) {
    const names = [...new Set([...Object.keys(a ?? {}), ...Object.keys(b ?? {})])].sort();
    return names.filter(n => !same(a?.[n], b?.[n])).map(n => ({ field: n, ...(a?.[n] !== undefined ? { from: a[n] } : {}), ...(b?.[n] !== undefined ? { to: b[n] } : {}) }));
}
/**
 * Faces of one body in two versions → { unchanged, moved, reshaped, added, removed }. Each moved or reshaped entry
 * names the face in each version (`a`, `b`: indices), how far its plane moved along its normal (`offset`, mm), how far
 * its centre moved (`distance`) and its area in each.
 */
export function matchFaces(fa, fb, tolerance = EPS) {
    const left = new Set(fa.map((_, i) => i)), out = { unchanged: 0, moved: [], reshaped: [], turned: [], added: [], removed: [] };
    // Two faces that each name the feature that made them are one face only when it is one feature.
    const oneMaker = (x, y) => x.madeBy === undefined || y.madeBy === undefined || x.madeBy === y.madeBy;
    const kin = (x, y) => (x.type ?? '') === (y.type ?? '') && dot(x.normal, y.normal) >= 1 - tolerance.normal && oneMaker(x, y);
    const rest = [];
    for (const g of fb) {
        let best = null;
        for (const i of left) {
            const f = fa[i];
            if (!kin(f, g) || len(sub(g.center, f.center)) > tolerance.position || Math.abs(g.area - f.area) > tolerance.area * Math.max(1, f.area))
                continue;
            best = i;
            break;
        }
        if (best === null)
            rest.push(g);
        else {
            left.delete(best);
            out.unchanged++;
        }
    }
    // Every candidate pair of a face of `b` and a face of `a` of the same kind and normal, best first: near centres and
    // like areas. The scale is the extent of the faces compared, so a millimetre counts alike on a small part and a large one.
    const extent = Math.max(1e-9, ...[...rest, ...[...left].map(i => fa[i])].flatMap(f => f.center.map(Math.abs)));
    const candidates = [];
    for (const g of rest)
        for (const i of left) {
            const f = fa[i];
            if (kin(f, g))
                candidates.push({ g, i, score: len(sub(g.center, f.center)) / extent + Math.abs(g.area - f.area) / Math.max(g.area, f.area, 1e-12) });
        }
    candidates.sort((x, y) => x.score - y.score || x.g.index - y.g.index || x.i - y.i);
    const paired = new Set();
    for (const { g, i } of candidates) {
        if (paired.has(g) || !left.has(i))
            continue;
        paired.add(g);
        left.delete(i);
        const f = fa[i], moved = sub(g.center, f.center), offset = r(dot(moved, f.normal));
        const entry = { a: f.index, b: g.index, offset, distance: r(len(moved)), by: moved.map(v => r(v)), area: change(f.area, g.area) };
        (Math.abs(offset) > tolerance.position ? out.moved : out.reshaped).push(entry);
    }
    // A face of `b` and a face of `a` left over that one feature made, of one kind: that feature's face, turned.
    const turnable = [];
    for (const g of rest)
        if (!paired.has(g) && g.madeBy !== undefined)
            for (const i of left) {
                const f = fa[i];
                if (f.madeBy === g.madeBy && (f.type ?? '') === (g.type ?? ''))
                    turnable.push({ g, i, score: len(sub(g.center, f.center)) / extent + Math.abs(g.area - f.area) / Math.max(g.area, f.area, 1e-12) });
            }
    turnable.sort((x, y) => x.score - y.score || x.g.index - y.g.index || x.i - y.i);
    for (const { g, i } of turnable) {
        if (paired.has(g) || !left.has(i))
            continue;
        paired.add(g);
        left.delete(i);
        const f = fa[i], moved = sub(g.center, f.center);
        const angle = r(Math.acos(Math.max(-1, Math.min(1, dot(f.normal, g.normal) / (len(f.normal) * len(g.normal) || 1)))) * 180 / Math.PI, 3);
        out.turned.push({ a: f.index, b: g.index, madeBy: g.madeBy, angle, distance: r(len(moved)), by: moved.map(v => r(v)), area: change(f.area, g.area) });
    }
    out.turned.sort((x, y) => x.b - y.b);
    out.added = rest.filter(g => !paired.has(g)).map(g => g.index);
    out.moved.sort((x, y) => x.b - y.b);
    out.reshaped.sort((x, y) => x.b - y.b);
    out.removed = [...left].map(i => fa[i].index);
    return out;
}
/** Bodies of two versions, paired by key, then by name. → { pairs: [[a, b]], added: [b], removed: [a] }. */
function pairBodies(as, bs) {
    const pairs = [], usedA = new Set(), usedB = new Set();
    for (const by of ['key', 'name'])
        for (const b of bs) {
            if (usedB.has(b))
                continue;
            const a = as.find(x => !usedA.has(x) && x[by] === b[by]);
            if (a) {
                pairs.push([a, b]);
                usedA.add(a);
                usedB.add(b);
            }
        }
    return { pairs, added: bs.filter(b => !usedB.has(b)), removed: as.filter(a => !usedA.has(a)) };
}
const bodyBrief = b => ({ key: b.key, id: b.id, name: b.name, volumeMm3: b.volumeMm3, ...(b.massG !== undefined ? { massG: b.massG } : {}), faces: b.faces.length });
function diffThreeD(a, b) {
    const params = keys(a.parameters, b.parameters);
    const parameters = {
        added: params.added.map(name => ({ name, ...b.parameters[name] })),
        removed: params.removed.map(name => ({ name, ...a.parameters[name] })),
        changed: params.kept.filter(n => !same(a.parameters[n], b.parameters[n])).map(name => {
            const [x, y] = [a.parameters[name], b.parameters[name]];
            return { name, from: x.value, to: y.value, ...(y.unit ? { unit: y.unit } : {}), ...(!same(x.tolerance ?? null, y.tolerance ?? null) ? { tolerance: { from: x.tolerance ?? null, to: y.tolerance ?? null } } : {}) };
        }),
    };
    const feats = keys(a.features, b.features);
    const brief = (id, f) => ({ id, type: f.type, ...(f.name ? { name: f.name } : {}) });
    const features = {
        added: feats.added.map(id => brief(id, b.features[id])),
        removed: feats.removed.map(id => brief(id, a.features[id])),
        changed: feats.kept.filter(id => !same(a.features[id], b.features[id])).map(id => ({ ...brief(id, b.features[id]), fields: fieldChanges(a.features[id].fields, b.features[id].fields) })),
    };
    const ck = keys(a.checks, b.checks);
    const checks = { added: ck.added, removed: ck.removed, changed: ck.kept.filter(id => a.checks[id] !== b.checks[id]).map(id => ({ id, from: a.checks[id], to: b.checks[id] })) };
    const { pairs, added, removed } = pairBodies(a.bodies, b.bodies);
    const changed = [];
    let unchanged = 0;
    for (const [x, y] of pairs) {
        const faces = matchFaces(x.faces, y.faces);
        const entry = {
            key: y.key, name: y.name, a: x.id, b: y.id,
            volumeMm3: change(x.volumeMm3, y.volumeMm3),
            areaMm2: change(x.areaMm2, y.areaMm2),
            ...(x.massG !== undefined && y.massG !== undefined ? { massG: change(x.massG, y.massG) } : {}),
            bounds: { from: x.bounds, to: y.bounds, size: { from: size(x.bounds), to: size(y.bounds) } },
            centerOfMass: { from: x.centerOfMass, to: y.centerOfMass, distance: r(len(sub(y.centerOfMass, x.centerOfMass))) },
            ...(x.material !== y.material ? { material: { from: x.material ?? null, to: y.material ?? null } } : {}),
            ...(x.partNumber !== y.partNumber ? { partNumber: { from: x.partNumber ?? null, to: y.partNumber ?? null } } : {}),
            faces,
        };
        const still = !faces.moved.length && !faces.reshaped.length && !faces.turned.length && !faces.added.length && !faces.removed.length
            && Math.abs(entry.volumeMm3.delta) <= EPS.position && !entry.material && !entry.partNumber && (entry.massG === undefined || Math.abs(entry.massG.delta) <= EPS.position);
        if (still)
            unchanged++;
        else
            changed.push(entry);
    }
    const total = (bodies, field) => r(bodies.reduce((s, x) => s + (x[field] ?? 0), 0));
    const unweighed = list => list.filter(x => x.massG === undefined).length;
    const totals = {
        volumeMm3: change(total(a.bodies, 'volumeMm3'), total(b.bodies, 'volumeMm3')),
        massG: { ...change(total(a.bodies, 'massG'), total(b.bodies, 'massG')), unweighed: { from: unweighed(a.bodies), to: unweighed(b.bodies) } },
        faces: changed.reduce((s, c) => s + c.faces.moved.length + c.faces.reshaped.length + c.faces.turned.length + c.faces.added.length + c.faces.removed.length, 0),
        facesMoved: changed.reduce((s, c) => s + c.faces.moved.length, 0),
    };
    const out = {
        kind: '3d', parameters, features, checks,
        bodies: { added: added.map(bodyBrief), removed: removed.map(bodyBrief), changed, unchanged },
        totals,
    };
    if (a.bom || b.bom)
        out.bom = bomDiff(a.bom, b.bom);
    out.logistics = logisticsDiff(a.logistics, b.logistics);
    const errs = keys(a.errors, b.errors);
    if (errs.added.length || errs.kept.length || errs.removed.length)
        out.errors = { from: a.errors ?? {}, to: b.errors ?? {} };
    const bomSame = !out.bom || (!out.bom.added.length && !out.bom.removed.length && !out.bom.changed.length && Object.values(out.bom.cost).every(c => !c.delta));
    const logisticsSame = Object.values(out.logistics).every(x => !x.added.length && !x.removed.length && !x.changed.length);
    out.same = !parameters.added.length && !parameters.removed.length && !parameters.changed.length && !features.added.length && !features.removed.length
        && !features.changed.length && !checks.added.length && !checks.removed.length && !checks.changed.length && !added.length && !removed.length && !changed.length
        && bomSame && logisticsSame;
    return out;
}
/** A record's leaves by dotted path (`shipping.hazmat`, `suppliers[0].priceBreaks[1].unitPrice`): what a field change names. */
function leaves(v, at = '', out = {}) {
    if (Array.isArray(v) && v.length)
        v.forEach((x, i) => leaves(x, `${at}[${i}]`, out));
    else if (v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length)
        for (const [k, x] of Object.entries(v))
            leaves(x, at ? `${at}.${k}` : k, out);
    else if (at)
        out[at] = v;
    return out;
}
/**
 * The logistics statements of two versions (`design-summary.ts` `logisticsSummary`): each part (a `<body engineering>`
 * or an `<item>`), each assembly step and each fastener stack, added, removed, or changed field by field.
 */
function logisticsDiff(a, b) {
    const group = (x = {}, y = {}, brief, flat = v => v) => {
        const k = keys(x, y);
        return {
            added: k.added.map(id => brief(id, y[id])),
            removed: k.removed.map(id => brief(id, x[id])),
            changed: k.kept.filter(id => !same(x[id], y[id])).map(id => ({ ...brief(id, y[id]), fields: fieldChanges(leaves(flat(x[id])), leaves(flat(y[id]))) })),
        };
    };
    // A part's fields are its engineering's (`shipping.hazmat`) beside its own name, qty and ref.
    const part = ({ engineering, ...own }) => ({ ...engineering, ...own });
    return {
        parts: group(a?.parts, b?.parts, (id, p) => ({ id, name: p.name }), part),
        steps: group(a?.steps, b?.steps, id => ({ id })),
        fasteners: group(a?.fasteners, b?.fasteners, id => ({ id })),
    };
}
/** Two bills of materials: lines by part (and part number), quantity changes, and the cost per currency. */
function bomDiff(a, b) {
    const key = l => `${l.part}\u0000${l.partNumber ?? ''}`;
    const la = new Map((a?.lines ?? []).map(l => [key(l), l])), lb = new Map((b?.lines ?? []).map(l => [key(l), l]));
    const brief = l => ({ part: l.part, ...(l.partNumber ? { partNumber: l.partNumber } : {}), quantity: l.quantity });
    const currencies = [...new Set([...Object.keys(a?.cost ?? {}), ...Object.keys(b?.cost ?? {})])].sort();
    return {
        added: [...lb.keys()].filter(k => !la.has(k)).map(k => brief(lb.get(k))),
        removed: [...la.keys()].filter(k => !lb.has(k)).map(k => brief(la.get(k))),
        changed: [...lb.keys()].filter(k => la.has(k) && !same({ ...la.get(k), item: 0 }, { ...lb.get(k), item: 0 })).map(k => ({ ...brief(lb.get(k)), fields: fieldChanges({ ...la.get(k), item: undefined }, { ...lb.get(k), item: undefined }) })),
        cost: Object.fromEntries(currencies.map(c => [c, change(a?.cost?.[c] ?? 0, b?.cost?.[c] ?? 0)])),
        uncosted: { from: a?.uncosted ?? 0, to: b?.uncosted ?? 0 },
    };
}
function diffCircuit(a, b) {
    const pa = new Map(a.parts.map(p => [p.ref, p])), pb = new Map(b.parts.map(p => [p.ref, p]));
    const brief = p => ({ ref: p.ref, ...(p.value ? { value: p.value } : {}), ...(p.footprint ? { footprint: p.footprint } : {}) });
    const parts = { added: [], removed: [], changed: [], moved: [] };
    for (const [ref, p] of pb)
        if (!pa.has(ref))
            parts.added.push(brief(p));
    for (const [ref, p] of pa)
        if (!pb.has(ref))
            parts.removed.push(brief(p));
    for (const [ref, y] of pb) {
        const x = pa.get(ref);
        if (!x)
            continue;
        const fields = fieldChanges({ value: x.value, footprint: x.footprint, symbol: x.symbol, pins: x.pins, ...x.fields }, { value: y.value, footprint: y.footprint, symbol: y.symbol, pins: y.pins, ...y.fields });
        if (fields.length)
            parts.changed.push({ ref, fields });
        if ((x.at || y.at) && !same(x.at, y.at))
            parts.moved.push({ ref, from: x.at ?? null, to: y.at ?? null, ...(x.at && y.at ? { distance: r(Math.hypot(y.at.x - x.at.x, y.at.y - x.at.y), 4) } : {}) });
    }
    // A net whose pins are all another net's, under a new name, was renamed: its pins did not move.
    const na = keys(a.nets, b.nets), renamed = [];
    for (const to of [...na.added]) {
        const from = na.removed.find(n => same(a.nets[n], b.nets[to]));
        if (from === undefined)
            continue;
        renamed.push({ from, to });
        na.added.splice(na.added.indexOf(to), 1);
        na.removed.splice(na.removed.indexOf(from), 1);
    }
    const nets = {
        added: na.added.map(name => ({ name, pins: b.nets[name] })),
        removed: na.removed.map(name => ({ name, pins: a.nets[name] })),
        renamed,
        changed: na.kept.filter(n => !same(a.nets[n], b.nets[n])).map(name => ({ name, added: b.nets[name].filter(p => !a.nets[name].includes(p)), removed: a.nets[name].filter(p => !b.nets[name].includes(p)) })),
    };
    // A pin of a part both versions have, on another net now (or on none).
    const netOf = (summary, rename = {}) => {
        const m = new Map();
        for (const [name, pins] of Object.entries(summary.nets))
            for (const p of pins)
                m.set(p, rename[name] ?? name);
        return m;
    };
    const ma = netOf(a, Object.fromEntries(renamed.map(x => [x.from, x.to]))), mb = netOf(b);
    const kept = ref => pa.has(ref) && pb.has(ref);
    const pins = [...new Set([...ma.keys(), ...mb.keys()])].filter(p => kept(p.slice(0, p.lastIndexOf('.')))).sort((x, y) => x.localeCompare(y, 'en', { numeric: true }));
    const connections = { moved: pins.filter(p => (ma.get(p) ?? null) !== (mb.get(p) ?? null)).map(p => ({ pin: p, from: ma.get(p) ?? null, to: mb.get(p) ?? null })) };
    const cu = keys(a.copper, b.copper);
    const copper = {
        changed: [...cu.added, ...cu.removed, ...cu.kept.filter(n => !same(a.copper[n], b.copper[n]))].sort().map(net => ({ net, from: a.copper[net] ?? null, to: b.copper[net] ?? null, lengthMm: change(a.copper[net]?.lengthMm ?? 0, b.copper[net]?.lengthMm ?? 0) })),
    };
    const out = { kind: 'circuit', board: { from: a.board, to: b.board }, parts, nets, connections, copper };
    out.same = !parts.added.length && !parts.removed.length && !parts.changed.length && !parts.moved.length && !nets.added.length && !nets.removed.length
        && !nets.renamed.length && !nets.changed.length && !connections.moved.length && !copper.changed.length && a.board === b.board;
    return out;
}
/** The semantic diff of two summaries of one design (`a` before, `b` after). Throws when they are not of one kind. */
export function designDiff(a, b) {
    if (!a || !b || a.kind !== b.kind)
        throw Error(`a semantic diff compares two versions of one kind of design (a 3D document, or a circuit), not ${a?.kind ?? 'nothing'} and ${b?.kind ?? 'nothing'}`);
    if (a.kind === '3d')
        return diffThreeD(a, b);
    if (a.kind === 'circuit')
        return diffCircuit(a, b);
    throw Error(`no semantic diff of ${a.kind}`);
}
/** A number with its sign (− for a minus), to `d` decimals. */
export const signed = (n, d = 2) => `${n > 0 ? '+' : n < 0 ? '−' : '±'}${Math.abs(n).toFixed(d)}`;
const num = (n, d = 2) => Number(n.toFixed(d)).toString();
const val = v => typeof v === 'string' ? v : JSON.stringify(v);
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
/** The diff as lines a person reads. English: the command line, a release note and a readme hold it as text. */
export function designDiffLines(d) {
    const lines = [];
    if (d.same)
        return ['no semantic change'];
    if (d.kind === '3d') {
        for (const p of d.parameters.changed)
            lines.push(`parameter ${p.name}: ${[p.from !== p.to && `${num(p.from, 4)} → ${num(p.to, 4)}${p.unit ? ` ${p.unit}` : ''}`, p.tolerance && `tolerance ${p.tolerance.from === null ? '—' : val(p.tolerance.from)} → ${p.tolerance.to === null ? '—' : val(p.tolerance.to)}`].filter(Boolean).join('; ')}`);
        for (const p of d.parameters.added)
            lines.push(`parameter ${p.name} added: ${num(p.value, 4)}${p.unit ? ` ${p.unit}` : ''}`);
        for (const p of d.parameters.removed)
            lines.push(`parameter ${p.name} removed`);
        for (const f of d.features.added)
            lines.push(`feature ${f.name ?? f.id} (${f.type}) added`);
        for (const f of d.features.removed)
            lines.push(`feature ${f.name ?? f.id} (${f.type}) removed`);
        for (const f of d.features.changed)
            lines.push(`feature ${f.name ?? f.id} (${f.type}): ${f.fields.map(c => `${c.field} ${c.from === undefined ? '—' : val(c.from)} → ${c.to === undefined ? '—' : val(c.to)}`).join('; ')}`);
        for (const c of d.checks.added)
            lines.push(`check ${c} added`);
        for (const c of d.checks.removed)
            lines.push(`check ${c} removed`);
        for (const b of d.bodies.added)
            lines.push(`body ${b.name} added: ${num(b.volumeMm3)} mm³${b.massG !== undefined ? `, ${num(b.massG)} g` : ''}`);
        for (const b of d.bodies.removed)
            lines.push(`body ${b.name} removed: ${num(b.volumeMm3)} mm³${b.massG !== undefined ? `, ${num(b.massG)} g` : ''}`);
        for (const b of d.bodies.changed) {
            const parts = [];
            if (b.massG)
                parts.push(`mass ${num(b.massG.from)} → ${num(b.massG.to)} g (${signed(b.massG.delta)} g)`);
            parts.push(`volume ${num(b.volumeMm3.from)} → ${num(b.volumeMm3.to)} mm³ (${signed(b.volumeMm3.delta)})`);
            if (!same(b.bounds.size.from, b.bounds.size.to))
                parts.push(`size ${b.bounds.size.from.map(v => num(v)).join(' × ')} → ${b.bounds.size.to.map(v => num(v)).join(' × ')} mm`);
            const f = b.faces, faces = [f.moved.length && `${plural(f.moved.length, 'face')} moved`, f.reshaped.length && `${plural(f.reshaped.length, 'face')} reshaped`, f.turned.length && `${plural(f.turned.length, 'face')} turned`, f.added.length && `${plural(f.added.length, 'face')} added`, f.removed.length && `${plural(f.removed.length, 'face')} removed`].filter(Boolean);
            if (faces.length)
                parts.push(faces.join(', '));
            if (b.material)
                parts.push(`material ${b.material.from ?? '—'} → ${b.material.to ?? '—'}`);
            if (b.partNumber)
                parts.push(`part number ${b.partNumber.from ?? '—'} → ${b.partNumber.to ?? '—'}`);
            lines.push(`body ${b.name}: ${parts.join('; ')}`);
            for (const m of f.moved)
                lines.push(`  face ${m.b} moved ${signed(m.offset)} mm along its normal (was face ${m.a})`);
            for (const m of f.turned)
                lines.push(`  face ${m.b} of ${m.madeBy} turned ${num(m.angle)}° (was face ${m.a})`);
        }
        const t = d.totals;
        if (t.massG.delta || t.massG.unweighed.from || t.massG.unweighed.to)
            lines.push(`total mass ${num(t.massG.from)} → ${num(t.massG.to)} g (${signed(t.massG.delta)} g)${t.massG.unweighed.to ? `; ${plural(t.massG.unweighed.to, 'body', 'bodies')} with no material, not weighed` : ''}`);
        if (d.bom) {
            for (const [c, v] of Object.entries(d.bom.cost))
                if (v.delta)
                    lines.push(`cost ${num(v.from)} → ${num(v.to)} ${c} (${signed(v.delta)} ${c})`);
            for (const l of d.bom.added)
                lines.push(`bill of materials: ${l.quantity} × ${l.part} added`);
            for (const l of d.bom.removed)
                lines.push(`bill of materials: ${l.quantity} × ${l.part} removed`);
            // A line's other fields are the statements of its part, which the logistics lines below name.
            for (const l of d.bom.changed) {
                const q = l.fields.find(c => c.field === 'quantity');
                if (q)
                    lines.push(`bill of materials: ${l.part} ${q.from ?? 0} → ${q.to ?? 0}`);
            }
        }
        const fields = cs => cs.map(c => `${c.field} ${c.from === undefined ? '—' : val(c.from)} → ${c.to === undefined ? '—' : val(c.to)}`).join('; ');
        const partOf = p => `${p.id.replace(/^(body|item):/, '$1 ')}${p.name && p.name !== p.id.replace(/^(body|item):/, '') ? ` (${p.name})` : ''}`;
        const lg = d.logistics;
        for (const p of lg?.parts.added ?? [])
            lines.push(`${partOf(p)} added`);
        for (const p of lg?.parts.removed ?? [])
            lines.push(`${partOf(p)} removed`);
        for (const p of lg?.parts.changed ?? [])
            lines.push(`${partOf(p)}: ${fields(p.fields)}`);
        for (const [what, g] of [['assembly step', lg?.steps], ['fastener', lg?.fasteners]]) {
            for (const s of g?.added ?? [])
                lines.push(`${what} ${s.id} added`);
            for (const s of g?.removed ?? [])
                lines.push(`${what} ${s.id} removed`);
            for (const s of g?.changed ?? [])
                lines.push(`${what} ${s.id}: ${fields(s.fields)}`);
        }
        if (d.errors && Object.keys(d.errors.to).length)
            lines.push(`the version after does not build whole: ${Object.entries(d.errors.to).map(([k, v]) => `${k}: ${v}`).join('; ')}`);
        return lines;
    }
    for (const p of d.parts.added)
        lines.push(`part ${p.ref} added${p.value ? ` (${p.value}${p.footprint ? `, ${p.footprint}` : ''})` : ''}`);
    for (const p of d.parts.removed)
        lines.push(`part ${p.ref} removed`);
    for (const p of d.parts.changed)
        lines.push(`part ${p.ref}: ${p.fields.map(c => `${c.field} ${c.from ?? '—'} → ${c.to ?? '—'}`).join('; ')}`);
    for (const p of d.parts.moved)
        lines.push(p.distance !== undefined ? `part ${p.ref} moved ${num(p.distance)} mm on the board${p.from.rot !== p.to.rot ? `, rotated ${num(p.from.rot)}° → ${num(p.to.rot)}°` : ''}${p.from.side !== p.to.side ? `, to the ${p.to.side}` : ''}` : `part ${p.ref} ${p.to ? 'placed on' : 'taken off'} the board`);
    for (const n of d.nets.added)
        lines.push(`net ${n.name} added: ${n.pins.join(', ')}`);
    for (const n of d.nets.removed)
        lines.push(`net ${n.name} removed`);
    for (const n of d.nets.renamed)
        lines.push(`net ${n.from} renamed ${n.to}`);
    for (const n of d.nets.changed)
        lines.push(`net ${n.name}: ${[...n.added.map(p => `+${p}`), ...n.removed.map(p => `−${p}`)].join(', ')}`);
    for (const c of d.connections.moved)
        lines.push(`pin ${c.pin}: ${c.from ?? 'no net'} → ${c.to ?? 'no net'}`);
    for (const c of d.copper.changed) {
        const f = c.from, t = c.to, count = x => x ? `${x.runs} runs, ${x.arcs} arcs, ${x.vias} vias, ${x.pours} pours` : 'none';
        lines.push(`copper on ${c.net || 'no net'}: ${num(c.lengthMm.from)} → ${num(c.lengthMm.to)} mm (${signed(c.lengthMm.delta)} mm); ${count(f)} → ${count(t)}`);
    }
    return lines;
}
/**
 * What a viewport paints on version `b` of a 3D diff: `faces` by body id and face index, each with its change
 * (`moved`, `reshaped`, `turned`, `added`: every face of a body added), and `points`, the centres of faces of `a` (the
 * summary before) that are gone: `removed`, or `left` (where a moved or turned face was). A body the version after lacks has nothing to
 * paint.
 */
export function changeMarks(d, a) {
    const out = { faces: [], points: [] };
    if (d?.kind !== '3d')
        return out;
    for (const b of d.bodies.added)
        for (let i = 0; i < b.faces; i++)
            out.faces.push({ body: b.id, index: i, change: 'added' });
    for (const b of d.bodies.changed) {
        for (const m of b.faces.moved)
            out.faces.push({ body: b.b, index: m.b, change: 'moved' });
        for (const m of b.faces.reshaped)
            out.faces.push({ body: b.b, index: m.b, change: 'reshaped' });
        for (const m of b.faces.turned)
            out.faces.push({ body: b.b, index: m.b, change: 'turned' });
        for (const i of b.faces.added)
            out.faces.push({ body: b.b, index: i, change: 'added' });
        const before = a?.bodies?.find(x => x.id === b.a);
        const left = [...b.faces.removed.map(i => [i, 'removed']), ...[...b.faces.moved, ...b.faces.turned].map(m => [m.a, 'left'])];
        for (const [i, change] of left) {
            const f = before?.faces.find(x => x.index === i);
            if (f)
                out.points.push({ at: f.center, change });
        }
    }
    return out;
}

/**
 * What a picture paints on version `a` of a 3D diff: faces by body id and face index, each `removed` (every face of a
 * body the version after lacks, and each face of a changed body that went) or `left` (the place a moved or turned face
 * left).
 */
export function beforeMarks(d) {
    const out = [];
    if (d?.kind !== '3d')
        return out;
    for (const b of d.bodies.removed)
        for (let i = 0; i < b.faces; i++)
            out.push({ body: b.id, index: i, change: 'removed' });
    for (const b of d.bodies.changed) {
        for (const i of b.faces.removed)
            out.push({ body: b.a, index: i, change: 'removed' });
        for (const m of [...b.faces.moved, ...b.faces.turned])
            out.push({ body: b.a, index: m.a, change: 'left' });
    }
    return out;
}
const CIRCUIT_RANK = { moved: 1, rewired: 2, changed: 3, added: 4 };
/**
 * What a circuit editor paints on version `b` of a circuit diff (the schematic and the board), by name: `parts` by
 * reference, `nets` by name and `pins` (`R1.2`) by their change. A part is `added`, `changed` (a field: value,
 * footprint, symbol, part number …), `rewired` (a pin of it on another net) or `moved` (another place on the board,
 * which only the board paints); a part with more than one is said by the first of that list. A net is `added`,
 * `renamed` or `changed` (it gained or lost pins). A pin is
 * `moved` (to another net) or `added` (to a net it was not on). What the version after lacks (a part or a net removed)
 * has nothing to paint: the list says it.
 */
export function circuitMarks(d) {
    const out = { parts: {}, nets: {}, pins: {} };
    if (d?.kind !== 'circuit')
        return out;
    const part = (ref, change) => {
        const was = out.parts[ref];
        if (!was || CIRCUIT_RANK[change] > CIRCUIT_RANK[was])
            out.parts[ref] = change;
    };
    for (const p of d.parts.added)
        part(p.ref, 'added');
    for (const p of d.parts.changed)
        part(p.ref, 'changed');
    for (const p of d.parts.moved)
        part(p.ref, 'moved');
    for (const n of d.nets.added)
        out.nets[n.name] = 'added';
    for (const n of d.nets.renamed)
        out.nets[n.to] = 'renamed';
    for (const n of d.nets.changed) {
        out.nets[n.name] = 'changed';
        for (const pin of n.added)
            out.pins[pin] ??= 'added';
    }
    for (const c of d.connections.moved) {
        out.pins[c.pin] = 'moved';
        part(c.pin.slice(0, c.pin.lastIndexOf('.')), 'rewired');
        if (c.to !== null)
            out.nets[c.to] ??= 'changed';
    }
    return out;
}
