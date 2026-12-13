/**
 * JT (ISO 14306; docs/formats.md § JT) read as an assembly of meshes. JT is the visualisation and exchange format of
 * Siemens NX, Teamcenter and Process Simulate: a file header, a table of contents (TOC) of data segments, one Logical
 * Scene Graph segment (LSG: partition, group, instance, part, LOD and shape nodes, their transform and material
 * attributes, and a property table that names them and links each shape to its geometry), and the segments the LSG
 * links late: shape LODs (triangles), JT and XT (Parasolid) B-Rep, PMI, metadata, wireframe.
 *
 * What it reads, from the JT File Format Reference 9.5 Rev-A (ISO 14306:2012; JT 8 and 9) and Siemens' JT V10.5 Format
 * Description Rev B (JT 10): the header and TOC; segments as stored, zlib-compressed (JT 9) or LZMA-compressed (JT 10,
 * xz.js); the LSG's nodes and its Geometric Transform and Material attributes, composed down from the root; the property
 * table (names, units, late-loaded links); and each Tri-Strip Set shape's finest LOD (the first alternative of an LOD
 * node, the shape's LOD segment of the lowest type), decoded by jt-codecs.js and checked against the hashes the file
 * stores. What it refuses, by name, with the node: JT 8 shape data (its Mk. 1 packets and Huffman codec), an LSG that
 * references another JT file (a shattered assembly's partition), polyline, point, polygon and primitive shapes, a
 * mirrored, sheared or projective transform, and every segment it does not read (JT and XT B-Rep, PMI, metadata,
 * wireframe, ULP, LWPA, Smart Topology), each counted: a construct is never guessed into geometry.
 *
 * The data structures named here are those of the JT Data Format, © Siemens Product Lifecycle Management Software Inc.
 * (Siemens' terms permit software that reads and interprets JT files with this notice).
 *
 * Pure: it is given the file's bytes and reads no file. The host (packages/runtime/local-host/jt-import.mjs) writes
 * the assembly; the 3D app decodes one shape for a placement (`jtMesh`).
 */
import { JtBytes, JtRefusal, readTopology, decodeTopology, readVertexCoordinates, readVertexNormals } from './jt-codecs.js';
import { IDENTITY, compose, placementOf, vertexNormals } from './threedxml.js';
import { isXz, unxz } from './xz.js';

const SUFFIX = '2ac8-11d1-9b6b-0080c7bb5997';
const META = '38fb-11d1-a506-006097bdc6e1';
/** Object type ids (Appendix A) → what each is. */
const TYPES = {
    'ffffffff-ffff-ffff-ffff-ffffffffffff': { k: 'end' },
    [`10dd1035-${SUFFIX}`]: { k: 'node', what: 'Base Node' },
    [`10dd103e-${SUFFIX}`]: { k: 'partition', what: 'Partition Node' },
    [`10dd101b-${SUFFIX}`]: { k: 'group', what: 'Group Node' },
    [`10dd102a-${SUFFIX}`]: { k: 'instance', what: 'Instance Node' },
    [`ce357244-${META}`]: { k: 'part', what: 'Part Node' },
    [`ce357245-${META}`]: { k: 'meta', what: 'Meta Data Node' },
    [`10dd102c-${SUFFIX}`]: { k: 'lod', what: 'LOD Node' },
    [`10dd104c-${SUFFIX}`]: { k: 'rangeLod', what: 'Range LOD Node' },
    [`10dd10f3-${SUFFIX}`]: { k: 'switch', what: 'Switch Node' },
    [`10dd1059-${SUFFIX}`]: { k: 'shape', shape: 'base', what: 'Base Shape Node' },
    [`10dd107f-${SUFFIX}`]: { k: 'shape', shape: 'vertex', what: 'Vertex Shape Node' },
    [`10dd1077-${SUFFIX}`]: { k: 'shape', shape: 'triStrip', what: 'Tri-Strip Set Shape Node' },
    [`10dd1046-${SUFFIX}`]: { k: 'shape', shape: 'polyline', what: 'Polyline Set Shape Node' },
    [`98134716-0010-0818-1998-000009835d5a`]: { k: 'shape', shape: 'point', what: 'Point Set Shape Node' },
    [`10dd1048-${SUFFIX}`]: { k: 'shape', shape: 'polygon', what: 'Polygon Set Shape Node' },
    [`d239e7b6-dd77-4289-a07d-b0ee79f79494`]: { k: 'shape', shape: 'null', what: 'NULL Shape Node' },
    [`e40373c1-1ad9-11d3-9daf-00a0c9c7ddc2`]: { k: 'shape', shape: 'primitive', what: 'Primitive Set Shape Node' },
    [`10dd1083-${SUFFIX}`]: { k: 'transform', what: 'Geometric Transform Attribute' },
    [`10dd1030-${SUFFIX}`]: { k: 'material', what: 'Material Attribute' },
    [`10dd1001-${SUFFIX}`]: { k: 'attribute', what: 'Base Attribute' },
    [`10dd1014-${SUFFIX}`]: { k: 'attribute', what: 'Draw Style Attribute' },
    [`ad8dccc2-7a80-456d-b0d5-dd3a0b8d21e7`]: { k: 'attribute', what: 'Fragment Shader Attribute' },
    [`10dd1028-${SUFFIX}`]: { k: 'attribute', what: 'Infinite Light Attribute' },
    [`10dd1096-${SUFFIX}`]: { k: 'attribute', what: 'Light Set Attribute' },
    [`10dd10c4-${SUFFIX}`]: { k: 'attribute', what: 'Linestyle Attribute' },
    [`10dd1045-${SUFFIX}`]: { k: 'attribute', what: 'Point Light Attribute' },
    [`8d57c010-e5cb-11d4-840e-00a0d2182f9d`]: { k: 'attribute', what: 'Pointstyle Attribute' },
    [`aa1b831d-6e47-4fee-a865-cd7e1f2f39db`]: { k: 'attribute', what: 'Shader Effects Attribute' },
    [`10dd1073-${SUFFIX}`]: { k: 'attribute', what: 'Texture Image Attribute' },
    [`2798bcad-e409-47ad-bd46-0b371fd75d61`]: { k: 'attribute', what: 'Vertex Shader Attribute' },
    [`aa1b831d-6e47-4fee-a865-cd7e1f2f39dc`]: { k: 'attribute', what: 'Texture Coordinate Generator Attribute' },
    [`10dd104b-${SUFFIX}`]: { k: 'property', p: 'base' },
    [`10dd106e-${SUFFIX}`]: { k: 'property', p: 'string' },
    [`10dd102b-${SUFFIX}`]: { k: 'property', p: 'int' },
    [`10dd1019-${SUFFIX}`]: { k: 'property', p: 'float' },
    [`10dd1004-${SUFFIX}`]: { k: 'property', p: 'ref' },
    [`ce357246-${META}`]: { k: 'property', p: 'date' },
    [`e0b05be5-fbbd-11d1-a3a7-00aa00d10954`]: { k: 'property', p: 'late' },
    [`2e7db4be-c71a-4b18-9d07-c7227e9fef76`]: { k: 'property', p: 'vec4' },
    [`10dd10ab-${SUFFIX}`]: { k: 'lodElement', shape: 'triStrip', what: 'Tri-Strip Set Shape LOD' },
    [`10dd10b0-${SUFFIX}`]: { k: 'lodElement', shape: 'vertex', what: 'Vertex Shape LOD' },
    [`10dd10a1-${SUFFIX}`]: { k: 'lodElement', shape: 'polyline', what: 'Polyline Set Shape LOD' },
    [`98134716-0011-0818-1998-000009835d5a`]: { k: 'lodElement', shape: 'point', what: 'Point Set Shape LOD' },
    [`3e637aed-2a89-41f8-a9fd-553737039682`]: { k: 'lodElement', shape: 'null', what: 'Null Shape LOD' },
    [`e40373c2-1ad9-11d3-9daf-00a0c9c7ddc2`]: { k: 'lodElement', shape: 'primitive', what: 'Primitive Set Shape' },
};
/** Some writers swap the two bytes `9b 6b` of the common suffix (TKJT registers the Vertex Shape ids so). */
const typeOf = guid => TYPES[guid] ?? TYPES[guid.replace('-6b9b-', '-9b6b-')] ?? null;

