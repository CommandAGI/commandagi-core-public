/**
 * The 3D app's picture of a file (docs/suggestions.md § previews), drawn without its React editor. The bundler builds
 * it as dist-apps/previews/3d.js (apps.json `preview`). Every picture is drawn in the shell's one shared view
 * (`ctx.shoot`), from its canonical angle, fitted: never the last viewport.
 *
 *   a 3D document (`.3d.tsx`, `.py`, `.rs`)  what the editor rebuilds: the file run in the code sandbox, its code parts
 *                                            and placed parts read beside it, its solids built by the 3D service
 *                                            (the kernel's `observe`, as the editor's store does: one rebuild, a headless
 *                                            store), its meshes kernel-free
 *   an imported model or CAD file            the document the 3D app's import makes of it (a mesh body, a STEP or IGES
 *                                            solid, a FreeCAD document's visible solids, a molecule), rebuilt the same
 *                                            way. A `.blend` is decoded by the host's 3D import service; with no host (or
 *                                            no 3D service) it has no picture
 *   a molecule, a point cloud, a network …   drawn by the viewport's own builders (ui/ui/primitives.ts), as triangles
 *   a slicing setup (`.slice.tsx`)           the sliced layers on the twin view's workplate: the setup's mesh sliced
 *                                            with its profile and numbers by the slicing service, as the slicing mode's
 *                                            Slice does (`/platform/v1/fab/slice`, PrusaSlicer). A setup the service
 *                                            cannot slice here (signed out, no service, numbers the mode refuses, a
 *                                            failed slice) is drawn as the workplate with the mesh standing on it
 *   a study (`.study.tsx`)                   the part it names (a `.3d.tsx` beside it), drawn as that part's picture
 *   a machining setup (`.cam.tsx`)           the workplate, the stock as the programs leave it (a Z-dexel field each
 *                                            operation's moves cut with its tool: machining.js), the part's footprint as
 *                                            a frame, the fixtures, and the toolpath of each operation the in-browser
 *                                            engine plans (the same
 *                                            `localPrograms`: `engineFor` + `planJob` as Generate). An operation that needs the CAM
 *                                            service is not drawn: a preview never starts a service job
 */
import { runInWorker } from '../../../../domain/document/code/index.ts';
import { addFeature } from '../../../../domain/3d-core/document.ts';
import { withInputs } from '../../../../domain/3d-core/linked-assets.ts';
import { newId } from '../../../../domain/3d-core/ids.ts';
import { CODE_THREED, emptyThreeD } from '../../../../applets/3d-design/src/ui/model/code-source.ts';
import { documentToSimScene } from '../../../../applets/3d-design/src/sim/compile.ts';
import { linkedModelCacheKey } from '../../../../domain/3d-core/linked-assets.ts';
import { withPlacedScenes } from '../../../../domain/world/placed-scenes.js';
import { resolveRef } from '../../../../domain/world/addresses.js';
import { geomsOfResult, sceneLooks } from '../../../../applets/3d-design/src/sim/scene-looks.ts';
import { materialRows, studyMaterialTables } from '../../../../applets/3d-design/src/ui/model/search-path.ts';
import { importCadBuffer } from '../../../../applets/3d-design/src/ui/ui/importFile.ts';
import { CODE_CAM, CODE_SLICE, CODE_STUDY, fabCode } from '../../../../applets/3d-design/src/fab/code.ts';
import { emptyStudy, parseStudy } from '../../../../applets/3d-design/src/study/model.ts';
import { parseCamDoc, emptyCamDoc } from '../../../../domain/fab/src/cam/doc.ts';
import { localPrograms } from '../../../../domain/fab/src/cam/local.ts';
import { parseSliceDoc, emptySliceDoc } from '../../../../domain/fab/src/slice/doc.ts';
import { sliceRequestPath, validateSliceParams } from '../../../../domain/fab/src/slice/slice-params.ts';
import { analyzeGcode, parseGcode } from '../../../../domain/world/gcode.js';
import { createStock, cutMove, stockTriangles } from '../../../../domain/world/machining.js';
import { box, mesh, parseSTL } from '../../../../domain/world/geometry.js';
import { backend, bytesAt, declared, rebuilt, rgb, withRebuild } from './3d-meshes.js';

const TWIN = { plate: rgb('#1b1f24'), stock: rgb('#9aa7b4'), part: rgb('#4fb3ff'), fixture: rgb('#6d6457'), cut: rgb('#3ddc84'), feed: rgb('#9fb4c8'), rapid: rgb('#3a4148'), extrude: rgb('#ff8a3d'), laser: rgb('#ff4d4d') };
/**
 * The rows of the materials tables along the file's search path (its folder's `materials/*.csv`, each folder above it,
 * the user level's), then the ones that ship, nearest first: what the 3D app's panels and its Simulate read
 * (ui/model/search-path.ts), so a grade means one row in every view.
 */
