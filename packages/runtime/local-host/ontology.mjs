/**
 * THE ONTOLOGY'S FILES ON THIS HOST — a world (`world.tsx`), a device definition (`definition.tsx`), a dashboard
 * (`<name>.dashboard.tsx`), a geo project (`<name>.geo.tsx`), a node graph (`<name>.opgraph.tsx`), a skill
 * (`skill.tsx`), an agent instance (`agent.tsx`), a task and a project (`<name>.task.tsx`, `<name>.project.tsx`), a
 * thread's triggers (`triggers.tsx`), its mounted tasks (`mounts.tsx`), a hardware release (`<rev>.release.tsx`) and a connector
 * (`<name>.connector.tsx`) are code, in TSX,
 * JSX, Python or Rust (docs/formats.md § the ontology's files). This host reads one by running it in its headless
 * sandbox (./code.mjs: Python under Pyodide, Rust compiled by ./rust.mjs) and
 * taking the document it declares; it writes one as the shared layer writes an editor's edit
 * (packages/domain/document/code/documents.ts `writeBackDocument`, from the bundled sandbox's documents.js): the whole
 * file when it is new, else the smallest text edit, or a refusal by name and line. Whoever reads the document then
 * checks and enforces it (`readWorld`, `readDevice`, `validateDashboard`): a code form declares, the host enforces. A
 * file that declares nothing, does not run, or declares something else reads as nothing.
 */
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { codeSandboxDir, folderReader, runCodeHeadless, sandboxModule, moduleDigest } from './code.mjs';
import { driveReader } from './drive-reader.mjs';
import { readsFolder } from './paths.mjs';
import { codeFile, codeLanguage } from '../../domain/world/catalogs.js';
import { parseAddress } from '../../domain/world/addresses.js';
import { classifyCodeModule, valueKindById } from '../../domain/world/value-kinds.js';

// A name is an address, a relative path or this machine's path: on Windows that path is split by `\`, and the format,
// the run and the stem go by the file's own name, never by the whole path.
const slashed = name => String(name).replaceAll('\\', '/');
const baseOf = name => slashed(name).split('/').pop();

const FORMATS = [
    ['world', codeFile('^world', 'i')],
    ['device', codeFile('^definition', 'i')],
    // A firmware: its project's declaration (firmware.tsx) or a release (<name>.firmware.tsx), one vocabulary.
    ['firmware', codeFile('^firmware', 'i')],
    ['dashboard', codeFile('\\.dashboard', 'i')],
    ['geo', codeFile('\\.geo', 'i')],
    ['opgraph', codeFile('\\.opgraph', 'i')],
    ['task', codeFile('\\.task', 'i')],
    ['project', codeFile('\\.project', 'i')],
    ['skill', codeFile('^skill', 'i')],
    // An agent instance (`agents/<folder>/agent.tsx`): a host reads the instances of its CLI harnesses (./agent-clis.mjs).
    ['agent', codeFile('^agent', 'i')],
    ['triggers', codeFile('^triggers', 'i')],
    ['mounts', codeFile('^mounts', 'i')],
    // What is attached to a thread (its run folder's attachments.tsx): a turn names its files and connections (./agent-clis.mjs).
    ['attachments', codeFile('^attachments', 'i')],
    ['routing', codeFile('^routing', 'i')],
    ['testplan', codeFile('\\.testplan', 'i')],
    ['firmware', codeFile('\\.firmware', 'i')],
    ['rollout', codeFile('\\.rollout', 'i')],
    // A hardware release (`commandagi release`, ./release.mjs): written once from the empty file, read to check a folder against it.
    ['release', codeFile('\\.release', 'i')],
    // A product instance: what a unit is, and the release it was built from.
    ['instance', codeFile('\\.instance', 'i')],
    // A unit's calibration (`commandagi calibrate`, ./calibrate.mjs): its joints' zeros and gains, and its re-zeros.
    ['calibration', codeFile('\\.calibration', 'i')],
    // A brand of a company (`<Name>.brand.tsx`): the company's brand operations write it (domain/world/company-brand.js).
    ['brand', codeFile('\\.brand', 'i')],
    // A connector (`<name>.connector.tsx`): a remote API as a folder tree, which a connector mount of host.mounts reads (./connector-mounts.mjs).
    ['connector', codeFile('\\.connector', 'i')],
    // An opportunity and an experiment of the market manager (docs/market-manager.md; ./opportunities.mjs reads and records them).
    ['opportunity', codeFile('\\.opportunity', 'i')],
    ['experiment', codeFile('\\.experiment', 'i')],
];
/**
 * The format a file's name (or exported value kind in `source`) says (`world.tsx`, `world.py` -> world;
 * plain `sprint.tsx` exporting `<task>` -> task), or null.
 */
export function ontologyFormatOf(name, source = null) {
    const n = baseOf(name);
    const byName = FORMATS.find(([, re]) => re.test(n))?.[0] ?? null;
    if (byName)
        return byName;
    if (typeof source === 'string' && source.trim()) {
        const classified = classifyCodeModule(source, name);
        const vk = valueKindById(classified.defaultKind);
        if (vk?.ontologyFormat)
            return vk.ontologyFormat;
    }
    return null;
}