/** Segment types (Table 3) → what each holds; `zlib`: its data may be zlib-compressed whole. */
const SEGMENTS = {
    1: { what: 'Logical Scene Graph', kind: 'structure', zlib: true },
    2: { what: 'JT B-Rep', kind: 'B-Rep', zlib: true },
    3: { what: 'PMI Data', kind: 'PMI', zlib: true },
    4: { what: 'Meta Data', kind: 'metadata', zlib: true },
    6: { what: 'Shape', kind: 'shape' },
    17: { what: 'XT B-Rep', kind: 'B-Rep', zlib: true },
    18: { what: 'Wireframe Representation', kind: 'wireframe', zlib: true },
    20: { what: 'ULP', kind: 'ULP', zlib: true },
    24: { what: 'LWPA', kind: 'LWPA', zlib: true },
    // JT 10 (V10.5 Table 6): the Smart Topology Table, several parts' XT B-Rep, authoring text, STEP B-Rep.
    23: { what: 'Smart Topology Table', kind: 'topology', zlib: true },
    30: { what: 'MultiXT B-Rep', kind: 'B-Rep', zlib: true },
    31: { what: 'Info', kind: 'metadata', zlib: true },
    33: { what: 'STEP B-Rep', kind: 'B-Rep', zlib: true },
};
for (let t = 7; t <= 16; t++)
    SEGMENTS[t] = { what: `Shape LOD${t - 7}`, kind: 'shape' };
/** Millimetres per unit of JT_PROP_MEASUREMENT_UNITS (§ 9.6.1). */
const UNITS = { millimeters: 1, centimeters: 10, meters: 1000, inches: 25.4, feet: 304.8, yards: 914.4, micrometers: 0.001, decimeters: 100, kilometers: 1e6, mils: 0.0254, miles: 1609344 };

/** The platform's zlib inflate (DecompressionStream 'deflate'), or null. */
export function platformInflate() {
    if (typeof globalThis.DecompressionStream !== 'function')
        return null;
    return async bytes => new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new globalThis.DecompressionStream('deflate'))).arrayBuffer());
}

