/**
 * The C2PA hard binding of an ISO BMFF asset (MP4, MOV, HEIF, fragmented MP4): c2pa.hash.bmff, .v2 and .v3
 * (C2PA 2.2 § 18.6, § 15.12.2, Annex A.5). It checks the whole-file hash, the Merkle trees over 'mdat' blocks, and the
 * Merkle trees over fragments, in one flat file or as an init segment plus fragment files. Byte rules follow the spec
 * and, where the spec is silent, c2pa-rs (sdk/src/assertions/bmff_hash.rs, asset_handlers/bmff_io.rs), which signs
 * nearly every such file. Pure: WebCrypto only.
 */
import * as cbor from './cbor.js';
import { hex } from './seals.js';
const td = new TextDecoder();
const HASH = { sha256: 'SHA-256', sha384: 'SHA-384', sha512: 'SHA-512' };
const C2PA_BOX = 'd8fec3d61b0e483c92975828877ec481';
// The boxes c2pa-rs descends into: containers with no fields of their own (and 'meta').
const CONTAINERS = new Set(['moov', 'trak', 'mdia', 'minf', 'stbl', 'moof', 'traf', 'edts', 'udta', 'dinf', 'tref', 'treg', 'mvex', 'mfra', 'meta', 'schi']);
// ISO/IEC 14496-12:2022 FullBoxes: a box here has a version and flags an exclusion can match.
const FULL_BOXES = new Set(['pdin', 'mvhd', 'tkhd', 'mdhd', 'hdlr', 'nmhd', 'elng', 'stsd', 'stdp', 'stts', 'ctts', 'cslg', 'stss', 'stsh', 'elst', 'dref', 'stsz', 'stz2', 'stsc', 'stco', 'co64', 'padb', 'subs', 'saiz', 'saio', 'mehd', 'trex', 'mfhd', 'tfhd', 'trun', 'tfra', 'mfro', 'tfdt', 'leva', 'trep', 'assp', 'sbgp', 'sgpd', 'csgp', 'cprt', 'tsel', 'kind', 'meta', 'xml ', 'bxml', 'iloc', 'pitm', 'ipro', 'infe', 'iinf', 'iref', 'ipma', 'schm', 'fiin', 'fpar', 'fecr', 'gitn', 'fire', 'stri', 'stsg', 'stvi', 'csch', 'sidx', 'ssix', 'prft', 'srpp', 'vmhd', 'smhd', 'srat', 'chnl', 'dmix', 'txtC', 'mime', 'uri ', 'uriI', 'hmhd', 'sthd', 'vvhd', 'medc']);
// The leaves of an 'mdat' Merkle tree start 16 bytes into the box whatever its header size: the spec fixes the
// mandatory '/mdat' exclusion at 16 so one entry covers both header forms.
const MDAT_SKIP = 16;
class Malformed extends Error {
}
const concat = parts => { const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let o = 0; for (const p of parts) {
    out.set(p, o);
    o += p.length;
} return out; };
const same = (a, b) => a instanceof Uint8Array && b instanceof Uint8Array && a.length === b.length && a.every((x, i) => x === b[i]);
const num = v => v === null || v === undefined ? undefined : Number(v);
async function digest(alg, bytes) {
    if (!HASH[alg])
        throw new Malformed(`hash algorithm ${alg} is not one C2PA allows`);
    return new Uint8Array(await globalThis.crypto.subtle.digest(HASH[alg], bytes));
}
/** The box tree of a BMFF file: { type, start, end, version?, flags?, uuid?, children }. */
export function bmffTree(b) {
    const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    const level = (from, to, depth) => {
        if (depth > 32)
            throw new Malformed('BMFF boxes are nested too deep');
        const out = [];
        for (let i = from; i + 8 <= to;) {
            let size = dv.getUint32(i), body = i + 8;
            const type = td.decode(b.subarray(i + 4, i + 8));
            if (size === 1) {
                if (i + 16 > to)
                    break;
                size = Number(dv.getBigUint64(i + 8));
                body = i + 16;
            }
            else if (size === 0)
                size = b.length - i;
            if (size < body - i)
                throw new Malformed(`BMFF box ${type} at ${i} is shorter than its header`);
            if (i + size > to) {
                // A truncated 'mdat' is still hashed as far as it goes (c2pa-rs); any other box past its parent is broken.
                if (type !== 'mdat')
                    throw new Malformed(`BMFF box ${type} at ${i} runs past its parent`);
                size = to - i;
            }
            const box = { type, start: i, end: i + size, children: [] };
            if (type === 'uuid') {
                box.uuid = hex(b.subarray(body, body + 16));
                if (box.uuid === C2PA_BOX)
                    [box.version, box.flags] = [b[body + 16], dv.getUint32(body + 16) & 0xffffff];
            }
            else if (FULL_BOXES.has(type) && body + 4 <= box.end && !(type === 'meta' && td.decode(b.subarray(body + 4, body + 8)) === 'hdlr')) {
                // QuickTime writes 'meta' without the FullBox header; its first child is then 'hdlr' at once.
                [box.version, box.flags] = [b[body], dv.getUint32(body) & 0xffffff];
                body += 4;
            }
            if (CONTAINERS.has(type))
                box.children = level(body, box.end, depth + 1);
            out.push(box);
            i = box.end;
        }
        return out;
    };
    return level(0, b.length, 0);
}
/** The boxes an xpath names (C2PA § 18.6.2: '/' 4cc ('[' n ']')? …; an index counts among one parent's children). */
function select(top, xpath) {
    if (typeof xpath !== 'string' || !xpath.startsWith('/'))
        throw new Malformed(`exclusion xpath ${xpath} is not a path`);
    let current = [{ children: top }];
    for (const part of xpath.slice(1).split('/')) {
        const m = /^(.{4})(?:\[([1-9][0-9]*)\])?$/s.exec(part);
        if (!m)
            throw new Malformed(`exclusion xpath ${xpath} is malformed`);
        const [, type, index] = m;
        current = current.flatMap(p => {
            const kids = p.children.filter(c => c.type === type);
            return index ? kids.slice(Number(index) - 1, Number(index)) : kids;
        });
    }
    return current;
}
/** Exclusions → byte ranges to leave out, and the top-level box offsets a v2/v3 hash takes in. */
function exclusionRanges(b, top, exclusions) {
    const ranges = [];
    const whole = new Set();
    for (const e of exclusions) {
        const length = num(cbor.get(e, 'length')), version = num(cbor.get(e, 'version')), flags = cbor.get(e, 'flags');
        const data = cbor.get(e, 'data'), subset = cbor.get(e, 'subset');
        const exact = cbor.get(e, 'exact') ?? true;
        if (subset) {
            let end = 0;
            for (const s of subset) {
                const o = num(cbor.get(s, 'offset')), l = num(cbor.get(s, 'length'));
                if (!(o >= 0 && l >= 0) || o < end)
                    throw new Malformed('exclusion subsets overlap or are not in order');
                end = o + l;
            }
        }
        if (flags && (!(flags instanceof Uint8Array) || flags.length !== 3))
            throw new Malformed('exclusion flags are not 3 bytes');
        for (const box of select(top, cbor.get(e, 'xpath'))) {
            const size = box.end - box.start;
            if (length !== undefined && length !== size)
                continue;
            // A box whose version and flags we do not know (not on the FullBox list) still matches, as in c2pa-rs.
            if (version !== undefined && box.version !== undefined && version !== box.version)
                continue;
            if (flags && box.flags !== undefined) {
                const want = flags[0] << 16 | flags[1] << 8 | flags[2];
                if (exact ? box.flags !== want : (box.flags & want) !== want)
                    continue;
            }
            if (data && !data.every(d => { const o = box.start + num(cbor.get(d, 'offset')), v = cbor.get(d, 'value'); return o + v.length <= box.end && same(b.subarray(o, o + v.length), v); }))
                continue;
            if (subset) {
                for (const s of subset) {
                    const o = num(cbor.get(s, 'offset')), l = num(cbor.get(s, 'length'));
                    // Bytes past the box's end are never hashed; length 0 runs to the end of the box.
                    if (o > size)
                        continue;
                    ranges.push({ start: box.start + o, length: l === 0 ? size - o : Math.min(l, size - o) });
                }
            }
            else {
                ranges.push({ start: box.start, length: size });
                whole.add(box.start);
            }
        }
    }
    const offsets = top.filter(t => !whole.has(t.start)).map(t => t.start);
    return { ranges, offsets };
}
/**
 * The hash over `b` minus `ranges`, with each top-level box's absolute offset (8 bytes, big-endian) put before its
 * bytes (v2/v3). As in c2pa-rs, an offset counts when it falls inside the hashed bytes or strictly between the first
 * and the last hashed byte.
 */