// Each run is a process of its own: a listing of many files runs a few at a time, never all at once.
const PARALLEL = Math.max(2, Math.min(8, os.availableParallelism() >> 1));
let running = 0;
const waiting = [];
async function limited(fn) {
    if (running >= PARALLEL)
        await new Promise(go => waiting.push(go));
    running++;
    try {
        return await fn();
    }
    finally {
        running--;
        waiting.shift()?.();
    }
}
// A run is a pure function of the file's name and text: the same text is run once. The runs kept are the ones read
// last, and they must hold every file a host reads each round: the backlog thread's loop read 900 tasks and 1,500
// reviews every round, past the 1,000 kept first-in first-out, so every file ran again each round — about 450 child
// processes a minute, each a fork of the host (2026-10-27).
const runs = new Map();
// Runs that missed the cache, said once a minute when they pass 50 (each is a fork of the host; 2026-10-27 the host's
// main thread was 40-69 % such forks twice): the names that missed most, so the file that changes each round is found.
const misses = new Map();
let missesSince = Date.now();
function missed(name) {
    misses.set(name, (misses.get(name) ?? 0) + 1);
    if (Date.now() - missesSince < 60_000) return;
    const total = [...misses.values()].reduce((a, b) => a + b, 0);
    if (total > 50) console.log(`[ontology] ${total} code runs missed the cache in a minute; most: ${[...misses].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([n, c]) => `${n} ${c}`).join(', ')}`);
    misses.clear();
    missesSince = Date.now();
}
const RUNS_KEPT = 10_000;
// A run is kept under the digest of the sandbox's runner too: after a rebuild the same text is run again.
const sandboxStamp = () => moduleDigest(path.join(codeSandboxDir(), 'context.js')).catch(() => '');
async function run(name, text, files, inputs = null) {
    const key = createHash('sha256').update(`${await sandboxStamp()}\0${name}\0${text}${files ? `\0${JSON.stringify(files)}` : ''}${inputs ? `\0inputs:${JSON.stringify(inputs)}` : ''}`).digest('hex');
    let p = runs.get(key);
    if (p) {
        runs.delete(key);
        runs.set(key, p);
    }
    else {
        missed(name);
        p = limited(() => runCodeHeadless({ path: name, source: text, ...(files ? { files } : {}), ...(inputs ? { inputs } : {}) }));
        // A file that does not run is kept as failed for ten minutes, not forgotten at once: the same text fails the
        // same way, and forgetting it ran every broken task file again each round (2026-10-27: 69 % of the host's
        // main thread was these forks). Ten minutes lets a run that timed out under load try again.
        p.catch(() => setTimeout(() => { if (runs.get(key) === p) runs.delete(key); }, 10 * 60_000).unref?.());
        runs.set(key, p);
        if (runs.size > RUNS_KEPT)
            runs.delete(runs.keys().next().value);
    }
    return p;
}

const notHere = e => Error(`the code sandbox is not here (${e.message}): pnpm workbench:bundle`);
/** The shared layer's documents module (bundled with the sandbox). */
function documents() {
    return sandboxModule('documents.js').catch(e => { throw notHere(e); });
}

/** The one loader of a file's relative imports (bundled with the sandbox). */
export function codeImports() {
    return sandboxModule('imports.js').catch(e => { throw notHere(e); });
}
/** What the file `name` (an address) imports, through `read` (an address → its text, or null), in the frame a run has: its own folder. */
async function importsIn(name, text, read) {
    if (!read || !/\.(tsx?|jsx?|py)$/i.test(name))
        return null;
    const { gatherImports, gatherPythonFiles, resolveImport } = await codeImports();
    return (/\.py$/i.test(name) ? gatherPythonFiles : gatherImports)(baseOf(name), text, p => read(resolveImport(slashed(name), `./${p}`)));
}

/**
 * The reader of what files of this computer import: (from, to) → the text of the file at the address `to` that the file
 * at the address `from` imports, or null. An import stays in its drive (docs/code-sandbox.md § imports) and is read by
 * the one drive reader, whose refusal is the reason the import fails. `here`: ./mounts.mjs or ./here.mjs.
 */
export const importTextOn = here => async (from, to) => {
    let a, b;
    try {
        a = parseAddress(from);
        b = parseAddress(to);
    }
    catch {
        return null;
    }
    return b.drive === a.drive ? importTextIn(here, a.drive)(a.path, b.path) : null;
};
/** The same reader for paths in one drive: (from, to) → the text of the file at the path `to` that the file at `from` imports, or null. */
export const importTextIn = (here, drive) => async (from, to) => {
    try {
        return await driveReader(here, drive, { from }).text(to);
    }
    catch (e) {
        if (e.status === 403)
            throw e;
        return null;
    }
};

/**
 * The reader of what a file imports for a command with no host, where a file has a path and no address: pass `file`, an
 * absolute path, as the name too. Imports stay in the folder the command reads: `folder` (its --folder) when that holds
 * the file, else the file's own (./paths.mjs `readsFolder`). The rule is the drive reader's, by ./code.mjs `folderReader`.
 */