/** The file header and TOC (§ 7.1.1, § 7.1.2). Throws when the bytes are no JT file. */
function readHeader(bytes, source) {
    if (bytes.length < 80 + 1 + 4 + 4 + 16)
        throw Error(`${source}: not a JT file: ${bytes.length} bytes is shorter than a JT header`);
    const versionText = new TextDecoder('latin1').decode(bytes.subarray(0, 80));
    const m = /^Version (\d+)\.(\d+)\s*(.*?)\s*$/s.exec(versionText.replace(/[\r\n]+/g, ' '));
    if (!m)
        throw Error(`${source}: not a JT file: it does not start with "Version M.n" (it starts "${versionText.slice(0, 24).replace(/[^\x20-\x7e]/g, '.')}")`);
    const major = Number(m[1]), minor = Number(m[2]);
    const order = bytes[80];
    if (order !== 0 && order !== 1)
        throw Error(`${source}: its byte order is ${order}; a JT file says 0 (least significant first) or 1`);
    const r = new JtBytes(bytes, order === 0, 81);
    r.i32();
    const header = { version: `${major}.${minor}`, major, minor, comment: m[3].trim(), byteOrder: order === 0 ? 'LsbFirst' : 'MsbFirst' };
    if (major > 10)
        throw new JtRefusal('version', `${source}: JT ${header.version}: JT 8, 9 and 10 files are read; a later version is not`);
    if (major < 8)
        throw new JtRefusal('version', `${source}: JT ${header.version}: JT 8, 9 and 10 files are read; an earlier version is not`);
    // JT 10 widens the TOC offset and each entry's segment offset to U64 (JT V10.5 § 4.1.1, § 4.1.2).
    const offset64 = () => {
        const { lo, hi } = r.u64();
        if (hi)
            throw Error(`${source}: an offset past 4 GB`);
        return lo;
    };
    const tocOffset = major >= 10 ? offset64() : r.i32();
    header.lsg = r.guid();
    if (tocOffset < 0 || tocOffset + 4 > bytes.length)
        throw Error(`${source}: its TOC offset ${tocOffset} is outside the file's ${bytes.length} bytes`);
    r.pos = tocOffset;
    const n = r.i32();
    if (n < 1 || n > 1 << 22)
        throw Error(`${source}: its TOC holds ${n} entries`);
    const toc = [];
    for (let i = 0; i < n; i++) {
        const id = r.guid(), offset = major >= 10 ? offset64() : r.i32(), length = major >= 10 ? r.u32() : r.i32(), attrs = r.u32();
        toc.push({ id, offset, length, type: attrs >>> 24 });
    }
    return { header, toc, le: order === 0 };
}

/**
 * One data segment's data (§ 7.1.3): the bytes after its header, inflated when its first element says zlib.
 * → { type, data: JtBytes, compressed }.
 */
async function segmentData(bytes, le, entry, inflate, source) {
    const r = new JtBytes(bytes, le, entry.offset);
    const id = r.guid(), type = r.i32(), length = r.i32();
    if (id !== entry.id)
        throw Error(`${source}: the segment at byte ${entry.offset} is ${id}, not the ${entry.id} its TOC entry names`);
    const end = entry.offset + length;
    if (length < 24 || end > bytes.length)
        throw Error(`${source}: segment ${id} says it is ${length} bytes, past the file's end`);
    if (!SEGMENTS[type]?.zlib)
        return { type, data: new JtBytes(bytes.subarray(r.pos, end), le), compressed: null };
    const flag = r.i32(), dataLength = r.i32(), algorithm = r.u8();
    // JT 9: flag 2 and algorithm 2 are zlib; JT 10: flag 3 and algorithm 3 are LZMA (LZMA2 in an .xz stream).
    if ((flag !== 2 && flag !== 3) || algorithm === 1)
        return { type, data: new JtBytes(bytes.subarray(r.pos, end), le), compressed: null };
    if (algorithm === 3) {
        const raw = bytes.subarray(r.pos, Math.min(end, r.pos + dataLength - 1));
        if (!isXz(raw))
            throw new JtRefusal('compression', `segment ${id} (${SEGMENTS[type].what}) says LZMA but holds no .xz stream; a raw LZMA stream is not read`);
        try {
            return { type, data: new JtBytes(unxz(raw), le), compressed: 'lzma' };
        }
        catch (e) {
            throw Error(`${source}: segment ${id}'s LZMA data does not decode: ${e.message}`);
        }
    }
    if (algorithm !== 2)
        throw new JtRefusal('compression', `segment ${id} (${SEGMENTS[type].what}) names compression algorithm ${algorithm}; zlib (2) and LZMA (3) are read`);
    if (!inflate)
        throw new JtRefusal('compression', `segment ${id} is zlib-compressed and this platform offers no inflate`);
    const raw = bytes.subarray(r.pos, Math.min(end, r.pos + dataLength - 1));
    let out;
    try {
        out = await inflate(raw);
    }
    catch (e) {
        throw Error(`${source}: segment ${id}'s zlib data does not inflate: ${e.message}`);
    }
    return { type, data: new JtBytes(out, le), compressed: 'zlib' };
}

/** A local version number: none in JT 8, an I16 in JT 9, a U8 in JT 10. */
const version = (r, v) => (v >= 10 ? r.u8() : v >= 9 ? r.i16() : 0);

/** Base Node Data (JT 9.5 § 7.2.1.1.1.1.1, JT 10.5 § 5.3.2). `v`: the file's major version. */
function baseNode(r, v) {
    version(r, v);
    const flags = r.u32(), n = r.i32();
    if (n < 0 || n > 1 << 20)
        throw Error(`a node says it holds ${n} attributes`);
    return { flags, attrs: Array.from({ length: n }, () => r.i32()) };
}
function groupNode(r, v) {
    const node = baseNode(r, v);
    version(r, v);
    const n = r.i32();
    if (n < 0 || n > 1 << 22)
        throw Error(`a group node says it holds ${n} children`);
    node.children = Array.from({ length: n }, () => r.i32());
    return node;
}
/** Base Attribute Data: JT 10 adds the Field Final Flags. */
function baseAttribute(r, v) {
    version(r, v);
    const a = { state: r.u8(), inhibit: r.u32() };
    if (v >= 10)
        r.u32();
    return a;
}

