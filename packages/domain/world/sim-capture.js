/**
 * A CAPTURED ROOM AS A SCENE BODY (docs/formats.md § a simulation on a thread): the binary STL that scene-depth-fuser's
 * collider stage publishes (collider.py build_nav_collider), read as one fixed mesh body, `capture`, that a simulation on
 * a thread adds to every scene it runs. Pure.
 */
/** A binary STL as one mesh: its vertices (shared where they are equal) and three indices per triangle. */
export function readStl(bytes) {
    const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes), view = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    const n = u8.byteLength >= 84 ? view.getUint32(80, true) : -1;
    if (n < 1 || u8.byteLength !== 84 + 50 * n)
        throw Error(`not a binary STL of triangles (${u8.byteLength} bytes${n >= 0 ? `, ${n} triangles named` : ''})`);
    const vertices = [], indices = [], seen = new Map();
    for (let t = 0; t < n; t++)
        for (let v = 0; v < 3; v++) {
            const o = 84 + 50 * t + 12 + 12 * v, p = [view.getFloat32(o, true), view.getFloat32(o + 4, true), view.getFloat32(o + 8, true)], key = p.join(',');
            if (!p.every(Number.isFinite))
                throw Error(`triangle ${t} has a vertex that is not a number`);
            if (!seen.has(key)) {
                seen.set(key, vertices.length / 3);
                vertices.push(...p);
            }
            indices.push(seen.get(key));
        }
    return { vertices, indices };
}
/**
 * A captured room as a scene body. The capture's frame is its first camera's: x right, y down, z forward (metres). The
 * scene is Z-up, so a point (x, y, z) is (x, z, -y) here, a turn about x. The capture does not know the floor's height:
 * the room is raised so its floor, the 2nd percentile of its heights, is z = 0, where a world's own floor is.
 */
export function captureCollider(bytes) {
    const { vertices, indices } = readStl(bytes), up = [];
    for (let i = 0; i < vertices.length; i += 3) {
        const y = vertices[i + 1];
        vertices[i + 1] = vertices[i + 2];
        vertices[i + 2] = -y;
        up.push(-y);
    }
    up.sort((a, b) => a - b);
    const floor = up[Math.floor((up.length - 1) * 0.02)];
    for (let i = 2; i < vertices.length; i += 3)
        vertices[i] -= floor;
    return { id: 'capture', type: 'fixed', at: [0, 0, 0], shape: { type: 'mesh', vertices, indices } };
}
/** The scene with the captured room in it (none: the scene as it is); a room already there is replaced. */
export function withCapture(scene, capture) {
    return capture ? { ...scene, bodies: [...(scene.bodies ?? []).filter(b => b.id !== capture.id), capture] } : scene;
}
