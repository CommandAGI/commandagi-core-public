/**
 * Worlds and device definitions as this host reads them: files at addresses (docs/addresses.md). A world names its
 * devices by ref; nothing is merged or shadowed by id. A list (the worlds an agent may open, the devices it may place)
 * is the files found along the SEARCH PATH of a folder: it and every folder above it, the user level, cloud://home/user-commandagi/global
 * (domain/world/catalogs.js). Each entry is one file; a file that does not read says why, and nothing is guessed.
 *
 * A world and a definition are code (`world.tsx`, `definition.tsx`: docs/formats.md § the ontology's files). Each is
 * run in this host's headless sandbox (./ontology.mjs) and read as the document it declares, then checked and enforced
 * (`readWorld`, `readDevice`): a code form declares, the host enforces. A file that does not run, declares nothing or
 * declares something else does not read, and nothing it says is used: no unit it names can be armed.
 */
import { definitionAt, deviceKey } from '../../domain/world/factory.js';
import { readFile, readdir, stat } from 'node:fs/promises';
import { readWorld } from '../../domain/world/worlds.js';
import { readDesign } from '../../domain/world/designs.js';
import { placedDocuments, placingDocument, withPlacedScenes } from '../../domain/world/placed-scenes.js';
import { evaluateCodePart } from './code.mjs';
import { readDevice, modelAddress, isDocumentModel } from '../../domain/world/models.js';
import { parseGLB } from '../../domain/world/geometry.js';
import { searchPath, catalogIn, codeFile } from '../../domain/world/catalogs.js';
import { parseAddress, folderOf, address, refFrom, resolveRef, isAddress } from '../../domain/world/addresses.js';
import { runFileOf, runsBeside } from '../../domain/world/run-of.js';
import path from 'node:path';
import { hiddenSegments } from './paths.mjs';
import { importTextOn, readOntology } from './ontology.mjs';
import { AGENT_WROTE } from './agent-writes.mjs';
/** A design graph's nodes that make no body of its scene: its slots (`3d.<field>`), units, parameters, datums and sketches. */
const BODILESS = new Set(['unit', 'parameter', 'input', 'plane', 'axis', 'point', 'sketch']);
/** THE ONE TABLE: each format this catalog reads and the name of its code file (./ontology.mjs runs it). */
export const CODE_DOCUMENTS = Object.freeze({ world: codeFile('(^|/)world'), device: codeFile('(^|/)definition'), calibration: codeFile('\\.calibration', 'i'), design: codeFile('\\.3d', 'i') });
const NAMED = { world: 'world.tsx', device: 'definition.tsx', calibration: '<name>.calibration.tsx' };
const refuse = (message, status = 404) => Object.assign(Error(message), { status });
/**
 * `mounts` (./mounts.mjs) maps addresses to this host's paths. `refused(address, text)`: whether those bytes are an
 * agent's own process's write that is not read (./agent-writes.mjs).
 */
