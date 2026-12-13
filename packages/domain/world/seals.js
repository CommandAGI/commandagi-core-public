/**
 * Sealed streams (docs/integrity.md). A device (or a host) that records a stream appends a `seal` record every so
 * often. A seal covers the records since the previous seal by a Merkle root over their exact line bytes, and the growth
 * of the stream's media file by a Merkle root over its chunks. It chains to the previous seal by hash, carries a
 * monotonic counter, may name a recent block or the contract log's head (so it was made after that block), and is signed
 * by the device's key.
 * A verifier takes the stream's own files and says what they prove, and never more: who signed, which records and bytes,
 * in what order, after which block. Pure: WebCrypto only (no DOM, no network).
 */
import { parse as parseDer, TAG } from './der.js';
const subtle = () => globalThis.crypto.subtle;
/** The SubjectPublicKeyInfo of a DER certificate (the leaf of an announced chain). */
export function certSpki(der) {
    const tbs = parseDer(der).children[0].children;
    const i = tbs[0].cls === 2 && tbs[0].number === 0 ? 1 : 0;
    const spki = tbs[i + 5];
    if (spki?.tag !== TAG.SEQUENCE)
        throw Error('not a certificate');
    return spki.bytes;
}
const enc = new TextEncoder();
export const SEAL_DOMAIN = 'commandagi.seal\n';
/** Signature algorithms a seal or a sample may use: what secure elements and phone keystores sign with. */
export const ALGS = {
    ed25519: { importAs: { name: 'Ed25519' }, verifyAs: { name: 'Ed25519' }, sigBytes: 64 },
    es256: { importAs: { name: 'ECDSA', namedCurve: 'P-256' }, verifyAs: { name: 'ECDSA', hash: 'SHA-256' }, sigBytes: 64 },
    es384: { importAs: { name: 'ECDSA', namedCurve: 'P-384' }, verifyAs: { name: 'ECDSA', hash: 'SHA-384' }, sigBytes: 96 },
};
export const MEDIA_CHUNK = 65536;
const HEX = /^[0-9a-f]{64}$/;
export const hex = bytes => Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
export function unhex(s) {
    if (typeof s !== 'string' || s.length % 2 || /[^0-9a-f]/.test(s))
        throw Error('not lowercase hex');
    const out = new Uint8Array(s.length / 2);
    for (let i = 0; i < out.length; i++)
        out[i] = parseInt(s.slice(2 * i, 2 * i + 2), 16);
    return out;
}
export function b64u(bytes) {
    let s = '';
    for (const b of bytes)
        s += String.fromCharCode(b);
    return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
export function unb64(s) {
    if (typeof s !== 'string' || /[^A-Za-z0-9+/_=-]/.test(s))
        throw Error('not base64');
    const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(s.length / 4) * 4, '='));
    return Uint8Array.from(bin, c => c.charCodeAt(0));
}
const bytesOf = x => typeof x === 'string' ? enc.encode(x) : x instanceof Uint8Array ? x : new Uint8Array(x);
export async function sha256(x) { return new Uint8Array(await subtle().digest('SHA-256', bytesOf(x))); }
const concat = (...parts) => { const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let i = 0; for (const p of parts) {
    out.set(p, i);
    i += p.length;
} return out; };
/**
 * Canonical JSON: keys sorted at every level, no whitespace. What a signature covers, so any party that parses and
 * re-serialises a record gets the same bytes.
 */
export function canonical(v) {
    if (v === null || typeof v === 'boolean' || typeof v === 'string')
        return JSON.stringify(v);
    if (typeof v === 'number') {
        if (!Number.isFinite(v))
            throw Error('canonical JSON has no NaN or Infinity');
        return JSON.stringify(v);
    }
    if (Array.isArray(v))
        return `[${v.map(canonical).join(',')}]`;
    if (typeof v === 'object')
        return `{${Object.keys(v).filter(k => v[k] !== undefined).sort().map(k => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}`;
    throw Error(`canonical JSON cannot hold a ${typeof v}`);
}
// RFC 9162 (Certificate Transparency 2.0) Merkle trees: domain-separated leaves and nodes, any number of leaves.
export const leafHash = data => sha256(concat(Uint8Array.of(0), bytesOf(data)));
const nodeHash = (l, r) => sha256(concat(Uint8Array.of(1), l, r));
const split = n => { let k = 1; while (k * 2 < n)
    k *= 2; return k; };