async function hashExcluding(alg, b, ranges, offsets) {
    const sorted = ranges.filter(r => r.length > 0).sort((x, y) => x.start - y.start);
    const included = [];
    let i = 0;
    for (const r of sorted) {
        if (r.start + r.length > b.length)
            throw new Malformed('an exclusion runs past the end of the asset');
        if (r.start > i)
            included.push([i, r.start]);
        i = Math.max(i, r.start + r.length);
    }
    if (i < b.length)
        included.push([i, b.length]);
    const items = [];
    const marks = [...new Set(offsets)].sort((x, y) => x - y);
    const placed = new Set();
    for (const [s, e] of included) {
        let cur = s;
        for (const m of marks)
            if (m >= s && m < e) {
                if (m > cur)
                    items.push({ at: cur, end: m });
                items.push({ at: m, mark: true });
                placed.add(m);
                cur = m;
            }
        items.push({ at: cur, end: e });
    }
    const first = included.length ? included[0][0] : 0, last = included.length ? included.at(-1)[1] - 1 : b.length - 1;
    for (const m of marks)
        if (!placed.has(m) && m > first && m < last)
            items.push({ at: m, mark: true });
    items.sort((x, y) => x.at - y.at || (y.mark ? 1 : 0) - (x.mark ? 1 : 0));
    const parts = items.map(it => {
        if (!it.mark)
            return b.subarray(it.at, it.end);
        const o = new Uint8Array(8);
        new DataView(o.buffer).setBigUint64(0, BigInt(it.at));
        return o;
    });
    return digest(alg, concat(parts));
}
/** The number of nodes in each row of a C2PA Merkle tree, leaves first: an odd last node moves up unhashed. */
const rows = count => { const out = [count]; while (count > 1)
    out.push(count = Math.ceil(count / 2)); return out; };
