/**
 * An AutomationML file (`.aml`, IEC 62714) imported as a design (its units; or, asked, a world with its groups and links),
 * its definitions and its geometry (docs/formats.md § AutomationML): `commandagi automationml import`, the host's `POST /fs/automationml-import` (the
 * shell's "open as world (AutomationML)"), the MCP tool `import_automationml` and the tests run it. The reading is
 * packages/domain/world/automationml.js; this module reads the files it names, writes the world and the definitions as
 * code (./ontology.mjs) and copies each geometry file as it is.
 *
 * Nothing is written over: a design, a world or a definition folder that is there already takes the next free name, and a
 * library definition the caller names is read, never changed.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { readAutomationML } from '../../domain/world/automationml.js';
import { exportWorld } from '../../domain/world/worlds.js';
import { readDevice } from '../../domain/world/models.js';
import { isAddress } from '../../domain/world/addresses.js';
import { designOfUnits } from '../../domain/world/world-model.js';
import { addressPath } from './address-files.mjs';
import { ontologyText, readOntologyFile } from './ontology.mjs';

/** The folders of `into` that are there, and those under devices/ and worlds/ (`cell`, `devices/kr360`). */
function takenIn(into) {
    const out = existsSync(into) ? readdirSync(into, { withFileTypes: true }).filter(e => e.isDirectory()).map(e => e.name) : [];
    for (const top of ['devices', 'worlds']) {
        const dir = path.join(into, top);
        if (existsSync(dir))
            for (const e of readdirSync(dir, { withFileTypes: true }))
                if (e.isDirectory())
                    out.push(`${top}/${e.name}`);
    }
    return out;
}

/** Each library definition a caller names ({ key: ref }, a ref from `into` or an address), read and validated. */
async function libraryOf(devices, into) {
    const out = {};
    for (const [key, ref] of Object.entries(devices ?? {})) {
        if (typeof ref !== 'string' || !/(^|\/)definition\.(?:[jt]sx|py|rs)$/i.test(ref))
            throw Object.assign(Error(`devices: ${key} names ${JSON.stringify(ref)}, not a definition.tsx (a path from the import's folder, or an address)`), { status: 400 });
        const at = isAddress(ref) ? addressPath(ref) : path.resolve(into, ref);
        if (!at || !existsSync(at))
            throw Object.assign(Error(`devices: ${ref} is not a definition this computer has`), { status: 404 });
        const doc = await readOntologyFile(at).catch(e => { throw Object.assign(Error(`devices: ${ref} does not read: ${e.message}`), { status: 422 }); });
        out[key] = { ref: isAddress(ref) ? ref : path.relative(into, at).split(path.sep).join('/'), definition: readDevice(doc, ref) };
    }
    return out;
}

/**
 * What the import of `file` (a path) into `into` (a folder) writes, without writing it. `options` are
 * readAutomationML's (`world`, `kinds`, `channels`, `manufacturers`), with `devices` as refs, and `strict`: refuse the
 * whole import when any construct is left out. → { files: [{ rel, bytes }], report }: `rel` from `into`; `report` the
 * worlds (each with its units, groups and links), definitions, documents, copies, what was refused and why, and the
 * units no Frame placed.
 */