/** The root over leaf hashes (Uint8Array[]); the empty tree's root is SHA-256 of nothing. */
export async function merkleRoot(leaves) {
    if (!leaves.length)
        return sha256(new Uint8Array());
    if (leaves.length === 1)
        return leaves[0];
    const k = split(leaves.length);
    return nodeHash(await merkleRoot(leaves.slice(0, k)), await merkleRoot(leaves.slice(k)));
}
/** The inclusion path of leaf m among `leaves` (leaf hashes), sibling hashes from the bottom up. */
export async function merklePath(m, leaves) {
    if (!(m >= 0 && m < leaves.length))
        throw Error(`leaf ${m} is not in a tree of ${leaves.length}`);
    if (leaves.length === 1)
        return [];
    const k = split(leaves.length);
    return m < k ? [...await merklePath(m, leaves.slice(0, k)), await merkleRoot(leaves.slice(k))] : [...await merklePath(m - k, leaves.slice(k)), await merkleRoot(leaves.slice(0, k))];
}
/** Whether `leaf` (a leaf hash) is leaf m of a tree of n leaves with this root (RFC 9162 § 2.1.3.2). */
export async function verifyMerklePath(leaf, m, n, path, root) {
    if (!(m >= 0 && m < n))
        return false;
    let fn = m, sn = n - 1, r = leaf;
    for (const p of path) {
        if (sn === 0)
            return false;
        if (fn % 2 === 1 || fn === sn) {
            r = await nodeHash(p, r);
            if (fn % 2 === 0)
                while (fn % 2 === 0 && fn !== 0) {
                    fn >>= 1;
                    sn >>= 1;
                }
        }
        else
            r = await nodeHash(r, p);
        fn >>= 1;
        sn >>= 1;
    }
    return sn === 0 && hex(r) === hex(root);
}
/** The chunk leaves of a media file's bytes [from, to): fixed chunks counted from `from`, the last one short. */
export async function mediaLeaves(bytes, from, to, chunk = MEDIA_CHUNK) {
    const out = [];
    for (let i = from; i < to; i += chunk)
        out.push(await leafHash(bytes.subarray(i, Math.min(i + chunk, to))));
    return out;
}
/** The key id a seal names: `sha256:<hex of the key's SubjectPublicKeyInfo DER>`. */
export const keyId = async (spki) => `sha256:${hex(await sha256(spki))}`;
export async function importKey(alg, spki) {
    const a = ALGS[alg];
    if (!a)
        throw Error(`unknown signature algorithm ${alg}`);
    return subtle().importKey('spki', spki, a.importAs, false, ['verify']);
}
export async function verifySignature(alg, spki, sig, message) {
    const a = ALGS[alg];
    if (!a || sig.length !== a.sigBytes)
        return false;
    try {
        return await subtle().verify(a.verifyAs, await importKey(alg, spki), sig, bytesOf(message));
    }
    catch {
        return false;
    }
}
/** What a seal's signature covers: the domain, then the canonical record without `seal.sig`. */
export function sealMessage(record) {
    const { sig: _sig, ...seal } = record.seal;
    return SEAL_DOMAIN + canonical({ ...record, seal });
}
const BLOCK = /^[a-z0-9]+:[a-z0-9-]+$/;
const CLOCKS = ['gnss', 'rtc', 'ntp', 'host', 'none'];
/** The shape of a seal record (not its truth). */
export function validateSeal(r) {
    const s = r?.seal;
    if (r?.kind !== 'seal' || !s || typeof s !== 'object')
        throw Error('not a seal record');
    if (!ALGS[s.alg])
        throw Error(`seal ${r.seq}: unknown alg ${s.alg}`);
    if (!/^sha256:[0-9a-f]{64}$/.test(s.key ?? ''))
        throw Error(`seal ${r.seq}: key must be sha256:<hex of its SubjectPublicKeyInfo>`);
    if (!Number.isInteger(s.counter) || s.counter < 0)
        throw Error(`seal ${r.seq}: counter must be a non-negative integer`);
    if (s.prev !== null && !HEX.test(s.prev ?? ''))
        throw Error(`seal ${r.seq}: prev must be the previous seal line's sha256, or null for the first`);
    if (!HEX.test(s.root ?? ''))
        throw Error(`seal ${r.seq}: root must be a sha256`);
    if (!Number.isInteger(s.from) || !Number.isInteger(s.to) || s.from < 1 || s.to < s.from - 1 || s.to >= r.seq)
        throw Error(`seal ${r.seq}: from..to must be the seqs before it (to = from - 1 when it covers none)`);
    if (s.media !== undefined && (typeof s.media.file !== 'string' || !Number.isInteger(s.media.from) || !Number.isInteger(s.media.to) || s.media.from < 0 || s.media.to < s.media.from || !HEX.test(s.media.root ?? '') || (s.media.chunk !== undefined && !(Number.isInteger(s.media.chunk) && s.media.chunk > 0))))
        throw Error(`seal ${r.seq}: media must be { file, from, to, root, chunk? }`);
    if (s.block !== undefined && (!BLOCK.test(s.block?.chain ?? '') || !Number.isInteger(s.block.slot) || typeof s.block.hash !== 'string' || !s.block.hash))
        throw Error(`seal ${r.seq}: block must be { chain: <family>:<network>, slot, hash }`);
    if (s.log !== undefined && (!s.log || typeof s.log !== 'object' || Object.keys(s.log).length !== 2 || !Number.isInteger(s.log.seq) || s.log.seq < 1 || !HEX.test(s.log.head ?? '')))
        throw Error(`seal ${r.seq}: log must be { seq, head } (the contract log's head: its seq and its hash, lowercase hex)`);
    if (s.clock !== undefined && !CLOCKS.includes(s.clock))
        throw Error(`seal ${r.seq}: clock must be one of ${CLOCKS.join(', ')}`);
    if (s.chain !== undefined && (!Array.isArray(s.chain) || !s.chain.length || !s.chain.every(c => typeof c === 'string')))
        throw Error(`seal ${r.seq}: chain must be the signer's certificates (base64 DER), leaf first`);
    if (s.spki !== undefined && typeof s.spki !== 'string')
        throw Error(`seal ${r.seq}: spki must be base64 DER`);
    // What the device declares at sealing (firmware, boot, tamper envelope …): signed, so not forged in transit; a claim.
    if (s.status !== undefined && (!s.status || typeof s.status !== 'object' || Array.isArray(s.status) || !Object.values(s.status).every(v => ['string', 'number', 'boolean'].includes(typeof v))))
        throw Error(`seal ${r.seq}: status must be an object of plain values`);
    if (typeof s.sig !== 'string')
        throw Error(`seal ${r.seq}: sig required`);
    return r;
}
/**
 * An ERASED record (docs/integrity.md § erasing one record). A seal's Merkle tree commits to each line by its leaf hash
 * (RFC 9162: SHA-256 of 0x00 and the line's bytes), never by the bytes themselves. So a line can be replaced in place
 * by a marker that keeps its `seq`, its `hlc` and that leaf hash: the root, the seal chain and every other line's
 * Merkle path still verify, and the bytes of the erased line are gone. A marker has exactly these keys.
 */
