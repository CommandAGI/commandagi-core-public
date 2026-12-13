import { airframeProblems } from './sim-flight.js';
import { validateChannels } from './streams.js';
import { interlockProblems, supportProblems } from './declared-bounds.js';
import { resolveRef, isAddress } from './addresses.js';
import { box, cylinder, transform } from './geometry.js';
import { checkLinks, poseNodes } from './pose.js';
import { checkRoot } from './motion.js';
import { processProblems } from './dfm.js';
import { machineProblems, paramsProblems } from './factory.js';
import { firmwareFieldProblems } from './firmware.js';
import { wellsProblems, tipProblems } from './liquid.js';
import { deviceBehaviorProblems } from './sim-behavior.js';
const color = { frame: [.25, .29, .32], panel: [.72, .75, .73], dark: [.10, .13, .15], accent: [.45, .88, .65], work: [.44, .53, .56], warm: [.89, .65, .28], bio: [.48, .69, .88] };
const proxyMaterial = { frame: 'powder-coat', panel: 'plastic-light', dark: 'plastic-dark', accent: 'plastic-light', work: 'painted-metal', warm: 'powder-coat', bio: 'plastic-light' };
/**
 * The one generic placeholder: an open bounding-box frame on a thin base plate, base at z = 0, centred on its footprint,
 * sized in millimetres. It says "something of about this size is here" and no more: no per-family shapes, no
 * dimensional claim. Because it is open, it does not hide what stands inside it (a shelf holding printers). The size
 * comes from the placed unit (`size_mm`), else the definition (`dimensions_mm`), else a 300 mm cube (`placeholderSize`).
 */
export function makeModel(size = DEFAULT_SIZE) {
    if (!vec3(size) || size.some(x => !(x > 0)))
        throw Error(`placeholder size must be three positive millimetre lengths: ${JSON.stringify(size)}`);
    const [sx, sy, sz] = size, t = Math.min(Math.max(Math.min(sx, sy, sz) * .04, 3), 40, Math.min(sx, sy, sz) / 2);
    const parts = [box([sx, sy, t], [0, 0, t / 2], color.panel)];
    for (const x of [-1, 1])
        for (const y of [-1, 1])
            parts.push(box([t, t, sz], [x * (sx - t) / 2, y * (sy - t) / 2, sz / 2], color.frame));
    for (const y of [-1, 1])
        for (const z of [t / 2, sz - t / 2])
            parts.push(box([sx, t, t], [0, y * (sy - t) / 2, z], color.frame));
    for (const x of [-1, 1])
        for (const z of [t / 2, sz - t / 2])
            parts.push(box([t, sy, t], [x * (sx - t) / 2, 0, z], color.frame));
    return parts.map((m, i) => Object.assign(m, { name: i ? `placeholder-frame-${i}` : "placeholder-base", material: { name: proxyMaterial[i ? "frame" : "panel"], proxy: true } }));
}
const DEFAULT_SIZE = [300, 300, 300];
const vec3 = v => Array.isArray(v) && v.length === 3 && v.every(Number.isFinite);
/**
 * The size a placeholder frame is drawn at, and where that size comes from: the placed unit (`unit`), the definition's
 * own `dimensions_mm` (a sourced figure), the model's geometry (`model`), else `generic` (the default cube, which claims
 * nothing). A person must be able to tell the last case from a measured device (`placeholderSize`).
 */
