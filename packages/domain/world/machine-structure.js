/**
 * Is a machine built, not floating in pieces? (docs/factories.md § the machine contract, "structure"). Judged from the
 * exact kernel's answers about its model: each body's bounds (observe) and which bodies share volume or touch
 * (interference with a clearance). Pure: the caller asks the kernel.
 *
 * - **Nothing interpenetrates beyond its declared fits.** A pair that shares more than `clashMm3` of volume, and whose
 *   shared region is thicker than `seatMm` (a part seated into another by a paint's or a gasket's
 *   thickness is a contact, not a pass-through), is a defect, unless the model declares the pair a fit (`FITS`: `[a, b, why]`, a body id or a prefix ending in `*` each): a shaft
 *   pressed into a hub, a label sunk into a panel.
 * - **Every part touches its frame or the floor.** The bodies are a graph: two bodies are joined when they touch (nearer
 *   than `touchMm`) or share volume, a link with a joint is joined to the link it hangs from (its bearing, a slide or a
 *   hinge), and a declared fit joins its pair. The floor joins every body whose lowest point is within `touchMm` of
 *   z = 0. Each body must reach the floor through the graph: a part that reaches nothing is a defect, named with the
 *   group it floats in.
 */

const matches = (pattern, id) => pattern.endsWith('*') ? id.startsWith(pattern.slice(0, -1)) : pattern === id;
const declared = (fits, a, b) => fits.find(([p, q]) => (matches(p, a) && matches(q, b)) || (matches(p, b) && matches(q, a))) ?? null;

/**
 * `bodies`: [{ id, min: [x, y, z], max }] (mm); `links`: a definition's links ({ node, parent?, joint? }); `clashes`:
 * [{ a, b, volume, depth }] (ids, mm³, mm: the shared region's thickness); `close`: [{ a, b, distance }]; `fits`: [[a, b, why]]. → [{ kind, bodies, text }].
 */
export function structureProblems({ bodies, links = [], clashes = [], close = [], fits = [], clashMm3 = 1, seatMm = 2, touchMm = 0.5 }) {
    const out = [], ids = new Set(bodies.map(b => b.id)), parent = new Map(ids.size ? [...ids].map(id => [id, id]) : []);
    const find = x => { while (parent.get(x) !== x) { parent.set(x, parent.get(parent.get(x))); x = parent.get(x); } return x; };
    const join = (a, b) => { if (ids.has(a) && ids.has(b)) parent.set(find(a), find(b)); };
    const FLOOR = '(floor)';
    ids.add(FLOOR);
    parent.set(FLOOR, FLOOR);
    for (const b of bodies)
        if (b.min[2] <= touchMm)
            join(b.id, FLOOR);
    for (const c of clashes) {
        join(c.a, c.b);
        if (c.volume > clashMm3 && !(c.depth <= seatMm + 0.01) && !declared(fits, c.a, c.b))
            out.push({ kind: 'clash', bodies: [c.a, c.b], text: `${c.a} and ${c.b} share ${Math.round(c.volume)} mm³, ${Math.round(c.depth ?? 0)} mm deep: they pass through each other, and no fit declares it` });
    }
    for (const c of close)
        if (c.distance <= touchMm)
            join(c.a, c.b);
    for (const [p, q] of fits)
        for (const a of ids)
            if (matches(p, a))
                for (const b of ids)
                    if (matches(q, b))
                        join(a, b);
    // A jointed link turns or slides on the link it hangs from: the joint is their contact.
    const byNode = new Map(links.map(l => [l.node, l]));
    for (const l of links)
        if (l.joint && l.parent !== undefined) {
            let p = byNode.get(l.parent);
            while (p && !ids.has(p.node)) p = byNode.get(p.parent);
            if (p) join(l.node, p.node);
        }
    const groups = new Map();
    for (const b of bodies) {
        const r = find(b.id);
        if (r !== find(FLOOR)) groups.set(r, [...(groups.get(r) ?? []), b.id]);
    }
    for (const group of groups.values())
        out.push({ kind: 'floating', bodies: group, text: `${group.length === 1 ? group[0] : `${group.slice(0, 4).join(', ')}${group.length > 4 ? ` and ${group.length - 4} more` : ''}`} ${group.length === 1 ? 'touches' : 'touch'} nothing that reaches the floor` });
    return out;
}
