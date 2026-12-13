/**
 * CMS (RFC 5652) AND X.509 AT THE BYTE LEVEL, for certificate signatures: a DER reader that keeps every element's
 * exact bytes (a signature covers bytes, not a re-encoding), a DER writer, certificates read whatever their key (RSA,
 * RSA-PSS or EC: node-forge reads RSA certificates only), SignedData built and read, and a signature checked with the
 * key of a certificate.
 *
 * Keys: RSA signs PKCS #1 v1.5 through node-forge; EC (P-256, P-384, P-521) signs ECDSA through WebCrypto. A check
 * reads RSA PKCS #1 v1.5, RSA-PSS (any hash, MGF1 and salt length) and ECDSA.
 */
import forge from "node-forge";

// ── DER read ─────────────────────────────────────────────────────────────────────────────────────────────────────

export interface Der {
  /** The identifier octet's class (0 universal, 2 context) and number. */
  cls: number;
  tag: number;
  cons: boolean;
  /** The whole element (identifier, length, contents) and its contents. */
  bytes: Uint8Array;
  content: Uint8Array;
  kids: Der[];
}

/** Read one element at `at` (BER indefinite lengths too: some producers write them). */
export function readDer(b: Uint8Array, at = 0): Der {
  let i = at;
  const id = b[i++];
  if (id === undefined) throw new Error("the DER ends early");
  const cls = id >> 6, cons = (id & 0x20) !== 0;
  let tag = id & 0x1f;
  if (tag === 0x1f) {
    tag = 0;
    let x: number;
    do {
      x = b[i++]!;
      tag = tag * 128 + (x & 0x7f);
    } while (x & 0x80);
  }
  let len = b[i++]!;
  let indefinite = false;
  if (len === 0x80) indefinite = true;
  else if (len & 0x80) {
    const n = len & 0x7f;
    len = 0;
    for (let k = 0; k < n; k++) len = len * 256 + b[i++]!;
  }
  const start = i;
  const kids: Der[] = [];
  let end: number;
  if (indefinite) {
    let p = start;
    while (!(b[p] === 0 && b[p + 1] === 0)) {
      const k = readDer(b, p);
      kids.push(k);
      p += k.bytes.length;
      if (p >= b.length) throw new Error("an indefinite length has no end");
    }
    end = p + 2;
    return { cls, tag, cons, bytes: b.subarray(at, end), content: b.subarray(start, p), kids };
  }
  end = start + len;
  if (end > b.length) throw new Error("a DER length runs past the bytes");
  if (cons) for (let p = start; p < end; ) {
    const k = readDer(b, p);
    kids.push(k);
    p += k.bytes.length;
  }
  return { cls, tag, cons, bytes: b.subarray(at, end), content: b.subarray(start, end), kids };
}

export function oidOf(d: Der): string {
  const c = d.content;
  const out: number[] = [Math.floor(c[0]! / 40), c[0]! % 40];
  let v = 0;
  for (let i = 1; i < c.length; i++) {
    v = v * 128 + (c[i]! & 0x7f);
    if (!(c[i]! & 0x80)) (out.push(v), (v = 0));
  }
  return out.join(".");
}

/** A string of a Name or a TSA: UTF8, Printable, IA5, T61 (read as Latin-1) or BMP. */
export function textOf(d: Der): string {
  if (d.tag === 30) {
    let s = "";
    for (let i = 0; i + 1 < d.content.length; i += 2) s += String.fromCharCode((d.content[i]! << 8) | d.content[i + 1]!);
    return s;
  }
  return d.tag === 12 ? new TextDecoder().decode(d.content) : latin1(d.content);
}

export function timeOf(d: Der): Date {
  const s = latin1(d.content);
  const m = d.tag === 23 ? /^(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})?Z$/.exec(s) : /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})?(\.\d+)?Z$/.exec(s);
  if (!m) throw new Error(`a time ${s} is not read here`);
  let year = Number(m[1]);
  if (d.tag === 23) year += year < 50 ? 2000 : 1900;
  return new Date(Date.UTC(year, Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6] ?? 0), m[7] ? Math.round(Number(m[7]) * 1000) : 0));
}

// ── DER write ────────────────────────────────────────────────────────────────────────────────────────────────────