export const isErased = r => !!r && typeof r === 'object' && HEX.test(r.erased ?? '') && Number.isInteger(r.seq) && r.seq >= 1 && Object.keys(r).every(k => k === 'seq' || k === 'hlc' || k === 'erased');
/** The marker that replaces a record's line. A seal is never erased (it holds no content), nor a marker twice. */
export async function erasedLine(line) {
    const r = JSON.parse(line);
    if (isErased(r))
        return line;
    if (r?.kind === 'seal')
        throw Error(`seq ${r.seq} is a seal: a seal is never erased`);
    if (!Number.isInteger(r?.seq) || r.seq < 1)
        throw Error('not a record line');
    return JSON.stringify({ seq: r.seq, ...(typeof r.hlc === 'string' ? { hlc: r.hlc } : {}), erased: hex(await leafHash(line)) });
}
/** A line's leaf in its seal's tree: the hash of its bytes, or the hash an erased marker kept. */
export const lineLeaf = (line, rec) => isErased(rec) ? Promise.resolve(unhex(rec.erased)) : leafHash(line);
/** The lines of a records.jsonl, each with its exact bytes and its parsed record (null if it does not parse). */
export function lines(text) {
    const out = [];
    let at = 0;
    for (const line of text.split('\n')) {
        if (line.length) {
            let rec = null;
            try {
                rec = JSON.parse(line);
            }
            catch { /* reported by the verifier */ }
            out.push({ line, rec, offset: at });
        }
        at += enc.encode(line).length + 1;
    }
    return out;
}
/**
 * One seal line from its parts: what a sealer emits, and what a recorder that keeps its state elsewhere (the cloud
 * recorder, between Durable Object wakes) builds from the leaf hashes it kept. `leaves` are hex leaf hashes of the lines
 * `from`..`to`. → { line, hash } (the line's sha256: the next seal's prev).
 */
