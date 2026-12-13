/**
 * The walk file (docs/fpv-walker.md § decisions 4): a 3D design that places the walked file with its scene
 * (`<externalPart … scene />`) and declares the walker, a human avatar with a humanoid policy that has no routine, in
 * its own scene slot. The walker is never written into the walked file.
 *
 *   walkDocument   the walk file as the 3D app's document (the 3D editor's writer writes its code:
 *                  app-3d-design ui/model/walk-file.ts walkFileCode)
 *   walkMoved      the walk file with the walker standing elsewhere: only `at`, `yaw` (and `ghost` when given) change,
 *                  so the editor's writer changes those literals and nothing else
 *   walkFileAt     where the walk file of a file lives, and the ref it names the walked file by
 *   walkedPerson   the person of a compiled scene the Walk tool steers when none is selected
 *
 * Pure: strings and objects only.
 */
import { address, folderOf, isShipped, parseAddress, refFrom } from './addresses.js';

/** The walker: the human avatar of what ships (docs/formats.md § a person in the scene). */
export const WALKER_DEVICE = 'cloud://home/user-commandagi/global/devices/human-avatar/definition.tsx';
/** The walker's id, its harness's id and the placement's id in every walk file. */
export const WALKER = 'walker', WALKER_HARNESS = 'walker-harness', WALKED = 'place';
/** The folder of the walk files, beside the walked file or in the person's home. */
export const WALKS = 'walks';

const finite = Number.isFinite;
const r3 = x => Math.round(x * 1000) / 1000;
/** The walked file's name without its extension (`presidio` of `presidio.3d.tsx`). */
const stem = ref => String(ref).split('/').pop().replace(/\.3d\.(tsx|jsx|py|rs)$/i, '');
const title = s => s.replace(/[-_]+/g, ' ').replace(/^./, c => c.toUpperCase());

function checkPlace(at, yaw) {
    if (!Array.isArray(at) || at.length !== 3 || !at.every(finite))
        throw Error('the walker stands at [x, y, z] in metres');
    if (!finite(yaw))
        throw Error('the walker faces yaw radians about z');
}

/**
 * Where the walk file of `walked` (an address) lives: `walks/<name>.3d.tsx` in its folder when the person may write
 * there (`writable`), else in the person's home folder (`home`, an address), naming the walked file by its address.
 * What ships is never written there. → { address, walked: the ref the walk file names it by, name }.
 */
export function walkFileAt({ walked, writable, home }) {
    parseAddress(walked);
    const name = stem(walked);
    if (writable && !isShipped(walked)) {
        const at = address(folderOf(walked), `${WALKS}/${name}.3d.tsx`);
        return { address: at, walked: refFrom(at, walked), name };
    }
    if (typeof home !== 'string')
        throw Error(`${walked} cannot be written beside: its walk file goes in the person's home folder, and none was given`);
    const home_ = parseAddress(home), it = parseAddress(walked);
    return { address: address(home_.drive, `${home_.path ? `${home_.path}/` : ''}${WALKS}/${name}.3d.tsx`), walked: address(it.drive, it.path), name };
}

/**
 * The walk file as the 3D app's document: `{ name, features, scene }`. `walked`: the ref or address it places;
 * `name`: the walked file's title (the placement's name; the walk file is "Walk in <name>"); `at` [x, y, z] (m) and
 * `yaw` (rad): where the walker stands; `ghost`: whether it is a ghost (docs/fpv-walker.md § decisions 5; a walk
 * file starts as one).
 */
export function walkDocument({ walked, name, at, yaw, ghost = true }) {
    if (typeof walked !== 'string' || !walked)
        throw Error('a walk file places a file: walked is its ref or address');
    checkPlace(at, yaw);
    const label = name ?? title(stem(walked));
    return {
        name: `Walk in ${label}`,
        features: {
            [WALKED]: { type: 'externalPart', id: WALKED, name: label, fileName: walked, importer: '3d', scene: true, placement: { position: [0, 0, 0], quaternion: [0, 0, 0, 1], scale: 1 }, operation: 'new' },
        },
        scene: {
            robots: [{ id: WALKER, device: WALKER_DEVICE, at: at.map(r3), yaw: r3(yaw), ghost: !!ghost }],
            policies: [{ id: WALKER_HARNESS, kind: 'humanoid', unit: WALKER }],
        },
    };
}

/** The walk file `doc` with the walker at `at`, facing `yaw`, and a ghost or not when `ghost` is given: nothing else changes. */
export function walkMoved(doc, { at, yaw, ghost }) {
    checkPlace(at, yaw);
    const robots = doc?.scene?.robots;
    const i = Array.isArray(robots) ? robots.findIndex(r => r?.id === WALKER) : -1;
    if (i < 0)
        throw Error(`this file has no ${WALKER} in its scene`);
    const was = robots[i], next = { ...was, at: at.map(r3), yaw: r3(yaw) };
    if (ghost !== undefined)
        next.ghost = !!ghost;
    return { ...doc, scene: { ...doc.scene, robots: robots.map((r, k) => (k === i ? next : r)) } };
}

/**
 * The person of a compiled scene (its robots placed as bodies: `people`, or units of bodies with a balance aid) the
 * Walk tool steers when none is selected: the one person whose humanoid policy has no routine and whom no floor works
 * and no vehicle carries as its driver (those take their goals from the floor); of several, the walk file's own walker.
 * Two others or none: null.
 */
export function walkedPerson(scene) {
    const policies = scene?.policies ?? [];
    const driven = new Set(policies.flatMap(p => p?.kind === 'floor' ? (p.workers ?? []).map(w => w?.unit) : p?.kind === 'vehicle' && p.driver ? [p.driver] : []));
    const people = new Set([...(scene?.bodies ?? []).filter(b => b?.unit && b.assist).map(b => b.unit), ...(scene?.people ?? []).map(p => p?.id)]);
    const free = policies.filter(p => p?.kind === 'humanoid' && !p.routine && people.has(p.unit) && !driven.has(p.unit)).map(p => p.unit);
    // A walk file's own walker (WALKER) is the one, beside other free people of its scene (a person stood still in it).
    return free.length === 1 ? free[0] : free.includes(WALKER) ? WALKER : null;
}