export function createCatalog({ mounts, refused = async () => false }) {
    const importText = importTextOn(mounts);
    /** The document of `format` the code file at an address of this host declares (a refusal names the address, never the path). */
    async function declared(addr, format, inputs = null) {
        if (!CODE_DOCUMENTS[format].test(addr))
            throw refuse(`${addr} is not a ${NAMED[format]}`, 422);
        let text;
        try {
            text = await readFile(mounts.pathOf(addr), 'utf8');
        }
        catch (e) {
            if (e.status)
                throw e;
            throw refuse(e.code === 'ENOENT' ? `no file ${addr}` : `${addr} could not be read (${e.code ?? e.message})`, e.code === 'ENOENT' ? 404 : 422);
        }
        if (await refused(addr, text))
            throw refuse(`${addr}: ${AGENT_WROTE}`, 422);
        return readOntology(addr, text, to => importText(addr, to), { inputs }).catch(e => { throw refuse(`${addr}: ${e.message}`, 422); });
    }
    const wrap = (addr, fn) => { try {
        return fn();
    }
    catch (e) {
        throw refuse(`${addr}: ${e.message}`, 422);
    } };
    const world = async addr => { const doc = await declared(addr, 'world'); return wrap(addr, () => readWorld(doc, addr)); };
    /** A definition, run at a unit's `inputs` when it gives them (docs/formats.md § factories): checked against its params. */
    const device = async (addr, inputs = null) => { const doc = await declared(addr, 'device', inputs); return wrap(addr, () => definitionAt(readDevice(doc, addr), addr, inputs)); };
    /**
     * A design (`<name>.3d.tsx`, docs/formats.md § a 3D document's units): its units and scene, read by `readDesign`
     * from the graph its code declares, run in this host's sandbox with what it imports read beside it. Its runs are
     * simulated: a unit of a design never reaches hardware.
     */
    /** The graph a 3D document's code declares, run in this host's sandbox with what it imports read beside it. */
    async function designGraph(addr) {
        if (!CODE_DOCUMENTS.design.test(addr))
            throw refuse(`${addr} is not a 3D document (<name>.3d.tsx)`, 422);
        const text = await readFile(mounts.pathOf(addr), 'utf8').catch(e => { throw refuse(e.code === 'ENOENT' ? `no file ${addr}` : `${addr} could not be read (${e.code ?? e.message})`, e.code === 'ENOENT' ? 404 : 422); });
        if (await refused(addr, text))
            throw refuse(`${addr}: ${AGENT_WROTE}`, 422);
        const base = path.posix.basename(addr);
        // What the file imports is read beside it, by the same mounts (a ref in the frame of the design).
        const read = rel => rel === base ? Promise.resolve(text) : readFile(mounts.pathOf(resolveRef(addr, rel)), 'utf8');
        const { runs } = await evaluateCodePart({ rel: base, read });
        if (runs[0]?.error)
            throw refuse(`${addr}: ${runs[0].error}`, 422);
        return runs[0].graph;
    }
    async function design(addr) {
        const graph = await designGraph(addr);
        // The scenes its `<externalPart … scene />` placements bring (placed-scenes.js), each placed file read here too.
        const read = await placedDocuments(graph, { at: addr, open: designGraph });
        // Its features that make bodies only a geometry kernel builds (a floor, a bench, a placed file): a run that steps
        // something standing on them has them built by the 3D kernel (control.mjs runScene, ./design-build.mjs).
        const unbuilt = Object.values(graph?.nodes ?? {}).filter(n => n && typeof n.type === 'string' && !n.type.startsWith('3d.') && !BODILESS.has(n.type)).map(n => n.id);
        return wrap(addr, () => {
            const doc = placingDocument(graph), { doc: placed } = withPlacedScenes(doc, { at: addr, read });
            if (placed === doc)
                return { ...readDesign(graph, addr), unbuilt };
            const layout = Object.fromEntries(['description', 'view', 'space'].map(k => [k, graph.nodes[k]?.inputs?.value]).filter(([, v]) => v !== undefined));
            return { ...readDesign({ name: doc.name, ...layout, placements: doc.placements ?? [], scene: placed.scene, dynamics: graph.nodes ? Object.values(graph.nodes).find(n => n?.type === '3d.dynamics')?.inputs : undefined }, addr), unbuilt };
        });
    }
    /** A unit's calibration (docs/formats.md § a unit's calibration): the document its code declares. */
    const calibration = async addr => declared(addr, 'calibration');
    /** A plain file's text (a deck's declared contents beside its world), or null when there is none. */
    const text = addr => Promise.resolve().then(() => readFile(mounts.pathOf(addr), 'utf8')).catch(e => { if (e.code === 'ENOENT')
        return null; throw refuse(`${addr} could not be read (${e.code ?? e.message})`, 422); });
    /**
     * The file a run is of (docs/worlds-and-runs.md § runs), as read: a world (`world.tsx`) read whole, with its kind and
     * units, since its kind is the gate to hardware; any other file as `{ address }`, once it is there.
     */
    async function file(addr) {
        addr = runFileOf(addr);
        if (CODE_DOCUMENTS.world.test(addr))
            return world(addr);
        const s = await stat(mounts.pathOf(addr)).catch(() => null);
        if (!s?.isFile())
            throw refuse(`no file ${addr}`, 404);
        return { address: addr };
    }
    /**
     * A definition's model as meshes (parseGLB: millimetres, one per node), read from its `assets/` folder: what a
     * camera on this host draws a robot from (adapters/scene-servo.js sceneLooks). Null when it names no GLB (none, or
     * a 3D document) or the file is not on this host (a local-only model not fetched).
     */
    async function model(def) {
        if (!def?.address || !def.model?.file || isDocumentModel(def))
            return null;
        const bytes = await readFile(mounts.pathOf(modelAddress(def))).catch(() => null);
        return bytes ? parseGLB(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)) : null;
    }
    /** The definitions a world's units name, by address; one that does not read is left out and said in `problems`. */
    async function devicesOf(w) {
        const defs = {}, problems = [];
        for (const u of w.units) {
            const a = deviceKey(u.deviceAddress, u.inputs);
            if (a in defs)
                continue;
            try {
                defs[a] = await device(u.deviceAddress, u.inputs);
            }
            catch (e) {
                problems.push(e.message);
            }
        }
        return { defs, problems };
    }
    /** One folder's entries [{ name, kind }] (dotfiles left out); a folder that is not there lists nothing. */
    async function list(addr) {
        const { path: p } = parseAddress(addr);
        if (p && hiddenSegments(p) && !p.split('/').includes('.commandagi'))
            return [];
        const dir = mounts.pathOf(addr), out = [];
        for (const e of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
            if (e.name.startsWith('.'))
                continue;
            const s = await stat(`${dir}/${e.name}`).catch(() => null);
            if (s?.isDirectory() || s?.isFile())
                out.push({ name: e.name, kind: s.isDirectory() ? 'directory' : 'file' });
        }
        return out;
    }
    /** The files of `kind` (devices | worlds | dashboards) along the search path of `folder` (null: user and global only). */
    async function along(folder, kind) {
        const out = [];
        for (const f of searchPath(folder, { user: mounts.userAddress }))
            for (const a of await catalogIn(f, kind, { list }).catch(() => []))
                if (!out.includes(a))
                    out.push(a);
        return out;
    }
    /** Every world along the search path of `folder`, read: [world] and [{ address, problem }]. */
    async function worldsAlong(folder) {
        const worlds = [], problems = [];
        for (const a of await along(folder, 'worlds'))
            try {
                worlds.push(await world(a));
            }
            catch (e) {
                problems.push({ address: a, problem: e.message });
            }
        return { worlds, problems };
    }
    /**
     * Where a run of file `f` is recorded (docs/addresses.md § runs): beside the file (its folder's runs/, run.json
     * `of: "../../<file name>"`) when this host writes that folder, else in `folder` (the call's: the pane's or the
     * agent's) with the file's address. A run of nothing (f null) is in `folder`. → { root: address, abs, ofRef }
     * (ofRef undefined for a run of nothing), or a refusal when no place is writable.
     */
    function runRoot(f, folder) {
        const beside = f ? folderOf(f.address) : null;
        if (beside && mounts.writable(beside))
            return { root: beside, abs: mounts.pathOf(beside), ofRef: runsBeside(f.address).ofRef };
        if (folder && mounts.writable(folder))
            return { root: folder, abs: mounts.pathOf(folder), ofRef: f?.address };
        throw refuse(`this host cannot write ${f ? `beside ${f.address}` : 'here'}${folder ? ` nor in ${folder}` : ''}: start it from a folder of your own, so every action can be recorded before it is sent`, 409);
    }
    /**
     * The address a caller's name for a file means: an address as it is; an absolute path of this host as its address;
     * else a path relative to `folder` (the call's), which must then be known.
     */
    function addressFor(ref, folder) {
        if (typeof ref !== 'string' || !ref)
            throw refuse('name a file: an address, an absolute path, or a path relative to the folder', 400);
        if (isAddress(ref))
            return resolveRef(ref, ref);
        if (path.isAbsolute(ref)) {
            const a = mounts.addressOf(ref);
            if (!a)
                throw refuse(`${ref} is in none of this host's drives`, 403);
            return a;
        }
        if (!folder)
            throw refuse(`${ref} is relative, and this call is about no folder: name one, or give an address`, 409);
        return resolveRef(address(parseAddress(folder).drive, [parseAddress(folder).path, '_'].filter(Boolean).join('/')), ref);
    }
    return { declared, refused, importText, world, design, device, calibration, model, file, text, devicesOf, list, along, worldsAlong, runRoot, addressFor };
}