export async function sealLine({ t, seq, hlc: clockValue, src = 'device', alg, key, counter, prev = null, from, leaves, media, block, log, clock = 'host', status, chain, spki, sign }) {
    const to = leaves.length ? from + leaves.length - 1 : seq - 1;
    const body = { t, seq, ...(clockValue ? { hlc: clockValue } : {}), src, kind: 'seal', seal: { alg, key, counter, prev, from: leaves.length ? from : seq, to, root: hex(await merkleRoot(leaves.map(l => typeof l === 'string' ? unhex(l) : l))), ...(media ? { media } : {}), ...(block ? { block } : {}), ...(log ? { log } : {}), clock, ...(status ? { status } : {}), ...(chain ? { chain } : {}), ...(!chain && spki ? { spki: typeof spki === 'string' ? spki : b64u(spki) } : {}) } };
    const sig = await sign(enc.encode(sealMessage({ ...body, seal: { ...body.seal, sig: '' } })));
    const line = JSON.stringify({ ...body, seal: { ...body.seal, sig: b64u(sig) } });
    return { line, hash: hex(await sha256(line)) };
}
/**
 * A sealer: what a device or a host runs as it records. `sign(bytes)` is the key (a secure element, a phone keystore,
 * WebCrypto); the sealer keeps the Merkle leaves since the last seal and the previous seal's hash. The caller writes
 * every line it returns, in order, verbatim.
 */
export function sealer({ alg, key, spki, chain, sign, counter = 0, prev = null, clock = 'host', chunk = MEDIA_CHUNK, status = null }) {
    if (!ALGS[alg])
        throw Error(`unknown signature algorithm ${alg}`);
    let pending = [], first = null, media = null, announced = false;
    return {
        /** Record a non-seal line (a JSON-serialised record) and return it unchanged. */
        async line(line, seq) {
            if (first === null)
                first = seq;
            pending.push({ seq, leaf: await leafHash(line) });
            return line;
        },
        /** Bytes appended to the stream's media file at `offset`. */
        async media(file, offset, bytes) {
            media ??= { file, from: offset, to: offset, leaves: [], tail: new Uint8Array() };
            if (media.file !== file || offset !== media.to)
                throw Error(`media must grow ${media.file} from ${media.to}`);
            let buf = concat(media.tail, bytesOf(bytes));
            let i = 0;
            for (; buf.length - i >= chunk; i += chunk)
                media.leaves.push(await leafHash(buf.subarray(i, i + chunk)));
            media.tail = buf.slice(i);
            media.to += bytes.length;
        },
        /** The seal line for everything since the last seal. `seq` is the seal's own; `block` a recent block, `log` the contract log's head. */
        async seal(args) {
            const { line, commit } = await this.prepare(args);
            commit();
            return line;
        },
        /**
         * The same seal, signed but not taken: the sealer's state is unchanged until `commit()`. → { line, covers, commit }.
         * A recorder that must seal in one synchronous step (a page closing) signs ahead and commits at that step, only if
         * nothing was added since (`covers` is the count of lines and media bytes it signed over, = `pendingCount()`).
         */
        async prepare({ t, seq, hlc: clockValue, block, log, src = 'device' }) {
            const covered = pending.map(p => p.seq);
            if (covered.some((s, i) => i && s !== covered[i - 1] + 1))
                throw Error('a seal covers consecutive seqs');
            const from = first ?? seq, to = covered.length ? covered.at(-1) : from - 1;
            if (covered.length && to >= seq)
                throw Error('a seal comes after what it covers');
            let m;
            if (media && media.to > media.from) {
                const leaves = media.tail.length ? [...media.leaves, await leafHash(media.tail)] : media.leaves;
                m = { file: media.file, from: media.from, to: media.to, root: hex(await merkleRoot(leaves)), ...(chunk !== MEDIA_CHUNK ? { chunk } : {}) };
            }
            const body = { t, seq, ...(clockValue ? { hlc: clockValue } : {}), src, kind: 'seal', seal: { alg, key, counter, prev, from, to, root: hex(await merkleRoot(pending.map(p => p.leaf))), ...(m ? { media: m } : {}), ...(block ? { block } : {}), ...(log ? { log } : {}), clock, ...(status ? { status: typeof status === 'function' ? status() : status } : {}), ...(!announced && chain ? { chain } : {}), ...(!announced && !chain && spki ? { spki: b64u(spki) } : {}) } };
            const sig = await sign(enc.encode(sealMessage({ ...body, seal: { ...body.seal, sig: '' } })));
            const line = JSON.stringify({ ...body, seal: { ...body.seal, sig: b64u(sig) } });
            const hash = hex(await sha256(line)), covers = pending.length + (media ? media.to - media.from : 0), snapshot = { pending, media };
            return { line, covers, commit() {
                if (pending !== snapshot.pending || media !== snapshot.media || pending.length + (media ? media.to - media.from : 0) !== covers)
                    throw Error('lines were added after this seal was signed');
                announced = true;
                counter++;
                prev = hash;
                pending = [];
                first = null;
                if (media)
                    media = { file: media.file, from: media.to, to: media.to, leaves: [], tail: new Uint8Array() };
            } };
        },
        get state() { return { counter, prev }; },
        /** How many lines and media bytes wait for a seal (0: a seal now would cover nothing). */
        pendingCount() { return pending.length + (media ? media.to - media.from : 0); },
    };
}
/**
 * Verify a stream's seals: every seal's signature over exactly the lines (and media bytes) it names, the chain of seals
 * by hash, the counter, contiguity. `keys` resolves a key id to { spki, alg?, identity? } (from a certificate chain the
 * seal announced, or a key the caller trusts); the caller decides what an identity is worth (certs.js).
 *
 * A stream's seals form one or more chains, one per key in turn (docs/integrity.md § one key, one chain). A seal under
 * another key than the seal before it starts a new chain: it names no seal of this file as its prev, and the verifier
 * checks it on its own. Nothing proves that the new key follows the one before it, so the two chains are two writers'
 * evidence, never one. A seal under another key that names the seal before it as its prev claims a succession that
 * nothing proves, and is a problem.
 *
 * → { seals: [{ seq, t, key, chain, counter, from, to, media?, block?, log?, clock, line, hash }], covered: Map<seq, seal seq>,
 *     chains: [{ key, identity, seals: [seal seq], valid }] (in file order), unsealed: [seq] (lines after the last seal or
 *     not covered), erased: [seq] (markers: the seal still covers them), problems: [{ seq?, line?, message }] }
 * A problem is never repaired; anything after a broken seal is reported as not covered by a valid seal, until a new
 * chain starts.
 */