export async function planAutomationML({ file, into, options = {} }) {
    const src = path.resolve(file), dir = path.dirname(src), target = path.resolve(into);
    if (!existsSync(src))
        throw Object.assign(Error(`${file}: no such file`), { status: 404 });
    const { devices, strict = false, ...rest } = options;
    const read = readAutomationML(readFileSync(src, 'utf8'), {
        ...rest,
        source: path.basename(src),
        devices: await libraryOf(devices, target),
        exists: rel => { const p = path.resolve(dir, rel); return p.startsWith(dir + path.sep) && existsSync(p) && statSync(p).isFile(); },
        taken: takenIn(target),
    });
    if (strict && read.refused.length)
        throw Object.assign(Error(`${path.basename(src)}: ${read.refused.length} construct(s) not imported: ${read.refused.map(r => `${r.where} (${r.what}): ${r.why}`).join('; ')}`), { status: 422, refused: read.refused });
    const files = [];
    for (const w of read.worlds)
        files.push({ rel: w.path, bytes: Buffer.from(await ontologyText('world.tsx', JSON.parse(exportWorld(w.doc)))) });
    for (const d of read.designs)
        files.push({ rel: d.path, bytes: Buffer.from(designOfUnits(d.doc.name, { description: d.doc.description, units: d.doc.units.map(({ uid, ...u }) => ({ id: uid, ...u })) })) });
    for (const d of read.definitions)
        files.push({ rel: d.path, bytes: Buffer.from(await ontologyText('definition.tsx', d.doc)) });
    for (const d of read.documents)
        files.push({ rel: d.path, bytes: Buffer.from(d.text) });
    for (const c of read.copies)
        files.push({ rel: c.to, bytes: readFileSync(path.resolve(dir, c.from)) });
    const report = {
        file: path.basename(src),
        caex: read.caex,
        designs: read.designs.map(d => ({ design: d.path, name: d.doc.name, units: d.doc.units.map(u => ({ uid: u.uid, name: u.name, device: u.device })) })),
        worlds: read.worlds.map(w => ({ world: w.path, name: w.doc.name, units: w.doc.units.map(u => ({ uid: u.uid, name: u.name, device: u.device, ...(u.group ? { group: u.group } : {}) })), groups: (w.doc.groups ?? []).map(g => g.uid), links: w.links })),
        definitions: read.definitions.map(d => d.path),
        documents: read.documents.map(d => d.path),
        copies: read.copies,
        refused: read.refused,
        unplaced: read.unplaced,
    };
    return { files, report };
}

/** Write a plan's files under `into`; a file that is there is never written over. */
export async function writePlan(into, files) {
    const target = path.resolve(into);
    for (const f of files) {
        const at = path.resolve(target, f.rel);
        if (!at.startsWith(target + path.sep))
            throw Error(`${f.rel} is outside ${into}`);
        await mkdir(path.dirname(at), { recursive: true });
        await writeFile(at, f.bytes, { flag: 'wx' });
    }
}

/** Plan and write: the CLI's and the host route's import. → the report. */
export async function importAutomationML({ file, into, options = {} }) {
    const { files, report } = await planAutomationML({ file, into, options });
    await writePlan(into, files);
    return report;
}

const JSON_FLAGS = { '--kinds': 'kinds', '--channels': 'channels', '--devices': 'devices', '--manufacturers': 'manufacturers' };
export const USAGE = `commandagi automationml import <file.aml> [--world] [--into DIR] [--strict]
    [--kinds JSON] [--channels JSON] [--devices JSON] [--manufacturers JSON]
  each instance hierarchy becomes a design (<name>/<name>.3d.tsx); --world: a world of real equipment, its groups and links kept`;

/** `commandagi automationml import …`: prints the report, as JSON. */
export async function automationMLCli(argv, { write = o => process.stdout.write(JSON.stringify(o, null, 2) + '\n'), cwd = process.cwd() } = {}) {
    const [verb, file, ...rest] = argv;
    if (verb !== 'import' || !file)
        throw Error(USAGE);
    const options = {};
    let into = cwd;
    for (let i = 0; i < rest.length; i++) {
        const a = rest[i];
        if (a === '--into')
            into = rest[++i];
        else if (a === '--world')
            options.world = true;
        else if (a === '--strict')
            options.strict = true;
        else if (JSON_FLAGS[a])
            try {
                options[JSON_FLAGS[a]] = JSON.parse(rest[++i]);
            }
            catch {
                throw Error(`${a} takes a JSON object\n${USAGE}`);
            }
        else
            throw Error(`unknown flag ${a}\n${USAGE}`);
    }
    const report = await importAutomationML({ file: path.resolve(cwd, file), into: path.resolve(cwd, into), options });
    write(report);
    return report;
}
