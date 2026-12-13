/**
 * C2PA Content Credentials (spec.c2pa.org, 2.x): what Leica, Sony, Nikon, Canon, Google Pixel and others sign media
 * with. Reads the manifest store from a JPEG (APP11), PNG (caBX) or ISO BMFF file (MP4/MOV/HEIF: the C2PA uuid box),
 * verifies the active manifest's COSE signature, every assertion's hash, the hard binding to the asset's bytes, and the
 * signer's chain to a trust store (certs.js). → facts, never a grade: what was signed, by whom, when, over which bytes.
 * Pure: WebCrypto only.
 */
import * as cbor from './cbor.js';
import { certificates, verifyIdentity, parseCertificate, ecdsaDer, identityFacts, importableSpki } from './certs.js';
import { verifyTimestampToken } from './cms.js';
import { hex, sha256 } from './seals.js';
import { bmffBinding } from './c2pa-bmff.js';
const td = new TextDecoder();
const subtle = () => globalThis.crypto.subtle;
const C2PA_UUID = '6332706100110010800000aa00389b71';
// JUMBF (ISO/IEC 19566-5) boxes.
function boxes(buf, from = 0, to = buf.length) {
    const out = [];
    const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    for (let i = from; i + 8 <= to;) {
        let size = dv.getUint32(i), body = i + 8;
        const type = td.decode(buf.subarray(i + 4, i + 8));
        if (size === 1) {
            size = Number(dv.getBigUint64(i + 8));
            body = i + 16;
        }
        else if (size === 0)
            size = to - i;
        if (size < body - i || i + size > to)
            throw Error(`JUMBF: box ${type} runs past its parent`);
        out.push({ type, start: i, body, end: i + size });
        i += size;
    }
    return out;
}
function superbox(buf, box) {
    const kids = boxes(buf, box.body, box.end);
    const d = kids[0];
    if (d?.type !== 'jumd')
        throw Error('JUMBF: a superbox must start with its description');
    const v = buf.subarray(d.body, d.end);
    const uuid = hex(v.subarray(0, 16)), toggles = v[16];
    let i = 17, label = null;
    if (toggles & 2) {
        const z = v.indexOf(0, i);
        label = td.decode(v.subarray(i, z));
        i = z + 1;
    }
    return { uuid, label, box, contents: kids.slice(1).map(k => k.type === 'jumb' ? superbox(buf, k) : k) };
}
/** The manifest store's bytes (a JUMBF superbox) inside an asset, and the byte ranges it occupies. */
export function findManifestStore(asset) {
    const b = asset instanceof Uint8Array ? asset : new Uint8Array(asset);
    if (b[0] === 0xff && b[1] === 0xd8)
        return jpegStore(b);
    if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47)
        return pngStore(b);
    if (td.decode(b.subarray(4, 8)) === 'ftyp')
        return bmffStore(b);
    return null;
}
function jpegStore(b) {
    const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    const parts = new Map();
    for (let i = 2; i + 4 <= b.length;) {
        if (b[i] !== 0xff)
            break;
        const marker = b[i + 1];
        if (marker === 0xda || marker === 0xd9)
            break;
        if (marker >= 0xd0 && marker <= 0xd7 || marker === 0x01) {
            i += 2;
            continue;
        }
        const len = dv.getUint16(i + 2);
        if (marker === 0xeb && b[i + 4] === 0x4a && b[i + 5] === 0x50) {
            const en = dv.getUint16(i + 6), z = dv.getUint32(i + 8);
            const data = b.subarray(i + 12, i + 2 + len);
            const p = parts.get(en) ?? { chunks: [], ranges: [] };
            // Every packet repeats the box's LBox and TBox; the first keeps them, the rest drop them.
            p.chunks.push({ z, data: p.chunks.length ? data.subarray(8) : data });
            p.ranges.push({ start: i, length: len + 2 });
            parts.set(en, p);
        }
        i += 2 + len;
    }
    for (const p of parts.values()) {
        const data = concat(p.chunks.sort((a, c) => a.z - c.z).map(c => c.data));
        const top = boxes(data)[0];
        if (top?.type === 'jumb' && superbox(data, top).uuid === C2PA_UUID)
            return { bytes: data, ranges: p.ranges };
    }
    return null;
}
function pngStore(b) {
    const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    for (let i = 8; i + 12 <= b.length;) {
        const len = dv.getUint32(i), type = td.decode(b.subarray(i + 4, i + 8));
        if (type === 'caBX')
            return { bytes: b.subarray(i + 8, i + 8 + len), ranges: [{ start: i, length: len + 12 }] };
        i += 12 + len;
    }
    return null;
}
const BMFF_C2PA_UUID = 'd8fec3d61b0e483c92975828877ec481';
function bmffStore(b) {
    for (const box of isoBoxes(b, 0, b.length)) {
        if (box.type === 'uuid' && hex(b.subarray(box.body, box.body + 16)) === BMFF_C2PA_UUID) {
            // uuid ‖ version+flags (4) ‖ purpose (null-terminated) ‖ merkle offset (8) ‖ manifest store
            let i = box.body + 20;
            const z = b.indexOf(0, i);
            const purpose = td.decode(b.subarray(i, z));
            i = z + 1;
            if (purpose !== 'manifest')
                continue;
            i += 8;
            return { bytes: b.subarray(i, box.end), ranges: [{ start: box.start, length: box.end - box.start }], bmff: true };
        }
    }
    return null;
}
function isoBoxes(b, from, to) {
    const dv = new DataView(b.buffer, b.byteOffset, b.byteLength), out = [];
    for (let i = from; i + 8 <= to;) {
        let size = dv.getUint32(i), body = i + 8;
        const type = td.decode(b.subarray(i + 4, i + 8));
        if (size === 1) {
            size = Number(dv.getBigUint64(i + 8));
            body = i + 16;
        }
        else if (size === 0)
            size = to - i;
        if (size < 8 || i + size > to)
            break;
        out.push({ type, start: i, body, end: i + size });
        i += size;
    }
    return out;
}
const concat = parts => { const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let o = 0; for (const p of parts) {
    out.set(p, o);
    o += p.length;
} return out; };
const HASH = { sha256: 'SHA-256', sha384: 'SHA-384', sha512: 'SHA-512' };
const digest = async (alg, bytes) => new Uint8Array(await subtle().digest(HASH[alg] ?? 'SHA-256', bytes));
const COSE_ALG = { [-7]: { name: 'ECDSA', hash: 'SHA-256', curve: 'P-256', width: 32 }, [-35]: { name: 'ECDSA', hash: 'SHA-384', curve: 'P-384', width: 48 }, [-36]: { name: 'ECDSA', hash: 'SHA-512', curve: 'P-521', width: 66 }, [-37]: { name: 'RSA-PSS', hash: 'SHA-256', saltLength: 32 }, [-38]: { name: 'RSA-PSS', hash: 'SHA-384', saltLength: 48 }, [-39]: { name: 'RSA-PSS', hash: 'SHA-512', saltLength: 64 }, [-8]: { name: 'Ed25519' } };
const COSE_NAME = { [-7]: 'ES256', [-35]: 'ES384', [-36]: 'ES512', [-37]: 'PS256', [-38]: 'PS384', [-39]: 'PS512', [-8]: 'Ed25519' };
async function coseVerify(alg, spkiIn, signature, data) {
    const a = COSE_ALG[alg], spki = importableSpki(spkiIn);
    if (!a)
        return false;
    try {
        if (a.name === 'ECDSA') {
            const k = await subtle().importKey('spki', spki, { name: 'ECDSA', namedCurve: a.curve }, false, ['verify']);
            return await subtle().verify({ name: 'ECDSA', hash: a.hash }, k, signature, data);
        }
        if (a.name === 'RSA-PSS') {
            const k = await subtle().importKey('spki', spki, { name: 'RSA-PSS', hash: a.hash }, false, ['verify']);
            return await subtle().verify({ name: 'RSA-PSS', saltLength: a.saltLength }, k, signature, data);
        }
        const k = await subtle().importKey('spki', spki, { name: 'Ed25519' }, false, ['verify']);
        return await subtle().verify({ name: 'Ed25519' }, k, signature, data);
    }
    catch {
        return false;
    }
}
/** Read a manifest store: manifests in order, each with its claim, signature and assertions (bytes kept). */
export function readStore(storeBytes) {
    const top = superbox(storeBytes, boxes(storeBytes)[0]);
    if (top.uuid !== C2PA_UUID)
        throw Error('not a C2PA manifest store');
    return top.contents.filter(c => c.contents).map(m => {
        const find = prefix => m.contents.find(c => c.label === prefix || c.label?.startsWith(`${prefix}.`) && prefix === 'c2pa.claim');
        const claimBox = m.contents.find(c => c.label === 'c2pa.claim.v2') ?? m.contents.find(c => c.label === 'c2pa.claim');
        const sigBox = m.contents.find(c => c.label === 'c2pa.signature');
        const assertionStore = find('c2pa.assertions');
        const cborOf = sb => { const k = sb?.contents?.find(c => c.type === 'cbor'); return k ? storeBytes.subarray(k.body, k.end) : null; };
        const assertions = (assertionStore?.contents ?? []).filter(a => a.contents).map(a => {
            const content = a.contents[0];
            return { label: a.label, box: a.box, contentType: content?.type, bytes: content ? storeBytes.subarray(content.body, content.end) : null };
        });
        return { label: m.label, claimBytes: cborOf(claimBox), claimVersion: claimBox?.label === 'c2pa.claim.v2' ? 2 : 1, signatureBytes: cborOf(sigBox), assertions };
    });
}
/**
 * Verify an asset's C2PA credentials. `store` is a trust store (certs.js) whose sets include c2pa anchors; `allowed` a
 * set of base64 sha256 of end-entity certificates trusted on their own (the interim list); `tsaStore` the time-stamp
 * authorities' anchors; `fragments` the fragment files (bytes, in playback order) of fragmented media whose `asset` is
 * the init segment. → { present, manifest, signer, signedAt, time, alg, assertions, bound, binding, trusted, problems }.
 */