export async function verifySeals(text, { media = null, keys = async () => null } = {}) {
    const all = lines(text), problems = [], seals = [], chains = [], covered = new Map(), erased = [];
    const announced = new Map(), seen = new Set(), coveredAt = new Set();
    let prevHash = null, lastCounter = null, pending = [], broken = false, mediaAt = null;
    for (const [i, l] of all.entries()) {
        const r = l.rec;
        if (!r) {
            // A torn line (a host stopped inside a write) is a problem of its own. No seal covers it and no seal is
            // broken by it: a sealed line changed to this breaks its seal below, since that seal's seqs are then short.
            problems.push({ line: i + 1, message: 'line is not JSON' });
            continue;
        }
        if (r.kind !== 'seal') {
            if (seen.has(r.seq))
                problems.push({ seq: r.seq, line: i + 1, message: `line ${i + 1} repeats seq ${r.seq}` });
            seen.add(r.seq);
            pending.push({ seq: r.seq, at: i, leaf: await lineLeaf(l.line, r) });
            if (isErased(r))
                erased.push(r.seq);
            continue;
        }
        try {
            validateSeal(r);
        }
        catch (e) {
            problems.push({ seq: r.seq, line: i + 1, message: e.message });
            broken = true;
            pending = [];
            continue;
        }
        const s = r.seal, hash = hex(await sha256(l.line));
        const fail = message => { problems.push({ seq: r.seq, line: i + 1, message }); broken = true; };
        // One key, one chain: a certificate says who holds a key, never which key replaced it, so a key change proves no
        // continuity. It starts a chain of its own, checked from here as a stream's first seal is; a seal that chains
        // onto another key's seal claims what nothing proves (docs/integrity.md § one key, one chain).
        const writer = chains.at(-1)?.key;
        if (writer !== s.key) {
            broken = false;
            lastCounter = null;
            chains.push({ key: s.key, identity: null, seals: [], valid: true });
            if (writer !== undefined && s.prev !== null && s.prev === prevHash)
                fail(`seal ${r.seq}: key ${s.key} continues the chain of key ${writer}, and nothing proves that succession (a new key starts its own chain: prev null)`);
        }
        const chain = chains.at(-1);
        if (s.chain || s.spki)
            announced.set(s.key, s.chain ? { chain: s.chain.map(unb64) } : { spki: unb64(s.spki) });
        const k = await keys(s.key, announced.get(s.key) ?? null);
        const a = announced.get(s.key);
        let spki = k?.spki ?? a?.spki ?? null;
        if (!spki && a?.chain)
            try {
                spki = certSpki(a.chain[0]);
            }
            catch { /* reported below as an unknown key */ }
        if (!spki)
            fail(`seal ${r.seq}: key ${s.key} is not known`);
        else if (await keyId(spki) !== s.key)
            fail(`seal ${r.seq}: the key does not match its id`);
        else if (!await verifySignature(s.alg, spki, unb64(s.sig), sealMessage(r)))
            fail(`seal ${r.seq}: the signature does not verify`);
        // A chain's first seal may chain to the key's last seal elsewhere (a device keeps one chain across streams).
        if (chain.seals.length && s.prev !== prevHash)
            fail(`seal ${r.seq}: prev does not chain to the seal before it`);
        if (lastCounter !== null && s.counter <= lastCounter)
            fail(`seal ${r.seq}: counter ${s.counter} does not increase`);
        const seqs = pending.map(p => p.seq);
        if (seqs.length !== s.to - s.from + 1 || seqs.some((q, j) => q !== s.from + j))
            fail(`seal ${r.seq}: it names seqs ${s.from}..${s.to} but the lines since the last seal are ${seqs.length ? `${seqs[0]}..${seqs.at(-1)}` : 'none'}`);
        else if (hex(await merkleRoot(pending.map(p => p.leaf))) !== s.root)
            fail(`seal ${r.seq}: the records' root does not match (a line was changed, dropped, added or reordered)`);
        if (s.media) {
            if (!media)
                fail(`seal ${r.seq}: it seals ${s.media.file} but no media was given`);
            else if (s.media.file !== media.file)
                fail(`seal ${r.seq}: it seals ${s.media.file}, not ${media.file}`);
            else if (mediaAt !== null && s.media.from !== mediaAt)
                fail(`seal ${r.seq}: media from ${s.media.from} leaves a gap after ${mediaAt}`);
            else if (s.media.to > media.bytes.length)
                fail(`seal ${r.seq}: the media file is shorter than the seal (${media.bytes.length} < ${s.media.to})`);
            else if (hex(await merkleRoot(await mediaLeaves(media.bytes, s.media.from, s.media.to, s.media.chunk ?? MEDIA_CHUNK))) !== s.media.root)
                fail(`seal ${r.seq}: the media bytes ${s.media.from}..${s.media.to} do not match`);
            mediaAt = s.media.to;
        }
        const ok = !broken;
        if (ok)
            for (const q of seqs)
                covered.set(q, r.seq);
        if (ok)
            for (const p of pending)
                coveredAt.add(p.at);
        chain.seals.push(r.seq);
        chain.identity ??= k?.identity ?? null;
        chain.valid &&= ok;
        seals.push({ seq: r.seq, at: i + 1, t: r.t, key: s.key, chain: chains.length - 1, alg: s.alg, counter: s.counter, from: s.from, to: s.to, ...(s.media ? { media: s.media } : {}), ...(s.block ? { block: s.block } : {}), ...(s.log ? { log: s.log } : {}), clock: s.clock ?? 'none', identity: k?.identity ?? null, line: l.line, hash, valid: ok });
        lastCounter = s.counter;
        prevHash = hash;
        pending = [];
    }
    // Per line, not per seq: a forged line that repeats a sealed seq is still after the seal.
    const unsealed = all.flatMap((l, i) => l.rec && l.rec.kind !== 'seal' && !coveredAt.has(i) ? [l.rec.seq] : []);
    return { seals, chains, covered, unsealed, erased, mediaSealedTo: mediaAt, problems };
}
/**
 * A sample's proof: the record line, its index among the lines its seal covers, the Merkle path, and the seal line.
 * What evidence carries so a verifier needs neither the whole stream nor trust in who sent it.
 */
