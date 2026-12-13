/**
 * AutomationML (IEC 62714; its CAEX file, IEC 62424) read as the ontology's files (docs/formats.md § AutomationML):
 * an instance hierarchy becomes a design (`<name>/<name>.3d.tsx`, a plan: its units are never real) whose units name
 * device definitions by ref, or, asked (`world`), a world (`worlds/<name>/world.tsx`: real equipment) that also keeps
 * its groups and each InternalLink as an interface between two of its units (`worlds/<name>/links/<link>.interface.tsx`); each system unit
 * class a definition (`devices/<name>/definition.tsx`) whose channels come from its interfaces and whose geometry is the
 * COLLADA or STEP file the CAEX names, copied as it is and placed by a 3D document in code beside it.
 *
 * Pure: it never reads a file. The host (packages/runtime/local-host/automationml-import.mjs) says which referenced
 * files exist and which library definitions a caller named, then writes what this returns.
 *
 * What a construct means is read from the standard's class paths (the AutomationML base libraries'), a grammar, never
 * from a name or a description. What the file does not say, the caller says (`kinds`, `channels`, `devices`,
 * `manufacturers`); what neither says is refused by name, never made into a plausible thing (AGENTS.md § safety).
 */
import { parseXml, attr, kids, kid, textOf } from './xml.js';
import { validateWorld, UNIT_ID } from './worlds.js';
import { validateDevice } from './models.js';
import { DIRS, MEDIA } from './streams.js';

const BASE = 'AutomationMLInterfaceClassLib/AutomationMLBaseInterface';
/** The base interface classes this import reads, by their standard paths (AutomationML Part 1 and Part 2). */
const INTERFACES = {
    [`${BASE}/ExternalDataConnector/COLLADAInterface`]: 'collada',
    [`${BASE}/ExternalDataConnector/ExternalDataReference`]: 'external-data',
    [`${BASE}/ExternalDataConnector/PLCopenXMLInterface`]: 'plcopen',
    [`${BASE}/ExternalDataConnector`]: 'external-data',
    [`${BASE}/Communication/SignalInterface`]: 'signal',
    [`${BASE}/Communication`]: 'communication',
    [`${BASE}/PPRConnector`]: 'ppr',
    [`${BASE}/AttachmentInterface`]: 'attachment',
    [`${BASE}/Port`]: 'port',
    [`${BASE}/Order`]: 'order',
    [BASE]: 'base',
};
/** Why an interface of a standard class is not read: each is a later item of docs/research/industrial-standards.md. */
const NOT_READ = {
    plcopen: 'its PLCopen XML logic is not read (a later item: PLCopen XML)',
    'external-data': 'it names a document that is not STEP geometry',
    communication: 'a Communication interface that is not a SignalInterface says no channel',
    ppr: 'a PPRConnector joins a resource to a product or a process; a world has no products or processes',
    attachment: 'an AttachmentInterface fixes one element to another; a unit does not hold another unit',
    port: 'a Port groups interfaces; its own interfaces are not read',
    order: 'an Order interface sequences elements; a world has no order between units',
    base: 'the base interface class says nothing a channel needs',
};
const ROLE = 'AutomationMLBaseRoleClassLib/AutomationMLBaseRole';
/** The base roles, by their standard paths: what an element is. `null` marks a role that says nothing of it. */
const ROLES = [
    [`${ROLE}/Resource`, 'resource'],
    [`${ROLE}/Product`, 'product'],
    [`${ROLE}/Process`, 'process'],
    [`${ROLE}/Structure`, 'structure'],
    [`${ROLE}/Group`, 'mirror'],
    [`${ROLE}/Facet`, 'mirror'],
    [`${ROLE}/ExternalData`, 'external-data'],
    [`${ROLE}/Frame`, null],
    [ROLE, null],
    // The role libraries of AutomationML Part 2 derive their equipment from Resource.
    ['AutomationMLDMIRoleClassLib/DiscManufacturingEquipment', 'resource'],
    ['AutomationMLCSRoleClassLib/ControlEquipment', 'resource'],
    ['AutomationMLBMIRoleClassLib/BatchManufacturingEquipment', 'resource'],
    ['AutomationMLCMIRoleClassLib/ContinuousManufacturingEquipment', 'resource'],
];
const KINDS = ['resource', 'product', 'process', 'structure'];
const NOT_A_UNIT = {
    product: 'a product is what a unit works on, not a device',
    process: 'a process is not a device',
    mirror: 'a Group or Facet is a view of other elements, not a thing',
    'external-data': 'an ExternalData element is a document, not a device',
};
/** The geometry formats this import places, by MIME type (AutomationML BPR ExternalDataReference) and by extension. */
const GEOMETRY_MIME = { 'model/vnd.collada+xml': 'dae', 'model/step': 'step', 'application/step': 'step', 'model/stp': 'step', 'application/p21': 'step', 'model/step+zip': null };
const GEOMETRY_EXT = { dae: 'dae', step: 'step', stp: 'step', p21: 'step' };
const DIRECTION = { In: 'in', Out: 'out', InOut: 'duplex' };
/** Where a unit with no Frame stands: in a row below the plant, so nobody reads a place the file did not give. */
const ROW_Y_MM = -2000, ROW_PITCH_MM = 1500;