export function importTextAt(file, folder) {
    const base = folder && !path.relative(folder, file).startsWith('..') ? path.resolve(folder) : readsFolder(file);
    return folderReader(base, base);
}

/**
 * The document the file at `file` (a path of this computer) declares, read as the host reads it: what it imports by
 * relative path (a machine of the library imports global/factories/kit/machine.tsx) is read beside it, inside `folder`
 * (default `readsFolder`). Every script and command that reads a shipped file by its path reads it here, so no reader
 * of one runs it with no imports.
 */
export async function readOntologyFile(file, folder) {
    const p = path.resolve(file);
    return readOntology(p, await readFile(p, 'utf8'), importTextAt(p, folder));
}

/** Why a run failed. A caller that gave no reader cannot run a file that imports, and the refusal says that. */
async function didNotRun(base, text, read, e) {
    const site = read ? null : (await codeImports()).relativeImports(text)[0];
    return Error(`it did not run: ${site ? `${base} imports ${site.spec}, and this call reads no imports (${e.message})` : e.message}`);
}

/** Maps a plain filename whose format was inferred from source to its compound name for declaredOf. */
function declaredNameFor(base, format) {
    if (ontologyFormatOf(base))
        return base;
    const namedFormats = new Set(['world', 'device', 'triggers', 'mounts', 'attachments', 'routing', 'agent', 'harness', 'skill']);
    const dot = base.lastIndexOf('.');
    const ext = dot > 0 ? base.slice(dot) : '.tsx';
    if (namedFormats.has(format))
        return `${format === 'device' ? 'definition' : format}${ext}`;
    return dot > 0 ? `${base.slice(0, dot)}.${format}${ext}` : `${base}.${format}.tsx`;
}

/**
 * What a file's text declares (the shared layer's `Declared`: { format, doc, tree }); an empty text declares nothing
 * (doc null). With `read` (an address → its text, or null) and an address for `name`, what it imports by relative path
 * is read through it.
 */
export async function declaredIn(name, text, read, { inputs = null } = {}) {
    const base = baseOf(name);
    const format = ontologyFormatOf(base, text);
    if (!format)
        throw Error(`${base} is not a world, definition, dashboard, geo project, node graph, task, project, skill, agent, trigger, mounts, attachments, routing knowledge, test plan, firmware release, rollout, hardware release, product instance, calibration, brand, connector, opportunity or experiment file in code`);
    const { declaredOf } = await documents();
    const out = text.trim() ? await importsIn(name, text, read).then(files => run(base, text, files, inputs)).catch(async e => { throw await didNotRun(base, text, read, e); }) : null;
    try {
        return declaredOf(declaredNameFor(base, format), text, out);
    }
    catch (e) {
        // It ran, and declares something else: `ran` tells that apart from a file that does not run (yet).
        throw Object.assign(e, { ran: true });
    }
}

/**
 * The graph a design's code declares (a `.3d.tsx`, which designs.js readDesign reads), what it imports read through
 * `read` as readOntology reads it. Throws the reason when it does not run.
 */
export async function designGraph(name, text, read) {
    const base = baseOf(name);
    const out = await importsIn(name, text, read).then(files => run(base, text, files)).catch(async e => { throw await didNotRun(base, text, read, e); });
    return out.graph;
}
/** The document a file's text declares. Throws (the reason) when it is empty, does not run, or declares something else. */
export async function readOntology(name, text, read, { inputs = null } = {}) {
    if (!text.trim())
        throw Error('it declares nothing yet');
    // `inputs`: the values a unit runs a definition at (docs/formats.md § factories, a unit's inputs).
    const d = await declaredIn(name, text, read, { inputs });
    if (d.doc === null)
        throw Error('it declares nothing yet');
    return d.doc;
}

/**
 * The text of the file `name` with `doc` written into it: the whole file when `previous` is empty (or absent), else the
 * smallest edit of `previous`. Throws an Error with `refused: true` and the shared layer's words when the code cannot
 * say the edit (a computed attribute, an element a loop writes). A file that imports is run with what it imports, read
 * through `read` as `readOntology` reads it: `name` is then an address, and a value of an import is refused like any
 * computed one, the imported file left alone.
 */
export async function ontologyText(name, doc, previous = '', read) {
    const base = baseOf(name);
    const format = ontologyFormatOf(base, previous);
    if (!format)
        throw Error(`${base} is not a world, definition, dashboard, geo project, node graph, task, project, skill, agent, trigger, mounts, test plan, firmware release, rollout, hardware release, product instance, calibration, brand, opportunity or experiment file in code`);
    const { writeBackDocument, codeStem } = await documents();
    const declared = previous.trim() ? await declaredIn(name, previous, read) : null;
    const w = writeBackDocument(format, previous, declared, doc, codeStem(slashed(name)), declared?.language ?? codeLanguage(base));
    if (w.kind === 'refused')
        throw Object.assign(Error(w.reason), { refused: true });
    return w.kind === 'ok' ? w.text : previous;
}
