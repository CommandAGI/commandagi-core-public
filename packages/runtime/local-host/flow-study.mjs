/**
 * A flow study on this computer (docs/formats.md § studies: a flow study): from a part to its pressure drop.
 *
 *   newFlowStudy   a new `<stem>-flow.study.tsx` of a part (the code the study mode writes) and its STL files beside it
 *                  (one per inlet and outlet, named by its id, and the walls), made by the 3D kernel's `surfaces` op
 *                  from the part: `commandagi study new … --kind flow`
 *   runFlowStudy   one sweep run beside the study (../adapters/flow-run.js `runFlowSweep`, which the page runs too):
 *                  the surfaces made again from the part as it is now, the case solved at every level by the flow
 *                  kernel on the kernel contract (placed by `kernels.flow.place`: this computer's, ./flow.mjs
 *                  `flowTransport`, else the platform's), its credibility checks, criteria and field in the evidence
 *
 * The STL files beside a study are what a person or another tool opens; a run never reads them, so a run is never of
 * stale surfaces. A run is simulated: never physical evidence.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { FLOW_UNITS } from '../../domain/world/flow.js';
import { callKernel, kernelPlaces } from '../../domain/world/kernels.js';
import { runFlowSweep, surfaceFileOf, surfacesRequest } from '../adapters/flow-run.js';
import { flowTransport, FLOW_IMAGE } from './flow.mjs';

const STUDY_FILE = /\.study\.(tsx|jsx|py|rs)$/i;

/** The flow study a part `<stem>.3d.tsx` starts: `<stem>-flow.study.tsx`. */
export const flowStudyNameFor = partName => `${partName.split('/').pop().replace(/\.3d\.(tsx|jsx|py|rs)$/i, '')}-flow.study.tsx`;

/** The surfaces of a flow study's part (`threeD(op, docText, params)`: the 3D kernel). Throws what keeps them from being made. */
export async function flowSurfaces({ study, partText, threeD }) {
    if (!study.inlets?.length || !study.outlets?.length)
        throw Error('the study needs an <inlet> and an <outlet>, each with an id and faces (a face pick)');
    const r = await threeD('surfaces', partText, surfacesRequest(study));
    if (!Array.isArray(r?.patches) || r.patches.length !== study.inlets.length + study.outlets.length + 1)
        throw Error('the 3D kernel did not answer the surfaces of the part');
    return r;
}

/** One axis as a face pick: `-x` is the faces whose outward normal is −x, the farthest along −x. */
export function axisPick(text) {
    const m = /^([+-])?([xyz])$/i.exec(String(text ?? '').trim());
    if (!m)
        return null;
    const v = [0, 0, 0];
    v['xyz'.indexOf(m[2].toLowerCase())] = m[1] === '-' ? -1 : 1;
    return { kind: 'face', select: { normal: v, farthest: v } };
}

/** The background block's cells at the coarsest level: three across the narrowest side of the block, cubes elsewhere. */
export function coarseCells(bounds) {
    const ext = [0, 1, 2].map(i => bounds[1][i] - bounds[0][i]);
    const h = Math.min(...ext) / 3;
    return ext.map(e => Math.max(1, Math.round(e / h)));
}

/**
 * A new flow study of `part` (a path from the study's folder): its code and its STL files, made from the part.
 * `draft(name, doc)` → the study's code (the shared write-back); `write(name, text)` writes beside the study.
 * `inlets` and `outlets`: [{ id, faces }] (face picks); every inlet at `velocity`. The fluid is water at 20 °C unless
 * `nu` says otherwise; `limit` (m²/s²) adds the criterion `drop`: the pressure drop at most that. → { study, stl: {
 * <patch>: file }, doc, surfaces: { body, patches: [{ name, role, faces, triangles, area }], bounds, inside } }
 */
export async function newFlowStudy({ name, part, partText, threeD, draft, write, inlets, outlets, body, nu = 1e-6, velocity = 0.5, cells, levels = [1, 2, 4], limit }) {
    if (!STUDY_FILE.test(name))
        throw Error(`${name} is not a study's name (<name>.study.tsx)`);
    const doc = {
        kind: 'flow', part, units: FLOW_UNITS,
        fluid: { nu, ...(body ? { body } : {}) },
        inlets: inlets.map(i => ({ id: i.id, faces: i.faces, velocity })),
        outlets: outlets.map(o => ({ id: o.id, faces: o.faces })),
    };
    const surfaces = await flowSurfaces({ study: doc, partText, threeD });
    doc.flowMesh = { cells: cells ?? coarseCells(surfaces.bounds), levels };
    if (limit !== undefined)
        doc.criteria = [{ id: 'drop', quantity: 'pressureDrop', limit }];
    await write(name, await draft(name, doc));
    const stl = {};
    for (const p of surfaces.patches) {
        stl[p.name] = surfaceFileOf(name, p.name);
        await write(stl[p.name], p.stl);
    }
    return { study: name, stl, doc, surfaces: { body: surfaces.body, patches: surfaces.patches.map(({ stl: _s, ...p }) => p), bounds: surfaces.bounds, inside: surfaces.inside } };
}

/**
 * Run a flow study: its runs are written to `sink` (the study's folder); the part is `partText`. The flow kernel is
 * placed by `places` (`kernels.flow.place`): `local` is this computer's (`flowTransport`, OpenFOAM in a container),
 * `cloud` the platform's door (`cloud`, a transport, or null); or by `call(op, files, params)`, a host's own placement
 * (backend.mjs `flow`). → { sweep, verdict, surfaces, levels, ran }. Throws before any run is written when the study
 * cannot run as written or its surfaces cannot be made.
 */
export async function runFlowStudy({ study, studyRef, name, sink, partText, threeD, principal, replica, now, inputs, image = FLOW_IMAGE, cpus = 1, log = () => { }, places = kernelPlaces('flow', null), local, cloud = null, call }) {
    const at = { local: local ?? flowTransport({ image, cpus, log }), cloud };
    return runFlowSweep(sink, {
        study, studyRef, name, principal, replica, now, inputs,
        surfaces: request => threeD('surfaces', partText, request),
        solve: (files, params) => (call ? call('solve', files, params) : callKernel({ kernel: 'flow', op: 'solve', files, params, places, at })),
        onLevel: l => log(`level ${l.k}x: ${l.cells} cells, ${l.iterations} iterations, pressure drop ${l.pressureDrop}`),
    });
}

/** Write a file beside a study on this computer. */
export const writeBeside = dir => async (name, text) => {
    await mkdir(path.dirname(path.join(dir, name)), { recursive: true });
    await writeFile(path.join(dir, name), text);
};