export function frameSize(definition, unit) {
    if (vec3(unit?.size_mm))
        return { size: unit.size_mm, from: 'unit' };
    if (vec3(definition?.dimensions_mm))
        return { size: definition.dimensions_mm, from: 'definition' };
    if (vec3(definition?.model?.dimensions_mm))
        return { size: definition.model.dimensions_mm, from: 'model' };
    return { size: DEFAULT_SIZE, from: 'generic' };
}
/** A placed unit's placeholder size: its own `size_mm`, else its definition's `dimensions_mm` (or a model's), else the default. */
export const placeholderSize = (definition, unit) => frameSize(definition, unit).size;
/** How far a person can trust a variant's geometry. Only file-backed classes carry third-party provenance. */
export const FIDELITY = ['manufacturer-cad', 'open-hardware-cad', 'community-cad', 'standard-dimensioned', 'layout-proxy', 'concept'];
export const STATUS = ['selected', 'candidate', 'proxy', 'concept'];
/** A concept is a design of a device that is not bought or built: it claims no manufacturer, no source and no verification (`verified` is `none`). Its status is `concept`, and only a concept has it. */
export const isConcept = t => t?.fidelity === 'concept';
/** Whether the view draws a definition's model: a layout proxy never, a concept only when it names a document model (it is code, so it claims nothing). */
export const hasModel = t => t?.fidelity !== 'layout-proxy' && !(isConcept(t) && t.model === undefined);
const text = x => typeof x === 'string' && x.length > 0;
/** The geometry files a definition may name in its `assets/`: redistributable, or local-only (gitignored, fetched per machine). */
const MODEL_FILES = ["model.glb", "model.local.glb"];
/**
 * A definition's model may instead be a 3D document (`model.file` is a ref to a `.3d.tsx`, resolved against the folder
 * of the definition's file: `../../parts/Arm.3d.tsx`, or an address): the code is the geometry, built where the model
 * is drawn, so it pins no hash, triangle count or size, and needs no third-party provenance.
 */
export const isDocumentModel = t => typeof t?.model?.file === 'string' && /(^|\/)[^/\\.][^/\\]*\.3d\.tsx$/.test(t.model.file) && !/[\\\0]/.test(t.model.file);
/** Why a document model's ref does not resolve from the definition at `addr` (an address), or null. */
export function documentModelProblem(file, addr) {
    if (!isAddress(addr))
        return null;
    try {
        resolveRef(addr, file);
        return null;
    }
    catch (e) {
        return `model.file ${file} escapes its drive (${e.message})`;
    }
}
/**
 * Device definitions: what a machine *is* — a file, `devices/<name>/definition.tsx`, with its files in `assets/` beside
 * it (docs/addresses.md). A definition has no id: it is its file, named by its address; a unit names it by ref. One
 * shape for every device: identity, fidelity, provenance, channels. Nothing here says what family a device is. A device
 * without published geometry (fidelity `layout-proxy`, no `model`) draws the one generic placeholder frame (`makeModel`).
 */