/** One LSG element's object data, by its type; `end` is the element's last byte. */
function readObject(type, r, v, end) {
    switch (type.k) {
        case 'node': return baseNode(r, v);
        case 'group': return groupNode(r, v);
        case 'partition': {
            const node = groupNode(r, v);
            // JT 10 writers (10.0, 10.3, 10.5 seen) put a U8 version before the Partition Flags; the 10.5 figure omits it.
            if (v >= 10)
                r.u8();
            r.i32();
            node.file = r.mbString();
            node.box = [r.f32(), r.f32(), r.f32(), r.f32(), r.f32(), r.f32()]; // the writer's box of all it holds, placed
            return node;
        }
        case 'instance': {
            const node = baseNode(r, v);
            version(r, v);
            node.children = [r.i32()];
            return node;
        }
        case 'part':
        case 'meta':
            return groupNode(r, v);
        case 'lod':
        case 'rangeLod':
            return groupNode(r, v);
        case 'switch': {
            const node = groupNode(r, v);
            version(r, v);
            node.selected = r.i32();
            return node;
        }
        case 'shape': {
            const node = baseNode(r, v);
            version(r, v);
            if (v < 10)
                r.sub(24); // JT 8 and 9: a reserved box before the untransformed one
            node.bbox = [r.f32(), r.f32(), r.f32(), r.f32(), r.f32(), r.f32()];
            return node;
        }
        case 'transform': {
            baseAttribute(r, v);
            version(r, v);
            const mask = r.u16();
            let stored = 0;
            for (let m = mask; m; m &= m - 1)
                stored++;
            // JT 8 stores F32; the 9.5 reference's text says F32 too, but JT 9 writers store F64 (as TKJT reads
            // them), and JT 10 says F64. The element's length decides for JT 9.
            const left = end - r.pos, size = v >= 10 ? 8 : v < 9 ? 4 : left === 4 * stored ? 4 : 8;
            const e = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
            for (let i = 0; i < 16; i++)
                if (mask & (0x8000 >> i))
                    e[i] = size === 8 ? r.f64() : r.f32();
            return { matrix: e };
        }
        case 'material': {
            baseAttribute(r, v);
            version(r, v);
            const flags = r.u16();
            const color = single => (single ? [r.f32()] : [r.f32(), r.f32(), r.f32(), r.f32()]);
            color(v < 10 && (flags & 3) === 3);
            const diffuse = color(false);
            return { diffuse };
        }
        case 'property': {
            version(r, v);
            r.u32();
            if (type.p === 'base')
                return { value: null };
            version(r, v);
            switch (type.p) {
                case 'string': return { value: r.mbString() };
                case 'int': return { value: r.i32() };
                case 'float': return { value: r.f32() };
                case 'ref': return { value: r.i32() };
                case 'date': {
                    const [y, mo, d, h, mi, s] = Array.from({ length: 6 }, () => r.i16());
                    return { value: new Date(Date.UTC(y, mo, d, h, mi, s)).toISOString() };
                }
                case 'vec4': return { value: [r.f32(), r.f32(), r.f32(), r.f32()] };
                case 'late': {
                    const segment = r.guid(), segmentType = r.i32();
                    return { late: { segment, segmentType } };
                }
            }
            return { value: null };
        }
        default:
            return {};
    }
}

/** Elements up to an End-Of-Elements marker (§ 7.1.3.2): each { id, guid, type, obj }; unknown ones skipped by length. */
function readElements(r, v, unknown) {
    const out = [];
    for (;;) {
        const length = r.i32(), start = r.pos;
        if (length < 16)
            throw Error(`an element at byte ${start - 4} says it is ${length} bytes long`);
        const guid = r.guid();
        if (guid === 'ffffffff-ffff-ffff-ffff-ffffffffffff') {
            r.pos = start + length;
            return out;
        }
        const end = start + length;
        r.need(end - r.pos, 'an element');
        const base = r.u8();
        const id = r.i32();
        const type = typeOf(guid);
        if (!type || type.k === 'end' || type.k === 'lodElement') {
            unknown.push({ id, guid, base });
            r.pos = end;
            continue;
        }
        const obj = readObject(type, r, v, end);
        if (r.pos > end)
            throw Error(`${type.what ?? type.p} ${id} reads ${r.pos - end} byte(s) past its element`);
        r.pos = end;
        out.push({ id, guid, type, obj });
    }
}

/**
 * The LSG segment (§ 7.2.1): graph elements, property atoms, the property table. → { objects: Map id → element,
 * props: Map id → { key → value | late }, unknown, first }.
 */
function readLsg(r, v) {
    const unknown = [];
    const graph = readElements(r, v, unknown);
    const atoms = readElements(r, v, unknown);
    const objects = new Map(graph.map(e => [e.id, e]));
    const atom = new Map(atoms.map(e => [e.id, e]));
    const props = new Map();
    if (r.pos + 6 <= r.u8a.length) {
        r.i16();
        const n = r.i32();
        for (let i = 0; i < n; i++) {
            const owner = r.i32(), table = {};
            for (;;) {
                const key = r.i32();
                if (key === 0)
                    break;
                const value = r.i32();
                const k = atom.get(key)?.obj?.value, v = atom.get(value)?.obj;
                if (typeof k === 'string' && v)
                    (table[k] ??= []).push(v.late ? { late: v.late } : v.value);
            }
            props.set(owner, table);
        }
    }
    return { objects, props, unknown, first: graph[0] ?? null };
}

const nameOf = (props, id) => {
    const v = props.get(id)?.JT_PROP_NAME?.[0];
    return typeof v === 'string' ? v.split(';')[0] : null;
};
/** A 4 × 4 row-vector matrix (p' = p·A) as the 12-number column form placementOf reads, or why it is not one. */
function columnsOf(e) {
    if (Math.abs(e[3]) > 1e-6 || Math.abs(e[7]) > 1e-6 || Math.abs(e[11]) > 1e-6 || Math.abs(e[15] - 1) > 1e-6)
        return { why: `its matrix is projective (its last column is ${[e[3], e[7], e[11], e[15]].join(', ')})` };
    return { m: [e[0], e[1], e[2], e[4], e[5], e[6], e[8], e[9], e[10], e[12], e[13], e[14]] };
}
const scaleTranslation = (m, k) => [...m.slice(0, 9), m[9] * k, m[10] * k, m[11] * k];

/**
 * A shape's finest LOD link: its late-loaded properties that name shape segments, the lowest segment type first
 * (type 7 is LOD0, the most detailed; type 6 a shape of no stated LOD).
 */
