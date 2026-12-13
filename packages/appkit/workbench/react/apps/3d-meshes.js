/**
 * The 3D app's meshes of a 3D document in code, drawn without its editor: the file run in the code sandbox as the editor
 * runs it (its code parts and imports read beside it), rebuilt by the editor's own store (a headless one), its solids
 * from the bundle's kept build of a model that ships, else observed by the 3D service, its meshes kernel-free. Two
 * readers: the file's picture (3d-preview.js) and the 3D app's first view of a file (3d-view.js), which draws before the
 * editor's code has arrived. It holds none of the editor's React, physics or modes: it is what the line carries first.
 */
import { gatherImports, gatherPythonFiles, runInWorker, workerCodeRun } from '../../../../domain/document/code/index.ts';
import { declaredBodyId, namesBody } from '../../../../domain/3d-core/body-names.ts';
import { createDocumentStore } from '../../../../applets/3d-design/src/ui/store/document.ts';
import { createThreeDPartHostBridge, keptAnswer } from '../../../../applets/3d-design/src/ui/store/hostBridge.ts';
import { codeDocument } from '../../../../applets/3d-design/src/ui/model/code-document.ts';
import { emptyThreeD } from '../../../../applets/3d-design/src/ui/model/code-source.ts';
import { renderMeshes } from '../../../../applets/3d-design/src/ui/model/render-meshes.ts';
import { effectiveBodyMeta } from '../../../../applets/3d-design/src/ui/model/body-meta.ts';
import { linkedPartSource } from '../../../../applets/3d-design/src/ui/model/linkedPartSource.ts';
import { pagePlacedFiles } from '../../../../applets/3d-design/src/ui/model/page-placed-files.ts';
import { mesh } from '../../../../domain/world/geometry.js';
import { createBackendClient, byLink } from '../../backend.js';
import { keptBuild, ships } from '../../kept-builds.js';
import { isAddress, resolveRef } from '../../../../domain/world/addresses.js';

export const rgb = hex => { const n = parseInt(String(hex).replace('#', '').slice(0, 6), 16); return Number.isFinite(n) ? [(n >> 16 & 255) / 255, (n >> 8 & 255) / 255, (n & 255) / 255] : null; };

export const BODY = rgb('#9fa6ad');

let backendClient = null;
export const backend = () => backendClient ??= createBackendClient();
export const bytesAt = ctx => async path => (await ctx.read(path))?.bytes ?? null;
/** The address of the file a ref from the previewed file's folder names, so a placed STEP file goes to the platform's 3D service by it (null when the file has none or the ref leaves its drive). */
export const placedAddressOf = file => file.address ? rel => { try {
    return isAddress(rel) ? rel : resolveRef(file.address, rel);
}
catch {
    return null;
} } : undefined;

/**
 * Indexed triangles → the flat triangles the shared view draws, in typed arrays: a unit's model is kept as these for as
 * long as the view draws it, and a factory's machines kept 400 MB of them as arrays of numbers (2026-11-21).
 */
function flat(m, color) {
    const p = m.positions, n = m.normals, idx = m.indices, positions = new Float32Array(idx.length * 3), normals = new Float32Array(idx.length * 3);
    for (let i = 0; i < idx.length; i++)
        for (let a = 0; a < 3; a++) {
            positions[i * 3 + a] = p[idx[i] * 3 + a];
            normals[i * 3 + a] = n?.length === p.length ? n[idx[i] * 3 + a] : 0;
        }
    return normals.some(v => v !== 0) ? { positions, normals, color } : mesh(positions, color);
}

/**
 * A body's material (colour, PBR metalness/roughness, opacity/transmission, emissive and any maps whose refs are
 * resolved to addresses): a view that places the model (a factory's unit) draws glass, stretch-wrap, lit work lights
 * and bare metals as authored.
 */
function mappedMaterial(material, file) {
    if (!material)
        return {};
    const maps = material.maps;
    if (!maps || !Object.entries(maps).some(([k, v]) => k !== 'size' && typeof v === 'string'))
        return { material };
    const at = ref => { try {
        return isAddress(ref) || !file.address ? ref : resolveRef(file.address, ref);
    }
    catch {
        return ref;
    } };
    return { material: { ...material, maps: Object.fromEntries(Object.entries(maps).map(([k, v]) => [k, k === 'size' || typeof v !== 'string' ? v : at(v)])) } };
}

/**
 * The triangles of a three.js object the viewport builds (a molecule's atoms and bonds are instanced meshes), one mesh
 * per instance, in the object's world frame and its material's colour. Lines and points have no triangles.
 */