function lengthBytes(n: number): number[] {
  if (n < 128) return [n];
  const out: number[] = [];
  while (n > 0) (out.unshift(n & 255), (n = Math.floor(n / 256)));
  return [0x80 | out.length, ...out];
}
export function tlv(id: number, content: Uint8Array): Uint8Array {
  const l = lengthBytes(content.length);
  const out = new Uint8Array(1 + l.length + content.length);
  out[0] = id;
  out.set(l, 1);
  out.set(content, 1 + l.length);
  return out;
}
export const concat = (...parts: Uint8Array[]): Uint8Array => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) (out.set(p, o), (o += p.length));
  return out;
};
export const seq = (...kids: Uint8Array[]) => tlv(0x30, concat(...kids));
/** A SET OF in DER order (its elements sorted by their bytes). */
export const setOf = (...kids: Uint8Array[]) => tlv(0x31, concat(...[...kids].sort(compareBytes)));
export const octets = (b: Uint8Array) => tlv(0x04, b);
export const nul = () => new Uint8Array([0x05, 0x00]);
export const bool = (v: boolean) => new Uint8Array([0x01, 0x01, v ? 0xff : 0]);
/** [n] EXPLICIT or a constructed IMPLICIT [n] over contents. */
export const ctx = (n: number, content: Uint8Array) => tlv(0xa0 | n, content);
export function int(v: number | Uint8Array): Uint8Array {
  let b: Uint8Array;
  if (typeof v === "number") {
    const out: number[] = [];
    do (out.unshift(v & 255), (v = Math.floor(v / 256)));
    while (v > 0);
    b = Uint8Array.from(out);
  } else {
    let s = 0;
    while (s < v.length - 1 && v[s] === 0 && !(v[s + 1]! & 0x80)) s++;
    b = v.subarray(s);
  }
  if (b[0]! & 0x80) b = concat(new Uint8Array([0]), b);
  return tlv(0x02, b);
}
export function oid(s: string): Uint8Array {
  const p = s.split(".").map(Number);
  const out = [p[0]! * 40 + p[1]!];
  for (const v0 of p.slice(2)) {
    let v = v0;
    const enc = [v & 0x7f];
    while ((v = Math.floor(v / 128)) > 0) enc.unshift(0x80 | (v & 0x7f));
    out.push(...enc);
  }
  return tlv(0x06, Uint8Array.from(out));
}
export function utcTime(d: Date): Uint8Array {
  const p = (n: number) => String(n).padStart(2, "0");
  const y = d.getUTCFullYear();
  const s = `${p(y % 100)}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}Z`;
  return y >= 1950 && y < 2050 ? tlv(0x17, ascii(s)) : tlv(0x18, ascii(`${y}${s.slice(2)}`));
}

export function compareBytes(a: Uint8Array, b: Uint8Array): number {
  for (let i = 0; i < Math.min(a.length, b.length); i++) if (a[i] !== b[i]) return a[i]! - b[i]!;
  return a.length - b.length;
}
export const equalBytes = (a: Uint8Array, b: Uint8Array) => a.length === b.length && compareBytes(a, b) === 0;

// ── bytes ────────────────────────────────────────────────────────────────────────────────────────────────────────

export function latin1(b: Uint8Array): string {
  let s = "";
  for (let i = 0; i < b.length; i += 8192) s += String.fromCharCode.apply(null, b.subarray(i, i + 8192) as unknown as number[]);
  return s;
}
export const ascii = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0) & 255);
export const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");

export function pemToDer(pem: string): Uint8Array {
  const body = pem.replace(/-----[^-]+-----/g, "").replace(/\s+/g, "");
  return ascii(atob(body));
}
export function derToPem(der: Uint8Array, label: string): string {
  const b64 = btoa(latin1(der));
  return `-----BEGIN ${label}-----\n${b64.replace(/.{1,64}/g, "$&\n")}-----END ${label}-----\n`;
}
/** Each PEM block of a text, with its label. */
export function pemBlocks(text: string): { label: string; der: Uint8Array }[] {
  return [...text.matchAll(/-----BEGIN ([^-]+)-----([\s\S]*?)-----END \1-----/g)].map((m) => ({ label: m[1]!, der: pemToDer(m[2]!) }));
}