async function tree(alg, leaves) {
    const layers = [leaves];
    while (layers.at(-1).length > 1) {
        const l = layers.at(-1), up = [];
        for (let k = 0; k < l.length; k += 2)
            up.push(k + 1 < l.length ? await digest(alg, concat([l[k], l[k + 1]])) : l[k]);
        layers.push(up);
    }
    return layers;
}
/** A leaf at `location` with its proof (sibling hashes, leaf-most first) reaches the stored row (c2pa-rs check_merkle_tree). */
async function leafReaches(alg, leaf, location, mm, proof) {
    if (!(location >= 0 && location < mm.count))
        return false;
    let index = location, h = leaf, p = 0;
    for (const layer of rows(mm.count)) {
        if (layer === mm.hashes.length)
            break;
        if (proof) {
            const right = index % 2 === 1;
            if (right || index + 1 < layer) {
                const sibling = proof[p++];
                if (!(sibling instanceof Uint8Array))
                    return false;
                h = await digest(mm.alg, right ? concat([sibling, h]) : concat([h, sibling]));
            }
        }
        index = Math.floor(index / 2);
    }
    return same(mm.hashes[index], h);
}
/** The 'merkle' C2PA boxes at the top level of a file: bmff-merkle-map, in file order. */
function merkleBoxes(b, top) {
    const out = [];
    for (const box of top) {
        if (box.type !== 'uuid' || box.uuid !== C2PA_BOX)
            continue;
        const head = box.start + (new DataView(b.buffer, b.byteOffset).getUint32(box.start) === 1 ? 16 : 8) + 20;
        const z = b.indexOf(0, head);
        if (z < 0 || z >= box.end)
            throw new Malformed('a C2PA box has no purpose');
        if (td.decode(b.subarray(head, z)) !== 'merkle')
            continue;
        // Boxes of one tree are padded with zeros to one size; the CBOR item ends before the padding.
        const m = cbor.decodeAt(b.subarray(z + 1, box.end), 0).value;
        out.push({ box, uniqueId: num(cbor.get(m, 'uniqueId')), localId: num(cbor.get(m, 'localId')), location: num(cbor.get(m, 'location')), proof: cbor.get(m, 'hashes') ?? null });
    }
    return out;
}
function merkleMaps(d, alg, version) {
    return (cbor.get(d, 'merkle') ?? []).map(m => {
        const mm = { uniqueId: num(cbor.get(m, 'uniqueId')), localId: num(cbor.get(m, 'localId')), count: num(cbor.get(m, 'count')), alg: cbor.get(m, 'alg') ?? alg, initHash: cbor.get(m, 'initHash') ?? null, hashes: cbor.get(m, 'hashes') ?? [], fixed: num(cbor.get(m, 'fixedBlockSize')), variable: cbor.get(m, 'variableBlockSizes') ?? null };
        if (!(mm.count >= 1) || !mm.hashes.length || !rows(mm.count).includes(mm.hashes.length))
            throw new Malformed(`Merkle map ${mm.uniqueId}/${mm.localId}: its row of ${mm.hashes.length} hashes is not a row of a tree of ${mm.count} leaves`);
        if ((mm.fixed !== undefined || mm.variable) && version < 3)
            throw new Malformed('block sizes need c2pa.hash.bmff.v3');
        if (mm.fixed !== undefined && mm.variable)
            throw new Malformed('a Merkle map has both fixedBlockSize and variableBlockSizes');
        return mm;
    });
}
const findMap = (maps, mb) => maps.find(mm => mm.uniqueId === mb.uniqueId && mm.localId === mb.localId);
/**
 * Check a BMFF binding. `d` is the decoded bmff-hash-map; `fragments` the fragment files of a split fragmented asset
 * (the asset is then its init segment), in playback order.
 * → { bound, problems, facts: { version, hash, merkle: { trees, leaves, fragments } } }.
 */