export async function sampleProof(text, seq) {
    const all = lines(text);
    let group = [];
    for (const l of all) {
        if (!l.rec)
            continue;
        if (l.rec.kind !== 'seal') {
            group.push(l);
            continue;
        }
        const i = group.findIndex(g => g.rec.seq === seq && !isErased(g.rec));
        if (i >= 0) {
            const leaves = await Promise.all(group.map(g => lineLeaf(g.line, g.rec)));
            return { line: group[i].line, index: i, size: group.length, path: (await merklePath(i, leaves)).map(hex), seal: l.line };
        }
        group = [];
    }
    return null;
}
/** Whether a sample proof holds: the line is in the seal's root (signature checked separately, by verifySealLine). */
export async function verifySampleProof(p) {
    let seal;
    try {
        seal = validateSeal(JSON.parse(p.seal));
    }
    catch {
        return false;
    }
    const rec = JSON.parse(p.line);
    if (rec.seq !== seal.seal.from + p.index || p.size !== seal.seal.to - seal.seal.from + 1)
        return false;
    return verifyMerklePath(await leafHash(p.line), p.index, p.size, p.path.map(unhex), unhex(seal.seal.root));
}
/** A media chunk's proof under a seal: the chunk's bytes are leaf `index` of the seal's media root. */
export async function mediaProof(bytes, sealRecord, from, to) {
    const m = sealRecord.seal.media, chunk = m.chunk ?? MEDIA_CHUNK;
    if (!m || from < m.from || to > m.to || from >= to)
        throw Error('the range is not inside the seal');
    const leaves = await mediaLeaves(bytes, m.from, m.to, chunk);
    const first = Math.floor((from - m.from) / chunk), last = Math.floor((to - 1 - m.from) / chunk);
    const chunks = [];
    for (let i = first; i <= last; i++)
        chunks.push({ index: i, path: (await merklePath(i, leaves)).map(hex) });
    return { from: m.from + first * chunk, to: Math.min(m.to, m.from + (last + 1) * chunk), size: leaves.length, chunks };
}
/** Whether `bytes` (the chunks a mediaProof names, concatenated) are in the seal's media root. */
export async function verifyMediaProof(bytes, sealRecord, proof) {
    const m = sealRecord.seal.media, chunk = m?.chunk ?? MEDIA_CHUNK;
    if (!m || bytes.length !== proof.to - proof.from)
        return false;
    for (const [j, c] of proof.chunks.entries()) {
        const start = j * chunk, piece = bytes.subarray(start, Math.min(start + chunk, bytes.length));
        if (!await verifyMerklePath(await leafHash(piece), c.index, proof.size, c.path.map(unhex), unhex(m.root)))
            return false;
    }
    return true;
}
/** One seal line on its own: shape, key id and signature. → the parsed record, or throws with why not. */
export async function verifySealLine(line, spki) {
    const r = validateSeal(JSON.parse(line));
    if (await keyId(spki) !== r.seal.key)
        throw Error('the key does not match the seal');
    if (!await verifySignature(r.seal.alg, spki, unb64(r.seal.sig), sealMessage(r)))
        throw Error('the seal signature does not verify');
    return r;
}
/**
 * Whether a device's next group (the lines since its last seal, the media bytes it appended since, and the seal line)
 * extends a stream file as it stands, so the file still verifies once the group is appended. A recorder checks this
 * before it keeps a group, because it cannot repair one. `after` is where the file stands: its last seq, its last
 * seal's hash and counter (null: none yet), the key of that seal (null: none yet), the keys its seals announced
 * ({ id: base64 SPKI }), and its media file. A seal under another key starts a new chain (a reflashed unit's key): it
 * must not name the file's last seal as its prev, and its counter starts anew.
 * → { ok: true, record, hash, key, spki } (spki: base64, when the seal announced it), or { ok: false, reason }.
 */
