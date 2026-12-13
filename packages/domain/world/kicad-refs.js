/**
 * KICAD'S STANDARD LIBRARIES, BY REF (docs/eda-authoring.md § KiCad's libraries, docs/cad-seed.md § KiCad's libraries).
 *
 * A circuit in code names a footprint and a symbol as KiCad does: `Package_SO:SOIC-8_3.9x4.9mm_P1.27mm`, `Device:R`.
 * This module finds an item of KiCad's libraries by that ref and gives the files to put beside the circuit, so the
 * circuit's folder holds what it names and opens anywhere (a copy, never a link):
 *
 *   a footprint   its `.kicad_mod`, as it is; and the STEP file of the 3D model it names, when the model library has
 *                 it (`<Library>.3dshapes/<Model>.step`, where the board's 3D model reads it first)
 *   a symbol      a `<Library>.kicad_sym` that holds the symbol and the symbols it extends, each form byte for byte as
 *                 KiCad's library has it, added to the file of that name when the folder has one
 *
 * The platform ships the libraries at ONE address, KICAD_LIBRARY_ADDRESS: KiCad's release, unchanged, laid out as a
 * KiCad install lays its own (`footprints/<Library>.pretty/`, `symbols/<Library>.kicad_symdir/`,
 * `3dmodels/<Library>.3dshapes/`). The code here reads a SOURCE and does not know where it runs:
 *
 *   source.where(kind)              what a result names as the place read: an address, or a folder of a computer
 *   source.find(kind, words, lib)   the refs (`Library:Name`) of a kind that hold every word (lowercase; a source may
 *                                   answer more than match); `lib`, when not null, keeps the libraries whose name
 *                                   starts with it (lowercase)
 *   source.read(path)               the bytes of a file by its path in the library, or null when there is none
 *   source.attribution(kind)        whose work it is and under what terms, when the source knows (the shipped library)
 *   source.notice(kind, library)    what the files of one library folder say of their own terms (a maker's disclaimer,
 *                                   a model file's licence header), read from KiCad's release record (the shipped
 *                                   library's `provenance.json`); absent when the source has none
 *
 * A symbol library has two forms, both KiCad's: one file (`symbols/Device.kicad_sym`, what an install has) and a folder
 * with a file for each symbol (`symbols/Device.kicad_symdir/R.kicad_sym`, what the release has). Both are read.
 *
 * PURE: no file system, no network. The hosts make the sources (local-host/kicad-library.mjs, the api worker's
 * data/kicad-library.ts).
 */

/**
 * The shipped libraries' one address, and the account and folder it names: CommandAGI's own shared assets
 * (docs/namespace.md § CAD assets).
 */
export const KICAD_LIBRARY_ACCOUNT = 'user-commandagi';
export const KICAD_LIBRARY_FOLDER = 'assets/kicad';
export const KICAD_LIBRARY_ADDRESS = `cloud://home/${KICAD_LIBRARY_ACCOUNT}/${KICAD_LIBRARY_FOLDER}`;
/** The folder of each kind under the library's root (a KiCad install uses the same names). */
export const KICAD_FOLDERS = Object.freeze({ footprint: 'footprints', symbol: 'symbols', model: '3dmodels' });

/**
 * Whose work the shipped libraries are and under what terms, shown wherever a part's source is shown. `exception` is
 * the licence file's own sentence, word for word (the file is `licence.text`).
 */
export const KICAD_ATTRIBUTION = Object.freeze({
    by: 'KiCad Library Team and contributors (https://www.kicad.org/libraries/)',
    licence: 'CC-BY-SA 4.0 with the KiCad libraries exception',
    text: `${KICAD_LIBRARY_ADDRESS}/LICENSE.md`,
    exception: "To the extent that the creation of electronic designs that use 'Licensed Material' can be considered to be 'Adapted Material', then the copyright holder waives article 3 of the license with respect to these designs and any generated files which use data provided as part of the 'Licensed Material'.",
});

/** A library ref: `Library:Name`, as KiCad writes it. */
const REF = /^([^:/\\]+):([^:/\\]+)$/;
const decoder = new TextDecoder(), encoder = new TextEncoder();