export async function materialsOf(file, ctx) {
    const listFolder = async rel => {
        const entries = await ctx.list(rel, { missing: 'empty' });
        return entries ? entries.filter(e => e.kind !== 'directory').map(e => e.name ?? String(e.path).split('/').pop()) : null;
    };
    return materialRows(await studyMaterialTables({ listFolder, readSibling: bytesAt(ctx) })).rows;
}

/**
 * A 3D document as the simulation editor runs it (editors/sim.js; docs/formats.md § simulations): rebuilt as the editor
 * rebuilds it, compiled by the one compiler (sim/compile.ts documentToSimScene, the 3D app's Simulate's) with the
 * materials tables along its search path (`materials`: rows, nearest first; a body's grade gives its density, friction
 * and restitution), and each rigid body's look as the 3D app's viewport draws it (sim/scene-looks.ts: its triangles,
 * its colour, its photographed maps and a placed model's own textures). Its people stay the declared scene's robots:
 * the editor places them. → { scene, looks, unmapped }.
 */
export async function simulated(file, ctx, { materials = [] } = {}) {
    const text = new TextDecoder().decode(file.bytes);
    const doc = await declared(file, text, ctx);
    return withRebuild(doc, file, ctx, (result, parts) => {
        // The scenes its `<externalPart … scene />` placements bring (world/placed-scenes.js), from the documents it placed.
        const read = f => { const got = parts?.get(linkedModelCacheKey(f)), d = got?.kind === 'document' ? got.doc : got?.document; return d ? { doc: d, at: resolveRef(file.address, f.path ?? f.fileName) } : null; };
        const placed = withPlacedScenes(result.doc, { at: file.address, read });
        const compiled = documentToSimScene(placed.doc, geomsOfResult(result), { phase: 'simulation', linked: result.linked, materials, solidsAsHulls: true, rods: result.rods ?? [], ports: result.ports ?? [], stated: placed.stated });
        return { scene: compiled.scene, looks: sceneLooks(result, compiled), unmapped: compiled.unmapped };
    });
}


/** The document the 3D app's import makes of a model or CAD file (ui/ui/importFile.ts, the store's importGeometry). */
async function imported(file, ctx) {
    // A companion (a glTF's .bin, a texture) is named relative to the file, which is what `read` resolves against.
    const got = await importCadBuffer(file.bytes, file.name, { readCompanion: bytesAt(ctx), importThreeD: (bytes, name, signal) => backend().importBlend(bytes, name, signal, file.address) });
    const stem = file.name.replace(/\.[^.]+$/, '') || file.name;
    if (got.kind === 'unsupported')
        throw Error(got.message);
    if (got.kind === 'document')
        return got.document;
    if (got.kind === 'solid')
        return addFeature(emptyThreeD(stem), { id: newId('feat'), name: got.name, type: 'import', format: got.format, data: got.data, operation: 'new' });
    return addFeature(emptyThreeD(stem), got.feature);
}

/** The twin view's workplate: a 4 mm slab under `[min, max]` with a quarter of the span as margin. */
function workplate(min, max, plateZ) {
    const span = Math.max(max[0] - min[0], max[1] - min[1], 20), m = span * .25;
    const x0 = min[0] - m, x1 = max[0] + m, y0 = min[1] - m, y1 = max[1] + m;
    return box([x1 - x0, y1 - y0, 4], [(x0 + x1) / 2, (y0 + y1) / 2, plateZ - 2], TWIN.plate);
}
/** The 12 edges of a box as thin bars: a frame that hides nothing inside it. */
function frame([x0, y0, z0], [x1, y1, z1], color, t) {
    const out = [], cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, cz = (z0 + z1) / 2, w = x1 - x0, d = y1 - y0, h = z1 - z0;
    for (const y of [y0, y1])
        for (const z of [z0, z1])
            out.push(box([w + t, t, t], [cx, y, z], color));
    for (const x of [x0, x1])
        for (const z of [z0, z1])
            out.push(box([t, d + t, t], [x, cy, z], color));
    for (const x of [x0, x1])
        for (const y of [y0, y1])
            out.push(box([t, t, h + t], [x, y, cz], color));
    return out;
}
/** A program's moves (`analyzeGcode`) of `types` as flat ribbons `w` wide (both faces), coloured by move type. */
function ribbons(moves, w, types = ['rapid', 'feed', 'cut', 'extrude', 'laser']) {
    const by = new Map(types.map(t => [t, []]));
    for (const mv of moves) {
        const p = by.get(mv.type === 'travel' ? 'feed' : mv.type), [ax, ay, az] = mv.from, [bx, bY, bz] = mv.to, len = Math.hypot(bx - ax, bY - ay);
        if (!p || len < 1e-6)
            continue;
        const nx = -(bY - ay) / len * w / 2, ny = (bx - ax) / len * w / 2;
        const q = [[ax + nx, ay + ny, az], [bx + nx, bY + ny, bz], [bx - nx, bY - ny, bz], [ax - nx, ay - ny, az]];
        for (const [a, b, c] of [[0, 1, 2], [0, 2, 3], [0, 2, 1], [0, 3, 2]])
            p.push(...q[a], ...q[b], ...q[c]);
    }
    return [...by].filter(([, p]) => p.length).map(([type, p]) => mesh(p, TWIN[type]));
}