/** A folder name or uid from a name: lower case letters, digits and -, words split where the case turns. */
export const amlSlug = (text, max = 48) => String(text).replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, max).replace(/-+$/, '') || 'element';
const unique = (base, taken) => {
    let s = base, n = 2;
    while (taken.has(s))
        s = `${base.slice(0, 44)}-${n++}`;
    taken.add(s);
    return s;
};
const round = x => Math.round(x * 10) / 10;

/** The value of a CAEX attribute element (its `<Value>`), or undefined. */
const valueOf = a => {
    const v = kid(a, 'Value');
    return v ? textOf(v).trim() : undefined;
};
/** An element's attributes by name (CAEX `<Attribute Name>`). */
const attrsOf = el => new Map(kids(el, 'Attribute').map(a => [attr(a, 'Name'), a]));

/**
 * The class libraries of a CAEX file: every InterfaceClass, RoleClass and SystemUnitClass by its path
 * (`<library>/<class>/<nested class>`), with the ref of its base class as the file writes it.
 */
function libraries(root) {
    const map = { interface: new Map(), role: new Map(), unit: new Map() };
    const walk = (kind, tag, el, prefix) => {
        for (const c of kids(el, tag)) {
            const path = `${prefix}/${attr(c, 'Name')}`;
            map[kind].set(path, { path, name: attr(c, 'Name'), base: attr(c, 'RefBaseClassPath'), el: c });
            walk(kind, tag, c, path);
        }
    };
    for (const [kind, lib, tag] of [['interface', 'InterfaceClassLib', 'InterfaceClass'], ['role', 'RoleClassLib', 'RoleClass'], ['unit', 'SystemUnitClassLib', 'SystemUnitClass']])
        for (const l of kids(root, lib))
            walk(kind, tag, l, attr(l, 'Name'));
    return map;
}
/** The path a class ref names: the path itself, else one in the library of `from`, else the one path that ends with it. */
function resolve(classes, ref, from) {
    if (!ref)
        return null;
    const clean = ref.replace(/^\/+/, '');
    if (classes.has(clean))
        return clean;
    const lib = from?.split('/')[0];
    if (lib && classes.has(`${lib}/${clean}`))
        return `${lib}/${clean}`;
    const ends = [...classes.keys()].filter(p => p.endsWith(`/${clean}`));
    return ends.length === 1 ? ends[0] : clean;
}
/** A class and its bases, most specific first: each ref resolved in the file's libraries, an unknown one kept as written. */
function chainOf(classes, ref, from) {
    const out = [];
    let p = resolve(classes, ref, from);
    while (p && !out.includes(p) && out.length < 32) {
        out.push(p);
        const c = classes.get(p);
        p = c ? resolve(classes, c.base, p) : null;
    }
    return out;
}

/**
 * Read a CAEX file's text as the ontology's files. `options`:
 *   world         true: each hierarchy is a world (the plant is real equipment), with its groups and its links; else a
 *                 design, which holds units only (its groups and links are refused by name)
 *   source        the file's name as the definitions and worlds cite it (`Cell.aml`)
 *   kinds         { <role class path | system unit class path | element ID>: resource | product | process | structure }
 *   channels      { <interface class path>: { dir?, medium, format, transport? } }: an interface class read as a channel
 *   devices       { <system unit class path | element ID>: { ref, definition } }: a definition in the library (`ref` from
 *                 the import's folder, or an address; `definition` its document), named instead of making one
 *   manufacturers { <system unit class path | element ID>: maker }: who made what a geometry file draws, when the file
 *                 states no `Manufacturer` attribute
 *   exists        uri => boolean: whether a file the CAEX names (by its path from the CAEX file's folder) is there
 *   taken         folder names in use (`devices/kr360`, `worlds/cell`, `cell`), never written over
 * → { worlds, designs, definitions, documents, copies, refused, unplaced, caex }: `worlds`, `designs` and `definitions`
 * are { path, doc } (path from the import's folder; a design's doc { name, description, units }), `documents` { path, text } (3D documents and interfaces in code),
 * `copies` { from, to } (a geometry file by its path from the CAEX file's folder, to its path from the import's
 * folder), `refused` { what, where, why } (every construct left out, by name), `unplaced` the units no Frame placed.
 */