export function parseKicadRef(ref, what) {
    const m = REF.exec(String(ref ?? '').trim());
    if (!m)
        throw Error(`${JSON.stringify(ref)} is not a ${what} ref: write it as KiCad does, "Library:Name" (${what === 'footprint' ? '"Resistor_SMD:R_0805_2012Metric"' : '"Device:R"'})`);
    return { library: m[1], name: m[2] };
}

/** The top-level `(symbol "Name" …)` forms of a `.kicad_sym` text: each form's name and its text, copied as it is. */
export function symbolForms(text) {
    const out = new Map();
    let depth = 0, inString = false, start = -1;
    for (let i = 0; i < text.length; i++) {
        const c = text[i];
        if (inString) {
            if (c === '\\')
                i++;
            else if (c === '"')
                inString = false;
            continue;
        }
        if (c === '"')
            inString = true;
        else if (c === '(') {
            if (depth === 1 && text.startsWith('(symbol', i) && /\s/.test(text[i + 7] ?? ''))
                start = i;
            depth++;
        }
        else if (c === ')') {
            depth--;
            if (depth === 1 && start >= 0) {
                const form = text.slice(start, i + 1), name = /^\(symbol\s+"((?:[^"\\]|\\.)*)"/.exec(form)?.[1];
                if (name !== undefined)
                    out.set(name, form);
                start = -1;
            }
        }
    }
    return out;
}

