/**
 * Certificates and trust (docs/integrity.md). A signer's identity is a certificate chain to a trust anchor that the
 * verifier chose: CommandAGI's device CA, the C2PA trust list (Leica, Sony, Nikon …), Google's hardware attestation
 * roots (Android Key Attestation), Apple's App Attestation root, or any CA a contract's law adopts. This module parses
 * X.509, verifies a chain at a time, and reads what the certificate says about the key (in a secure element, a TEE or
 * StrongBox; the product; the tamper envelope). It reports facts; it grades nothing. Pure: WebCrypto only.
 */
import * as der from './der.js';
import { hex, sha256 } from './seals.js';
const subtle = () => globalThis.crypto.subtle;
export const OID = {
    ecdsaSha256: '1.2.840.10045.4.3.2', ecdsaSha384: '1.2.840.10045.4.3.3', ecdsaSha512: '1.2.840.10045.4.3.4',
    ed25519: '1.3.101.112', rsaSha256: '1.2.840.113549.1.1.11', rsaSha384: '1.2.840.113549.1.1.12', rsaSha512: '1.2.840.113549.1.1.13', rsaPss: '1.2.840.113549.1.1.10',
    ecPublicKey: '1.2.840.10045.2.1', rsaEncryption: '1.2.840.113549.1.1.1', p256: '1.2.840.10045.3.1.7', p384: '1.3.132.0.34', p521: '1.3.132.0.35',
    sha256: '2.16.840.1.101.3.4.2.1', sha384: '2.16.840.1.101.3.4.2.2', sha512: '2.16.840.1.101.3.4.2.3',
    basicConstraints: '2.5.29.19', keyUsage: '2.5.29.15', extKeyUsage: '2.5.29.37', subjectKeyId: '2.5.29.14', authorityKeyId: '2.5.29.35',
    cn: '2.5.4.3', o: '2.5.4.10', ou: '2.5.4.11', c: '2.5.4.6', serialNumber: '2.5.4.5',
    androidKeyAttestation: '1.3.6.1.4.1.11129.2.1.17', appleAppAttestNonce: '1.2.840.113635.100.8.2',
    /** CommandAGI's device profile (a UUID OID arc, ITU-T X.667: 2.25.<uuid>): what our factory certifies about a unit. */
    commandagiDevice: '2.25.215917163470427419614862302457542398129',
};
const HASH_OF = { [OID.sha256]: 'SHA-256', [OID.sha384]: 'SHA-384', [OID.sha512]: 'SHA-512' };
function name(el) {
    const out = {};
    for (const rdn of el.children ?? [])
        for (const atv of rdn.children ?? []) {
            const k = der.oid(atv.children[0]);
            const label = { [OID.cn]: 'CN', [OID.o]: 'O', [OID.ou]: 'OU', [OID.c]: 'C', [OID.serialNumber]: 'serialNumber' }[k] ?? k;
            try {
                out[label] = der.text(atv.children[1]);
            }
            catch {
                out[label] = hex(atv.children[1].value);
            }
        }
    return out;
}
/** Parse a DER certificate. Keeps the exact bytes a signature covers. */
export function parseCertificate(bytes) {
    const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    const root = der.parse(b);
    const [tbs, sigAlg, sigVal] = root.children ?? [];
    if (!tbs || !sigAlg || !sigVal)
        throw Error('not an X.509 certificate');
    let i = 0;
    const f = tbs.children;
    const version = f[0].cls === 2 && f[0].number === 0 ? Number(der.int(f[i++].children[0])) + 1 : 1;
    // Serials compare as numbers in hex (what revocation lists name), so leading zero bytes go.
    const serial = hex(f[i++].value).replace(/^(00)+(?=.)/, '').replace(/^0(?=.)/, '');
    i++; // the signature algorithm again, inside the TBS
    const issuer = f[i++], validity = f[i++], subject = f[i++], spki = f[i++];
    const extensions = {};
    for (const x of f.slice(i)) {
        if (!(x.cls === 2 && x.number === 3))
            continue;
        for (const e of x.children[0].children) {
            const id = der.oid(e.children[0]);
            const critical = e.children.length === 3 && e.children[1].tag === der.TAG.BOOLEAN && e.children[1].value[0] !== 0;
            extensions[id] = { critical, value: e.children.at(-1).value };
        }
    }
    const algId = der.oid(spki.children[0].children[0]);
    const curve = spki.children[0].children[1]?.tag === der.TAG.OID ? der.oid(spki.children[0].children[1]) : null;
    const cert = {
        der: b, tbs: tbs.bytes, version, serial,
        sigAlg: der.oid(sigAlg.children[0]), sigParams: sigAlg.children[1] ?? null, signature: der.bits(sigVal),
        issuer: name(issuer), issuerDer: issuer.bytes, subject: name(subject), subjectDer: subject.bytes,
        notBefore: der.time(validity.children[0]), notAfter: der.time(validity.children[1]),
        spki: spki.bytes, keyAlg: algId === OID.ecPublicKey ? ({ [OID.p256]: 'P-256', [OID.p384]: 'P-384', [OID.p521]: 'P-521' }[curve] ?? `ec:${curve}`) : algId === OID.ed25519 ? 'Ed25519' : algId === OID.rsaEncryption ? 'RSA' : algId,
        extensions,
    };
    const bc = extensions[OID.basicConstraints];
    if (bc) {
        const s = der.parse(bc.value);
        const ca = s.children?.find(c => c.tag === der.TAG.BOOLEAN);
        const len = s.children?.find(c => c.tag === der.TAG.INTEGER);
        cert.ca = !!(ca && ca.value[0]);
        if (len)
            cert.pathLen = Number(der.int(len));
    }
    else
        cert.ca = false;
    const ku = extensions[OID.keyUsage];
    if (ku) {
        const bitsEl = der.parse(ku.value), v = bitsEl.value;
        const flags = (v[1] ?? 0) << 8 | (v[2] ?? 0);
        cert.keyUsage = { digitalSignature: !!(flags & 0x8000), keyCertSign: !!(flags & 0x0400) };
    }
    const eku = extensions[OID.extKeyUsage];
    if (eku)
        cert.extKeyUsage = der.parse(eku.value).children.map(der.oid);
    return cert;
}
/** The certificates of a PEM text or a list of DER/base64 blobs. */
export function certificates(src) {
    if (typeof src === 'string')
        return der.pemBlocks(src).map(parseCertificate);
    return src.map(c => parseCertificate(typeof c === 'string' ? Uint8Array.from(atob(c.replace(/-/g, '+').replace(/_/g, '/')), x => x.charCodeAt(0)) : c));
}
/** ECDSA signatures in X.509 and CMS are DER SEQUENCE { r, s }; WebCrypto wants r ‖ s at the curve's width. */
export function ecdsaRaw(sig, width) {
    const s = der.parse(sig);
    const part = el => { let v = el.value; while (v.length > width && v[0] === 0)
        v = v.subarray(1); const out = new Uint8Array(width); out.set(v, width - v.length); return out; };
    const out = new Uint8Array(2 * width);
    out.set(part(s.children[0]));
    out.set(part(s.children[1]), width);
    return out;
}
/** r ‖ s → DER SEQUENCE { r, s } (what a certificate we issue carries). */
export const ecdsaDer = raw => der.seq(der.uint(raw.subarray(0, raw.length / 2)), der.uint(raw.subarray(raw.length / 2)));
const WIDTH = { 'P-256': 32, 'P-384': 48, 'P-521': 66 };
/** Verify `signature` (as the algorithm encodes it) over `data` with a SubjectPublicKeyInfo. */
export async function verifyWith(spkiIn, sigAlg, sigParams, signature, data) {
    const spkiDer = importableSpki(spkiIn);
    const key = parseSpki(spkiDer);
    try {
        if (sigAlg === OID.ed25519) {
            const k = await subtle().importKey('spki', spkiDer, { name: 'Ed25519' }, false, ['verify']);
            return await subtle().verify({ name: 'Ed25519' }, k, signature, data);
        }
        if ([OID.ecdsaSha256, OID.ecdsaSha384, OID.ecdsaSha512].includes(sigAlg)) {
            const hash = { [OID.ecdsaSha256]: 'SHA-256', [OID.ecdsaSha384]: 'SHA-384', [OID.ecdsaSha512]: 'SHA-512' }[sigAlg];
            const k = await subtle().importKey('spki', spkiDer, { name: 'ECDSA', namedCurve: key.curve }, false, ['verify']);
            return await subtle().verify({ name: 'ECDSA', hash }, k, ecdsaRaw(signature, WIDTH[key.curve]), data);
        }
        if ([OID.rsaSha256, OID.rsaSha384, OID.rsaSha512].includes(sigAlg)) {
            const hash = { [OID.rsaSha256]: 'SHA-256', [OID.rsaSha384]: 'SHA-384', [OID.rsaSha512]: 'SHA-512' }[sigAlg];
            const k = await subtle().importKey('spki', spkiDer, { name: 'RSASSA-PKCS1-v1_5', hash }, false, ['verify']);
            return await subtle().verify({ name: 'RSASSA-PKCS1-v1_5' }, k, signature, data);
        }
        if (sigAlg === OID.rsaPss) {
            const { hash, saltLength } = pssParams(sigParams);
            const k = await subtle().importKey('spki', spkiDer, { name: 'RSA-PSS', hash }, false, ['verify']);
            return await subtle().verify({ name: 'RSA-PSS', saltLength }, k, signature, data);
        }
    }
    catch {
        return false;
    }
    return false;
}
function pssParams(params) {
    // RSASSA-PSS-params ::= SEQUENCE { [0] hashAlgorithm, [1] maskGenAlgorithm, [2] saltLength, [3] trailerField }
    let hash = 'SHA-1', saltLength = 20;
    for (const c of params?.children ?? []) {
        if (c.cls === 2 && c.number === 0)
            hash = HASH_OF[der.oid(c.children[0].children[0])] ?? hash;
        if (c.cls === 2 && c.number === 2)
            saltLength = Number(der.int(c.children[0]));
    }
    return { hash, saltLength };
}
/** WebCrypto imports RSA keys only as rsaEncryption; an id-RSASSA-PSS key (C2PA test certs use them) is the same key. */
export function importableSpki(spkiDer) {
    const s = der.parse(spkiDer);
    if (der.oid(s.children[0].children[0]) !== OID.rsaPss)
        return spkiDer;
    return der.seq(der.seq(der.objectId(OID.rsaEncryption), der.nul()), s.children[1].bytes);
}
export function parseSpki(spkiDer) {
    const s = der.parse(spkiDer);
    const alg = der.oid(s.children[0].children[0]);
    const curveOid = s.children[0].children[1]?.tag === der.TAG.OID ? der.oid(s.children[0].children[1]) : null;
    return { alg, curve: { [OID.p256]: 'P-256', [OID.p384]: 'P-384', [OID.p521]: 'P-521' }[curveOid] ?? null, key: der.bits(s.children[1]) };
}
/**
 * Verify a chain (leaf first) to one of `anchors` (parsed certificates) at time `at` (ms). Intermediates may come from
 * the chain itself. → { ok, anchor (the anchor certificate), path (leaf → anchor), problems: [string] }.
 * Name chaining is by the exact DER of issuer and subject; every issuer must be a CA allowed to sign certificates.
 */