export function readAutomationML(text, options = {}) {
    const { world: asWorld = false, source = 'plant.aml', kinds = {}, channels: channelMap = {}, devices: library = {}, manufacturers = {}, exists = () => false, taken = [] } = options;
    let root;
    try {
        root = parseXml(text);
    }
    catch (e) {
        throw Error(`${source} is not XML: ${e.message}`);
    }
    if (root.local !== 'CAEXFile')
        throw Error(`${source} is not a CAEX file: its root element is <${root.local}>, not <CAEXFile>`);
    for (const k of Object.values(kinds))
        if (!KINDS.includes(k))
            throw Error(`kinds: ${JSON.stringify(k)} is not one of ${KINDS.join(', ')}`);
    for (const [path, c] of Object.entries(channelMap)) {
        if (!MEDIA.includes(c?.medium) || typeof c?.format !== 'string' || !c.format || (c.dir !== undefined && !DIRS.includes(c.dir)))
            throw Error(`channels: ${path} maps to { dir?: ${DIRS.join(' | ')}, medium: ${MEDIA.join(' | ')}, format, transport? }`);
    }
    const caex = { schema: attr(root, 'SchemaVersion') ?? null, automationML: textOf(kid(root, 'SuperiorStandardVersion')).trim() || attr(kid(root, 'AdditionalInformation'), 'AutomationMLVersion') || null };
    const classes = libraries(root);
    const hierarchies = kids(root, 'InstanceHierarchy');
    const refused = [], unplaced = [], copies = [], documents = [], definitions = [], worlds = [], designs = [];
    const refuse = (what, where, why) => refused.push({ what, where, why });
    const takenNames = new Set(taken);
    const folders = { devices: new Set([...takenNames].filter(t => t.startsWith('devices/')).map(t => t.slice(8))), worlds: new Set([...takenNames].filter(t => t.startsWith('worlds/')).map(t => t.slice(7))), designs: new Set([...takenNames].filter(t => !t.includes('/'))) };

    const ids = new Map(); // element ID → element (InternalElement or ExternalInterface)
    const indexIds = el => {
        for (const c of kids(el))
            if (c.local === 'InternalElement' || c.local === 'ExternalInterface' || c.local === 'SystemUnitClass') {
                if (attr(c, 'ID'))
                    ids.set(attr(c, 'ID'), c);
                indexIds(c);
            }
            else if (c.local === 'SystemUnitClassLib' || c.local === 'InstanceHierarchy')
                indexIds(c);
    };
    indexIds(root);
    const parentOf = new Map();
    const indexParents = el => { for (const c of kids(el)) { parentOf.set(c, el); indexParents(c); } };
    indexParents(root);
    const pathOf = el => {
        const names = [];
        for (let e = el; e && e !== root; e = parentOf.get(e))
            if (attr(e, 'Name'))
                names.unshift(attr(e, 'Name'));
        return names.join('/');
    };
    /** The first key of a caller's map that a list of candidates names, most specific first. */
    const pick = (map, keys) => { for (const k of keys) if (k && Object.hasOwn(map, k)) return map[k]; return undefined; };
    const unitClassChain = el => chainOf(classes.unit, attr(el, 'RefBaseSystemUnitPath') ?? (el.local === 'SystemUnitClass' ? [...classes.unit.values()].find(c => c.el === el)?.path : undefined));

    /** What an element is: the caller's word, else its roles'. → { kind } or { refusal }. */
    function kindOf(el) {
        const own = pick(kinds, [attr(el, 'ID')]);
        if (own)
            return { kind: own };
        const roleRefs = [...kids(el, 'RoleRequirements').map(r => attr(r, 'RefBaseRoleClassPath')), ...kids(el, 'SupportedRoleClass').map(r => attr(r, 'RefRoleClassPath'))].filter(Boolean);
        const found = new Set();
        for (const ref of roleRefs) {
            const chain = chainOf(classes.role, ref);
            const said = pick(kinds, chain);
            if (said) {
                found.add(said);
                continue;
            }
            const std = chain.map(p => ROLES.find(([s]) => p === s || p.startsWith(`${s}/`))).find(Boolean);
            if (std && std[1])
                found.add(std[1]);
            else if (!std)
                found.add(`unknown:${chain[0]}`);
        }
        const bySuc = pick(kinds, unitClassChain(el));
        if (!found.size && bySuc)
            return { kind: bySuc };
        const known = [...found].filter(k => !k.startsWith('unknown:'));
        if (known.length > 1)
            return { refusal: `its roles say both ${known.join(' and ')}` };
        if (known.length === 1)
            return { kind: known[0] };
        if (found.size)
            return { refusal: `its role ${[...found].map(k => k.slice(8)).join(', ')} derives from no AutomationML base role this import knows; say what it is with kinds (resource, product, process or structure)`, unknown: true };
        return { kind: null };
    }

    /** A Frame attribute → { x, y, z (mm), rz (rad) } or { refusal }, or null when the element has none. */
    function frameOf(el) {
        const f = attrsOf(el).get('Frame');
        if (!f)
            return null;
        const parts = attrsOf(f), num = k => {
            const v = valueOf(parts.get(k));
            return v === undefined || v === '' ? 0 : Number(v);
        };
        const [x, y, z, rx, ry, rz] = ['x', 'y', 'z', 'rx', 'ry', 'rz'].map(num);
        if (![x, y, z, rx, ry, rz].every(Number.isFinite))
            return { refusal: 'its Frame has a value that is not a number' };
        if (rx !== 0 || ry !== 0)
            return { refusal: `its Frame turns it about x or y (rx ${rx}°, ry ${ry}°); a unit turns about z only` };
        // AutomationML's Frame: metres and degrees, relative to the element that holds it.
        return { x: x * 1000, y: y * 1000, z: z * 1000, rz: rz * Math.PI / 180 };
    }
    const compose = (parent, f) => {
        const c = Math.cos(parent.rz), s = Math.sin(parent.rz);
        return { x: parent.x + c * f.x - s * f.y, y: parent.y + s * f.x + c * f.y, z: parent.z + f.z, rz: parent.rz + f.rz };
    };
    const ORIGIN = { x: 0, y: 0, z: 0, rz: 0 };

    /** One ExternalInterface read: { channel } | { geometry } | { refusal }. */
    function readInterface(iface, where) {
        const name = attr(iface, 'Name') ?? '(no name)';
        if (kids(iface, 'ExternalInterface').length)
            return { refusal: 'it holds interfaces of its own; nested interfaces are not read' };
        const chain = chainOf(classes.interface, attr(iface, 'RefBaseClassPath'));
        const mapped = pick(channelMap, chain);
        const attrs = attrsOf(iface), direction = valueOf(attrs.get('Direction'));
        if (mapped) {
            const dir = mapped.dir ?? DIRECTION[direction];
            if (!dir)
                return { refusal: `its class maps to a channel, which needs a direction: give dir in channels, or the file's Direction (In, Out or InOut), not ${direction === undefined ? 'none' : JSON.stringify(direction)}` };
            return { channel: { name, dir, medium: mapped.medium, format: mapped.format, ...(mapped.transport ? { transport: mapped.transport } : {}) } };
        }
        const std = chain.map(p => INTERFACES[p]).find(Boolean);
        if (std === 'signal') {
            const dir = DIRECTION[direction];
            if (!dir)
                return { refusal: `a SignalInterface needs its Direction (In, Out or InOut), not ${direction === undefined ? 'none' : JSON.stringify(direction)}` };
            return { channel: { name, dir, medium: 'records', format: 'signal' } };
        }
        if (std === 'collada' || std === 'external-data') {
            const uri = valueOf(attrs.get('refURI'));
            if (!uri)
                return { refusal: 'it names no file (refURI)' };
            const mime = valueOf(attrs.get('MIMEType'))?.toLowerCase();
            const ext = /\.([a-z0-9]+)(?:#.*)?$/i.exec(uri)?.[1]?.toLowerCase();
            const format = std === 'collada' ? 'dae' : mime ? GEOMETRY_MIME[mime] : GEOMETRY_EXT[ext];
            if (!format)
                return { refusal: NOT_READ['external-data'] + (mime ? ` (${mime})` : ext ? ` (.${ext})` : '') };
            if (uri.includes('#'))
                return { refusal: `its refURI ${uri} names one node of the file; the import places whole files` };
            if (/^[a-z][a-z0-9+.-]*:/i.test(uri) || uri.startsWith('/') || uri.startsWith('\\'))
                return { refusal: `its refURI ${uri} is not a file by its path from ${source}` };
            const rel = uri.replaceAll('\\', '/').replace(/^\.\//, '');
            if (rel.split('/').some(s => s === '..'))
                return { refusal: `its refURI ${uri} climbs out of the folder of ${source}` };
            if (!exists(rel))
                return { refusal: `its file ${rel} is not there beside ${source}` };
            return { geometry: { name, uri: rel, format } };
        }
        if (std)
            return { refusal: NOT_READ[std] };
        return { refusal: `its class ${chain[0] ?? '(none)'} derives from no AutomationML base interface this import maps to a channel; map it with channels: { "${chain[0]}": { dir, medium, format } }` };
    }

    /**
     * What one element gives a definition: its channels (its own interfaces), its geometry (its own, and that of each
     * child element that is only geometry: a part of its body, placed by its Frame), its manufacturer.
     */
    function bodyOf(el, where) {
        const channels = [], geometry = [], ownRefusals = [];
        const ifaceIds = new Map();
        for (const iface of kids(el, 'ExternalInterface')) {
            const r = readInterface(iface, where), name = attr(iface, 'Name');
            if (r.refusal)
                ownRefusals.push([`ExternalInterface ${name}`, `${where}/${name}`, r.refusal]);
            else if (r.channel)
                channels.push({ ...r.channel, iface });
            else
                geometry.push({ ...r.geometry, at: ORIGIN });
        }
        const parts = [];
        for (const child of kids(el, 'InternalElement')) {
            const k = kindOf(child), hasKids = kids(child, 'InternalElement').length > 0;
            const ifaces = kids(child, 'ExternalInterface').map(i => [i, readInterface(i, where)]);
            if (!k.kind && !k.unknown && !hasKids && ifaces.length && ifaces.every(([, r]) => r.geometry)) {
                const f = frameOf(child);
                if (f?.refusal) {
                    ownRefusals.push([`InternalElement ${attr(child, 'Name')}`, `${where}/${attr(child, 'Name')}`, f.refusal]);
                    continue;
                }
                for (const [, r] of ifaces)
                    geometry.push({ ...r.geometry, at: f ?? ORIGIN, part: attr(child, 'Name') });
                parts.push(child);
            }
        }
        return { channels, geometry, parts, ownRefusals };
    }
    const manufacturerOf = (el, suc) => valueOf(attrsOf(el).get('Manufacturer')) || (suc ? valueOf(attrsOf(suc.el).get('Manufacturer')) : undefined) || pick(manufacturers, [attr(el, 'ID'), ...unitClassChain(el)]);

    const defsByKey = new Map();
    /** The definition a unit (or a class) names: the library's, or one this import makes. → { ref (from the import's folder), channelIds } */
    function definitionFor(el, body, where) {
        const sucChain = unitClassChain(el), suc = classes.unit.get(sucChain[0]);
        const lib = pick(library, [attr(el, 'ID'), ...sucChain]);
        if (lib) {
            const have = new Set((lib.definition?.channels ?? []).map(c => c.id));
            const channelIds = new Map();
            for (const c of body.channels) {
                const id = amlSlug(c.name);
                if (!have.has(id))
                    refuse(`ExternalInterface ${c.name}`, `${where}/${c.name}`, `the library's definition ${lib.ref} has no channel ${id}`);
                else
                    channelIds.set(c.iface, id);
            }
            for (const g of body.geometry)
                refuse(`ExternalInterface ${g.name}`, `${where}/${g.name}`, `the unit names the library's definition ${lib.ref}, whose model is its own`);
            return { ref: lib.ref, channelIds };
        }
        const name = suc?.name ?? attr(el, 'Name');
        let maker = manufacturerOf(el, suc);
        let geometry = body.geometry;
        if (geometry.length && !maker) {
            for (const g of geometry)
                refuse(`ExternalInterface ${g.name}`, `${where}/${g.part ? `${g.part}/` : ''}${g.name}`, `its geometry draws a product whose maker the file does not state (no Manufacturer attribute); give it with manufacturers: { "${sucChain[0] ?? attr(el, 'ID')}": "<maker>" }`);
            geometry = [];
        }
        const channelIds = new Map(), channels = [], seen = new Set();
        for (const c of body.channels) {
            const id = amlSlug(c.name);
            if (!UNIT_ID.test(id) || seen.has(id)) {
                refuse(`ExternalInterface ${c.name}`, `${where}/${c.name}`, `its channel id ${id} is taken by another interface of the element`);
                continue;
            }
            seen.add(id);
            channelIds.set(c.iface, id);
            const { name: _n, iface: _i, ...spec } = c;
            channels.push({ id, ...spec });
        }
        const key = JSON.stringify([sucChain[0] ?? `#${attr(el, 'ID') ?? where}`, name, maker ?? null, channels, geometry.map(g => [g.uri, g.format, g.at])]);
        let made = defsByKey.get(key);
        if (!made) {
            const folder = unique(amlSlug(name), folders.devices), stem = name.replace(/[\\/:*?"<>|]+/g, '-').trim() || folder;
            const doc = {
                name,
                fidelity: geometry.length ? 'community-cad' : 'layout-proxy',
                status: geometry.length ? 'candidate' : 'proxy',
                ...(maker && geometry.length ? { manufacturer: maker } : {}),
                notes: `Imported from ${source} (AutomationML${caex.automationML ? ` ${caex.automationML.replace(/^AutomationML\s*/i, '')}` : ''}, CAEX ${caex.schema ?? 'of no stated version'}): ${suc ? `system unit class ${suc.path}` : `element ${where}`}.${geometry.length ? ` Its geometry is the file's own (${geometry.map(g => g.uri).join(', ')}), placed by ${stem}.3d.tsx.` : ' The file gives no geometry it can place: it draws as a placeholder.'}`,
                ...(geometry.length ? { model: { file: `${stem}.3d.tsx` } } : {}),
                ...(channels.length ? { channels } : {}),
            };
            validateDevice(doc, `devices/${folder}/definition.tsx`);
            const path = `devices/${folder}/definition.tsx`;
            definitions.push({ path, doc });
            if (geometry.length) {
                const files = new Map();
                for (const g of geometry) {
                    const base = g.uri.split('/').pop();
                    if (!files.has(g.uri)) {
                        const to = `devices/${folder}/${unique(base, new Set(files.values()))}`;
                        files.set(g.uri, to);
                        copies.push({ from: g.uri, to });
                    }
                }
                documents.push({ path: `devices/${folder}/${stem}.3d.tsx`, text: threeDText(stem, source, geometry.map(g => ({ ...g, file: files.get(g.uri).split('/').pop() }))) });
            }
            made = { ref: path };
            defsByKey.set(key, made);
        }
        return { ref: made.ref, channelIds };
    }

    // A file of class libraries alone (no instance hierarchy): each system unit class that has a channel or geometry
    // becomes a definition, the library a later import names.
    if (!hierarchies.length)
        for (const suc of classes.unit.values()) {
            const where = suc.path, body = bodyOf(suc.el, where);
            for (const r of body.ownRefusals)
                refuse(...r);
            for (const child of kids(suc.el, 'InternalElement'))
                if (!body.parts.includes(child))
                    refuse(`InternalElement ${attr(child, 'Name')}`, `${where}/${attr(child, 'Name')}`, 'an element inside a class that is not only geometry is not read; instance the class in a hierarchy');
            if (body.channels.length || body.geometry.length)
                definitionFor(suc.el, body, where);
        }

    for (const ih of hierarchies) {
        const ihName = attr(ih, 'Name') ?? 'plant';
        const folder = unique(amlSlug(ihName), asWorld ? folders.worlds : folders.designs), worldDir = asWorld ? `worlds/${folder}` : folder;
        const uids = new Set(), groups = [], units = [], channelOf = new Map(), anyFrame = { seen: false };
        const toWorldRef = ref => /^[a-z]+:\/\//.test(ref) ? ref : `${asWorld ? '../../' : '../'}${ref}`;
        const visit = (el, parentGroup, frame) => {
            const name = attr(el, 'Name') ?? '(no name)', where = `${ihName}/${pathOf(el).split('/').slice(1).join('/')}`;
            const f = frameOf(el);
            if (f?.refusal) {
                refuse(`InternalElement ${name}`, where, f.refusal);
                return;
            }
            if (f)
                anyFrame.seen = true;
            const at = f ? compose(frame, f) : frame;
            const k = kindOf(el);
            // A product's parts are products, a process's steps processes: none of them is visited.
            if (NOT_A_UNIT[k.kind]) {
                refuse(`InternalElement ${name}`, where, NOT_A_UNIT[k.kind]);
                return;
            }
            const body = bodyOf(el, where);
            const children = kids(el, 'InternalElement').filter(c => !body.parts.includes(c));
            const own = body.channels.length > 0 || body.geometry.length > 0;
            const noRole = k.refusal ?? 'it says no role, so nothing says it is a device; say what it is with kinds (resource, product, process or structure)';
            let group = parentGroup;
            // What holds elements is a group (a cell, a line, a hall): holding is all a group says.
            if (children.length || k.kind === 'structure') {
                group = unique(amlSlug(name), uids);
                groups.push({ uid: group, name, ...(parentGroup ? { group: parentGroup } : {}) });
                if (own && k.kind !== 'resource')
                    refuse(`InternalElement ${name}`, where, k.kind === 'structure' ? 'a structure holds units; interfaces of its own are not a unit\'s' : `it holds elements and has interfaces of its own: ${noRole}`);
            }
            else if (k.kind !== 'resource') {
                refuse(`InternalElement ${name}`, where, noRole);
                return;
            }
            if (k.kind === 'resource' && (own || !children.length)) {
                for (const r of body.ownRefusals)
                    refuse(...r);
                const def = definitionFor(el, body, where);
                const uid = unique(children.length ? `${amlSlug(name, 42)}-unit` : amlSlug(name), uids);
                const unit = { uid, name, device: toWorldRef(def.ref), ...(group ? { group } : {}) };
                if (f || frame !== ORIGIN)
                    Object.assign(unit, { position: [round(at.x), round(at.y), round(at.z)], rotation: Math.round(at.rz * 1e6) / 1e6 });
                else
                    unplaced.push(unit);
                units.push(unit);
                for (const [iface, id] of def.channelIds)
                    channelOf.set(iface, { uid, channel: id, spec: body.channels.find(c => c.iface === iface) });
            }
            for (const c of children)
                visit(c, group, at);
        };
        for (const top of kids(ih, 'InternalElement'))
            visit(top, null, ORIGIN);
        unplaced.forEach((u, i) => Object.assign(u, { position: [i * ROW_PITCH_MM, ROW_Y_MM, 0], rotation: 0 }));

        // The links: each joins two channels of the world's units, an interface in code beside the world.
        const linkNames = new Set(), links = [];
        const side = ref => {
            if (!ref)
                return null;
            if (ids.has(ref) && ids.get(ref).local === 'ExternalInterface')
                return ids.get(ref);
            const at = ref.lastIndexOf(':');
            if (at > 0 && ids.has(ref.slice(0, at)))
                return kids(ids.get(ref.slice(0, at)), 'ExternalInterface').find(i => attr(i, 'Name') === ref.slice(at + 1)) ?? null;
            return null;
        };
        const allLinks = [];
        const collect = el => { for (const c of kids(el)) { if (c.local === 'InternalLink') allLinks.push([c, el]); else if (c.local === 'InternalElement') collect(c); } };
        collect(ih);
        for (const [link, holder] of allLinks) {
            const name = attr(link, 'Name') ?? '(no name)', where = `${ihName}/${[pathOf(holder).split('/').slice(1).join('/'), name].filter(Boolean).join('/')}`;
            if (!asWorld) {
                refuse(`InternalLink ${name}`, where, 'an interface joins two units of a world: import the plant as a world (world) to keep its links');
                continue;
            }
            const ends = ['RefPartnerSideA', 'RefPartnerSideB'].map(k => [attr(link, k), side(attr(link, k))]);
            const missing = ends.find(([, e]) => !e);
            if (missing) {
                refuse(`InternalLink ${name}`, where, `its side ${missing[0] ?? '(none)'} names no interface of the file`);
                continue;
            }
            const sides = ends.map(([, e]) => channelOf.get(e));
            if (sides.some(s => !s)) {
                const bad = ends.filter(([, e]) => !channelOf.get(e)).map(([r]) => r);
                refuse(`InternalLink ${name}`, where, `its side ${bad.join(' and ')} is not a channel of a unit of the world (named above where it was left out)`);
                continue;
            }
            const [a, b] = sides;
            if (a.spec.medium !== b.spec.medium || a.spec.format !== b.spec.format) {
                refuse(`InternalLink ${name}`, where, `it joins a ${a.spec.medium} ${a.spec.format} channel to a ${b.spec.medium} ${b.spec.format} channel`);
                continue;
            }
            const file = `${unique(amlSlug(name), linkNames)}.interface.tsx`;
            links.push({ name, path: `${worldDir}/links/${file}`, a, b });
            documents.push({ path: `${worldDir}/links/${file}`, text: interfaceText(name, source, ihName, a, b) });
        }
        if (!asWorld && groups.length)
            refuse(`InstanceHierarchy ${ihName}`, ihName, `a design holds units, not groups: ${groups.length} group(s) left out, the units placed where they stand; import the plant as a world (world) to keep them`);
        const left = refused.length;
        const world = {
            name: ihName,
            description: `Imported from ${source} (AutomationML, CAEX ${caex.schema ?? 'of no stated version'}), instance hierarchy ${ihName}: ${units.length} unit(s)${asWorld ? `, ${groups.length} group(s), ${links.length} link(s) in links/` : ''}.${left ? ` The import left out ${left} construct(s) and named each in its report.` : ''}${unplaced.length ? ` ${unplaced.length} unit(s) have no Frame in the file: they stand in a row at y = ${ROW_Y_MM / 1000} m.` : ''}`,
            ...(groups.length ? { groups } : {}),
            units,
        };
        if (!asWorld) {
            designs.push({ path: `${worldDir}/${folder}.3d.tsx`, doc: { name: world.name, description: world.description, units: units.map(({ group: _group, ...u }) => u) } });
            continue;
        }
        validateWorld(world);
        worlds.push({ path: `${worldDir}/world.tsx`, doc: world, links: links.map(l => ({ name: l.name, path: l.path, a: { unit: l.a.uid, channel: l.a.channel }, b: { unit: l.b.uid, channel: l.b.channel } })) });
    }
    return { worlds, designs, definitions, documents, copies, refused, unplaced: unplaced.map(u => u.uid), caex };
}

const jsx = v => typeof v === 'string' && !/["{}\n\\]/.test(v) ? `"${v}"` : `{${JSON.stringify(v)}}`;
const comment = s => String(s).replace(/\*\//g, '* /').replace(/\n/g, ' ');

/** A 3D document in code that places a definition's geometry files as they are (docs/formats.md § a placed file). */
function threeDText(name, source, geometry) {
    const parts = geometry.map((g, i) => {
        const q = [0, 0, Math.sin(g.at.rz / 2), Math.cos(g.at.rz / 2)].map(x => Math.round(x * 1e9) / 1e9);
        const placement = { position: [round(g.at.x), round(g.at.y), round(g.at.z)], quaternion: q, scale: 1 };
        return `    <externalPart id=${jsx(`geometry-${i + 1}`)} name=${jsx(g.part ? `${g.part}: ${g.name}` : g.name)} fileName=${jsx(g.file)} importer=${jsx(g.format)} placement=${jsx(placement)} operation="new" />`;
    });
    return `// ${comment(name)}: the geometry ${comment(source)} names for it (AutomationML), each file placed as it is. Edit it in the 3D editor or here.\nexport default () => (\n  <assembly name=${jsx(name)}>\n${parts.join('\n')}\n  </assembly>\n);\n`;
}

/** An InternalLink as an interface in code: two units' channels that agree on what they carry (docs/formats.md § interfaces). */
function interfaceText(name, source, hierarchy, a, b) {
    const channel = `<channel medium=${jsx(a.spec.medium)} format=${jsx(a.spec.format)} />`;
    return `// ${comment(name)}: an InternalLink of ${comment(source)} (AutomationML, instance hierarchy ${comment(hierarchy)}). \`commandagi check\` holds each side's channel to it.\nexport default () => (\n  <interface name=${jsx(name)}>\n    ${channel}\n    <side id="a" ref=${jsx(`../world.tsx#${a.uid}`)} channel=${jsx(a.channel)} />\n    <side id="b" ref=${jsx(`../world.tsx#${b.uid}`)} channel=${jsx(b.channel)} />\n  </interface>\n);\n`;
}