function shapeLinks(props, id) {
    const out = [];
    for (const [key, values] of Object.entries(props.get(id) ?? {}))
        for (const v of values)
            if (v?.late && SEGMENTS[v.late.segmentType]?.kind === 'shape')
                out.push({ key, ...v.late });
    return out.sort((a, b) => (a.segmentType === 6 ? 99 : a.segmentType) - (b.segmentType === 6 ? 99 : b.segmentType));
}

/** The late-loaded segments a node names that are not shapes (B-Rep, PMI, metadata …). */
function otherLinks(props, id) {
    const out = [];
    for (const [key, values] of Object.entries(props.get(id) ?? {}))
        for (const v of values)
            if (v?.late && SEGMENTS[v.late.segmentType]?.kind !== 'shape')
                out.push({ key, ...v.late });
    return out;
}

/**
 * One Tri-Strip Set Shape LOD element (§ 7.2.2.1.3) → { positions (Float64Array, file units), normals | null,
 * indices, triangles, vertices, cover, hash: { topology, coordinates, normals } }.
 */
function readTriStripLod(r, v, where, external) {
    const length = r.i32(), start = r.pos;
    const guid = r.guid();
    const type = typeOf(guid);
    r.u8();
    if (v >= 9)
        r.i32();
    if (!type || type.k !== 'lodElement')
        throw Error(`${where}: its shape segment holds element ${guid}, not a shape LOD`);
    if (type.shape !== 'triStrip')
        throw new JtRefusal('shape', `${where}: a ${type.what}: only Tri-Strip Set LODs (triangles) are read`);
    if (v < 9)
        throw new JtRefusal('codec', `${where}: a JT 8 Tri-Strip Set LOD: JT 8 stores its strips in Int32 Compressed Data Packets Mk. 1 (Huffman, Bitlength and Arithmetic codecs over the primitive and vertex lists), which this reader does not decode`);
    const gen = v >= 10 ? 3 : 2;
    version(r, v); // Base Shape LOD Data
    version(r, v); // Vertex Shape LOD Data
    r.u64();
    if (v >= 10) {
        // JT 10 writers (10.0 to 10.5 seen) hold the TopoMesh in an element of its own (length, type id, base type,
        // object id) that the 10.5 reference's figure does not show; its length ends one byte before the LOD element's.
        r.i32();
        r.guid();
        r.u8();
        r.i32();
    }
    version(r, v); // TopoMesh LOD Data
    r.i32();
    version(r, v); // TopoMesh Topologically Compressed LOD Data
    const topology = readTopology(r, gen, external);
    const mesh = decodeTopology(topology);
    const bindings = r.u64();
    r.sub(4); // Quantization Parameters
    const nVerts = r.i32();
    if (nVerts === 0)
        return { positions: new Float64Array(0), normals: null, indices: new Uint32Array(0), triangles: 0, vertices: 0, cover: mesh.cover, hash: { topology: topology.hashOk } };
    const nAttrs = r.i32();
    // The references number the binding bits from 1: coordinates are bits 1-3, the normal bit 4.
    const coordBits = bindings.lo & 7, normalBit = (bindings.lo >>> 3) & 1;
    if (!coordBits)
        throw new JtRefusal('shape', `${where}: its vertex records hold no coordinates`);
    const coords = readVertexCoordinates(r, gen, external);
    const normals = normalBit ? readVertexNormals(r, gen, external) : null;
    if (r.pos > start + length)
        throw Error(`${where}: its vertex records read past the LOD element`);
    if (coords.count !== nVerts || coords.count < mesh.dualFaces)
        throw Error(`${where}: ${coords.count} vertex coordinates for ${nVerts} topological vertices (${mesh.dualFaces} in the mesh)`);
    if (normals && normals.count < mesh.attrs)
        throw Error(`${where}: ${normals.count} normals for ${mesh.attrs} vertex attribute records (${nAttrs} said)`);
    // One output vertex per (topological vertex, normal record) pair, so each corner keeps its own normal.
    const pairs = new Map(), positions = [], outNormals = normals ? [] : null, indices = [];
    const comps = coords.components;
    const vertexOf = (v, a) => {
        const key = normals ? v * (mesh.attrs + 1) + (a + 1) : v;
        let i = pairs.get(key);
        if (i === undefined) {
            i = positions.length / 3;
            pairs.set(key, i);
            positions.push(coords.values[v * comps], coords.values[v * comps + 1], comps > 2 ? coords.values[v * comps + 2] : 0);
            if (outNormals)
                a >= 0 ? outNormals.push(normals.values[a * 3], normals.values[a * 3 + 1], normals.values[a * 3 + 2]) : outNormals.push(0, 0, 0);
        }
        return i;
    };
    for (const p of mesh.polygons) {
        const corner = p.vertices.map((v, k) => {
            if (v < 0 || v >= coords.count)
                throw Error(`${where}: a triangle names topological vertex ${v} of ${coords.count}`);
            return vertexOf(v, p.attrs[k]);
        });
        for (let k = 1; k + 1 < corner.length; k++)
            indices.push(corner[0], corner[k], corner[k + 1]);
    }
    return {
        positions: Float64Array.from(positions),
        normals: outNormals ? Float64Array.from(outNormals) : null,
        indices: Uint32Array.from(indices),
        triangles: indices.length / 3,
        vertices: coords.count,
        cover: mesh.cover,
        quantization: coords.quantized ? coords.bits : 0,
        hash: { topology: topology.hashOk, coordinates: coords.hashOk, ...(normals ? { normals: normals.hashOk } : {}) },
    };
}