/** A ribbon is 4 triangles (36 numbers) and `mesh` takes at most 9 000 000 numbers, so one picture draws at most 250 000
 * ribbons. A real print has more extrusions than that (the slicing service's program for the seed carrier does). */
const MAX_RIBBONS = 200000;
/** The moves of every k-th layer (by height), the top layer always, with k the smallest that keeps `max` moves or fewer. */
function everyKthLayer(moves, max) {
    if (moves.length <= max)
        return moves;
    const zs = [...new Set(moves.map(m => m.to[2]))].sort((a, b) => a - b);
    for (let k = Math.ceil(moves.length / max); ; k++) {
        const keep = new Set(zs.filter((_, i) => i % k === 0 || i === zs.length - 1));
        const kept = moves.filter(m => keep.has(m.to[2]));
        if (kept.length <= max || keep.size <= 1)
            return kept.length <= max ? kept : kept.slice(0, max);
    }
}

async function machining(file, text, ctx) {
    const fab = fabCode('cam', file.name, parseCamDoc, emptyCamDoc, runInWorker), doc = fab.view(await fab.run(text));
    const t = doc.stock.thicknessMm, plateZ = t ? -t : 0, min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity], out = [];
    const grow = (...ps) => { for (const p of ps)
        for (let i = 0; i < 3; i++) {
            min[i] = Math.min(min[i], p[i]);
            max[i] = Math.max(max[i], p[i]);
        } };
    const stock = t && doc.stock.xMm && doc.stock.yMm ? { x: doc.stock.xMm, y: doc.stock.yMm, z: t } : null;
    const thin = Math.max(stock?.x ?? 50, stock?.y ?? 50) / 120;
    const programs = localPrograms(doc);
    if (stock) {
        // The stock as the programs leave it: each one's moves cut a Z-dexel field with its tool (machining.js).
        const field = createStock({ min_mm: [0, 0, -stock.z], max_mm: [stock.x, stock.y, 0] });
        for (const { op, gcode } of programs)
            for (const seg of parseGcode(gcode, { start: [null, null, null] }).segments)
                cutMove(field, seg.from, seg.to, op.params.toolDiameterMm ?? 3);
        grow([0, 0, -stock.z], [stock.x, stock.y, 0]);
        const left = stockTriangles(field);
        if (left)
            out.push(mesh(Array.from(left), TWIN.stock));
    }
    if (doc.part) {
        const p = doc.part, a = [p.atXMm, p.atYMm, plateZ], b = [p.atXMm + p.footprintXMm, p.atYMm + p.footprintYMm, plateZ + (t ?? 1)];
        grow(a, b);
        out.push(...frame(a, b, TWIN.part, thin));
    }
    for (const f of doc.fixtures) {
        grow([f.xMm, f.yMm, plateZ], [f.xMm + f.wMm, f.yMm + f.dMm, f.zMm]);
        out.push(box([f.wMm, f.dMm, Math.max(.01, f.zMm - plateZ)], [f.xMm + f.wMm / 2, f.yMm + f.dMm / 2, (plateZ + f.zMm) / 2], TWIN.fixture));
    }
    for (const { op, gcode } of programs) {
        const program = analyzeGcode(gcode);
        if (program.bounds)
            grow(program.bounds.min, program.bounds.max);
        out.push(...ribbons(program.moves, Math.max(thin, (op.params.toolDiameterMm ?? 3) * .25)));
    }
    if (!out.length)
        return null;
    for (let i = 0; i < 3; i++)
        if (!Number.isFinite(min[i]))
            [min[i], max[i]] = [0, i === 2 ? 10 : 100];
    return ctx.shoot([workplate(min, max, plateZ), ...out], { stand: true });
}