// ── algorithms ───────────────────────────────────────────────────────────────────────────────────────────────────

export const OID = {
  data: "1.2.840.113549.1.7.1",
  signedData: "1.2.840.113549.1.7.2",
  contentType: "1.2.840.113549.1.9.3",
  messageDigest: "1.2.840.113549.1.9.4",
  signingTime: "1.2.840.113549.1.9.5",
  timeStampToken: "1.2.840.113549.1.9.16.2.14",
  tstInfo: "1.2.840.113549.1.9.16.1.4",
  rsa: "1.2.840.113549.1.1.1",
  pss: "1.2.840.113549.1.1.10",
  mgf1: "1.2.840.113549.1.1.8",
  ec: "1.2.840.10045.2.1",
  sha1: "1.3.14.3.2.26",
  sha256: "2.16.840.1.101.3.4.2.1",
  sha384: "2.16.840.1.101.3.4.2.2",
  sha512: "2.16.840.1.101.3.4.2.3",
  commonName: "2.5.4.3",
  subjectKeyId: "2.5.29.14",
  crlDistributionPoints: "2.5.29.31",
  authorityInfoAccess: "1.3.6.1.5.5.7.1.1",
  ocsp: "1.3.6.1.5.5.7.48.1",
  caIssuers: "1.3.6.1.5.5.7.48.2",
  ocspBasic: "1.3.6.1.5.5.7.48.1.1",
} as const;

export type Hash = "SHA-1" | "SHA-256" | "SHA-384" | "SHA-512";
export const HASH_OF_OID: Record<string, Hash> = { [OID.sha1]: "SHA-1", [OID.sha256]: "SHA-256", [OID.sha384]: "SHA-384", [OID.sha512]: "SHA-512" };
export const OID_OF_HASH: Record<Hash, string> = { "SHA-1": OID.sha1, "SHA-256": OID.sha256, "SHA-384": OID.sha384, "SHA-512": OID.sha512 };
/** The hash a signature algorithm names (RSA and ECDSA with a hash). */
const SIGNATURE_HASH: Record<string, Hash> = {
  "1.2.840.113549.1.1.5": "SHA-1",
  "1.2.840.113549.1.1.11": "SHA-256",
  "1.2.840.113549.1.1.12": "SHA-384",
  "1.2.840.113549.1.1.13": "SHA-512",
  "1.2.840.10045.4.1": "SHA-1",
  "1.2.840.10045.4.3.2": "SHA-256",
  "1.2.840.10045.4.3.3": "SHA-384",
  "1.2.840.10045.4.3.4": "SHA-512",
};
const ECDSA_WITH: Record<Hash, string> = { "SHA-1": "1.2.840.10045.4.1", "SHA-256": "1.2.840.10045.4.3.2", "SHA-384": "1.2.840.10045.4.3.3", "SHA-512": "1.2.840.10045.4.3.4" };
const CURVES: Record<string, { name: "P-256" | "P-384" | "P-521"; size: number; hash: Hash }> = {
  "1.2.840.10045.3.1.7": { name: "P-256", size: 32, hash: "SHA-256" },
  "1.3.132.0.34": { name: "P-384", size: 48, hash: "SHA-384" },
  "1.3.132.0.35": { name: "P-521", size: 66, hash: "SHA-512" },
};
const FORGE_MD: Record<Hash, () => forge.md.MessageDigest> = { "SHA-1": () => forge.md.sha1.create(), "SHA-256": () => forge.md.sha256.create(), "SHA-384": () => forge.md.sha384.create(), "SHA-512": () => forge.md.sha512.create() };

export async function digest(hash: Hash, data: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest(hash, data as BufferSource));
}
export const algorithm = (o: string, params?: Uint8Array) => seq(oid(o), ...(params ? [params] : []));

// ── certificates ─────────────────────────────────────────────────────────────────────────────────────────────────

export interface Cert {
  der: Uint8Array;
  tbs: Uint8Array;
  serial: Uint8Array;
  issuer: Uint8Array;
  subject: Uint8Array;
  issuerName: string;
  subjectName: string;
  notBefore: Date;
  notAfter: Date;
  spki: Uint8Array;
  /** The subjectPublicKey BIT STRING's key bytes (what an OCSP CertID hashes). */
  publicKey: Uint8Array;
  key: "rsa" | "ec" | "other";
  curve?: string;
  subjectKeyId?: Uint8Array;
  crlUrls: string[];
  ocspUrls: string[];
  issuerUrls: string[];
  sigAlg: Der;
  signature: Uint8Array;
}