/** The file read to its LSG: header, TOC, LSG objects and properties, the segments by id. */
async function readModel(bytes, { source, inflate }) {
    const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    const { header, toc, le } = readHeader(data, source);
    const v = header.major;
    const byId = new Map(toc.map(t => [t.id, t]));
    const lsgEntry = byId.get(header.lsg);
    if (!lsgEntry)
        throw Error(`${source}: its header names LSG segment ${header.lsg}, which its TOC does not hold`);
    const seg = await segmentData(data, le, lsgEntry, inflate === undefined ? platformInflate() : inflate, source);
    if (seg.type !== 1)
        throw Error(`${source}: the LSG segment ${header.lsg} is of type ${seg.type}, not 1`);
    let lsg;
    try {
        lsg = readLsg(seg.data, v);
    }
    catch (e) {
        throw Error(`${source}: its Logical Scene Graph does not read: ${e.message}`);
    }
    return { data, header, toc, le, v, byId, lsg, lsgCompressed: seg.compressed };
}

/** The finest shape LOD of shape node `id`: decoded, or { why, kind }. */
async function loadShape(model, id, { inflate, source }) {
    const links = shapeLinks(model.lsg.props, id);
    if (!links.length)
        return { why: 'it links no shape LOD segment (no late-loaded shape property)', kind: 'shape' };
    const link = links[0], entry = model.byId.get(link.segment);
    if (!entry)
        return { why: `its LOD segment ${link.segment} is not in the file's TOC`, kind: 'structure' };
    const where = `shape ${id}`;
    try {
        const seg = await segmentData(model.data, model.le, entry, inflate === undefined ? platformInflate() : inflate, source);
        return { lod: readTriStripLod(seg.data, model.v, where, !!seg.compressed), segment: entry, lods: links.length };
    }
    catch (e) {
        return { why: e.message.startsWith(where) ? e.message.slice(where.length + 2) : e.message, kind: e instanceof JtRefusal ? e.kind : 'shape' };
    }
}

/**
 * Read a JT file's bytes. → {
 *   source, header: { version, comment, byteOrder, units },
 *   tree: the scene graph from the root ({ id, kind, name, children: [...] }),
 *   shapes: [{ id, name, read, triangles, vertices, lods, why?, hash? }],
 *   parts: [{ id, name, path, node: the shape's object id, placement (mm), triangles, color }],
 *   refused: [{ what, where, kind, why, count? }], segments: { <kind>: { count, bytes, read } },
 *   summary: { shapes, shapesRead, occurrences, placed, triangles, trianglesPlaced, segmentsRead, bytesRead, bytes }
 * }. Throws only when the file is no JT file (no "Version" header, no TOC, no LSG) or its version is refused.
 */
