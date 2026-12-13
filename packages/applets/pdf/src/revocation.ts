/**
 * REVOCATION (RFC 5280 §5 certificate revocation lists, RFC 6960 OCSP): what a file's Document Security Store (/DSS)
 * says about the certificates of its signatures, read to judge them rather than only kept. A CRL or an OCSP response
 * counts only when it covers the moment being judged (its thisUpdate has passed and its nextUpdate has not), its
 * issuer signed it (checked with the issuer's own certificate), and it answers for this certificate's serial.
 *
 * A revoked answer wins over a good one: a CRL that still lists a certificate is not overruled by an older response.
 */
import { OID, equalBytes, hex, oidOf, readDer, readCert, timeOf, verifyWith, type Cert, type Der } from "./cms.ts";

export interface RevocationVerdict {
  status: "good" | "revoked" | "unknown";
  /** What answered: a CRL or an OCSP response. */
  source?: "CRL" | "OCSP";
  /** When the certificate was revoked (revoked only). */
  at?: string;
  /** Why there is no answer (unknown only). */
  why?: string;
}

export interface Crl {
  /** The issuer's Name, as a certificate's /issuer holds it. */
  issuer: Uint8Array;
  thisUpdate: Date;
  nextUpdate?: Date;
  /** The serials it revokes, as uppercase hex, and when each was revoked. */
  revoked: Map<string, Date>;
  /** The algorithm and value of its own signature (checked against the issuer's certificate). */
  sigAlg: Der;
  signature: Uint8Array;
  tbs: Uint8Array;
}

export interface OcspSingle {
  serial: Uint8Array;
  status: "good" | "revoked" | "unknown";
  /** When revoked (revoked only). */
  at?: Date;
  thisUpdate: Date;
  nextUpdate?: Date;
}

export interface OcspResponse {
  responses: OcspSingle[];
  sigAlg: Der;
  signature: Uint8Array;
  tbs: Uint8Array;
  /** The certificates the response carries (the responder's, or its issuer's). */
  certs: Cert[];
}

function signatureOf(sigAlg: Der, sigBits: Der): { sigAlg: Der; signature: Uint8Array } {
  return { sigAlg, signature: sigBits.content.subarray(1) };
}

/** Whether the issuer's own certificate verifies a CRL's or a response's signature. */
async function signedBy(issuer: Cert, sigAlg: Der, data: Uint8Array, signature: Uint8Array): Promise<boolean> {
  return (await verifyWith(issuer, sigAlg, data, signature, "SHA-256")) === true;
}

export function readCrl(der: Uint8Array): Crl {
  const list = readDer(der);
  const [tbsD, sigAlg, sigBits] = list.kids;
  if (!tbsD || !sigAlg || !sigBits) throw new Error("not a certificate revocation list");
  const t = tbsD.kids;
  const at = t[0]!.tag === 2 ? 1 : 0; // version INTEGER, when present
  const issuer = t[at + 1]!;
  let i = at + 2;
  const thisUpdate = timeOf(t[i++]!);
  const nextUpdate = t[i]?.cls === 0 ? timeOf(t[i++]!) : undefined;
  const revoked = new Map<string, Date>();
  // SEQUENCE OF SEQUENCE { userCertificate INTEGER, revocationDate Time, … }
  const entries = t[i]?.cls === 0 && t[i]!.tag === 16 ? t[i++]!.kids : [];
  for (const e of entries) if (e.kids[0] && e.kids[1]) revoked.set(hex(e.kids[0].content).toUpperCase(), timeOf(e.kids[1]));
  return { issuer: issuer.bytes, thisUpdate, nextUpdate, revoked, tbs: tbsD.bytes, ...signatureOf(sigAlg, sigBits) };
}