function nameText(name: Der): string {
  const parts: [string, string][] = [];
  for (const rdn of name.kids) for (const atv of rdn.kids) parts.push([oidOf(atv.kids[0]!), textOf(atv.kids[1]!)]);
  return parts.find(([o]) => o === OID.commonName)?.[1] ?? parts.map(([, v]) => v).join(", ");
}

/** Every URI ([6] GeneralName) inside an element. */
function urisIn(d: Der, out: string[] = []): string[] {
  if (d.cls === 2 && d.tag === 6 && !d.cons) out.push(latin1(d.content));
  for (const k of d.kids) urisIn(k, out);
  return out;
}

export function readCert(der: Uint8Array): Cert {
  const c = readDer(der);
  const [tbsD, sigAlg, sigBits] = c.kids;
  if (!tbsD || !sigAlg || !sigBits) throw new Error("not an X.509 certificate");
  const t = tbsD.kids;
  const o = t[0]!.cls === 2 && t[0]!.tag === 0 ? 1 : 0;
  const serial = t[o]!.content, issuer = t[o + 2]!, validity = t[o + 3]!, subject = t[o + 4]!, spki = t[o + 5]!;
  const alg = spki.kids[0]!;
  const algOid = oidOf(alg.kids[0]!);
  const curveOid = alg.kids[1]?.tag === 6 ? oidOf(alg.kids[1]) : undefined;
  const cert: Cert = {
    der: c.bytes,
    tbs: tbsD.bytes,
    serial,
    issuer: issuer.bytes,
    subject: subject.bytes,
    issuerName: nameText(issuer),
    subjectName: nameText(subject),
    notBefore: timeOf(validity.kids[0]!),
    notAfter: timeOf(validity.kids[1]!),
    spki: spki.bytes,
    publicKey: spki.kids[1]!.content.subarray(1),
    key: algOid === OID.rsa || algOid === OID.pss ? "rsa" : algOid === OID.ec ? "ec" : "other",
    ...(curveOid && CURVES[curveOid] ? { curve: CURVES[curveOid]!.name } : {}),
    crlUrls: [],
    ocspUrls: [],
    issuerUrls: [],
    sigAlg,
    signature: sigBits.content.subarray(1),
  };
  const exts = t.find((k) => k.cls === 2 && k.tag === 3)?.kids[0]?.kids ?? [];
  for (const e of exts) {
    const id = oidOf(e.kids[0]!);
    const value = readDer(e.kids[e.kids.length - 1]!.content);
    if (id === OID.subjectKeyId) cert.subjectKeyId = value.content;
    else if (id === OID.crlDistributionPoints) cert.crlUrls = urisIn(value);
    else if (id === OID.authorityInfoAccess)
      for (const ad of value.kids) {
        const how = oidOf(ad.kids[0]!), uris = urisIn(ad.kids[1]!);
        if (how === OID.ocsp) cert.ocspUrls.push(...uris);
        else if (how === OID.caIssuers) cert.issuerUrls.push(...uris);
      }
  }
  return cert;
}

export const selfIssued = (c: Cert) => equalBytes(c.issuer, c.subject);

// ── checking a signature with a certificate's key ────────────────────────────────────────────────────────────────

function rsaPublicKey(c: Cert): forge.pki.rsa.PublicKey {
  const k = readDer(c.publicKey);
  const big = (d: Der) => new forge.jsbn.BigInteger(hex(d.content), 16);
  return forge.pki.setRsaPublicKey(big(k.kids[0]!), big(k.kids[1]!));
}

/** RSASSA-PSS-params (RFC 4055): the hash, MGF1's hash and the salt length, with their defaults. */
function pssParams(p: Der | undefined): { hash: Hash; mgfHash: Hash; salt: number } {
  let hash: Hash = "SHA-1", mgfHash: Hash = "SHA-1", salt = 20;
  for (const k of p?.kids ?? []) {
    const v = k.kids[0];
    if (!v) continue;
    if (k.tag === 0) hash = HASH_OF_OID[oidOf(v.kids[0]!)] ?? hash;
    else if (k.tag === 1) {
      const inner = v.kids[1];
      if (inner) mgfHash = HASH_OF_OID[oidOf(inner.kids[0]!)] ?? mgfHash;
    } else if (k.tag === 2) salt = Number(BigInt(`0x${hex(v.content) || "0"}`));
  }
  return { hash, mgfHash, salt };
}