export async function readJt(bytes, { source = 'file.jt', inflate, maxParts = 20000 } = {}) {
    const model = await readModel(bytes, { source, inflate });
    const { lsg, header } = model;
    const refused = [];
    const refuseOnce = new Map();
    /** Refusals of one kind and reason are said once, counted, with the first few nodes. */
    const refuse = (kind, what, where, why) => {
        const key = `${kind}|${what}|${why}`;
        const seen = refuseOnce.get(key);
        if (seen) {
            seen.count++;
            if (seen.nodes.length < 8)
                seen.nodes.push(where);
            return;
        }
        const r = { what, where, kind, why, count: 1, nodes: [where] };
        refuseOnce.set(key, r);
        refused.push(r);
    };
    for (const u of lsg.unknown)
        refuse('not read', `element ${u.guid}`, `${source}#${u.id}`, 'an element type this reader does not know (skipped by its length)');
    // Units: the nearest ancestor's JT_PROP_MEASUREMENT_UNITS.
    const unitsOf = id => {
        const v = lsg.props.get(id)?.JT_PROP_MEASUREMENT_UNITS?.[0];
        return typeof v === 'string' ? v.trim().toLowerCase() : null;
    };
    const unitsSeen = new Set();
    const root = lsg.first;
    if (!root || root.type.k !== 'partition')
        throw Error(`${source}: its LSG does not begin with a Partition Node`);
    const shapeInfo = new Map();
    const parts = [];
    let occurrences = 0;
    const walk = (id, matrix, color, units, path, chain) => {
        const el = lsg.objects.get(id);
        if (!el)
            return { id, kind: 'missing', name: null, children: [], why: `object ${id} is not in the LSG` };
        const kind = el.type.k, obj = el.obj, name = nameOf(lsg.props, id);
        const node = { id, kind: el.type.shape ? `${el.type.shape} shape` : kind, name, children: [] };
        const u = unitsOf(id);
        if (u) {
            unitsSeen.add(u);
            units = u;
        }
        if (obj.flags & 1) {
            node.ignored = true;
            return node;
        }
        let m = matrix, c = color, bad = null;
        for (const a of obj.attrs ?? []) {
            const at = lsg.objects.get(a);
            if (!at)
                continue;
            if (at.type.k === 'transform') {
                const cols = columnsOf(at.obj.matrix);
                if (cols.why)
                    bad = cols.why;
                else
                    m = compose(m, cols.m);
            }
            else if (at.type.k === 'material')
                c = at.obj.diffuse;
            else
                refuse('appearance', at.type.what, `${source}#${a}`, 'an appearance attribute a mesh placement does not carry');
        }
        for (const l of otherLinks(lsg.props, id))
            refuse(SEGMENTS[l.segmentType]?.kind ?? 'not read', `${SEGMENTS[l.segmentType]?.what ?? `segment type ${l.segmentType}`} segment`, `${name ?? kind} (#${id})`, `the ${SEGMENTS[l.segmentType]?.what ?? 'segment'} it links (${l.key}) is not read: ${l.segmentType === 17 ? 'XT B-Rep is Parasolid transmit data, which Siemens does not publish' : l.segmentType === 3 || l.key.includes('PMI') ? 'PMI is not carried by a mesh placement' : 'this reader reads tessellated shapes only'}`);
        const here = name && id !== root.id ? [...path, name] : path; // the root is the document itself
        if (el.type.k === 'shape') {
            occurrences++;
            if (el.type.shape !== 'triStrip') {
                if (el.type.shape !== 'null')
                    refuse('shape', el.type.what, `${name ?? 'shape'} (#${id})`, `only Tri-Strip Set shapes (triangles) are read; a ${el.type.what} is ${el.type.shape === 'polyline' ? 'edges' : el.type.shape === 'point' ? 'points' : 'not read'}`);
                return node;
            }
            if (!shapeInfo.has(id))
                shapeInfo.set(id, { id, name, units, bbox: obj.bbox });
            if (bad) {
                refuse('transform', `shape ${name ?? id}`, `${here.join('/') || 'the root'} (#${id})`, bad);
                return node;
            }
            const k = UNITS[units ?? 'millimeters'];
            if (k === undefined) {
                refuse('units', `shape ${name ?? id}`, `#${id}`, `its units "${units}" are none of JT's named units`);
                return node;
            }
            const p = placementOf(scaleTranslation(m, k));
            if (!p.placement) {
                refuse('transform', `shape ${name ?? id}`, `${here.join('/') || 'the root'} (#${id})`, p.why);
                return node;
            }
            if (parts.length >= maxParts) {
                refuse('size', `shape ${name ?? id}`, `#${id}`, `the import places at most ${maxParts} parts`);
                return node;
            }
            parts.push({ shape: id, path: here, placement: p.placement, color: c });
            return node;
        }
        if (bad) {
            refuse('transform', `${el.type.what} ${name ?? id}`, `${here.join('/') || 'the root'} (#${id})`, bad);
            return node;
        }
        let children = obj.children ?? [];
        if (kind === 'partition' && !children.length && obj.file && id !== root.id) {
            refuse('partition', 'Partition Node', `${name ?? obj.file} (#${id})`, `it places another JT file, ${obj.file} (a shattered assembly), which this import does not open`);
            return node;
        }
        if (kind === 'partition' && !children.length && obj.file && id === root.id)
            refuse('partition', 'Partition Node', `${obj.file} (#${id})`, 'the root partition holds no children here: its content is another JT file');
        if (kind === 'lod' || kind === 'rangeLod') {
            node.alternatives = children.length;
            children = children.slice(0, 1); // the first alternative is the finest (§ 7.2.1.1.1.8)
        }
        else if (kind === 'switch')
            children = obj.selected >= 0 && obj.selected < children.length ? [children[obj.selected]] : [];
        for (const ch of children) {
            if (chain.includes(ch)) {
                refuse('structure', `node ${ch}`, `#${id}`, 'it places an ancestor inside itself (a cycle)');
                continue;
            }
            node.children.push(walk(ch, m, c, units, here, [...chain, ch]));
        }
        return node;
    };
    const tree = walk(root.id, IDENTITY, null, null, [], [root.id]);
    // Each shape once: its finest LOD decoded.
    const shapes = [];
    const opts = { inflate, source };
    for (const info of shapeInfo.values()) {
        const got = await loadShape(model, info.id, opts);
        const s = { id: info.id, name: info.name, units: info.units ?? 'millimeters', read: !!got.lod, triangles: 0, vertices: 0, lods: got.lods ?? shapeLinks(lsg.props, info.id).length, ...(info.bbox ? { box: info.bbox } : {}) };
        if (got.lod) {
            s.triangles = got.lod.triangles;
            s.vertices = got.lod.vertices;
            s.segment = got.segment.id;
            s.hash = got.lod.hash;
            if (got.lod.cover)
                s.coverFaces = got.lod.cover;
            if (got.lod.quantization)
                s.quantization = got.lod.quantization;
            if (Object.values(got.lod.hash).includes(false)) {
                s.read = false;
                s.why = `its decoded data does not match the hash the file stores (${Object.entries(got.lod.hash).filter(([, ok]) => !ok).map(([k]) => k).join(', ')})`;
                refuse('shape', `shape ${info.name ?? info.id}`, `#${info.id}`, s.why);
            }
        }
        else {
            s.why = got.why;
            refuse(got.kind, `shape ${info.name ?? info.id}`, `#${info.id}`, got.why);
        }
        shapes.push(s);
    }
    const byId = new Map(shapes.map(s => [s.id, s]));
    const placed = parts.filter(p => byId.get(p.shape)?.read && byId.get(p.shape).triangles > 0);
    // Names: each part after its shape (else the nearest named node); a name placed more than once is numbered
    // ("(2 of 6)"): the instance path, kept in the report, is too long to read as a name.
    const named = placed.map(p => ({ ...p, name: byId.get(p.shape).name ?? p.path[p.path.length - 1] ?? `shape ${p.shape}` }));
    const count = new Map(), seen = new Map();
    for (const p of named)
        count.set(p.name, (count.get(p.name) ?? 0) + 1);
    const out = named.map((p, i) => ({
        id: `part-${i + 1}`,
        name: count.get(p.name) > 1 ? `${p.name} (${seen.set(p.name, (seen.get(p.name) ?? 0) + 1).get(p.name)} of ${count.get(p.name)})` : p.name,
        path: p.path,
        node: String(p.shape),
        placement: p.placement,
        triangles: byId.get(p.shape).triangles,
        ...(p.color ? { color: p.color } : {}),
    }));
    // Segments: what the TOC holds, what was read.
    const segments = {};
    const readIds = new Set([header.lsg, ...shapes.filter(s => s.read).map(s => s.segment)]);
    for (const t of model.toc) {
        const k = SEGMENTS[t.type]?.what ?? `type ${t.type}`;
        const s = (segments[k] ??= { count: 0, bytes: 0, read: 0, readBytes: 0 });
        s.count++;
        s.bytes += t.length;
        if (readIds.has(t.id)) {
            s.read++;
            s.readBytes += t.length;
        }
    }
    for (const [k, s] of Object.entries(segments))
        if (s.read < s.count && !/^Shape/.test(k) && !refused.some(r => r.what === `${k} segment`))
            refuse(SEGMENTS[Object.keys(SEGMENTS).find(t => SEGMENTS[t].what === k)]?.kind ?? 'not read', `${k} segment`, source, `${s.count - s.read} ${k} segment(s), ${s.bytes - s.readBytes} bytes, not read`);
    const bytesTotal = model.toc.reduce((n, t) => n + t.length, 0);
    const bytesRead = model.toc.filter(t => readIds.has(t.id)).reduce((n, t) => n + t.length, 0);
    const read = shapes.filter(s => s.read);
    const unit = [...unitsSeen];
    return {
        source,
        header: { version: header.version, comment: header.comment, byteOrder: header.byteOrder, units: unit.length ? unit.join(', ') : 'millimeters (the file states no JT_PROP_MEASUREMENT_UNITS; millimetres assumed)', lsgCompression: model.lsgCompressed ?? 'none' },
        tree,
        // The writer's box of the whole model, as the root partition states it (file units; a cross-check).
        ...(root.obj.box ? { box: root.obj.box } : {}),
        shapes,
        parts: out,
        refused,
        segments,
        lsg: { graphElements: lsg.objects.size, propertyTables: lsg.props.size },
        summary: {
            shapes: shapes.length,
            shapesRead: read.length,
            occurrences,
            placed: out.length,
            triangles: read.reduce((n, s) => n + s.triangles, 0),
            trianglesPlaced: out.reduce((n, p) => n + p.triangles, 0),
            segmentsRead: readIds.size,
            segments: model.toc.length,
            bytesRead,
            bytes: bytesTotal,
        },
    };
}