export function validateDevice(t, id = t?.name ?? 'device') {
    validateDevices({ [id]: t });
    return t;
}
/** `devices` maps an address (or any key a test gives) to a definition. */
export function validateDevices(devices) {
    if (!devices || typeof devices !== "object")
        throw Error("devices must be an object keyed by address");
    for (const [id, t] of Object.entries(devices)) {
        if (!t || typeof t !== 'object' || t.id !== undefined && t.id !== id)
            throw Error(`device ${id}: a definition is named by its file, not by an id field`);
        if (t.category !== undefined)
            throw Error(`${id}: a device has no category; what it can do is its channels`);
        if (!text(t.name))
            throw Error(`${id}: name required`);
        // A person writing a definition from blank learns the allowed words here.
        if (!FIDELITY.includes(t.fidelity))
            throw Error(`${id}: fidelity is one of ${FIDELITY.join(', ')}, not ${t.fidelity === undefined ? 'absent' : JSON.stringify(t.fidelity)}`);
        if (!STATUS.includes(t.status))
            throw Error(`${id}: status is one of ${STATUS.join(', ')}, not ${t.status === undefined ? 'absent' : JSON.stringify(t.status)}`);
        if (isConcept(t) !== (t.status === 'concept'))
            throw Error(`${id}: fidelity concept and status concept go together`);
        if (isConcept(t)) {
            if (t.verified !== undefined && t.verified !== 'none')
                throw Error(`${id}: a concept is verified none, not ${JSON.stringify(t.verified)}`);
            if (t.source !== undefined || t.manufacturer !== undefined)
                throw Error(`${id}: a concept names no manufacturer and no source; it is not a product`);
            if (t.model !== undefined && !isDocumentModel(t))
                throw Error(`${id}: a concept's model is a ref to a .3d.tsx; a .glb claims third-party geometry`);
        }
        validateChannels(t.channels);
        // What flies (sim-flight.js): an airframe's published numbers, each one there or the definition refused.
        if (t.airframe !== undefined) {
            const airframe = airframeProblems(t.airframe);
            if (airframe.length)
                throw Error(`${id}: ${airframe.join('; ')}`);
        }
        // Interlocks between its own channels, which the admission gate holds (declared-bounds.js): never free text.
        const interlockErrors = interlockProblems(t.interlocks, { channels: (t.channels ?? []).map(c => c.id) });
        if (interlockErrors.length)
            throw Error(`${id}: ${interlockErrors.join('; ')}`);
        // The payload its arms may hold in each pose, from its CAD (declared-bounds.js supportProblems): the gate holds it.
        const supportErrors = supportProblems(t.support, { channels: t.channels ?? [] });
        if (supportErrors.length)
            throw Error(`${id}: ${supportErrors.join('; ')}`);
        // The firmware it runs and the hardware revision it is (./firmware.js; `commandagi check` holds the two together).
        const firmwareErrors = firmwareFieldProblems(t);
        if (firmwareErrors.length)
            throw Error(`${id}: ${firmwareErrors.join('; ')}`);
        // What the machine can make (docs/formats.md § manufacturability checks): limits the checks read by ref.
        const processErrors = processProblems(t.process);
        if (processErrors.length)
            throw Error(`${id}: ${processErrors.join('; ')}`);
        // What a machine declares to a plant, and the parameters it is a function of (docs/factories.md § the machine contract).
        const machineErrors = [...paramsProblems(t.params), ...machineProblems(t)];
        if (machineErrors.length)
            throw Error(`${id}: ${machineErrors.join('; ')}`);
        // Device-brought behavior, internal ODE/reaction/network systems, human physiology/mind/muscles.
        const behaviorErrors = deviceBehaviorProblems(t, id);
        if (behaviorErrors.length)
            throw Error(`${id}: ${behaviorErrors.join('; ')}`);
        if (t.dimensions_mm !== undefined && (!vec3(t.dimensions_mm) || t.dimensions_mm.some(x => !(x > 0))))
            throw Error(`${id}: dimensions_mm must be three positive lengths`);
        // Labware's wells and a pipette tip's volumes: what a simulated run's liquid is held to (liquid.js).
        const liquidErrors = [...(t.wells === undefined ? [] : wellsProblems(t.wells)), ...(t.tip === undefined ? [] : tipProblems(t.tip))];
        if (liquidErrors.length)
            throw Error(`${id}: ${liquidErrors.join('; ')}`);
        // A body that moves (docs/devices.md § motion from records); a placeholder moves with it too.
        const rootProblems = t.root === undefined ? [] : checkRoot(t.root, t.channels ?? []);
        if (rootProblems.length)
            throw Error(`${id}: ${rootProblems.join('; ')}`);
        const m = t.model ?? {};
        if (t.fidelity === "layout-proxy") {
            // No published geometry: no model asset. The view draws the placeholder frame from its size.
            if (t.model !== undefined || t.links !== undefined)
                throw Error(`${id}: a layout proxy declares no model and no links; it draws the generic placeholder`);
            continue;
        }
        if (isConcept(t) && t.model === undefined) {
            if (t.links !== undefined)
                throw Error(`${id}: links move a model; a concept without a model declares none`);
            continue;
        }
        if (isDocumentModel(t)) {
            const escape = documentModelProblem(m.file, id);
            if (escape)
                throw Error(`${id}: ${escape}`);
            if (t.fidelity !== "standard-dimensioned" && !isConcept(t) && !text(t.manufacturer))
                throw Error(`${id}: manufacturer required`);
            const linkProblems = t.links === undefined ? [] : checkLinks(t.links, t.channels ?? []);
            if (linkProblems.length)
                throw Error(`${id}: links: ${linkProblems.join('; ')}`);
            continue;
        }
        if (!MODEL_FILES.includes(m.file) || !/^[0-9a-f]{64}$/.test(m.sha256 ?? "") || !Number.isInteger(m.triangles) || !Array.isArray(m.dimensions_mm) || m.dimensions_mm.length !== 3)
            throw Error(`${id}: model.file is model.glb, model.local.glb or a ref to a .3d.tsx; a .glb needs sha256, triangles and dimensions_mm`);
        const src = t.source ?? {};
        for (const k of ["url", "publisher", "license", "retrieved", "format"])
            if (!text(src[k]))
                throw Error(`${id}: source.${k} required`);
        // Geometry without redistribution rights is model.local.glb: gitignored and fetched per machine.
        const local = m.file === "model.local.glb";
        if (src.redistributable !== true && !local)
            throw Error(`${id}: committed geometry must be redistributable, or be model.local.glb`);
        if (src.redistributable === true && local)
            throw Error(`${id}: redistributable geometry is model.glb, not model.local.glb`);
        if (t.fidelity !== "standard-dimensioned" && !text(t.manufacturer))
            throw Error(`${id}: manufacturer required`);
        // The model's node names are checked where the model is read (generate-models, the world view).
        const linkProblems = t.links === undefined ? [] : checkLinks(t.links, t.channels ?? []);
        if (linkProblems.length)
            throw Error(`${id}: links: ${linkProblems.join('; ')}`);
    }
    return devices;
}
/** The channel formats a definition has. */
export const formatsOf = t => [...new Set((t?.channels ?? []).map(c => c.format))];
/**
 * Every device a device pick can offer (the world's "place a unit" and "change device" panels), optionally only those with a channel of `format` (`robot-ctrl`, `gcode-chat`,
 * `video` …): the BOM-selected product first, then candidates, the placeholder last. It never filters by what a device
 * "is": a definition has no such word.
 */