/** The pins a symbol form declares (its own, in every unit): number, name, electrical type. */
function pinsOf(form) {
    const pins = [];
    for (const m of form.matchAll(/\(pin\s+([a-z_]+)\s+[a-z_]+[\s\S]*?\(name\s+"((?:[^"\\]|\\.)*)"[\s\S]*?\(number\s+"((?:[^"\\]|\\.)*)"/g))
        pins.push({ number: m[3], name: m[2], type: m[1] });
    return pins;
}

/** The pads a footprint text declares, by number (a pad with no number is mechanical), and the 3D models it names. */
function footprintFacts(text) {
    const pads = [...new Set([...text.matchAll(/\(pad\s+"((?:[^"\\]|\\.)*)"/g)].map(m => m[1]).filter(Boolean))];
    const models = [...text.matchAll(/\(model\s+"((?:[^"\\]|\\.)*)"/g)].map(m => m[1]);
    return { pads, models };
}

/**
 * Where a footprint's `(model …)` path is in KiCad's model library, without its ending: `Resistor_SMD.3dshapes/R_0805`
 * for `${KICAD10_3DMODEL_DIR}/Resistor_SMD.3dshapes/R_0805.step` (or its `.wrl` mesh). Null for a path that is not
 * under a library variable (a model of the design's own).
 */
export function kicadModelStem(model) {
    const m = /^(?:\$\{[A-Z0-9_]*3DMOD[A-Z0-9_]*\}|\$\([A-Z0-9_]*3DMOD[A-Z0-9_]*\))[/\\]+([^/\\]+\.3dshapes)[/\\]+([^/\\]+)\.(?:wrl|step|stp)$/i.exec(String(model ?? '').trim());
    return m ? `${m[1]}/${m[2]}` : null;
}

/**
 * The refs to answer, best first: every word of the query in the ref (case does not matter), a name that starts with
 * the query first, then the shorter ref. `{ items: [{ ref }], more }`; `more` counts what the limit left out.
 */
export function rankKicadRefs(refs, query, limit = 30) {
    const words = queryWords(query).words;
    const hit = [...new Set(refs)].filter(ref => words.every(w => ref.toLowerCase().includes(w)));
    const q = words.join(' ');
    const rank = ref => (ref.toLowerCase().split(':')[1].startsWith(q) ? 0 : 1);
    hit.sort((a, b) => rank(a) - rank(b) || a.length - b.length || (a < b ? -1 : a > b ? 1 : 0));
    return { items: hit.slice(0, limit).map(ref => ({ ref })), more: Math.max(0, hit.length - limit) };
}

/** A query's words (lowercase), and the library prefix when it is written `Library:words`. */
export function queryWords(query) {
    const text = String(query ?? ''), colon = text.indexOf(':');
    return { library: colon > 0 ? text.slice(0, colon).trim().toLowerCase() : null, words: text.toLowerCase().split(/[\s:]+/).filter(Boolean) };
}

const kindOf = kind => {
    if (kind !== 'footprint' && kind !== 'symbol')
        throw Error('kind is footprint or symbol');
    return kind;
};

/** The folder one library of a kind is (`Resistor_SMD.pretty`, `Device.kicad_symdir`, `R_0805_2012Metric.3dshapes`). */
const libraryFolder = (kind, library) => `${library}.${kind === 'footprint' ? 'pretty' : kind === 'symbol' ? 'kicad_symdir' : '3dshapes'}`;

/**
 * THE NOTICE ONE LIBRARY FOLDER CARRIES, read from the release's `provenance.json` (`docs/cad-seed.md` § KiCad's
 * libraries): the licensing files the release puts beside the library's items (Würth's disclaimer), and the licence
 * headers the release's STEP models state, counted. The libraries' attribution (`KICAD_ATTRIBUTION`) is the release's
 * own licence; a folder's notice is what that one folder says on top of it, and a folder with none answers nothing.
 */
export function kicadNotice(provenance, kind, library) {
    const source = (provenance?.sources ?? []).find(s => s.folder === KICAD_FOLDERS[kind]);
    const notices = source?.entries?.[libraryFolder(kind, library)]?.notices;
    if (!notices) return undefined;
    const out = {};
    if (Array.isArray(notices.files) && notices.files.length) out.files = notices.files.map(String);
    if (notices.stepHeaders && typeof notices.stepHeaders === 'object')
        out.stepHeaders = Object.fromEntries(Object.entries(notices.stepHeaders).map(([k, v]) => [String(k), Number(v)]));
    return Object.keys(out).length ? out : undefined;
}

/** What a result says of where it read: the place, the attribution when the source knows it, and the library folder's
 * own notice when it has one. */
const sourceOf = async (source, kind, library = null) => {
    const notice = library && source.notice ? await source.notice(kind, library) : undefined;
    return { from: source.where(kind), ...(source.attribution?.(kind) ?? {}), ...(notice ? { notice } : {}) };
};

/**
 * Items of a kind whose ref holds every word of `query`, best first (rankKicadRefs). `Library:words` looks in the
 * libraries whose name starts with `Library` only.
 */
export async function findKicadItems({ kind, query = '', limit = 30 }, source) {
    const { library, words } = queryWords(query);
    return { ...rankKicadRefs(await source.find(kindOf(kind), words, library), query, limit), source: await sourceOf(source, kind) };
}

/** Which of the two a miss is: the library is not there, or it has no such item. */
async function missing(source, kind, library, name) {
    const there = (await source.find(kind, [], library.toLowerCase())).some(r => r.startsWith(`${library}:`));
    return Error(there ? `KiCad's library ${library} has no ${kind} ${name} (${source.where(kind)})` : `KiCad has no ${kind} library ${library} (${source.where(kind)})`);
}

/**
 * A footprint by its ref: the files to put beside a board (`files`: path from the board's folder → bytes), its pads
 * by number, and the element that names it. Its 3D model's STEP comes with it when the model library has it; `model`
 * says which model it names and whether it was found.
 */
export async function readKicadFootprint(ref, source) {
    const { library, name } = parseKicadRef(ref, 'footprint');
    const bytes = await source.read(`${KICAD_FOLDERS.footprint}/${library}.pretty/${name}.kicad_mod`);
    if (!bytes)
        throw await missing(source, 'footprint', library, name);
    const facts = footprintFacts(decoder.decode(bytes));
    const files = { [`${library}.pretty/${name}.kicad_mod`]: bytes };
    let model = null;
    const stem = facts.models.map(kicadModelStem).find(Boolean);
    if (stem) {
        // The footprint is usable without its model: a model library that cannot be read is said, not thrown.
        let found = null, unread = null;
        for (const ext of ['.step', '.stp'])
            found ??= await source.read(`${KICAD_FOLDERS.model}/${stem}${ext}`).catch(e => { unread = e.message; return null; });
        // The model's own library folder states the terms of its files (a STEP's header names one licence per file).
        const library = (stem.includes('/') ? stem.slice(0, stem.indexOf('/')) : stem).replace(/\.3dshapes$/, '');
        const modelNotice = found ? await source.notice?.('model', library) : null;
        model = { names: stem, ...(found ? { file: `${stem}.step`, from: source.where('model'), ...(modelNotice ? { notice: modelNotice } : {}) } : { missing: unread ?? `${stem}.step is not in the model library (${source.where('model')})` }) };
        if (found)
            files[`${stem}.step`] = found;
    }
    return {
        kind: 'footprint', ref: `${library}:${name}`, library: `${library}.pretty`, pads: facts.pads, ...(model ? { model } : {}), files,
        element: { tsx: `<component name="REF" footprint="${library}:${name}" library="${library}.pretty" pcbX={0} pcbY={0} />`, python: `component(name="REF", footprint="${library}:${name}", library="${library}.pretty", pcb_x=0, pcb_y=0)`, rust: `component().name("REF").footprint("${library}:${name}").library("${library}.pretty").pcb_x(0).pcb_y(0)` },
        source: await sourceOf(source, 'footprint', library),
    };
}

/** The symbol and the symbols it extends, parent first: `[[name, form]]`, with the library header they are written under. */
async function symbolChain(source, library, name) {
    const dir = KICAD_FOLDERS.symbol;
    const packed = await source.read(`${dir}/${library}.kicad_sym`);
    if (packed) {
        const text = decoder.decode(packed), forms = symbolForms(text);
        if (!forms.has(name))
            throw Error(`KiCad's library ${library} has no symbol ${name} (${source.where('symbol')})`);
        const chain = [];
        for (let at = name, guard = 0; at && guard < 8; guard++) {
            const form = forms.get(at);
            if (!form)
                throw Error(`${library}:${name} extends ${at}, which the library does not have (${source.where('symbol')})`);
            chain.unshift([at, form]);
            at = /\(extends\s+"((?:[^"\\]|\\.)*)"/.exec(form)?.[1];
        }
        return { chain, header: text.slice(0, text.indexOf('(symbol')).trimEnd() };
    }
    // The folder form: a file for each symbol, holding that one form under the library's header.
    const chain = [];
    let header = null;
    for (let at = name, guard = 0; at && guard < 8; guard++) {
        const one = await source.read(`${dir}/${library}.kicad_symdir/${at}.kicad_sym`);
        if (!one) {
            if (!chain.length)
                throw await missing(source, 'symbol', library, name);
            throw Error(`${library}:${name} extends ${at}, which the library does not have (${source.where('symbol')})`);
        }
        const text = decoder.decode(one), [entry] = symbolForms(text);
        if (!entry)
            throw Error(`${library}.kicad_symdir/${at}.kicad_sym holds no symbol (${source.where('symbol')})`);
        header ??= text.slice(0, text.indexOf('(symbol')).trimEnd();
        chain.unshift(entry);
        at = /\(extends\s+"((?:[^"\\]|\\.)*)"/.exec(entry[1])?.[1];
    }
    return { chain, header };
}