/**
 * One shape of a JT file as a mesh in millimetres, for a placement (`<externalPart importer="jt" node>`): `node` is the
 * shape node's object id. → { positions, normals | null, indices (typed arrays), color }. Throws, naming the node, when
 * the shape is missing, refused or holds no triangles.
 */
export async function jtMesh(bytes, node, { source = 'file.jt', inflate } = {}) {
    const id = Number(node);
    if (!Number.isInteger(id))
        throw Error(`${source}: a placement of a JT file names its shape as node="<shape node id>" (got ${JSON.stringify(node)})`);
    const model = await readModel(bytes, { source, inflate });
    const el = model.lsg.objects.get(id);
    if (el?.type.k !== 'shape')
        throw Error(`${source}: object ${id} is not a shape node`);
    const got = await loadShape(model, id, { inflate, source });
    if (!got.lod)
        throw Error(`${source}: shape ${id} is not read: ${got.why}`);
    if (Object.values(got.lod.hash).includes(false))
        throw Error(`${source}: shape ${id}'s decoded data does not match the hash the file stores`);
    if (!got.lod.triangles)
        throw Error(`${source}: shape ${id} holds no triangles`);
    // Units and material: the nearest ancestor's, found by walking up the graph.
    const parents = new Map();
    for (const e of model.lsg.objects.values())
        for (const ch of e.obj.children ?? [])
            if (!parents.has(ch))
                parents.set(ch, e.id);
    let units = null, color = null;
    for (let at = id, guard = 0; at !== undefined && guard < 10000; at = parents.get(at), guard++) {
        const u = model.lsg.props.get(at)?.JT_PROP_MEASUREMENT_UNITS?.[0];
        units ??= typeof u === 'string' ? u.trim().toLowerCase() : null;
        for (const a of model.lsg.objects.get(at)?.obj.attrs ?? [])
            if (!color && model.lsg.objects.get(a)?.type.k === 'material')
                color = model.lsg.objects.get(a).obj.diffuse;
    }
    const k = UNITS[units ?? 'millimeters'];
    if (k === undefined)
        throw Error(`${source}: shape ${id}'s units "${units}" are none of JT's named units`);
    const positions = Float32Array.from(got.lod.positions, v => v * k);
    return { positions, normals: got.lod.normals ? Float32Array.from(got.lod.normals) : vertexNormals(positions, got.lod.indices), indices: got.lod.indices, color };
}

const jsx = v => typeof v === 'string' && !/["{}\n\\]/.test(v) ? `"${v}"` : `{${JSON.stringify(v)}}`;
const comment = s => String(s).replace(/\*\//g, '* /').replace(/\n/g, ' ');

/**
 * The assembly a read JT file becomes: a 3D document in code that places each part, one `<externalPart>` per shape
 * occurrence, at its composed transform (mm). `ref`: the .jt from the document's folder; it stays as it is.
 */
export function jtDocument(read, { ref, name } = {}) {
    const s = read.summary;
    const title = name ?? read.tree.name ?? read.source.replace(/\.jt$/i, '');
    const lines = read.parts.map(p => `    <externalPart id=${jsx(p.id)} name=${jsx(p.name)} path=${jsx(ref)} importer="jt" node=${jsx(p.node)} placement=${jsx(p.placement)} operation="new" />`);
    const left = s.occurrences - s.placed;
    return `// ${comment(title)}: ${comment(read.source)} (JT ${comment(read.header.version)}${read.header.comment ? `, ${comment(read.header.comment)}` : ''}; units ${comment(read.header.units)}), its scene graph as placed meshes at each shape's finest LOD: ${s.placed} of ${s.occurrences} shape occurrence(s), ${s.shapesRead} of ${s.shapes} shape(s) read, ${s.trianglesPlaced} triangle(s).${left ? ` ${left} occurrence(s) are left out, each named with its reason in the import's report.` : ''} The .jt stays as it is; each part reads its triangles from it. Edit the placements in the 3D editor or here.\nexport default () => (\n  <assembly name=${jsx(title)}>\n${lines.join('\n')}\n  </assembly>\n);\n`;
}