export function candidates(devices, { format } = {}) {
    const rank = { selected: 0, candidate: 1, concept: 2, proxy: 3 };
    return Object.values(devices).filter(t => !format || formatsOf(t).includes(format)).sort((a, b) => rank[a.status] - rank[b.status] || a.name.localeCompare(b.name));
}
/**
 * A definition as read from its file at `addr`: its fields with `id` and `address` (the address: a definition is named
 * by it). What a view reads; never saved.
 */
export const readDevice = (doc, addr) => ({ ...validateDevice(doc, addr), id: addr, address: addr });
/** Pure: the device definition a unit uses (by its resolved `deviceAddress`). Throws on an unknown one and never substitutes another. */
export function resolveDevice(devices, entry) {
    const key = entry.deviceAddress ?? entry.device, t = devices?.[key];
    if (!t)
        throw Error(`unknown device ${entry.device} for ${entry.uid}`);
    return t;
}
/** A definition's model file: a 3D document is the ref it names, from the definition's folder; a GLB is `assets/<file>` beside it. */
export const modelAddress = t => resolveRef(t.address, isDocumentModel(t) ? t.model.file : `assets/${t.model.file}`);
/** Entries: world units ({uid, device, size_mm?, position, rotation}).
 * Assets: Map(device id -> meshes in world millimetres, Z up). A device with no loaded geometry renders the generic
 * placeholder, tagged with fallbackFor when its real model has not arrived.
 * Poses: Map(uid -> { nodes?: Map(node -> { R, p }), root?: { R, p }, glow?: Map(node -> [r, g, b]) }), a unit's nodes
 * and body moved in the model's frame, and its lit nodes (pose.js unitPose). A root moves the placeholder too. */
export function placedModels(entries, { devices, assets = new Map(), poses = new Map() } = {}) {
    return entries.flatMap(e => {
        const t = devices ? resolveDevice(devices, e) : { id: PROXY, fidelity: "layout-proxy" };
        const real = hasModel(t), asset = real ? assets.get(t.id) : null, pose = poses.get(e.uid);
        const tag = asset ? { device: t.id } : real ? { device: PROXY, fallbackFor: t.id } : { device: t.id };
        const meshes = asset ?? makeModel(placeholderSize(t, e)), posed = pose ? poseNodes(meshes, asset ? pose.nodes : null, pose.root) : meshes;
        // A lit part (a link's `emit`) carries its glow, colour × strength, to the renderer.
        return posed.map(m => ({ ...transform(m, e.position, e.rotation, e.tilt_deg), id: e.uid, ...tag, ...(pose?.glow?.get(m.name) ? { glow: pose.glow.get(m.name) } : {}) }));
    });
}
/** The one generic placeholder definition (global/devices/proxy). */
export const PROXY = "cloud://home/user-commandagi/global/devices/proxy/definition.tsx";