/**
 * Whether `cert`'s key verifies `signature` over `data` with the signature algorithm `sigAlg` (an AlgorithmIdentifier);
 * `fallbackHash` is the hash when the algorithm names none (rsaEncryption, as CMS writes it).
 */
export async function verifyWith(cert: Cert, sigAlg: Der, data: Uint8Array, signature: Uint8Array, fallbackHash: Hash): Promise<boolean | "unsupported"> {
  const algOid = oidOf(sigAlg.kids[0]!);
  if (cert.key === "rsa") {
    const key = rsaPublicKey(cert);
    if (algOid === OID.pss) {
      const { hash, mgfHash, salt } = pssParams(sigAlg.kids[1]);
      const md = FORGE_MD[hash]();
      md.update(latin1(data));
      try {
        return key.verify(md.digest().getBytes(), latin1(signature), forge.pss.create({ md: FORGE_MD[hash](), mgf: forge.mgf.mgf1.create(FORGE_MD[mgfHash]()), saltLength: salt }));
      } catch {
        return false;
      }
    }
    const hash = SIGNATURE_HASH[algOid] ?? (algOid === OID.rsa ? fallbackHash : null);
    if (!hash) return "unsupported";
    const md = FORGE_MD[hash]();
    md.update(latin1(data));
    try {
      return key.verify(md.digest().getBytes(), latin1(signature));
    } catch {
      return false;
    }
  }
  if (cert.key === "ec" && cert.curve) {
    const curve = Object.values(CURVES).find((c) => c.name === cert.curve)!;
    const hash = SIGNATURE_HASH[algOid] ?? fallbackHash;
    try {
      const k = await crypto.subtle.importKey("spki", cert.spki as BufferSource, { name: "ECDSA", namedCurve: curve.name }, false, ["verify"]);
      return await crypto.subtle.verify({ name: "ECDSA", hash }, k, ecdsaRaw(signature, curve.size) as BufferSource, data as BufferSource);
    } catch {
      return false;
    }
  }
  return "unsupported";
}

function ecdsaRaw(der: Uint8Array, size: number): Uint8Array {
  const s = readDer(der);
  const out = new Uint8Array(size * 2);
  s.kids.slice(0, 2).forEach((x, i) => {
    let v = x.content;
    while (v.length > size && v[0] === 0) v = v.subarray(1);
    out.set(v.subarray(Math.max(0, v.length - size)), i * size + size - Math.min(size, v.length));
  });
  return out;
}
function ecdsaDer(raw: Uint8Array): Uint8Array {
  const h = raw.length / 2;
  return seq(int(raw.subarray(0, h)), int(raw.subarray(h)));
}

/** Whether `issuer` signed `cert`. */
export async function issuedBy(cert: Cert, issuer: Cert): Promise<boolean> {
  if (!equalBytes(cert.issuer, issuer.subject)) return false;
  return (await verifyWith(issuer, cert.sigAlg, cert.tbs, cert.signature, "SHA-256")) === true;
}

// ── signing keys ─────────────────────────────────────────────────────────────────────────────────────────────────

export type SigningKey = { kind: "rsa"; key: forge.pki.rsa.PrivateKey; hash: Hash } | { kind: "ec"; key: CryptoKey; hash: Hash; curve: string };

