/**
 * LONG-TERM VALIDATION (ISO 32000-2 §12.8.4.3, PAdES): put into the file what a reader needs to check its signatures
 * after their certificates expire or the network is gone, in the catalog's Document Security Store (/DSS): every
 * certificate of each signature and of its timestamp, the CRLs of their CRL distribution points and the OCSP responses
 * of their OCSP responders, fetched now. /VRI says which belong to which signature (its key: the uppercase hex SHA-1
 * of the signature's /Contents bytes as stored, zero padding included).
 *
 * Written as an incremental update, so every signature stays intact and a protected file keeps its own passwords,
 * cipher and permissions (`security.ts`). Offline, the certificates are still added and the report says which URL
 * could not be fetched and why. Only http URLs are fetched (as CRL and OCSP servers publish).
 */
import { PDFArray, PDFDict, PDFName, PDFRef } from "@cantoo/pdf-lib";
import type { Pdf } from "./document.ts";
import { openPdf } from "./document.ts";
import { commitChanges, fingerprints, loadForEdit } from "./edit.ts";
import { OID, algorithm, attributeValues, digest, equalBytes, hex, int, nul, octets, oidOf, pemBlocks, readCert, readDer, readSignedData, selfIssued, seq, type Cert } from "./cms.ts";
import { contentsOf, rawSignatures } from "./certificate.ts";

export interface ValidationOptions {
  fetch?: typeof fetch;
  /** PEM certificates to add (an issuer the signatures do not carry). */
  extraCertificates?: string[];
}
export interface ValidationReport {
  certs: number;
  crls: number;
  ocsps: number;
  failed: { url: string; why: string }[];
}

const trim = (der: Uint8Array) => readDer(der).bytes;

function certsOfSignature(cms: Uint8Array): Cert[] {
  const sd = readSignedData(trim(cms));
  const out = [...sd.certs];
  for (const si of sd.signers) for (const t of attributeValues(si.unsignedAttrs, OID.timeStampToken)) out.push(...readSignedData(t.bytes).certs);
  return out;
}

async function ocspRequest(cert: Cert, issuer: Cert): Promise<Uint8Array> {
  const certId = seq(algorithm(OID.sha1, nul()), octets(await digest("SHA-1", cert.issuer)), octets(await digest("SHA-1", issuer.publicKey)), int(cert.serial));
  return seq(seq(seq(seq(certId))));
}