export async function verifyChain(chain, anchors, { at = Date.now(), revoked = new Set() } = {}) {
    const problems = [];
    if (!chain.length)
        return { ok: false, path: [], anchor: null, problems: ['no certificates'] };
    const sameName = (a, b) => hex(a) === hex(b);
    const path = [chain[0]];
    for (let depth = 0; depth < 8; depth++) {
        const cert = path.at(-1);
        if (at < cert.notBefore || at > cert.notAfter)
            problems.push(`${label(cert)} is not valid at ${new Date(at).toISOString()}`);
        if (revoked.has(cert.serial))
            problems.push(`${label(cert)} is revoked`);
        const anchor = anchors.find(a => sameName(a.subjectDer, cert.issuerDer) && hex(a.spki) !== hex(cert.spki));
        const selfAnchor = anchors.find(a => hex(a.der) === hex(cert.der));
        if (selfAnchor)
            return { ok: !problems.length, path, anchor: selfAnchor, problems };
        if (anchor && await verifyWith(anchor.spki, cert.sigAlg, cert.sigParams, cert.signature, cert.tbs)) {
            if (!anchor.ca && anchor.version === 3)
                problems.push(`${label(anchor)} is not a CA`);
            // An anchor is its name and key (RFC 5280 § 6.1.1): a root re-issued later with the same key still anchors.
            if (revoked.has(anchor.serial))
                problems.push(`${label(anchor)} is revoked`);
            path.push(anchor);
            return { ok: !problems.length, path, anchor, problems };
        }
        const next = chain.find(c => c !== cert && sameName(c.subjectDer, cert.issuerDer));
        if (!next)
            return { ok: false, path, anchor: null, problems: [...problems, `${label(cert)}: its issuer is not a trusted anchor and is not in the chain`] };
        if (!await verifyWith(next.spki, cert.sigAlg, cert.sigParams, cert.signature, cert.tbs))
            return { ok: false, path, anchor: null, problems: [...problems, `${label(cert)}: its signature does not verify under ${label(next)}`] };
        if (!next.ca)
            problems.push(`${label(next)} signs certificates but is not a CA`);
        if (next.keyUsage && !next.keyUsage.keyCertSign)
            problems.push(`${label(next)} may not sign certificates`);
        if (next.pathLen !== undefined && path.length - 1 > next.pathLen)
            problems.push(`${label(next)}: path length exceeded`);
        path.push(next);
    }
    return { ok: false, path, anchor: null, problems: [...problems, 'chain too long'] };
}
const label = c => c.subject.CN ?? c.subject.O ?? `serial ${c.serial}`;
/**
 * A trust store: named sets of anchors (`commandagi-device`, `c2pa`, `android-attestation`, `apple-app-attest`, or any
 * a law names), each from PEM text. → { sets: Map<name, cert[]>, revoked: Map<name, Set<serial>> }.
 */