function trianglesOf(THREE, object) {
    const out = [], m = new THREE.Matrix4(), n = new THREE.Matrix3(), v = new THREE.Vector3(), c = new THREE.Color(), srgb = { r: 0, g: 0, b: 0 };
    object.updateMatrixWorld(true);
    object.traverseVisible(o => {
        if (!o.isMesh || !o.geometry?.attributes?.position)
            return;
        const g = o.geometry.index ? o.geometry.toNonIndexed() : o.geometry, pos = g.attributes.position, nrm = g.attributes.normal;
        for (let k = 0; k < (o.isInstancedMesh ? o.count : 1); k++) {
            if (o.isInstancedMesh) {
                o.getMatrixAt(k, m);
                m.premultiply(o.matrixWorld);
            }
            else
                m.copy(o.matrixWorld);
            n.getNormalMatrix(m);
            const positions = new Float32Array(pos.count * 3), normals = new Float32Array(pos.count * 3);
            for (let i = 0; i < pos.count; i++) {
                v.fromBufferAttribute(pos, i).applyMatrix4(m).toArray(positions, i * 3);
                (nrm ? v.fromBufferAttribute(nrm, i).applyMatrix3(n).normalize() : v.set(0, 0, 1)).toArray(normals, i * 3);
            }
            if (o.isInstancedMesh && o.instanceColor)
                o.getColorAt(k, c);
            else
                c.copy(o.material?.color ?? new THREE.Color(...BODY));
            c.getRGB(srgb, THREE.SRGBColorSpace);
            out.push({ positions, normals, color: [srgb.r, srgb.g, srgb.b] });
        }
        if (g !== o.geometry)
            g.dispose();
    });
    return out;
}

/**
 * Where a document's solids are rebuilt: a file read through a share link (`share://<token>/<path>`) through that link's
 * own door (docs/shares.md § a shared 3D model's solids: the token is the authority, signed out too, and only for a
 * document the link shares), as the editor does (bundled.js); any other file through the host's or the platform's.
 */
function observeOf(file) {
    const share = /^share:\/\/([^/]+)\//.exec(file.address ?? '');
    // A link reads the files the document places itself (never taken from the page); a host is sent them.
    return share ? byLink((docText, digest, signal, _parts, placed) => backend().observeShared(share[1], file.path, docText, digest, signal, placed)) : (docText, digest, signal, parts) => backend().observe(file.address, docText, digest, signal, parts);
}

/**
 * The 3D document's meshes, rebuilt by the editor's own store (a headless one): its parts read beside `file`, its
 * solids observed by the 3D service. A rebuild the service could not do throws its message: the editor would show its
 * last good solids, and a preview has none, so a kernel-free half would read as the whole document.
 */
export async function rebuilt(doc, file, ctx, { early, signal } = {}) {
    return withRebuild(doc, file, ctx, result => meshesOfResult(result, file), { ...(early ? { early: result => meshesOfResult(result, file).then(m => { if (!signal?.aborted) early(m); }, () => { }) } : {}), signal });
}

/** The meshes and joints of one build (a store's `rebuildResult`), as the file's picture draws them. */
async function meshesOfResult(result, file) {
    const meta = effectiveBodyMeta(result.doc, result), bodies = renderMeshes(result);
    // Each body is named by the id the document gives it (its `<body id>`, else the feature that makes it), as the
    // checks, the bill of materials and a STEP file name it: a world's links move a part by it.
    const names = bodies.map(b => declaredBodyId(result.doc, { id: b.id, featureIds: b.featureIds ?? [] }));
    const meshes = bodies.map(({ id, mesh: m }, i) => ({ ...flat(m, rgb(meta[id]?.material?.color) ?? BODY), name: names[i], ...mappedMaterial(meta[id]?.material, file) }));
    // A molecule, a point cloud, a network: drawn by the viewport's own builders, read only for a document that has one.
    const extras = result.extras ?? [], [THREE, primitives] = extras.length ? await Promise.all([import('three'), import('../../../../applets/3d-design/src/ui/ui/primitives.ts')]) : [];
    for (const e of extras) {
        const { buildPrimitive } = primitives;
        const built = buildPrimitive(e);
        try {
            meshes.push(...trianglesOf(THREE, built.object));
        }
        finally {
            built.dispose();
        }
    }
    // Bodies that were built are drawn (the editor shows them and marks the failed features); nothing built is the
    // features' own failure.
    const failed = Object.entries(result.errors ?? {});
    if (!meshes.length && failed.length)
        throw Error(failed.map(([id, message]) => `${id}: ${message}`).join('; '));
    return { meshes, joints: modelJoints(result.doc, bodies, names) };
}

/**
 * The document rebuilt by the editor's own store (a headless one), `use(result)` called with its rebuild while the
 * store holds it (the placed files' decoded materials and textures are the store's).
 */