// What the slicing service made of a mesh, by what it was given (the request and the mesh's SHA-256), in this page's
// memory: a picture drawn again (in the other theme, at another size) does not slice again. The last few only.
const programs = new Map();
/** The program the slicing service slices from `bytes` with the setup's profile and numbers; throws why it did not. */
async function sliced(doc, bytes) {
    // The slicing mode does not offer Slice while its numbers have problems; its picture does not slice them either.
    const problems = validateSliceParams(doc.params);
    if (problems.length)
        throw Error(`the setup's numbers have problems (${problems.map(p => p.field).join(', ')})`); // i18n-ignore: a preview's reason goes to the console, never to a person
    const route = sliceRequestPath(doc.profile, doc.params);
    const sha = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map(b => b.toString(16).padStart(2, '0')).join('');
    const key = `${route} ${sha}`;
    if (!programs.has(key)) {
        const p = backend().slice(route, bytes, AbortSignal.timeout(180000));
        programs.set(key, p);
        p.catch(() => programs.delete(key));
        while (programs.size > 8)
            programs.delete(programs.keys().next().value);
    }
    return programs.get(key);
}

async function slicing(file, text, ctx) {
    const fab = fabCode('slice', file.name, parseSliceDoc, emptySliceDoc, runInWorker), doc = fab.view(await fab.run(text));
    const source = doc.source?.fileId ? await ctx.read(doc.source.fileId) : null;
    if (!source)
        return null;
    // The sliced layers: the program's extrusions on a workplate under them. The mesh is not drawn with them: the mode
    // shows it see-through, and the shared view draws only opaque meshes, so it would hide the layers inside it.
    let layers = null;
    try {
        const extrusions = analyzeGcode((await sliced(doc, source.bytes)).gcode).moves.filter(m => m.type === 'extrude');
        if (!extrusions.length)
            throw Error('the sliced program has no extrusions'); // i18n-ignore: a preview's reason goes to the console, never to a person
        const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
        for (const m of extrusions)
            for (const p of [m.from, m.to])
                for (let a = 0; a < 3; a++) {
                    lo[a] = Math.min(lo[a], p[a]);
                    hi[a] = Math.max(hi[a], p[a]);
                }
        const w = Math.max(.45, Math.max(hi[0] - lo[0], hi[1] - lo[1]) / 300);
        layers = [workplate(lo, hi, Math.min(0, lo[2])), ...ribbons(everyKthLayer(extrusions, MAX_RIBBONS), w, ['extrude'])];
    }
    catch (e) {
        console.info(`preview ${file.address}: not sliced, drawn as the mesh on the plate: ${e?.message ?? e}`);
    }
    if (layers)
        return ctx.shoot(layers, { stand: true });
    // The slicing mode reads the setup's mesh as STL (SliceEditor stlTriangles); so does its picture.
    const part = parseSTL(source.bytes), min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < part.positions.length; i += 3)
        for (let a = 0; a < 3; a++) {
            min[a] = Math.min(min[a], part.positions[i + a]);
            max[a] = Math.max(max[a], part.positions[i + a]);
        }
    return ctx.shoot([workplate(min, max, 0), { ...part, color: TWIN.part }], { stand: true });
}

/** A study's picture is the part it names, as that part's own picture draws it (beside the study, by its ref). */
async function studied(file, text, ctx) {
    const fab = fabCode('study', file.name, parseStudy, emptyStudy, runInWorker), study = fab.view(await fab.run(text));
    const part = study.part && CODE_THREED.test(study.part) && !study.part.includes('/') ? await ctx.read(study.part) : null;
    if (!part)
        return null;
    const doc = await declared({ ...file, name: study.part }, new TextDecoder().decode(part.bytes), ctx);
    const { meshes, joints } = await rebuilt(doc, file, ctx);
    return meshes.length ? ctx.shoot(meshes, { stand: true, joints }) : null;
}

export async function preview(file, ctx) {
    const text = () => new TextDecoder().decode(file.bytes);
    if (CODE_CAM.test(file.name))
        return machining(file, text(), ctx);
    if (CODE_SLICE.test(file.name))
        return slicing(file, text(), ctx);
    if (CODE_STUDY.test(file.name))
        return studied(file, text(), ctx);
    const doc = CODE_THREED.test(file.name) ? text().trim() ? await declared(file, text(), ctx) : null : await imported(file, ctx);
    if (!doc)
        return null;
    // A definition's model at its unit's values (`model.inputs`, docs/formats.md § factories): its <parameter>s set.
    const { meshes, joints } = await rebuilt(ctx.inputs ? withInputs(doc, ctx.inputs) : doc, file, ctx);
    return meshes.length ? ctx.shoot(meshes, { stand: true, joints }) : null;
}