export function trustStore(sets, revoked = {}) {
    return { sets: new Map(Object.entries(sets).map(([k, pem]) => [k, typeof pem === 'string' ? certificates(pem) : pem])), revoked: new Map(Object.entries(revoked).map(([k, v]) => [k, new Set(v)])) };
}
/** Try every set; → { ok, set, anchor, path, problems } for the first set the chain reaches, or the best failure. */
export async function verifyIdentity(chain, store, { at = Date.now() } = {}) {
    let best = null;
    for (const [set, anchors] of store.sets) {
        const r = await verifyChain(chain, anchors, { at, revoked: store.revoked.get(set) ?? new Set() });
        if (r.ok)
            return { ...r, set };
        if (r.anchor && !best)
            best = { ...r, set };
    }
    return best ?? { ok: false, set: null, anchor: null, path: [], problems: ['no trusted anchor issued this chain'] };
}
/**
 * What CommandAGI's factory certifies about a unit (the device profile extension: a UTF8String of canonical JSON):
 * { product, serial, key: 'secure-element' | 'tee' | 'software', element?, envelope?: 'battery-mesh' | 'switch' | 'none',
 *   lock?: 'none' | 'efuse', sensor?: 'bound', recorder?: <key id> }. `lock` is the main chip's: `efuse` is secure boot,
 *   flash and NVS encryption, JTAG off, checked at the factory; a software key under it is still software. `recorder`
 *   names the key that writes this unit's streams into a run: the samples' evidence (samples.js namedRecorder) takes
 *   the run statement from it, so a device whose key seals but cannot state a run still proves a reality. Absent when
 *   the certificate has none.
 */