/**
 * A symbol by its ref: the `.kicad_sym` to put beside a schematic (`library`: its name; its bytes hold the symbol
 * and what it extends, added to `existing`, the text of that file when the folder has it), its pins, and the element
 * that names it.
 */
export async function readKicadSymbol(ref, source, existing = null) {
    const { library, name: asked } = parseKicadRef(ref, 'symbol');
    const { chain, header } = await symbolChain(source, library, asked);
    // The name is the form's own: one of KiCad's files is named in another case than its symbol.
    const name = chain[chain.length - 1][0];
    const have = existing === null ? new Map() : symbolForms(existing);
    const add = chain.filter(([n]) => !have.has(n)).map(([, form]) => `\t${form}`);
    // The header is KiCad's own (its version and generator say which format the forms are in).
    const text = existing === null
        ? `${header}\n${add.join('\n')}\n)\n`
        : add.length ? `${existing.trimEnd().replace(/\)\s*$/, '').trimEnd()}\n${add.join('\n')}\n)\n` : existing;
    const pins = chain.flatMap(([, form]) => pinsOf(form));
    const numbers = new Set();
    return {
        kind: 'symbol', ref: `${library}:${name}`, library: `${library}.kicad_sym`, pins: pins.filter(p => !numbers.has(p.number) && numbers.add(p.number)), files: { [`${library}.kicad_sym`]: encoder.encode(text) },
        element: { tsx: `<part name="REF" symbol="${library}:${name}" library="${library}.kicad_sym" schX={50.8} schY={50.8} />`, python: `part("REF", symbol="${library}:${name}", library="${library}.kicad_sym", sch_x=50.8, sch_y=50.8)`, rust: `part("REF").symbol("${library}:${name}").library("${library}.kicad_sym").sch_x(50.8).sch_y(50.8)` },
        source: await sourceOf(source, 'symbol', library),
    };
}