/** A private key from PEM: PKCS #1 or PKCS #8 RSA, PKCS #8 or SEC 1 EC. */
export async function signingKey(pem: string): Promise<SigningKey> {
  const block = pemBlocks(pem)[0];
  if (!block) throw new Error("the private key is not PEM");
  let pkcs8: Uint8Array | null = null;
  let curveOid: string | undefined;
  if (block.label === "EC PRIVATE KEY") {
    const sec1 = readDer(block.der);
    const params = sec1.kids.find((k) => k.cls === 2 && k.tag === 0)?.kids[0];
    if (!params) throw new Error("the EC key does not name its curve");
    curveOid = oidOf(params);
    pkcs8 = seq(int(0), seq(oid(OID.ec), oid(curveOid)), octets(block.der));
  } else if (block.label === "PRIVATE KEY") {
    const info = readDer(block.der);
    const alg = info.kids[1]!;
    if (oidOf(alg.kids[0]!) === OID.ec) {
      curveOid = oidOf(alg.kids[1]!);
      pkcs8 = block.der;
    }
  } else if (block.label === "ENCRYPTED PRIVATE KEY") throw new Error("the private key is encrypted: give it decrypted, or as a PKCS #12 file with its password");
  if (pkcs8) {
    const curve = curveOid ? CURVES[curveOid] : undefined;
    if (!curve) throw new Error(`the EC curve ${curveOid} is not one this signs with (P-256, P-384, P-521)`);
    const key = await crypto.subtle.importKey("pkcs8", pkcs8 as BufferSource, { name: "ECDSA", namedCurve: curve.name }, false, ["sign"]);
    return { kind: "ec", key, hash: curve.hash, curve: curve.name };
  }
  return { kind: "rsa", key: forge.pki.privateKeyFromPem(pem) as forge.pki.rsa.PrivateKey, hash: "SHA-256" };
}

async function signBytes(k: SigningKey, data: Uint8Array): Promise<{ alg: Uint8Array; signature: Uint8Array }> {
  if (k.kind === "rsa") {
    const md = FORGE_MD[k.hash]();
    md.update(latin1(data));
    return { alg: algorithm(OID.rsa, nul()), signature: ascii(k.key.sign(md)) };
  }
  const raw = new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: k.hash }, k.key, data as BufferSource));
  return { alg: algorithm(ECDSA_WITH[k.hash]), signature: ecdsaDer(raw) };
}

// ── SignedData ───────────────────────────────────────────────────────────────────────────────────────────────────

export const attribute = (type: string, ...values: Uint8Array[]) => seq(oid(type), setOf(...values));

/**
 * A detached CMS SignedData over `content`: signed attributes contentType, signingTime and messageDigest; the
 * certificates (the signer's first); and, when `unsigned` is given, the unsigned attributes it returns for the
 * signature value (a timestamp token).
 */
export async function signedData(content: Uint8Array, key: SigningKey, certs: Uint8Array[], date: Date, unsigned?: (signature: Uint8Array) => Promise<Uint8Array[]>): Promise<Uint8Array> {
  const signer = readCert(certs[0]!);
  const hashAlg = algorithm(OID_OF_HASH[key.hash], key.kind === "rsa" ? nul() : undefined);
  const attrs = [attribute(OID.contentType, oid(OID.data)), attribute(OID.signingTime, utcTime(date)), attribute(OID.messageDigest, octets(await digest(key.hash, content)))];
  const signedSet = setOf(...attrs);
  const { alg, signature } = await signBytes(key, signedSet);
  const extra = unsigned ? await unsigned(signature) : [];
  const signerInfo = seq(
    int(1),
    seq(signer.issuer, int(signer.serial)),
    hashAlg,
    concat(new Uint8Array([0xa0]), signedSet.subarray(1)),
    alg,
    octets(signature),
    ...(extra.length ? [ctx(1, concat(...extra.sort(compareBytes)))] : []),
  );
  const sd = seq(int(1), setOf(hashAlg), seq(oid(OID.data)), ctx(0, concat(...certs)), setOf(signerInfo));
  return seq(oid(OID.signedData), ctx(0, sd));
}

export interface SignerInfo {
  sid: { issuer: Uint8Array; serial: Uint8Array } | { keyId: Uint8Array };
  digestAlg: string;
  signedAttrs: Der | null;
  sigAlg: Der;
  signature: Uint8Array;
  unsignedAttrs: Der | null;
}
export interface SignedData {
  certs: Cert[];
  /** Certificates that could not be read (kept as bytes). */
  rawCerts: Uint8Array[];
  eContentType: string;
  eContent: Uint8Array | null;
  signers: SignerInfo[];
}