export function deviceProfile(cert) {
    const x = cert.extensions[OID.commandagiDevice];
    if (!x)
        return null;
    try {
        return JSON.parse(der.text(der.parse(x.value)));
    }
    catch {
        return null;
    }
}
// Android Key Attestation (developer.android.com/privacy-and-security/security-key-attestation): the leaf certifies the
// attested key; its KeyDescription says where the key lives and how the device booted.
const SECURITY_LEVEL = ['software', 'tee', 'strongbox'];
const BOOT_STATE = ['verified', 'self-signed', 'unverified', 'failed'];
export function androidAttestation(cert) {
    const x = cert.extensions[OID.androidKeyAttestation];
    if (!x)
        return null;
    const kd = der.parse(x.value).children;
    const out = { attestationVersion: Number(der.int(kd[0])), securityLevel: SECURITY_LEVEL[Number(der.int(kd[1]))] ?? 'unknown', keymasterSecurityLevel: SECURITY_LEVEL[Number(der.int(kd[3]))] ?? 'unknown', challenge: hex(kd[4].value) };
    // RootOfTrust is tag [704] in the hardware-enforced list (the 8th field).
    const rot = kd[7]?.children?.find(c => c.cls === 2 && c.number === 704)?.children?.[0];
    if (rot) {
        out.deviceLocked = rot.children[1].value[0] !== 0;
        out.verifiedBootState = BOOT_STATE[Number(der.int(rot.children[2]))] ?? 'unknown';
    }
    return out;
}
/** Apple App Attest: the credential certificate's nonce extension (sha256 of authData ‖ clientDataHash). */
export function appleAttestNonce(cert) {
    const x = cert.extensions[OID.appleAppAttestNonce];
    if (!x)
        return null;
    // SEQUENCE { [1] EXPLICIT OCTET STRING nonce }
    const s = der.parse(x.value);
    const el = s.children?.[0]?.children?.[0];
    return el ? hex(el.value) : null;
}
/** The facts a verified chain gives about its leaf key, for evidence text. */
export function identityFacts(result) {
    if (!result?.ok)
        return { trusted: false, problems: result?.problems ?? [] };
    const leaf = result.path[0];
    const facts = { trusted: true, set: result.set, anchor: label(result.anchor), subject: leaf.subject, serial: leaf.serial, notAfter: new Date(leaf.notAfter).toISOString() };
    const profile = deviceProfile(leaf) ?? result.path.map(deviceProfile).find(Boolean);
    if (profile)
        facts.device = profile;
    const android = result.path.map(androidAttestation).find(Boolean);
    if (android)
        facts.android = android;
    return facts;
}
// Issuing: what the factory (scripts/integrity/device-ca.mjs) and tests use. A CA key signs a TBS it builds here.
const ALG_ID = { 'P-256': der.seq(der.objectId(OID.ecdsaSha256)), 'P-384': der.seq(der.objectId(OID.ecdsaSha384)), Ed25519: der.seq(der.objectId(OID.ed25519)) };
const nameDer = n => der.seq(...Object.entries(n).map(([k, v]) => der.set(der.seq(der.objectId({ CN: OID.cn, O: OID.o, OU: OID.ou, C: OID.c, serialNumber: OID.serialNumber }[k] ?? k), k === 'C' ? der.tlv(der.TAG.PRINTABLE, new TextEncoder().encode(v)) : der.utf8(v)))));
const ext = (id, critical, value) => der.seq(der.objectId(id), ...(critical ? [der.bool(true)] : []), der.octets(value));
/**
 * Issue a certificate. `issuer` is { name, key: CryptoKey (private), alg: 'P-256' | 'P-384' | 'Ed25519', spki? } or
 * null for self-signed (then `subjectKey` must be the private key too). → DER bytes.
 */