export async function bmffBinding(asset, d, { version, claimAlg, fragments = [] }) {
    const problems = [];
    const facts = { version, hash: false, merkle: null };
    try {
        const alg = cbor.get(d, 'alg') ?? claimAlg;
        const exclusions = cbor.get(d, 'exclusions');
        if (!Array.isArray(exclusions) || !exclusions.length)
            throw new Malformed('the BMFF binding has no exclusions');
        // v1 hashes box bytes only; v2 and v3 put each top-level box's offset before it.
        const prepare = b => { const top = bmffTree(b); const x = exclusionRanges(b, top, exclusions); return { b, top, ranges: x.ranges, offsets: version >= 2 ? x.offsets : [] }; };
        const file = prepare(asset);
        const hash = cbor.get(d, 'hash');
        const maps = merkleMaps(d, alg, version);
        if (!hash && !maps.length)
            throw new Malformed('the BMFF binding has neither a hash nor a Merkle map');
        if (hash) {
            if (fragments.length)
                problems.push('fragments were given, but this binding hashes one whole file');
            facts.hash = true;
            if (!same(await hashExcluding(alg, asset, file.ranges, file.offsets), hash))
                problems.push('the asset boxes do not match the signed BMFF hash (changed after signing)');
        }
        if (maps.length) {
            facts.merkle = { trees: maps.length, leaves: 0, fragments: 0 };
            const firstMoof = file.top.find(t => t.type === 'moof');
            if (fragments.length && !hash)
                problems.push(...await splitFragments(file, maps, fragments.map(prepare), facts));
            else if (firstMoof)
                problems.push(...await flatFragments(file, maps, firstMoof, facts));
            else if (maps.some(mm => mm.initHash))
                problems.push(fragments.length ? 'the BMFF binding is for fragments and also has a whole-file hash' : 'this is the init segment of fragmented media: pass its fragments to check them');
            else
                problems.push(...await mdatTrees(file, maps, facts));
        }
    }
    catch (e) {
        // Any parse failure (a box or CBOR item cut short, a range past the end) means the binding cannot hold.
        problems.push(`the BMFF binding is malformed: ${e.message}`);
    }
    return { bound: !problems.length, problems, facts };
}
/** A split asset: the init segment hashes to each tree's initHash; each fragment file is one leaf (C2PA A.5.4.1.2). */
async function splitFragments(init, maps, frags, facts) {
    const problems = [];
    const initOk = new Map();
    const next = new Map();
    for (const [n, f] of frags.entries()) {
        const boxes = merkleBoxes(f.b, f.top);
        if (!boxes.length) {
            problems.push(`fragment file ${n + 1} has no C2PA merkle box`);
            continue;
        }
        for (const mb of boxes) {
            const mm = findMap(maps, mb);
            if (!mm) {
                problems.push(`fragment file ${n + 1} names Merkle tree ${mb.uniqueId}/${mb.localId}, which the manifest does not have`);
                continue;
            }
            if (!mm.initHash)
                throw new Malformed(`Merkle tree ${mm.uniqueId}/${mm.localId} of fragmented media has no initHash`);
            const key = `${mm.uniqueId}/${mm.localId}`;
            if (!initOk.has(key)) {
                initOk.set(key, same(await hashExcluding(mm.alg, init.b, init.ranges, init.offsets), mm.initHash));
                if (!initOk.get(key))
                    problems.push(`the init segment does not match the signed initHash of tree ${key} (changed after signing)`);
            }
            // Fragments are checked in the order given; a jump in location is a cut or a reorder (C2PA § 15.12.2).
            if (next.has(key) && mb.location !== next.get(key))
                problems.push(`fragment file ${n + 1} is leaf ${mb.location} of tree ${key}, expected ${next.get(key)}: fragments are missing or out of order`);
            next.set(key, mb.location + 1);
            if (!await leafReaches(mm.alg, await hashExcluding(mm.alg, f.b, f.ranges, f.offsets), mb.location, mm, mb.proof))
                problems.push(`fragment file ${n + 1} (leaf ${mb.location} of tree ${key}) does not match the signed tree (changed after signing)`);
            facts.merkle.leaves++;
        }
        facts.merkle.fragments++;
    }
    return problems;
}
/**
 * One flat fragmented file: the bytes before the first 'moof' hash to initHash; each 'moof' and everything up to the
 * next 'moof' is one leaf, named by the merkle box just before that 'moof' (C2PA A.5.4.1.2).
 */
