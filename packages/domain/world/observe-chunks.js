// An observe sent body by body, made whole again: the kernel contract's streamed answer (docs/local-platform.md §
// the document session, body by body). Pure: no DOM, no network.
/**
 * The answer of an observe sent body by body (`params.stream` to the page's kernel, `delivery: "chunks"` to a 3D
 * service; docs/local-platform.md § the document session, body by body): each `body` chunk as the rebuild made it final,
 * then the `end` (the observation with `bodies` empty, the order of the bodies and the meshes, and each body and mesh
 * the stream did not send or sent otherwise). → the whole answer `{ observation, meshes, meshTris }`, written byte for
 * byte as the kernel writes it whole, whatever order the body chunks came in. Throws when the end is missing or names a
 * body or mesh the stream did not bring.
 */
export function assembleObserveChunks(chunks) {
    const bodies = new Map(), meshes = new Map();
    let end;
    for (const c of chunks) {
        if (c?.kind === 'end')
            end = c;
        else if (c?.kind === 'body') {
            bodies.set(c.body.id, c.body);
            if (c.mesh)
                meshes.set(c.mesh.id, c.mesh);
        }
    }
    if (!end)
        throw Error('the stream has no end: the answer is not whole');
    for (const b of end.bodies)
        bodies.set(b.id, b);
    for (const m of end.meshes)
        meshes.set(m.id, m);
    const missing = end.order.find(id => !bodies.has(id)) ?? end.meshOrder.find(id => !meshes.has(id));
    if (missing !== undefined)
        throw Error(`the stream has no body or mesh "${missing}"`);
    return { observation: { ...end.observation, bodies: end.order.map(id => bodies.get(id)) }, meshes: end.meshOrder.map(id => meshes.get(id)), meshTris: end.meshTris };
}