export async function issueCertificate({ subject, subjectSpki, issuer, serial, notBefore, notAfter, ca = false, pathLen, profile }) {
    const keyUsage = ca ? Uint8Array.of(0x03, 0x02, 0x01, 0x06) : Uint8Array.of(0x03, 0x02, 0x07, 0x80);
    const exts = [
        ext(OID.basicConstraints, true, der.seq(...(ca ? [der.bool(true), ...(pathLen !== undefined ? [der.integer(pathLen)] : [])] : []))),
        ext(OID.keyUsage, true, keyUsage),
        ext(OID.subjectKeyId, false, der.octets((await sha256(subjectSpki)).subarray(0, 20))),
        ...(issuer.spki ? [ext(OID.authorityKeyId, false, der.seq(der.tlv(0x80, (await sha256(issuer.spki)).subarray(0, 20))))] : []),
        ...(profile ? [ext(OID.commandagiDevice, false, der.utf8(canonicalProfile(profile)))] : []),
    ];
    const tbs = der.seq(der.explicit(0, der.integer(2)), der.uint(serial), ALG_ID[issuer.alg], nameDer(issuer.name), der.seq(der.generalizedTime(notBefore), der.generalizedTime(notAfter)), nameDer(subject), subjectSpki, der.explicit(3, der.seq(...exts)));
    const raw = new Uint8Array(await subtle().sign(issuer.alg === 'Ed25519' ? { name: 'Ed25519' } : { name: 'ECDSA', hash: issuer.alg === 'P-384' ? 'SHA-384' : 'SHA-256' }, issuer.key, tbs));
    const sig = issuer.alg === 'Ed25519' ? raw : ecdsaDer(raw);
    return der.seq(tbs, ALG_ID[issuer.alg], der.bitString(sig));
}
const canonicalProfile = p => JSON.stringify(Object.fromEntries(Object.entries(p).sort(([a], [b]) => a < b ? -1 : 1)));
