/**
 * The people of a scene drawn as their skinned models (docs/formats.md § a person in the scene): one way for every
 * workbench view that steps or replays a scene (the simulation editor, the world view). A person's look is read once
 * from its definition's model, every scene of the GLB (`sim-mesh.js` `skinnedLook`); each frame poses its skin by its
 * bodies (`poseSkinned`). A person drawn so has its bodies' hulls left out; one whose model does not read keeps them,
 * and the reason is in `problems`.
 */
import { skinnedLook, poseSkinned } from '../../domain/world/sim-mesh.js';
import { l10n } from './i18n.js';
/** What each kind of a person's mesh is drawn as (scene.js RENDER_MATERIALS), by its model's material name; a robot's
 * meshes keep their model's own names (aluminium, painted-metal …). */
export const PERSON_MATERIALS = { skin: 'skin', fabric: 'fabric', leather: 'plastic-dark', hair: 'hair', eyes: 'default' };
/**
 * Each person's look. `people`: sim-bodies.js placeBodyRobots' `people`; `bodies`: the placed scene's bodies;
 * `readModel(definition, { scenes: 'all' })`: the model's meshes, or null when it does not read.
 * → { people: [{ id, look }], skinned: Set of the body ids their skins cover, problems: [why a person keeps its hulls] }
 */
export async function readPeople(people, bodies, readModel) {
    const out = { people: [], skinned: new Set(), problems: [] };
    for (const person of people ?? []) {
        let meshes = null, look = null;
        try {
            meshes = readModel ? await readModel(person.definition, { scenes: 'all' }) : null;
            look = meshes && skinnedLook(person, meshes, bodies ?? []);
        }
        catch (e) {
            out.problems.push(l10n('workbench.ui.id-its-model-did-not-read', '{id}: its model did not read ({message})', { id: person.id, message: e.message }));
            continue;
        }
        if (!meshes) {
            out.problems.push(l10n('workbench.ui.id-its-model-did-not-read-2', '{id}: its model did not read', { id: person.id }));
            continue;
        }
        if (!look) {
            out.problems.push(l10n('workbench.ui.id-its-model-has-no-skinned', '{id}: its model has no skinned mesh of its body', { id: person.id }));
            continue;
        }
        for (const id of look.slots)
            out.skinned.add(id);
        out.people.push({ id: person.id, look });
    }
    return out;
}
/**
 * The meshes of `people` (readPeople's) posed by one frame. `offsetOf(body id)`: where the body's x is in `frame`
 * (a layout's `at`), undefined when it is not there (that body holds its start). `id(body id)`: the drawn mesh's id,
 * the person's first body (a press on the person grabs it). `clothAt(set, i)`: a loose garment's cloth particle in
 * this frame (sim-mesh.js framePoser), or none: the garment is then skinned. `faceOf(unit)`: a person's
 * expression in this frame, or none.
 */
export function peopleMeshes(people, offsetOf, frame, { id = s => s, clothAt = null, faceOf = null } = {}) {
    const out = [];
    if (!people?.length || !frame)
        return out;
    const poseOf = b => { const o = offsetOf(b); return o === undefined || o < 0 ? null : { p: [frame[o], frame[o + 1], frame[o + 2]], q: [frame[o + 3], frame[o + 4], frame[o + 5], frame[o + 6]] }; };
    for (const person of people)
        for (const m of poseSkinned(person.look, poseOf, clothAt, faceOf))
            out.push({ id: id(person.look.slots[0]), positions: m.positions, normals: m.normals, colors: m.colors, color: [1, 1, 1], material: { name: PERSON_MATERIALS[m.material?.name] ?? m.material?.name ?? 'default', ...(m.material ? { roughness: m.material.roughness, metallic: m.material.metallic ?? 0 } : {}) } });
    return out;
}
/** The newest frame of a recorded `sim` stream ({ frames, started }) at or before `t` (ms), or null. */
export function frameAt({ frames, started }, t) {
    const t0 = Date.parse(started);
    let f = null;
    for (const x of frames ?? []) {
        if (t0 + x[0] * 1000 > t)
            break;
        f = x;
    }
    return f;
}