/** A footprint or a symbol by its ref (`existing`: a symbol library the folder has already, as text). */
export const readKicadItem = (kind, ref, source, existing = null) => (kindOf(kind) === 'symbol' ? readKicadSymbol(ref, source, existing) : readKicadFootprint(ref, source));

/**
 * What a copy writes, given what the folder holds (`current(path)`: its bytes, or null): `{ write: [[path, bytes]],
 * kept: [path] }`. A file that is there with the same bytes is kept. A footprint or a model that is there and differs
 * is not KiCad's, and is not replaced: this throws, and nothing is written. A symbol library is added to (its bytes
 * were made from the text that is there).
 */
export async function planKicadCopy(item, current) {
    const write = [], kept = [];
    const same = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
    for (const [path, bytes] of Object.entries(item.files)) {
        const there = await current(path);
        if (there && same(there, bytes))
            kept.push(path);
        else if (there && item.kind === 'footprint')
            throw Object.assign(Error(`${path} is there already and is not KiCad's ${item.ref}; nothing was written`), { status: 409, path });
        else
            write.push([path, bytes]);
    }
    return { write, kept };
}

/**
 * The tools an agent finds and copies with, declared once for every host (the local host's MCP and the platform's):
 * the same names, arguments and results. A host adds how it names the folder to copy into.
 */
export const KICAD_LIBRARY_TOOLS = Object.freeze({
    find: Object.freeze({
        name: 'kicad_library',
        description: 'Find a footprint or a symbol in KiCad\'s standard libraries, or read one by its ref (docs/eda-authoring.md § KiCad\'s libraries). With query: the refs that hold every word ("0805 resistor", "Package_SO:SOIC-8"), best first. With ref ("Resistor_SMD:R_0805_2012Metric", "Device:R"): its pads or pins, the 3D model it names, and the element that names it in a board or a schematic in code. The libraries are KiCad\'s release, unchanged; `source` says where they were read, under what licence, and the notices the folder read states of its own terms (a maker\'s disclaimer, the licence a model file\'s header names), when the shipped library\'s release record has them. A circuit reads a footprint and a symbol from files of its own folder: kicad_library_copy puts them there. Reads only.',
        properties: Object.freeze({
            kind: { type: 'string', enum: ['footprint', 'symbol'], description: 'footprint (a land pattern, for a board) or symbol (for a schematic)' },
            query: { type: 'string', description: 'words of the ref to look for; "Library:words" looks in the libraries whose name starts with Library' },
            ref: { type: 'string', description: 'one item, as KiCad names it: "Library:Name"' },
            limit: { type: 'integer', minimum: 1, maximum: 200, description: 'how many refs a query answers (default 30)' },
        }),
        required: Object.freeze(['kind']),
    }),
    copy: Object.freeze({
        name: 'kicad_library_copy',
        description: 'Copy a footprint or a symbol of KiCad\'s standard libraries into a folder, so a circuit in code there can name it (docs/eda-authoring.md § KiCad\'s libraries). A footprint is written as <Library>.pretty/<Name>.kicad_mod, with the STEP file of its 3D model as <Library>.3dshapes/<Model>.step; a symbol is added to <Library>.kicad_sym with the symbols it extends. The files are KiCad\'s own, unchanged; `source` says where they were read, under what licence, and the notices the folder copied states of its own terms. The answer has the element to write (<component footprint library> or <part symbol library>), in TSX, Python and Rust. A file that is there already and differs is not replaced.',
        properties: Object.freeze({
            kind: { type: 'string', enum: ['footprint', 'symbol'], description: 'footprint or symbol' },
            ref: { type: 'string', description: 'the item, as KiCad names it: "Resistor_SMD:R_0805_2012Metric", "Device:R"' },
        }),
        required: Object.freeze(['kind', 'ref']),
    }),
});

/** kicad_library's answer: the refs a query finds, or one item's facts (its files are named, not sent: the copy writes them). */
export async function kicadLibraryAnswer({ kind, query, ref, limit } = {}, source) {
    if (ref !== undefined) {
        const { files, ...facts } = await readKicadItem(kind, ref, source);
        return { ...facts, files: Object.keys(files) };
    }
    return findKicadItems({ kind, query: query ?? '', limit: limit ?? 30 }, source);
}