/** Add the DSS. Returns the new version and what went in. */
export async function addValidationData(pdf: Pdf, opts: ValidationOptions = {}): Promise<{ pdf: Pdf; report: ValidationReport }> {
  const get = opts.fetch ?? fetch;
  const failed: ValidationReport["failed"] = [];
  const pool: Cert[] = [];
  const add = (c: Cert) => {
    if (!pool.some((x) => equalBytes(x.der, c.der))) pool.push(c);
    return pool.find((x) => equalBytes(x.der, c.der))!;
  };
  for (const pem of opts.extraCertificates ?? []) for (const b of pemBlocks(pem)) add(readCert(b.der));

  const sigs: { key: string; certs: Cert[] }[] = [];
  for (const s of await rawSignatures(pdf)) {
    const contents = s.v ? contentsOf(s.v) : null;
    if (!contents) continue;
    let certs: Cert[];
    try {
      certs = certsOfSignature(contents).map(add);
    } catch (e) {
      failed.push({ url: `signature ${s.field}`, why: `its CMS is not read: ${(e as Error).message}` });
      continue;
    }
    sigs.push({ key: hex(await digest("SHA-1", contents)).toUpperCase(), certs });
  }
  if (!sigs.length) throw new Error("the file has no signature to add validation data for");

  const fetchBytes = async (url: string, init?: RequestInit): Promise<Uint8Array | null> => {
    if (!/^http:\/\//i.test(url)) {
      failed.push({ url, why: "only http URLs are fetched" });
      return null;
    }
    try {
      const r = await get(url, { ...init, signal: AbortSignal.timeout(15_000) });
      if (!r.ok) throw new Error(`it answered ${r.status}`);
      const b = new Uint8Array(await r.arrayBuffer());
      const text = new TextDecoder("latin1").decode(b.subarray(0, 64));
      return text.includes("-----BEGIN") ? pemBlocks(new TextDecoder().decode(b))[0]?.der ?? b : b;
    } catch (e) {
      failed.push({ url, why: (e as Error).message });
      return null;
    }
  };
  const issuerOf = async (c: Cert): Promise<Cert | undefined> => {
    if (selfIssued(c)) return undefined;
    const known = pool.find((x) => x !== c && equalBytes(x.subject, c.issuer));
    if (known) return known;
    for (const url of c.issuerUrls) {
      const b = await fetchBytes(url);
      if (!b) continue;
      try {
        // A caIssuers URL may serve one certificate, or a certs-only CMS of several.
        const found = readDer(b).kids[0]?.tag === 6 ? readSignedData(b).certs : [readCert(b)];
        for (const f of found) add(f);
        const hit = pool.find((x) => x !== c && equalBytes(x.subject, c.issuer));
        if (hit) return hit;
      } catch (e) {
        failed.push({ url, why: `not a certificate: ${(e as Error).message}` });
      }
    }
    return undefined;
  };

  const crls = new Map<string, Uint8Array>(), ocsps = new Map<string, Uint8Array>();
  const perCert = new Map<Cert, { crl: string[]; ocsp: string[] }>();
  // Each certificate once, its issuers too (an issuer may be found only now).
  for (let i = 0; i < pool.length; i++) {
    const c = pool[i]!;
    const mine = { crl: [] as string[], ocsp: [] as string[] };
    perCert.set(c, mine);
    const issuer = await issuerOf(c);
    if (!issuer) continue;
    for (const url of c.ocspUrls) {
      const b = await fetchBytes(url, { method: "POST", headers: { "Content-Type": "application/ocsp-request" }, body: (await ocspRequest(c, issuer)) as BodyInit });
      if (!b) continue;
      try {
        const r = readDer(b);
        const status = r.kids[0]!.content[0];
        if (status !== 0) throw new Error(`the responder's status is ${status}`);
        if (oidOf(r.kids[1]!.kids[0]!.kids[0]!) !== OID.ocspBasic) throw new Error("not a basic OCSP response");
        const k = hex(await digest("SHA-1", b));
        ocsps.set(k, b);
        mine.ocsp.push(k);
        break;
      } catch (e) {
        failed.push({ url, why: `not an OCSP response: ${(e as Error).message}` });
      }
    }
    for (const url of c.crlUrls) {
      if (!/^http:/i.test(url)) continue;
      const b = await fetchBytes(url);
      if (!b) continue;
      try {
        if (readDer(b).kids.length < 3) throw new Error("it has no signature");
        const k = hex(await digest("SHA-1", b));
        crls.set(k, b);
        mine.crl.push(k);
        break;
      } catch (e) {
        failed.push({ url, why: `not a CRL: ${(e as Error).message}` });
      }
    }
  }

  const doc = await loadForEdit(pdf, true);
  const before = fingerprints(doc);
  const ctx = doc.context;
  const stream = (b: Uint8Array) => ctx.register(ctx.flateStream(b));
  const existing = doc.catalog.lookup(PDFName.of("DSS"));
  const dss = existing instanceof PDFDict ? existing : ctx.obj({});
  const list = (key: string): PDFArray => {
    let a = dss.lookup(PDFName.of(key));
    if (!(a instanceof PDFArray)) dss.set(PDFName.of(key), (a = ctx.obj([])));
    return a as PDFArray;
  };
  const certRefs = new Map<Cert, PDFRef>(pool.map((c) => [c, stream(c.der)]));
  for (const r of certRefs.values()) list("Certs").push(r);
  const crlRefs = new Map([...crls].map(([k, b]) => [k, stream(b)]));
  const ocspRefs = new Map([...ocsps].map(([k, b]) => [k, stream(b)]));
  for (const r of crlRefs.values()) list("CRLs").push(r);
  for (const r of ocspRefs.values()) list("OCSPs").push(r);
  let vri = dss.lookup(PDFName.of("VRI"));
  if (!(vri instanceof PDFDict)) dss.set(PDFName.of("VRI"), (vri = ctx.obj({})));
  for (const s of sigs) {
    // A signature's chain: its certificates and their issuers in the pool.
    const chain = new Set<Cert>(s.certs);
    for (const c of [...chain]) for (let x: Cert | undefined = c; x && !selfIssued(x); ) {
      const at: Cert = x;
      x = pool.find((p) => p !== at && equalBytes(p.subject, at.issuer));
      if (x) chain.add(x);
      if (x && chain.size > 32) break;
    }
    const entry = ctx.obj({});
    const of = (pick: (m: { crl: string[]; ocsp: string[] }) => string[], refs: Map<string, PDFRef>) => [...chain].flatMap((c) => pick(perCert.get(c) ?? { crl: [], ocsp: [] })).map((k) => refs.get(k)!).filter(Boolean);
    entry.set(PDFName.of("Cert"), ctx.obj([...chain].map((c) => certRefs.get(c)!)));
    const crl = of((m) => m.crl, crlRefs), ocsp = of((m) => m.ocsp, ocspRefs);
    if (crl.length) entry.set(PDFName.of("CRL"), ctx.obj(crl));
    if (ocsp.length) entry.set(PDFName.of("OCSP"), ctx.obj(ocsp));
    (vri as PDFDict).set(PDFName.of(s.key), entry);
  }
  if (!(existing instanceof PDFDict)) doc.catalog.set(PDFName.of("DSS"), ctx.register(dss));
  doc.setModificationDate(new Date());
  const bytes = await commitChanges(doc, before);
  return { pdf: await openPdf(bytes), report: { certs: pool.length, crls: crls.size, ocsps: ocsps.size, failed } };
}