/** Read a ContentInfo holding SignedData. */
export function readSignedData(der: Uint8Array): SignedData {
  const ci = readDer(der);
  if (oidOf(ci.kids[0]!) !== OID.signedData) throw new Error("not a CMS SignedData");
  const sd = ci.kids[1]!.kids[0]!;
  const k = sd.kids;
  const encap = k[2]!;
  const eContent = encap.kids[1]?.kids[0];
  const certs: Cert[] = [], rawCerts: Uint8Array[] = [];
  const signers: SignerInfo[] = [];
  for (const x of k.slice(3)) {
    if (x.cls === 2 && x.tag === 0) for (const c of x.kids) {
      if (c.tag !== 16) continue;
      rawCerts.push(c.bytes);
      try {
        certs.push(readCert(c.bytes));
      } catch {
        /* an attribute certificate or a form not read here */
      }
    }
    else if (x.cls === 0 && x.tag === 17)
      for (const si of x.kids) {
        const s = si.kids;
        const sid = s[1]!;
        let i = 3;
        const signedAttrs = s[i]!.cls === 2 && s[i]!.tag === 0 ? s[i++]! : null;
        const sigAlg = s[i++]!;
        const signature = s[i++]!.content;
        const unsignedAttrs = s[i]?.cls === 2 && s[i]!.tag === 1 ? s[i]! : null;
        signers.push({
          sid: sid.cls === 2 ? { keyId: sid.content } : { issuer: sid.kids[0]!.bytes, serial: sid.kids[1]!.content },
          digestAlg: oidOf(s[2]!.kids[0]!),
          signedAttrs,
          sigAlg,
          signature,
          unsignedAttrs,
        });
      }
  }
  // An eContent OCTET STRING may be constructed (BER): its pieces joined.
  const content = eContent ? (eContent.cons ? concat(...eContent.kids.map((p) => p.content)) : eContent.content) : null;
  return { certs, rawCerts, eContentType: oidOf(encap.kids[0]!), eContent: content, signers };
}

/** The values of an attribute in a [0] or [1] attribute set. */
export function attributeValues(set: Der | null, type: string): Der[] {
  for (const a of set?.kids ?? []) if (oidOf(a.kids[0]!) === type) return a.kids[1]!.kids;
  return [];
}

export function signerCert(sd: SignedData, si: SignerInfo): Cert | undefined {
  const sid = si.sid;
  if ("keyId" in sid) return sd.certs.find((c) => c.subjectKeyId && equalBytes(c.subjectKeyId, sid.keyId));
  const serial = (b: Uint8Array) => hex(b).replace(/^(00)+/, "");
  return sd.certs.find((c) => equalBytes(c.issuer, sid.issuer) && serial(c.serial) === serial(sid.serial));
}

/**
 * Check a SignerInfo over `content` (detached) or the SignedData's own eContent: the messageDigest attribute against
 * the content's hash, then the signer's key over the signed attributes (re-tagged as the SET they were signed as).
 */
export async function checkSigner(sd: SignedData, si: SignerInfo, content: Uint8Array): Promise<{ ok: true; cert: Cert } | { ok: false | "unsupported"; why: string; cert?: Cert }> {
  const hash = HASH_OF_OID[si.digestAlg];
  if (!hash) return { ok: "unsupported", why: `digest ${si.digestAlg} is not read here` };
  const cert = signerCert(sd, si);
  if (!si.signedAttrs) return { ok: "unsupported", why: "the signature has no signed attributes", ...(cert ? { cert } : {}) };
  const md = attributeValues(si.signedAttrs, OID.messageDigest)[0];
  if (!md) return { ok: false, why: "the signed attributes hold no message digest", ...(cert ? { cert } : {}) };
  if (!equalBytes(md.content, await digest(hash, content))) return { ok: false, why: "the signed bytes changed: their digest is not the one that was signed", ...(cert ? { cert } : {}) };
  if (!cert) return { ok: false, why: "the signature carries no certificate to check it with" };
  const signed = concat(new Uint8Array([0x31]), si.signedAttrs.bytes.subarray(1));
  const ok = await verifyWith(cert, si.sigAlg, signed, si.signature, hash);
  if (ok === "unsupported") return { ok, why: "the certificate's key is neither RSA nor ECDSA on P-256, P-384 or P-521", cert };
  return ok ? { ok: true, cert } : { ok: false, why: "the certificate does not verify the signature", cert };
}