export async function verifyC2pa(asset, { store = null, allowed = new Set(), tsaStore = null, at = Date.now(), fragments = [] } = {}) {
    const b = asset instanceof Uint8Array ? asset : new Uint8Array(asset);
    const found = findManifestStore(b);
    if (!found)
        return { present: false, problems: [] };
    const problems = [];
    let manifests;
    try {
        manifests = readStore(found.bytes);
    }
    catch (e) {
        return { present: true, problems: [e.message] };
    }
    const m = manifests.at(-1);
    if (!m?.claimBytes || !m.signatureBytes)
        return { present: true, problems: ['the active manifest has no claim or no signature'] };
    const claim = cbor.decode(m.claimBytes);
    // COSE_Sign1 = [protected, unprotected, payload (detached: the claim), signature], tag 18.
    let sign1 = cbor.decode(m.signatureBytes);
    if (sign1 instanceof cbor.Tagged)
        sign1 = sign1.value;
    const [protectedBytes, unprotected, , signature] = sign1;
    const prot = protectedBytes.length ? cbor.decode(protectedBytes) : new Map();
    const alg = cbor.get(prot, 1);
    const x5 = cbor.get(prot, 33) ?? cbor.get(unprotected, 33) ?? cbor.get(prot, 'x5chain') ?? cbor.get(unprotected, 'x5chain');
    const chainDer = Array.isArray(x5) ? x5 : x5 ? [x5] : [];
    if (!chainDer.length)
        return { present: true, problems: ['the signature carries no certificate chain'] };
    const chain = chainDer.map(d => parseCertificate(d));
    const toBeSigned = cbor.encode(['Signature1', protectedBytes, new Uint8Array(), m.claimBytes]);
    const sigOk = await coseVerify(alg, chain[0].spki, signature, toBeSigned);
    if (!sigOk)
        problems.push('the claim signature does not verify');
    // Time: a time-stamp token over the signature (sigTst / sigTst2) gives when it was signed; otherwise the claim's own.
    let signedAt = null, timeSource = 'none';
    const tst = cbor.get(unprotected, 'sigTst2') ?? cbor.get(unprotected, 'sigTst');
    const tokens = cbor.get(tst, 'tstTokens') ?? [];
    for (const t of tokens) {
        const token = cbor.get(t, 'val');
        if (!token)
            continue;
        // v2 stamps the signature bytes; v1 stamps a COSE countersignature structure over the claim.
        const imprinted = cbor.get(unprotected, 'sigTst2') ? signature : cbor.encode(['CounterSignature', protectedBytes, new Uint8Array(), m.claimBytes]);
        const r = await verifyTimestampToken(token, imprinted, { store: tsaStore });
        if (r.ok) {
            signedAt = r.time;
            timeSource = r.trusted ? 'tsa' : 'tsa-untrusted';
            break;
        }
        problems.push(`time-stamp token: ${r.problems.join('; ')}`);
    }
    // Every assertion the claim names must hash to what the claim says.
    const refs = [...(cbor.get(claim, 'assertions') ?? []), ...(cbor.get(claim, 'created_assertions') ?? []), ...(cbor.get(claim, 'gathered_assertions') ?? [])];
    const claimAlg = cbor.get(claim, 'alg') ?? 'sha256';
    const byLabel = new Map(m.assertions.map(a => [a.label, a]));
    const assertions = [];
    for (const ref of refs) {
        const url = cbor.get(ref, 'url');
        const label = decodeURIComponent(url.split('/').pop());
        const a = byLabel.get(label);
        if (!a) {
            problems.push(`assertion ${label} is missing`);
            continue;
        }
        // The hash covers the assertion's superbox without its own header (C2PA § 8.3: the jumd and content boxes).
        const h = await digest(cbor.get(ref, 'alg') ?? claimAlg, found.bytes.subarray(a.box.body, a.box.end));
        if (hex(h) !== hex(cbor.get(ref, 'hash')))
            problems.push(`assertion ${label} does not match its hash`);
        assertions.push(label);
    }
    // The hard binding: the asset's bytes, outside the manifest store, hash to what c2pa.hash.data says.
    let bound = false, binding = null;
    const dataHash = m.assertions.find(a => a.label === 'c2pa.hash.data' || a.label?.startsWith('c2pa.hash.data__'));
    const bmffHash = m.assertions.find(a => /^c2pa\.hash\.bmff(\.v[23])?(__\d+)?$/.test(a.label ?? ''));
    if (dataHash) {
        const d = cbor.decode(dataHash.bytes);
        const exclusions = (cbor.get(d, 'exclusions') ?? []).map(e => ({ start: cbor.get(e, 'start'), length: cbor.get(e, 'length') })).sort((x, y) => x.start - y.start);
        const kept = [];
        let i = 0;
        for (const e of exclusions) {
            kept.push(b.subarray(i, e.start));
            i = e.start + e.length;
        }
        kept.push(b.subarray(i));
        bound = hex(await digest(cbor.get(d, 'alg') ?? claimAlg, concat(kept))) === hex(cbor.get(d, 'hash'));
        if (!bound)
            problems.push('the asset bytes do not match the signed hash (it was changed after signing)');
    }
    else if (bmffHash) {
        // c2pa.hash.bmff (v1) is deprecated and the spec says to ignore it; c2pa-rs still checks it, and so do we.
        const version = Number(/\.v(\d)/.exec(bmffHash.label)?.[1] ?? 1);
        const r = await bmffBinding(b, cbor.decode(bmffHash.bytes), { version, claimAlg, fragments: fragments.map(f => f instanceof Uint8Array ? f : new Uint8Array(f)) });
        bound = r.bound;
        binding = { label: bmffHash.label, ...r.facts };
        problems.push(...r.problems);
    }
    else
        problems.push('the manifest has no hard binding to the asset');
    // Trust: the chain to a C2PA anchor, or the end-entity certificate on the allowed list.
    const signedTime = signedAt ?? at;
    let identity = store ? await verifyIdentity(chain, store, { at: signedTime }) : { ok: false, problems: ['no trust store given'] };
    if (!identity.ok && allowed.size) {
        const leafHash = btoa(String.fromCharCode(...await sha256(chain[0].der)));
        if (allowed.has(leafHash))
            identity = { ok: true, set: 'c2pa-allowed', anchor: chain[0], path: [chain[0]], problems: [] };
    }
    if (!identity.ok)
        problems.push(...identity.problems.map(p => `trust: ${p}`));
    const actions = m.assertions.find(a => /^c2pa\.actions(\.v2)?$/.test(a.label ?? ''));
    let actionList = [];
    if (actions?.contentType === 'cbor')
        try {
            actionList = (cbor.get(cbor.decode(actions.bytes), 'actions') ?? []).map(x => cbor.get(x, 'action'));
        }
        catch { /* reported as no actions */ }
    const generator = cbor.get(claim, 'claim_generator') ?? cbor.get(cbor.get(claim, 'claim_generator_info'), 'name') ?? null;
    return {
        present: true, manifest: m.label, alg: COSE_NAME[alg] ?? String(alg), signature: sigOk, bound, binding, assertions, actions: actionList,
        generator: typeof generator === 'string' ? generator : null, signer: chain[0].subject, issuer: chain[0].issuer,
        signedAt: signedAt ? new Date(signedAt).toISOString() : null, time: timeSource, trusted: identity.ok, identity: identityFacts(identity),
        ingredients: m.assertions.filter(a => a.label?.startsWith('c2pa.ingredient')).length, manifests: manifests.length,
        valid: sigOk && bound && !problems.some(p => !p.startsWith('trust:') && !p.startsWith('time-stamp')), problems,
    };
}
/** The trust inputs from the shipped files (global/trust): PEM texts and the interim allowed list. */
export function c2paTrust({ anchors = [], interim = '', allowed = '', tsa = '' }) {
    const sets = {};
    if (anchors.length)
        sets.c2pa = anchors.flatMap(p => certificates(p));
    if (interim)
        sets['c2pa-interim'] = certificates(interim);
    return { store: { sets: new Map(Object.entries(sets)), revoked: new Map() }, allowed: new Set(allowed.split('\n').map(s => s.trim()).filter(Boolean)), tsaStore: tsa ? { sets: new Map([['c2pa-tsa', certificates(tsa)]]), revoked: new Map() } : null };
}
export { ecdsaDer };