async function flatFragments(file, maps, firstMoof, facts) {
    const problems = [];
    const tail = { start: firstMoof.start, length: file.b.length - firstMoof.start };
    for (const mm of maps) {
        if (!mm.initHash)
            throw new Malformed(`Merkle tree ${mm.uniqueId}/${mm.localId} of fragmented media has no initHash`);
        if (!same(await hashExcluding(mm.alg, file.b, [...file.ranges, tail], file.offsets), mm.initHash))
            problems.push(`the bytes before the first fragment do not match the signed initHash of tree ${mm.uniqueId}/${mm.localId} (changed after signing)`);
    }
    const moofs = file.top.map((t, i) => [t, i]).filter(([t]) => t.type === 'moof');
    const all = merkleBoxes(file.b, file.top);
    const seen = new Map();
    for (const [k, [moof, i]] of moofs.entries()) {
        const end = k + 1 < moofs.length ? moofs[k + 1][0].start : file.top.at(-1).end;
        const mb = all.find(x => x.box === file.top[i - 1]);
        if (!mb)
            throw new Malformed(`fragment ${k + 1} has no C2PA merkle box just before its moof`);
        const mm = findMap(maps, mb);
        if (!mm)
            throw new Malformed(`fragment ${k + 1} names Merkle tree ${mb.uniqueId}/${mb.localId}, which the manifest does not have`);
        const key = `${mm.uniqueId}/${mm.localId}`, expect = seen.get(key) ?? 0;
        if (mb.location !== expect)
            problems.push(`fragment ${k + 1} is leaf ${mb.location} of tree ${key}, expected ${expect}: fragments are reordered`);
        seen.set(key, expect + 1);
        const leaf = await hashExcluding(mm.alg, file.b, [...file.ranges, { start: 0, length: moof.start }, { start: end, length: file.b.length - end }], file.offsets);
        if (!await leafReaches(mm.alg, leaf, mb.location, mm, mb.proof))
            problems.push(`fragment ${k + 1} (leaf ${mb.location} of tree ${key}) does not match the signed tree (changed after signing)`);
        facts.merkle.leaves++;
        facts.merkle.fragments++;
    }
    for (const mm of maps)
        if ((seen.get(`${mm.uniqueId}/${mm.localId}`) ?? 0) !== mm.count)
            problems.push(`Merkle tree ${mm.uniqueId}/${mm.localId} signs ${mm.count} fragments; the file has ${seen.get(`${mm.uniqueId}/${mm.localId}`) ?? 0}`);
    return problems;
}
/**
 * A non-fragmented file: one tree per 'mdat' (localId = its index), its payload cut into fixed or variable blocks, or
 * one leaf (C2PA § 15.12.2.1, A.5.4.1.1). Leaves carry no offset: the whole-file hash keeps the 'mdat' in place.
 */
