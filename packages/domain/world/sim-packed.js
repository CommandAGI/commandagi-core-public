/**
 * A scene's collider points packed for the page (docs/formats.md § where a session runs). The format writes a hull's
 * points as [[x, y, z], …]: one small array per point, about 80 bytes of the page's heap each. Factory D's compiled
 * scene (15 000 bodies, their hulls up to 1024 points) was 590 MB of them, held by the page for as long as the world
 * played, and the page ran out of memory on Play (2026-11-30). The host posts the page its compiled scene with each
 * `hull`'s and `hulls`' points as one Float64Array (`packed`; `counts`: the points of each piece), outside the page's
 * JS heap, the same numbers exactly; whoever needs the scene as the format writes it (a host that builds it, a server
 * place it moves to, a journey that steps it again) unpacks it.
 */

/** A shape with its points in one Float64Array; any other shape as it is. */
function packShape(sh) {
    if (sh?.type === 'hull' && Array.isArray(sh.points)) {
        const { points, ...rest } = sh;
        return { ...rest, packed: flat(points), counts: [points.length] };
    }
    if (sh?.type === 'hulls' && Array.isArray(sh.pieces)) {
        const { pieces, ...rest } = sh;
        return { ...rest, packed: flat(pieces.flat()), counts: pieces.map(p => p.length) };
    }
    return sh;
}
function flat(points) {
    const out = new Float64Array(points.length * 3);
    points.forEach((p, i) => { out[3 * i] = p[0]; out[3 * i + 1] = p[1]; out[3 * i + 2] = p[2]; });
    return out;
}
function unpackShape(sh) {
    if (!sh?.packed)
        return sh;
    const { packed, counts, ...rest } = sh;
    const pieces = [];
    let at = 0;
    for (const n of counts) {
        const piece = [];
        for (let i = 0; i < n; i++, at += 3)
            piece.push([packed[at], packed[at + 1], packed[at + 2]]);
        pieces.push(piece);
    }
    return sh.type === 'hull' ? { ...rest, points: pieces[0] } : { ...rest, pieces };
}

/** The scene with its bodies' hull points packed (a new scene; the one given is not changed). */
export function packScene(scene) {
    if (!scene?.bodies?.some(b => b?.shape?.type === 'hull' || b?.shape?.type === 'hulls'))
        return scene;
    return { ...scene, bodies: scene.bodies.map(b => (b?.shape?.type === 'hull' || b?.shape?.type === 'hulls' ? { ...b, shape: packShape(b.shape) } : b)) };
}

/** The scene as the format writes it: a packed scene unpacked, any other as it is. */
export function unpackScene(scene) {
    if (!scene?.bodies?.some(b => b?.shape?.packed))
        return scene;
    return { ...scene, bodies: scene.bodies.map(b => (b?.shape?.packed ? { ...b, shape: unpackShape(b.shape) } : b)) };
}

/** A compiled world ({ scene, … }) with its scene packed or unpacked. */
export const packCompiled = c => (c?.scene ? { ...c, scene: packScene(c.scene) } : c);
export const unpackCompiled = c => (c?.scene ? { ...c, scene: unpackScene(c.scene) } : c);