/**
 * Where a sealed stream's chain stands after `lines` (its records.jsonl, in order), for the next group its device sends
 * (checkSealGroup `after`, less the media file): the last seq, the last seal's hash and counter, the key of its last
 * chain, the keys its seals announced.
 */
export async function chainStands(lines) {
    let seq = 0, prev = null, counter = null, key = null;
    const keys = {};
    for (const line of lines) {
        let r;
        try {
            r = JSON.parse(line);
        }
        catch {
            continue;
        }
        if (Number.isInteger(r?.seq))
            seq = r.seq;
        if (r?.kind !== 'seal')
            continue;
        prev = hex(await sha256(line));
        counter = r.seal.counter;
        key = r.seal.key;
        const spki = r.seal.spki ? unb64(r.seal.spki) : r.seal.chain ? certSpki(unb64(r.seal.chain[0])) : null;
        if (spki)
            keys[r.seal.key] = b64u(spki);
    }
    return { seq, prev, counter, key, keys };
}
export async function checkSealGroup({ lines: group, media = null, seal, after }) {
    const no = reason => ({ ok: false, reason });
    let r;
    try {
        r = validateSeal(JSON.parse(seal));
    }
    catch (e) {
        return no(`the seal does not parse: ${e.message}`);
    }
    const s = r.seal;
    if (!(r.seq > after.seq))
        return no(`seal ${r.seq} does not follow seq ${after.seq}`);
    const recs = [];
    for (const l of group) {
        let x;
        try {
            x = JSON.parse(l);
        }
        catch {
            return no('a line is not JSON');
        }
        if (x?.kind === 'seal')
            return no('a seal among the lines it covers');
        recs.push(x);
    }
    if (recs.length !== s.to - s.from + 1 || recs.some((x, j) => x.seq !== s.from + j))
        return no(`seal ${r.seq} names seqs ${s.from}..${s.to} but the lines held are ${recs.length ? `${recs[0].seq}..${recs.at(-1).seq}` : 'none'}`);
    if (recs.length && !(s.from > after.seq))
        return no(`seq ${s.from} does not follow seq ${after.seq}`);
    if (hex(await merkleRoot(await Promise.all(group.map(leafHash)))) !== s.root)
        return no(`seal ${r.seq}: the records' root does not match the lines held`);
    // Another key than the file's last seal starts a chain of its own (verifySeals): it names none of the file's seals.
    const newChain = !!after.key && s.key !== after.key;
    if (newChain && after.prev !== null && s.prev === after.prev)
        return no(`seal ${r.seq}: key ${s.key} continues the chain of key ${after.key}, and nothing proves that succession (a new key starts its own chain: prev null)`);
    if (!newChain && after.prev !== null && s.prev !== after.prev)
        return no(`seal ${r.seq}: prev does not chain to the file's last seal`);
    if (!newChain && after.counter !== null && !(s.counter > after.counter))
        return no(`seal ${r.seq}: counter ${s.counter} does not increase`);
    let spki = null, announced = null;
    try {
        if (s.spki)
            spki = unb64(s.spki);
        else if (s.chain)
            spki = certSpki(unb64(s.chain[0]));
        if (spki)
            announced = b64u(spki);
        else if (after.keys?.[s.key])
            spki = unb64(after.keys[s.key]);
    }
    catch {
        return no(`seal ${r.seq}: its key announcement does not parse`);
    }
    if (!spki)
        return no(`seal ${r.seq}: key ${s.key} is not known (announce it)`);
    if (await keyId(spki) !== s.key)
        return no(`seal ${r.seq}: the key does not match its id`);
    if (!await verifySignature(s.alg, spki, unb64(s.sig), sealMessage(r)))
        return no(`seal ${r.seq}: the signature does not verify`);
    const bytes = media ?? new Uint8Array(0);
    if (s.media) {
        if (!after.media)
            return no(`seal ${r.seq}: it seals ${s.media.file} but the stream has no media file`);
        if (s.media.file !== after.media.file)
            return no(`seal ${r.seq}: it seals ${s.media.file}, not ${after.media.file}`);
        if (s.media.from !== after.media.bytes)
            return no(`seal ${r.seq}: media from ${s.media.from}, but the file holds ${after.media.bytes} bytes`);
        if (s.media.to - s.media.from !== bytes.length)
            return no(`seal ${r.seq}: it seals ${s.media.to - s.media.from} media bytes, ${bytes.length} held`);
        if (hex(await merkleRoot(await mediaLeaves(bytes, 0, bytes.length, s.media.chunk ?? MEDIA_CHUNK))) !== s.media.root)
            return no(`seal ${r.seq}: the media bytes held do not match`);
    }
    else if (bytes.length)
        return no(`seal ${r.seq}: ${bytes.length} media bytes held, and the seal covers none`);
    return { ok: true, record: r, hash: hex(await sha256(seal)), key: s.key, spki: announced };
}
