/**
 * RFC 3161 time-stamp tokens (CMS SignedData over a TSTInfo): a time-stamping authority's signed statement that some
 * bytes existed at genTime. C2PA signatures carry them; a verifier uses the time to check the signer's certificate.
 * Pure: WebCrypto only.
 */
import * as der from './der.js';
import { OID, parseCertificate, verifyWith, verifyIdentity } from './certs.js';
import { hex } from './seals.js';
const subtle = () => globalThis.crypto.subtle;
const OIDS = { signedData: '1.2.840.113549.1.7.2', tstInfo: '1.2.840.113549.1.9.16.1.4', messageDigest: '1.2.840.113549.1.9.4', timeStamping: '1.3.6.1.5.5.7.3.8' };
const HASH = { [OID.sha256]: 'SHA-256', [OID.sha384]: 'SHA-384', [OID.sha512]: 'SHA-512', '1.3.14.3.2.26': 'SHA-1' };
const SIG_FOR_RSA = { 'SHA-256': OID.rsaSha256, 'SHA-384': OID.rsaSha384, 'SHA-512': OID.rsaSha512 };
/**
 * Verify a token over `data`. → { ok, time (ms), trusted (its chain reaches `store`), tsa (subject), problems }.
 * ok means the token is well formed, its signature verifies, and its imprint is the hash of `data`.
 */
export async function verifyTimestampToken(token, data, { store = null } = {}) {
    const problems = [];
    try {
        let ci = der.parse(token);
        // A TimeStampResp (status, token) wraps the token itself.
        if (ci.children[0].tag === der.TAG.SEQUENCE && ci.children[1])
            ci = ci.children[1];
        if (der.oid(ci.children[0]) !== OIDS.signedData)
            return { ok: false, problems: ['not CMS SignedData'] };
        const sd = ci.children[1].children[0];
        const parts = sd.children;
        const encap = parts[2];
        if (der.oid(encap.children[0]) !== OIDS.tstInfo)
            return { ok: false, problems: ['not a time-stamp token'] };
        const eContent = encap.children[1].children[0].value;
        const certsEl = parts.find(p => p.cls === 2 && p.number === 0 && p !== parts[0]);
        const certs = (certsEl?.children ?? []).filter(c => c.tag === der.TAG.SEQUENCE).map(c => parseCertificate(c.bytes));
        const signerInfo = parts.at(-1).children[0];
        const si = signerInfo.children;
        const sid = si[1];
        const signer = sid.tag === der.TAG.SEQUENCE ? certs.find(c => hex(c.issuerDer) === hex(sid.children[0].bytes) && BigInt(`0x${c.serial}`) === der.int(sid.children[1])) : certs.find(c => c.extensions[OID.subjectKeyId] && hex(der.parse(c.extensions[OID.subjectKeyId].value).value) === hex(sid.value));
        if (!signer)
            return { ok: false, problems: ['the token does not carry its signer certificate'] };
        const digestAlg = HASH[der.oid(si[2].children[0])];
        let k = 3, signedAttrs = null;
        if (si[k].cls === 2 && si[k].number === 0)
            signedAttrs = si[k++];
        const sigAlg = der.oid(si[k].children[0]), sigParams = si[k].children[1] ?? null;
        const signature = si[k + 1].value;
        const tst = der.parse(eContent).children;
        const imprint = tst[2];
        const imprintAlg = HASH[der.oid(imprint.children[0].children[0])];
        const time = der.time(tst[4]);
        const want = new Uint8Array(await subtle().digest(imprintAlg, data));
        if (hex(want) !== hex(imprint.children[1].value))
            problems.push('the token stamps other bytes');
        let signedBytes = eContent;
        if (signedAttrs) {
            const md = signedAttrs.children.find(a => der.oid(a.children[0]) === OIDS.messageDigest);
            const have = md?.children[1].children[0].value;
            const content = new Uint8Array(await subtle().digest(digestAlg, eContent));
            if (!have || hex(have) !== hex(content))
                problems.push('the signed attributes do not digest the TSTInfo');
            // The signature covers the attributes re-tagged as a SET (RFC 5652 § 5.4).
            signedBytes = Uint8Array.from(signedAttrs.bytes);
            signedBytes[0] = 0x31;
        }
        const alg = sigAlg === OID.rsaEncryption ? SIG_FOR_RSA[digestAlg] : sigAlg === OID.ecPublicKey ? { 'SHA-256': OID.ecdsaSha256, 'SHA-384': OID.ecdsaSha384, 'SHA-512': OID.ecdsaSha512 }[digestAlg] : sigAlg;
        if (!await verifyWith(signer.spki, alg, sigParams, signature, signedBytes))
            problems.push('the token signature does not verify');
        let trusted = false;
        if (store) {
            const r = await verifyIdentity([signer, ...certs.filter(c => c !== signer)], store, { at: time });
            trusted = r.ok;
            if (!r.ok)
                problems.push(...r.problems.map(p => `tsa trust: ${p}`));
        }
        if (signer.extKeyUsage && !signer.extKeyUsage.includes(OIDS.timeStamping))
            problems.push('the signer is not a time-stamping authority');
        return { ok: !problems.some(p => !p.startsWith('tsa trust:')), time, trusted, tsa: signer.subject, problems };
    }
    catch (e) {
        return { ok: false, problems: [`unreadable token: ${e.message}`] };
    }
}