export function readOcsp(der: Uint8Array): OcspResponse {
  const top = readDer(der);
  if (top.kids[0]?.tag !== 10 && top.kids[0]?.tag !== 0) throw new Error("not an OCSP response");
  const status = Number(BigInt(`0x${hex(top.kids[0]!.content) || "0"}`));
  if (status !== 0) throw new Error(`the responder's status is ${status}`);
  const responses = top.kids[1]?.kids; // [0] EXPLICIT ResponseBytes
  if (!responses) throw new Error("the OCSP response has no response bytes");
  const pair = responses[0]!;
  if (oidOf(pair.kids[0]!) !== OID.ocspBasic) throw new Error("not a basic OCSP response");
  const basic = readDer(pair.kids[1]!.content);
  const [tbsD, sigAlg, sigBits, certsD] = basic.kids;
  if (!tbsD || !sigAlg || !sigBits) throw new Error("the basic OCSP response has no signature");
  const t = tbsD.kids;
  const list = t.find((k) => k.tag === 16 && k.cls === 0);
  const singles: OcspSingle[] = [];
  for (const s of list?.kids ?? []) {
    const [certId, certStatus, thisUpdate, nextUpdate] = s.kids;
    const serial = certId?.kids[3]?.content;
    if (!serial || !certStatus) continue;
    // good [0] is an implicit NULL; revoked [1] holds the time and maybe a reason; unknown [2] is empty.
    const verdict = certStatus.tag === 1 ? "revoked" : certStatus.tag === 2 ? "unknown" : "good";
    const at = certStatus.tag === 1 ? timeOf(certStatus.kids[0] ?? certStatus) : undefined;
    const next = nextUpdate?.cls === 2 && nextUpdate.tag === 0 ? timeOf(nextUpdate.kids[0] ?? nextUpdate) : undefined;
    singles.push({ serial, status: verdict, ...(at ? { at } : {}), thisUpdate: thisUpdate?.cls === 0 ? timeOf(thisUpdate) : new Date(0), ...(next ? { nextUpdate: next } : {}) });
  }
  const certs = (certsD?.cls === 2 ? certsD.kids[0]?.kids ?? [] : []).flatMap((c) => {
    try {
      return [readCert(c.bytes)];
    } catch {
      return [];
    }
  });
  return { responses: singles, certs, tbs: tbsD.bytes, ...signatureOf(sigAlg, sigBits) };
}

const inWindow = (s: { thisUpdate: Date; nextUpdate?: Date }, at: Date) => s.thisUpdate <= at && (!s.nextUpdate || at <= s.nextUpdate);

/** The revocation state of `cert`, from the DSS's CRLs and OCSP responses, at `at`; unknown when nothing answers. */
export async function judgeRevocation(cert: Cert, issuers: Cert[], dss: { crls: Uint8Array[]; ocsps: Uint8Array[] }, at: Date): Promise<RevocationVerdict> {
  const serial = hex(cert.serial).toUpperCase();
  const issuer = issuers.find((c) => equalBytes(c.subject, cert.issuer)) ?? (equalBytes(cert.subject, cert.issuer) ? cert : undefined);
  if (!issuer) return { status: "unknown", why: "the file carries no certificate of this certificate's issuer to check a CRL or an OCSP answer with" };
  const why: string[] = [];
  const answers: RevocationVerdict[] = [];
  for (const der of dss.crls) {
    let crl: Crl;
    try {
      crl = readCrl(der);
    } catch (e) {
      why.push(`a CRL is not read: ${(e as Error).message}`);
      continue;
    }
    if (!equalBytes(crl.issuer, cert.issuer)) continue;
    if (!inWindow(crl, at)) continue;
    if (!(await signedBy(issuer, crl.sigAlg, crl.tbs, crl.signature))) {
      why.push("a CRL of this certificate's issuer is not signed by it");
      continue;
    }
    const revokedAt = crl.revoked.get(serial);
    answers.push(revokedAt ? { status: "revoked", source: "CRL", at: revokedAt.toISOString() } : { status: "good", source: "CRL" });
  }
  for (const der of dss.ocsps) {
    let response: OcspResponse;
    try {
      response = readOcsp(der);
    } catch (e) {
      why.push(`an OCSP response is not read: ${(e as Error).message}`);
      continue;
    }
    const answer = response.responses.find((r) => equalBytes(r.serial, cert.serial) && inWindow(r, at));
    if (!answer) continue;
    // A responder is its own certificate (signed by the issuer) or the issuer itself.
    const responder = response.certs.find((c) => equalBytes(c.subject, issuer.subject)) ?? response.certs.find((c) => equalBytes(c.issuer, issuer.subject)) ?? issuer;
    if (!(await signedBy(responder, response.sigAlg, response.tbs, response.signature))) {
      why.push("an OCSP response is not signed by its responder or the issuer");
      continue;
    }
    if (answer.status === "revoked") answers.push({ status: "revoked", source: "OCSP", ...(answer.at ? { at: answer.at.toISOString() } : {}) });
    else if (answer.status === "good") answers.push({ status: "good", source: "OCSP" });
  }
  // A revoked answer is never overruled by a good one: a certificate that was revoked is not made good again.
  return answers.find((a) => a.status === "revoked") ?? answers.find((a) => a.status === "good") ?? { status: "unknown", why: why[0] ?? "the file's security store holds no CRL or OCSP answer that covers this certificate" };
}