export async function withRebuild(doc, file, ctx, use, { early, signal } = {}) {
    const readSibling = bytesAt(ctx), parts = linkedPartSource({ readSibling });
    const store = createDocumentStore(createThreeDPartHostBridge());
    store.hostBridge.set({
        // A placed board (a `.pcb.tsx`) is decoded by the circuit app's reader, read only when a document places one.
        decodeDocument: async (...a) => (await import('../../../../applets/eda/src/lib/model/linked-board.ts')).decodeLinkedBoard(...a),
        resolvePart: parts.resolvePart,
        resolveCompanion: (ref, uri) => parts.resolveCompanionByPath(ref, uri),
        runCode: async (source, fileName, files) => (await runInWorker({ path: fileName.split('/').pop() ?? fileName, source, inputs: {}, ...(files ? { files } : {}) })).graph,
        // A model that ships is drawn from the build the bundle kept of its document, when it kept one (../../kept-builds.js).
        observe: async (docText, digest, signal, parts, placed) => (ships(file.address) && !parts ? keptAnswer(await keptBuild(digest)) : null) ?? observeOf(file)(docText, digest, signal, parts, placed),
        // The files the document places, read beside it and built as its own bodies (each with its file's data and
        // mass), as the editor's rebuild does: a placed assembly is drawn by its parts, moves applied.
        placedFiles: pagePlacedFiles(readSibling, placedAddressOf(file))
    });
    // `early(result)`: each build with bodies before the last one (the document's own bodies before the files it places
    // are read), for a view that draws as they come (3d-view.js).
    const stop = early ? store.subscribe((now, before) => { if (!signal?.aborted && now.rebuildResult && now.rebuildResult !== before.rebuildResult && now.rebuildResult.bodies?.length) early(now.rebuildResult); }) : null;
    // `signal`: whoever asked no longer wants the build (the 3D app's first view, once the editor has taken its place).
    // Its store is let go at once, its placed files' builds aborted: Factory D's first view went on building the whole
    // factory a second time beside the editor and held its meshes, and the page ran out of memory on Play.
    let disposed = false;
    const release = () => { if (!disposed) { disposed = true; stop?.(); store.dispose(); } };
    signal?.addEventListener('abort', release, { once: true });
    try {
        signal?.throwIfAborted();
        store.setState({ doc });
        await store.getState().init();
        signal?.throwIfAborted();
        await store.getState().loadParts();
        signal?.throwIfAborted();
        stop?.();
        const s = store.getState();
        if (s.kernelStatus === 'error')
            throw Error(s.kernelError ?? 'the sketch solver did not load'); // i18n-ignore: a preview's failure is never shown to a person (previews.js draws no picture)
        if (s.rebuildFailure)
            throw Error(s.rebuildFailure.message);
        const issue = Object.values(s.partLoadIssues ?? {}).find(i => i.severity === 'error');
        if (issue)
            throw Error(issue.message);
        return await use(s.rebuildResult, s.partGeomCache);
    }
    finally {
        signal?.removeEventListener('abort', release);
        release();
    }
}


/**
 * The document's own joints (`<joint>`), each body named as its mesh is: a world's link drives one by its id
 * (pose.js assemblyLinks). A joint whose moving body was not built is left out.
 */
function modelJoints(doc, bodies, names) {
    const part = ref => { const i = ref === undefined ? -1 : bodies.findIndex(b => namesBody(ref, doc, { id: b.id, featureIds: b.featureIds ?? [] })); return i < 0 ? undefined : names[i]; };
    return (doc.dynamics?.joints ?? []).flatMap(j => {
        const a = part(j.a), b = part(j.b);
        return a ? [{ id: j.id, kind: j.kind, a, ...(b ? { b } : {}), anchor: [...j.anchor], ...(j.axis ? { axis: [...j.axis] } : {}), ...(Number.isFinite(j.home) ? { home: j.home } : {}) }] : [];
    });
}

/** A 3D document in code, opened as the editor opens it (its code parts run). */
export async function declared(file, text, ctx) {
    const refuse = async () => { throw Error('a preview does not write'); }; // i18n-ignore: a preview's failure is never shown to a person (previews.js draws no picture)
    return codeDocument({
        fileName: file.name, read: async () => text, write: refuse, readFile: bytesAt(ctx), writeFile: refuse,
        // Its relative imports are gathered beside it, as the editor's run gathers them (ThreeDEditor inputOf): a machine
        // of the library imports its kit from ../../factories/kit/, and a run given no files refuses that import.
        evaluate: async source => {
            const readText = async (p) => { const b = await bytesAt(ctx)(p).catch(() => null); return b ? new TextDecoder().decode(b) : null; };
            const files = /\.py$/i.test(file.name) ? await gatherPythonFiles(file.name, source, readText) : await gatherImports(file.name, source, readText);
            // A definition's model at its unit's values (`ctx.inputs`): its default export is called with them, so a
            // machine of the library is built at its size, not only its <parameter>s set.
            return (await runInWorker({ path: file.name, source, inputs: ctx.inputs ?? {}, ...(Object.keys(files).length ? { files } : {}) })).graph;
        },
        codeRun: workerCodeRun(bytesAt(ctx)), current: () => emptyThreeD('preview'), show: () => { }, refused: () => { }, failed: () => { }
    }).open();
}