async function mdatTrees(file, maps, facts) {
    const problems = [];
    const mdats = file.top.filter(t => t.type === 'mdat');
    if (mdats.length !== maps.length)
        throw new Malformed(`${maps.length} Merkle maps for ${mdats.length} mdat boxes`);
    const boxes = merkleBoxes(file.b, file.top);
    for (const mm of maps) {
        const mdat = mdats[mm.localId];
        if (!mdat)
            throw new Malformed(`Merkle map ${mm.localId} names no mdat box`);
        const start = mdat.start + MDAT_SKIP, size = Math.max(0, mdat.end - start);
        let blocks;
        if (mm.fixed !== undefined) {
            if (!(mm.fixed > 0))
                throw new Malformed('fixedBlockSize is not positive');
            if (Math.ceil(size / mm.fixed) !== mm.count)
                throw new Malformed(`Merkle map ${mm.localId} signs ${mm.count} blocks; the mdat has ${Math.ceil(size / mm.fixed)}`);
            blocks = Array.from({ length: Math.ceil(size / mm.fixed) }, (_, k) => Math.min(mm.fixed, size - k * mm.fixed));
        }
        else if (mm.variable) {
            blocks = mm.variable.map(Number);
            if (blocks.reduce((a, x) => a + x, 0) !== size || blocks.length !== mm.count)
                throw new Malformed('variableBlockSizes do not add up to the mdat payload');
        }
        else
            blocks = [size];
        if (blocks.length !== mm.count)
            throw new Malformed(`Merkle map ${mm.localId} signs ${mm.count} blocks; the mdat has ${blocks.length}`);
        const leaves = [];
        for (let k = 0, at = start; k < blocks.length; at += blocks[k++])
            leaves.push(await digest(mm.alg, file.b.subarray(at, at + blocks[k])));
        facts.merkle.leaves += leaves.length;
        const mine = boxes.filter(x => x.uniqueId === mm.uniqueId && x.localId === mm.localId);
        if (!mine.length) {
            // No proof boxes: rebuild the tree from every leaf and compare the stored row.
            const row = (await tree(mm.alg, leaves)).find(l => l.length === mm.hashes.length);
            if (!row.every((h, k) => same(h, mm.hashes[k])))
                problems.push(`mdat ${mm.localId} does not match its signed Merkle tree (changed after signing)`);
            continue;
        }
        if (mine.length !== leaves.length)
            throw new Malformed(`mdat ${mm.localId} has ${mine.length} merkle boxes for ${leaves.length} blocks`);
        for (const [k, mb] of mine.entries()) {
            if (mb.location !== k)
                throw new Malformed(`mdat ${mm.localId}: merkle box ${k} is for block ${mb.location}`);
            if (!await leafReaches(mm.alg, leaves[k], k, mm, mb.proof)) {
                problems.push(`block ${k} of mdat ${mm.localId} does not match its signed Merkle tree (changed after signing)`);
                break;
            }
        }
    }
    return problems;
}
