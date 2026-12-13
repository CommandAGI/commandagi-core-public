/**
 * CERTIFICATE SIGNATURES (ISO 32000-2 §12.8): sign with a certificate, and check the signatures a file has.
 *
 * A signature is a CMS SignedData (detached; SubFilter /adbe.pkcs7.detached) over the file's bytes except its own
 * /Contents, which the /ByteRange names. Signing appends an incremental update, so an earlier signature still covers
 * what it signed. The identity is a PKCS #12 file and its password, or a PEM key and certificate, or one made here for
 * the occasion (self-signed: it proves the file did not change, not who signed). An RSA key signs PKCS #1 v1.5 with
 * SHA-256; an EC key (P-256, P-384, P-521) signs ECDSA with the curve's hash. Keys and passwords are used in memory
 * only: nothing here writes them. A timestamp (RFC 3161) from an authority the caller names is added to the
 * signature as an unsigned attribute.
 *
 * Checking a signature: the digest of the bytes the /ByteRange covers must equal the signed messageDigest attribute,
 * and the signer's certificate must verify the signature over the signed attributes (RSA PKCS #1 v1.5, RSA-PSS,
 * ECDSA; ./cms.ts). A timestamp is checked against the signature value. Whether the certificate is trusted is a
 * separate question this module answers only against the `trusted` certificates it is given.
 *
 * The judgement of each signature (`validation`): whether the signer's certificate was valid at the moment being
 * judged — the timestamp's own time when it has an intact one, else now — and whether the file's /DSS says the
 * certificate is revoked (./revocation.ts: a CRL or OCSP response that its issuer signed and that covers that time).
 */
import forge from "node-forge";
import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFNumber, PDFRawStream, PDFRef, PDFStream, PDFString, StandardFonts, decodePDFRawStream, type PDFObject } from "@cantoo/pdf-lib";
import { openPdf, type Pdf, type Rect, type SignatureInfo } from "./document.ts";
import { commitChanges, fingerprints, loadForEdit } from "./edit.ts";
import { appearanceRef, Fonts } from "./annotate.ts";
import { OID, attribute, attributeValues, checkSigner, derToPem, digest, equalBytes, issuedBy, pemBlocks, readCert, readSignedData, selfIssued, signedData, signingKey, type Cert } from "./cms.ts";
import { checkTimestamp, requestTimestamp, type TimestampCheck } from "./tsa.ts";
import { judgeRevocation, type RevocationVerdict } from "./revocation.ts";

export interface Identity {
  /** PEM. */
  privateKey: string;
  /** PEM: the signer's certificate first, then its chain. */
  certificates: string[];
}

/** An identity from a PKCS #12 (.p12, .pfx) file, with an RSA or an EC key. */
export function identityFromP12(bytes: Uint8Array, password: string): Identity {
  const p12 = forge.pkcs12.pkcs12FromAsn1(forge.asn1.fromDer(binary(bytes)), false, password);
  const bags = (type: string): forge.pkcs12.Bag[] => p12.getBags({ bagType: type })[type] ?? [];
  const keyBag = [...bags(forge.pki.oids.pkcs8ShroudedKeyBag!), ...bags(forge.pki.oids.keyBag!)].find((b) => b.key || b.asn1);
  if (!keyBag) throw new Error("the PKCS #12 file holds no private key (or the password is not its password)");
  // forge reads RSA keys and certificates only; an EC one stays ASN.1, which is kept as its DER.
  const der = (a: forge.asn1.Asn1): Uint8Array => Uint8Array.from(forge.asn1.toDer(a).getBytes(), (c) => c.charCodeAt(0));
  const privateKey = keyBag.key ? forge.pki.privateKeyToPem(keyBag.key) : derToPem(der(keyBag.asn1!), "PRIVATE KEY");
  const certBags = bags(forge.pki.oids.certBag!);
  const certs = certBags.map((b) => (b.cert ? der(forge.pki.certificateToAsn1(b.cert)) : der(b.asn1!)));
  if (!certs.length) throw new Error("the PKCS #12 file holds no certificate");
  // The signer's certificate is the one the key's bag names (localKeyId), else the one no other certificate issued.
  const keyId = (keyBag.attributes as { localKeyId?: string[] }).localKeyId?.[0];
  let mine = keyId ? certBags.findIndex((b) => (b.attributes as { localKeyId?: string[] }).localKeyId?.[0] === keyId) : -1;
  if (mine < 0) {
    const read = certs.map((c) => readCert(c));
    mine = Math.max(0, read.findIndex((c) => !read.some((o) => o !== c && equalBytes(o.issuer, c.subject) && !selfIssued(o))));
  }
  const ordered = [certs[mine]!, ...certs.filter((_, i) => i !== mine)];
  const pem = (c: Uint8Array) => {
    const b = certBags[certs.indexOf(c)];
    return b?.cert ? forge.pki.certificateToPem(b.cert) : derToPem(c, "CERTIFICATE");
  };
  return { privateKey, certificates: ordered.map(pem) };
}

/** A PKCS #12 file of an identity (to keep a self-signed identity for later signatures). */
export function identityToP12(id: Identity, password: string): Uint8Array {
  if (!/BEGIN (RSA )?PRIVATE KEY/.test(id.privateKey) || readCert(pemBlocks(id.certificates[0]!)[0]!.der).key !== "rsa") throw new Error("only an RSA identity is written as a PKCS #12 here; an EC identity stays in the file it came from");
  const p12 = forge.pkcs12.toPkcs12Asn1(forge.pki.privateKeyFromPem(id.privateKey), id.certificates.map((c) => forge.pki.certificateFromPem(c)), password, { algorithm: "aes256" });
  return forge.util.binary.raw.decode(forge.asn1.toDer(p12).getBytes());
}

/** A new RSA-2048 key and a self-signed certificate for `name`, valid `years` (default 3). */
export async function selfSignedIdentity(subject: { name: string; email?: string; organization?: string; country?: string }, years = 3): Promise<Identity> {
  const pair = await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"]);
  const pkcs8 = new Uint8Array(await crypto.subtle.exportKey("pkcs8", pair.privateKey));
  const key = forge.pki.privateKeyFromAsn1(forge.asn1.fromDer(binary(pkcs8))) as forge.pki.rsa.PrivateKey;
  const cert = forge.pki.createCertificate();
  cert.publicKey = forge.pki.setRsaPublicKey(key.n, key.e);
  const serial = new Uint8Array(16);
  crypto.getRandomValues(serial);
  serial[0] = serial[0]! & 0x7f;
  cert.serialNumber = forge.util.binary.hex.encode(serial);
  cert.validity.notBefore = new Date(Date.now() - 60_000);
  cert.validity.notAfter = new Date(Date.now() + years * 365.25 * 86400_000);
  const attrs = [{ name: "commonName", value: subject.name }, ...(subject.organization ? [{ name: "organizationName", value: subject.organization }] : []), ...(subject.country ? [{ name: "countryName", value: subject.country }] : []), ...(subject.email ? [{ name: "emailAddress", value: subject.email }] : [])];
  cert.setSubject(attrs);
  cert.setIssuer(attrs);
  cert.setExtensions([
    { name: "basicConstraints", cA: false },
    { name: "keyUsage", digitalSignature: true, nonRepudiation: true },
    { name: "extKeyUsage", emailProtection: true, codeSigning: false },
  ]);
  cert.sign(key, forge.md.sha256.create());
  return { privateKey: forge.pki.privateKeyToPem(key), certificates: [forge.pki.certificateToPem(cert)] };
}

/** A timestamp authority: its URL, or a function that turns the SHA-256 of a signature value into a token (DER). */
export type TimestampSource = { url: string; fetch?: typeof fetch } | ((imprint: Uint8Array) => Promise<Uint8Array>);

export interface SignOptions {
  identity: Identity;
  /** An existing empty signature field to sign, by name. */
  field?: string;
  /** Or a new field: its page and rect (absent: an invisible signature). */
  page?: number;
  rect?: Rect;
  reason?: string;
  location?: string;
  contactInfo?: string;
  /** The signer's name as shown; the certificate's common name when absent. */
  name?: string;
  date?: Date;
  /** A timestamp of the signature from this authority (RFC 3161). */
  timestamp?: TimestampSource;
  /** Bytes reserved for the signature (default 16 KB, 32 KB with a timestamp: a chain of a few certificates each). */
  reserve?: number;
}

const PLACEHOLDER = 9_999_999_999;
const latin1 = new TextDecoder("latin1");
/** Bytes as forge's binary string (one char per byte; forge's own encoder overflows the stack on megabytes). */
function binary(b: Uint8Array): string {
  let s = "";
  for (let i = 0; i < b.length; i += 8192) s += String.fromCharCode.apply(null, b.subarray(i, i + 8192) as unknown as number[]);
  return s;
}

/** Sign the document with a certificate. Returns the signed version. */
export async function signWithCertificate(pdf: Pdf, opts: SignOptions): Promise<Pdf> {
  if (pdf.encrypted) throw new Error("a protected file is signed before it is protected (remove the password, sign, protect again)");
  const certs = opts.identity.certificates.flatMap((c) => pemBlocks(c).filter((b) => b.label === "CERTIFICATE").map((b) => b.der));
  if (!certs.length) throw new Error("the identity has no certificate");
  const key = await signingKey(opts.identity.privateKey);
  const name = opts.name ?? readCert(certs[0]!).subjectName;
  const date = opts.date ?? new Date();
  const reserve = opts.reserve ?? (opts.timestamp ? 32768 : 16384);

  const doc = await loadForEdit(pdf, true);
  const before = fingerprints(doc);
  const sig = doc.context.obj({
    Type: "Sig",
    Filter: "Adobe.PPKLite",
    SubFilter: "adbe.pkcs7.detached",
    ByteRange: [0, PLACEHOLDER, PLACEHOLDER, PLACEHOLDER],
    Contents: PDFHexString.of("0".repeat(reserve * 2)),
    M: PDFString.fromDate(date),
    ...(name ? { Name: PDFHexString.fromText(name) } : {}),
    ...(opts.reason ? { Reason: PDFHexString.fromText(opts.reason) } : {}),
    ...(opts.location ? { Location: PDFHexString.fromText(opts.location) } : {}),
    ...(opts.contactInfo ? { ContactInfo: PDFHexString.fromText(opts.contactInfo) } : {}),
  });
  const sigRef = doc.context.register(sig);
  const widget = await signatureWidget(doc, opts, name, date);
  widget.set(PDFName.of("V"), sigRef);
  // A signature exists, and the file is changed only by appending (SignaturesExist | AppendOnly).
  const acro = doc.getForm().acroForm.dict;
  acro.set(PDFName.of("SigFlags"), PDFNumber.of(3));
  doc.setModificationDate(date);
  const bytes = await commitChanges(doc, before);
  const stamp = opts.timestamp;
  const tsa = !stamp ? undefined : typeof stamp === "function" ? stamp : (imprint: Uint8Array) => requestTimestamp(stamp.url, imprint, stamp.fetch);
  const unsigned = tsa ? async (signature: Uint8Array) => [attribute(OID.timeStampToken, await tsa(await digest("SHA-256", signature)))] : undefined;
  const signed = await placeSignature(bytes, pdf.bytes.length, (data) => signedData(data, key, certs, date, unsigned));
  return openPdf(signed);
}


/** The widget to sign: an empty signature field by name, or a new field merged with its widget. */
async function signatureWidget(doc: PDFDocument, opts: SignOptions, name: string, date: Date): Promise<PDFDict> {
  if (opts.field) {
    const field = doc.getForm().getFieldMaybe(opts.field);
    if (!field) throw new Error(`the form has no field named ${opts.field}`);
    if (field.acroField.dict.lookup(PDFName.of("FT"))?.toString() !== "/Sig") throw new Error(`${opts.field} is not a signature field`);
    if (field.acroField.dict.get(PDFName.of("V"))) throw new Error(`${opts.field} is signed already`);
    const widgets = field.acroField.getWidgets();
    const w = widgets[0];
    if (!w) throw new Error(`${opts.field} has no place on a page`);
    const rect = w.getRectangle();
    if (rect.width > 0 && rect.height > 0) w.dict.set(PDFName.of("AP"), doc.context.obj({ N: appearanceRef(doc, await signatureAppearance(doc, [rect.x, rect.y, rect.x + rect.width, rect.y + rect.height], name, date, opts.reason)) }));
    // The value lives on the field (a merged field and widget is both).
    return field.acroField.dict;
  }
  const pageIndex = opts.page ?? 0;
  const page = doc.getPages()[pageIndex];
  if (!page) throw new RangeError(`page ${pageIndex + 1} is not in this document`);
  const rect: Rect = opts.rect ?? [0, 0, 0, 0];
  const existing = new Set(doc.getForm().getFields().map((f) => f.getName()));
  let n = 1;
  while (existing.has(`Signature${n}`)) n++;
  const visible = rect[2] > rect[0] && rect[3] > rect[1];
  const widget = doc.context.obj({ Type: "Annot", Subtype: "Widget", FT: "Sig", T: PDFHexString.fromText(`Signature${n}`), Rect: rect, F: visible ? 4 : 2 | 4, P: page.ref });
  if (visible) widget.set(PDFName.of("AP"), doc.context.obj({ N: appearanceRef(doc, await signatureAppearance(doc, rect, name, date, opts.reason)) }));
  const ref = doc.context.register(widget);
  const annots = page.node.lookup(PDFName.of("Annots"));
  if (annots instanceof PDFArray) annots.push(ref);
  else page.node.set(PDFName.of("Annots"), doc.context.obj([ref]));
  doc.getForm().acroForm.addField(ref);
  return widget;
}

/** "Digitally signed by Ada Lovelace / Date: … / Reason: …" in a box. */
async function signatureAppearance(doc: PDFDocument, rect: Rect, name: string, date: Date, reason?: string) {
  const fonts = new Fonts(doc);
  const bold = await fonts.get(StandardFonts.HelveticaBold), plain = await fonts.get(StandardFonts.Helvetica);
  const [x0, y0, x1, y1] = rect, h = y1 - y0, w = x1 - x0;
  const lines: [typeof bold, string][] = [[plain, "Digitally signed by"], [bold, name], [plain, `Date: ${date.toISOString().replace("T", " ").slice(0, 19)} UTC`], ...(reason ? [[plain, `Reason: ${reason}`] as [typeof bold, string]] : [])];
  let size = Math.min(10, (h - 4) / (lines.length * 1.25));
  for (const [f, t] of lines) size = Math.min(size, (w - 8) / Math.max(1, f.widthOfTextAtSize(t, 1)));
  const ops = ["0.2 0.3 0.6 RG 0.8 w", `${x0 + 0.4} ${y0 + 0.4} ${w - 0.8} ${h - 0.8} re S`, "BT", "0.1 0.1 0.1 rg"];
  let y = y1 - 4 - size;
  for (const [f, t] of lines) {
    ops.push(`/${f === bold ? "HB" : "H"} ${size.toFixed(2)} Tf 1 0 0 1 ${(x0 + 4).toFixed(2)} ${y.toFixed(2)} Tm ${f.encodeText(t).toString()} Tj`);
    y -= size * 1.25;
  }
  ops.push("ET");
  return { bbox: rect, content: ops.join("\n"), resources: { Font: { H: plain.ref, HB: bold.ref } } };
}

/** Write the /ByteRange and the CMS signature into the placeholders of the update that starts at `from`. */
async function placeSignature(bytes: Uint8Array, from: number, sign: (signed: Uint8Array) => Promise<Uint8Array>): Promise<Uint8Array> {
  const text = latin1.decode(bytes.subarray(from));
  const br = /\/ByteRange\s*\[\s*0\s+9999999999\s+9999999999\s+9999999999\s*\]/.exec(text);
  const ct = /\/Contents\s*<(0+)>/.exec(text);
  if (!br || !ct) throw new Error("the signature's placeholders were not found in the update");
  const start = from + ct.index + ct[0].indexOf("<");
  const end = from + ct.index + ct[0].length;
  const range = [0, start, end, bytes.length - end];
  const rangeText = `/ByteRange [${range.join(" ")}]`;
  const slot = br[0].length;
  if (rangeText.length > slot) throw new Error("the byte range does not fit its placeholder");
  const out = bytes.slice();
  out.set(new TextEncoder().encode(rangeText.padEnd(slot, " ")), from + br.index);
  const signedBytes = new Uint8Array(range[1]! + range[3]!);
  signedBytes.set(out.subarray(0, range[1]), 0);
  signedBytes.set(out.subarray(range[2]!, range[2]! + range[3]!), range[1]!);
  const der = await sign(signedBytes);
  const hex = [...der].map((b) => b.toString(16).padStart(2, "0")).join("").toUpperCase();
  if (hex.length > ct[1]!.length) throw new Error(`the signature (${der.length} bytes) is larger than the space reserved for it (${ct[1]!.length / 2}); sign with a larger reserve`);
  out.set(new TextEncoder().encode(hex), start + 1);
  return out;
}

// ── reading and checking ──────────────────────────────────────────────────────────────────────────────────────

export interface RawSignature {
  field: string;
  page: number | null;
  rect: Rect | null;
  v: PDFDict | null;
}

export async function rawSignatures(pdf: Pdf): Promise<RawSignature[]> {
  const doc = await loadForEdit(pdf, false);
  // ISO 32000-2 §7.6.1 leaves a signature dictionary's /Contents unencrypted; a reader that decrypts it reads noise,
  // so a protected file's signature values are read from a load that decrypts nothing.
  const plain = pdf.encrypted ? await PDFDocument.load(pdf.bytes, { ignoreEncryption: true, updateMetadata: false }) : null;
  const pages = doc.getPages();
  const out: RawSignature[] = [];
  const acro = doc.catalog.lookup(PDFName.of("AcroForm"));
  if (!(acro instanceof PDFDict)) return out;
  const visit = (ref: PDFObject, parentName: string, inheritedFT: string | undefined) => {
    const d = ref instanceof PDFRef ? doc.context.lookup(ref) : ref;
    if (!(d instanceof PDFDict)) return;
    const t = (d.lookup(PDFName.of("T")) as PDFString | PDFHexString | undefined)?.decodeText();
    const name = t === undefined ? parentName : parentName ? `${parentName}.${t}` : t;
    const ft = (d.lookup(PDFName.of("FT")) as PDFName | undefined)?.decodeText() ?? inheritedFT;
    const kids = d.lookup(PDFName.of("Kids"));
    if (kids instanceof PDFArray && kids.asArray().some((k) => (doc.context.lookup(k) as PDFDict | undefined)?.get(PDFName.of("T")))) {
      for (const k of kids.asArray()) visit(k, name, ft);
      return;
    }
    if (ft !== "Sig") return;
    const widget = kids instanceof PDFArray ? (doc.context.lookup(kids.get(0)) as PDFDict) : d;
    const pRef = widget?.get(PDFName.of("P"));
    let page = pRef instanceof PDFRef ? pages.findIndex((p) => p.ref.objectNumber === pRef.objectNumber) : -1;
    if (page < 0) {
      const wref = kids instanceof PDFArray ? kids.get(0) : ref;
      page = pages.findIndex((p) => (p.node.lookup(PDFName.of("Annots")) as PDFArray | undefined)?.asArray().some((a) => a instanceof PDFRef && wref instanceof PDFRef && a.objectNumber === wref.objectNumber));
    }
    const rect = widget?.lookup(PDFName.of("Rect"));
    const v = d.lookup(PDFName.of("V"));
    if (plain && v instanceof PDFDict) {
      const vRef = d.get(PDFName.of("V"));
      const raw = vRef ? plain.context.lookup(vRef) : undefined;
      const stored = raw instanceof PDFDict ? raw.lookup(PDFName.of("Contents")) : undefined;
      if (stored instanceof PDFHexString || stored instanceof PDFString) v.set(PDFName.of("Contents"), stored);
    }
    out.push({ field: name, page: page >= 0 ? page : null, rect: rect instanceof PDFArray ? (rect.asArray().map((x) => (x as PDFNumber).asNumber()) as Rect) : null, v: v instanceof PDFDict ? v : null });
  };
  const fields = acro.lookup(PDFName.of("Fields"));
  if (fields instanceof PDFArray) for (const f of fields.asArray()) visit(f, "", undefined);
  return out;
}

const text = (d: PDFDict, k: string) => (d.lookup(PDFName.of(k)) as PDFString | PDFHexString | undefined)?.decodeText();

/** The signature fields of a document and what each signature dictionary says. */
export async function signatureFields(pdf: Pdf): Promise<SignatureInfo[]> {
  return (await rawSignatures(pdf)).map((s) => {
    const info: SignatureInfo = { field: s.field, page: s.page, rect: s.rect, signed: !!s.v };
    if (s.v) {
      const name = text(s.v, "Name"), reason = text(s.v, "Reason"), location = text(s.v, "Location"), m = text(s.v, "M");
      const sub = (s.v.lookup(PDFName.of("SubFilter")) as PDFName | undefined)?.decodeText();
      if (name) info.name = name;
      if (reason) info.reason = reason;
      if (location) info.location = location;
      if (m) info.signedAt = pdfDate(m);
      if (sub) info.subFilter = sub;
    }
    return info;
  });
}

function pdfDate(s: string): string {
  const m = /D:(\d{4})(\d{2})?(\d{2})?(\d{2})?(\d{2})?(\d{2})?([Z+-])?(\d{2})?'?(\d{2})?/.exec(s);
  if (!m) return s;
  const iso = `${m[1]}-${m[2] ?? "01"}-${m[3] ?? "01"}T${m[4] ?? "00"}:${m[5] ?? "00"}:${m[6] ?? "00"}${!m[7] || m[7] === "Z" ? "Z" : `${m[7]}${m[8] ?? "00"}:${m[9] ?? "00"}`}`;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? s : d.toISOString();
}

export interface SignatureCheck extends SignatureInfo {
  /**
   * intact: the signed bytes are unchanged and the certificate verifies the signature. broken: they are not.
   * unsupported: a signature form this module does not read (it says which). unsigned: an empty field.
   */
  integrity: "intact" | "broken" | "unsupported" | "unsigned";
  why?: string;
  /** The signature covers the whole file; false: the file was changed (appended to) after it was signed. */
  coversWholeFile?: boolean;
  signer?: { commonName: string; issuer: string; selfSigned: boolean; notBefore: string; notAfter: string; trusted: boolean };
  /** The signature's timestamp (RFC 3161), when it has one. */
  timestamp?: TimestampCheck;
  /** Whether the signer's certificate was valid and revoked at the moment judged (see the module's comment). */
  validation?: SignatureValidation;
}

export interface SignatureValidation {
  /** The moment judged: the timestamp's time when it has an intact one, else now (ISO). */
  at: string;
  /** The signer's certificate against its own validity window at that moment. */
  certificate: "valid" | "expired" | "notYetValid";
  /** What the file's /DSS says about it; unknown when it holds no CRL or OCSP answer that covers it. */
  revocation: RevocationVerdict;
}

/** What a file's /DSS holds: the CRLs, the OCSP responses and the certificates of its signatures' chains. */
interface SecurityStore {
  crls: Uint8Array[];
  ocsps: Uint8Array[];
  certs: Cert[];
}

const storeBytes = (s: PDFStream): Uint8Array => {
  try {
    return s instanceof PDFRawStream ? decodePDFRawStream(s).decode() : s.getContents();
  } catch {
    return new Uint8Array(0);
  }
};

async function securityStore(pdf: Pdf): Promise<SecurityStore> {
  const out: SecurityStore = { crls: [], ocsps: [], certs: [] };
  const doc = await loadForEdit(pdf, false);
  const dss = doc.catalog.lookup(PDFName.of("DSS"));
  if (!(dss instanceof PDFDict)) return out;
  const streams = (key: string) => {
    const a = dss.lookup(PDFName.of(key));
    return a instanceof PDFArray ? a.asArray().map((x) => doc.context.lookup(x)).filter((s): s is PDFStream => s instanceof PDFStream).map(storeBytes) : [];
  };
  out.crls = streams("CRLs");
  out.ocsps = streams("OCSPs");
  for (const der of streams("Certs"))
    try {
      out.certs.push(readCert(der));
    } catch {
      /* a DSS entry that is not a certificate is not one to judge with */
    }
  return out;
}

/** The judgement of a signer's certificate: valid at `at`, and what the store says about its revocation. */
async function judge(cert: Cert, chain: Cert[], store: SecurityStore, at: Date): Promise<SignatureValidation> {
  const certificate = at < cert.notBefore ? "notYetValid" : at > cert.notAfter ? "expired" : "valid";
  const issuerPool = [...chain, ...store.certs];
  return { at: at.toISOString(), certificate, revocation: await judgeRevocation(cert, issuerPool, store, at) };
}

/** Check every signature of a document. `trusted`: PEM certificates that count as trusted signers or issuers. */
export async function verifySignatures(pdf: Pdf, trusted: string[] = []): Promise<SignatureCheck[]> {
  const raws = await rawSignatures(pdf);
  const store = await securityStore(pdf);
  const out: SignatureCheck[] = [];
  const infos = await signatureFields(pdf);
  for (const [i, s] of raws.entries()) {
    const base = infos[i]!;
    if (!s.v) {
      out.push({ ...base, integrity: "unsigned" });
      continue;
    }
    out.push({ ...base, ...(await checkOne(pdf.bytes, s.v, trusted, store)) });
  }
  return out;
}

/** The CMS bytes of a signature dictionary's /Contents (without the zeros after the DER). */
export function contentsOf(v: PDFDict): Uint8Array | null {
  const contents = v.lookup(PDFName.of("Contents"));
  if (contents instanceof PDFHexString) return hexBytes(contents.asString());
  if (contents instanceof PDFString) return contents.asBytes();
  return null;
}

async function checkOne(bytes: Uint8Array, v: PDFDict, trusted: string[], store: SecurityStore): Promise<Omit<SignatureCheck, keyof SignatureInfo>> {
  const sub = (v.lookup(PDFName.of("SubFilter")) as PDFName | undefined)?.decodeText() ?? "";
  if (sub !== "adbe.pkcs7.detached" && sub !== "ETSI.CAdES.detached") return { integrity: "unsupported", why: `a ${sub || "signature without SubFilter"} signature is not read here (adbe.pkcs7.detached and ETSI.CAdES.detached are)` };
  const br = v.lookup(PDFName.of("ByteRange"));
  const contents = contentsOf(v);
  if (!(br instanceof PDFArray) || br.size() !== 4 || !contents) return { integrity: "broken", why: "the signature has no byte range or no contents" };
  const [a, b, c, d] = br.asArray().map((x) => (x as PDFNumber).asNumber()) as [number, number, number, number];
  if (a !== 0 || b < 0 || c < b || c + d > bytes.length) return { integrity: "broken", why: "the byte range does not fit the file" };
  const coversWholeFile = c + d === bytes.length;
  const signedBytes = new Uint8Array(b + d);
  signedBytes.set(bytes.subarray(0, b), 0);
  signedBytes.set(bytes.subarray(c, c + d), b);
  // The gap must hold exactly the hex string the dictionary says, or other bytes went unsigned.
  const gap = latin1.decode(bytes.subarray(b, c));
  if (!/^<[0-9A-Fa-f\s]*>$/.test(gap)) return { integrity: "broken", why: "the bytes the signature leaves out are not only its own contents", coversWholeFile };
  let sd: ReturnType<typeof readSignedData>;
  try {
    sd = readSignedData(trimDer(contents));
  } catch (e) {
    return { integrity: "broken", why: `the signature is not a CMS message: ${(e as Error).message}`, coversWholeFile };
  }
  const si = sd.signers[0];
  if (!si) return { integrity: "broken", why: "the CMS message has no signer", coversWholeFile };
  const r = await checkSigner(sd, si, signedBytes);
  const signer = r.cert ? await describe(r.cert, sd.certs, trusted) : undefined;
  const token = attributeValues(si.unsignedAttrs, OID.timeStampToken)[0];
  const timestamp = token ? await checkTimestamp(token.bytes, si.signature) : undefined;
  // A signature with a timestamp is judged at the time the authority attests; without one, now.
  const at = timestamp?.intact && timestamp.time ? new Date(timestamp.time) : new Date();
  const validation = r.cert ? await judge(r.cert, sd.certs, store, at) : undefined;
  const extra = { coversWholeFile, ...(signer ? { signer } : {}), ...(timestamp ? { timestamp } : {}), ...(validation ? { validation } : {}) };
  if (r.ok === true) return { integrity: "intact", ...extra };
  return { integrity: r.ok === "unsupported" ? "unsupported" : "broken", why: r.why, ...extra };
}


/** pdf-lib keeps /Contents padded with zeros after the DER: read only the DER's own length. */
function trimDer(der: Uint8Array): Uint8Array {
  if (der[0] !== 0x30) return der;
  let len = der[1]!, off = 2;
  if (len & 0x80) {
    const n = len & 0x7f;
    len = 0;
    for (let i = 0; i < n; i++) len = len * 256 + der[2 + i]!;
    off = 2 + n;
  }
  return der.subarray(0, off + len);
}

function hexBytes(hex: string): Uint8Array {
  const h = hex.replace(/[^0-9a-fA-F]/g, "");
  const out = new Uint8Array(h.length >> 1);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(h.slice(i * 2, i * 2 + 2), 16);
  return out;
}

async function describe(cert: Cert, chain: Cert[], trusted: string[]): Promise<NonNullable<SignatureCheck["signer"]>> {
  const trust = trusted.flatMap((p) => pemBlocks(p)).map((b) => readCert(b.der));
  // Trusted: the signer is a trusted certificate, or a trusted certificate issued it (directly or through the chain).
  let isTrusted = false;
  let c: Cert | undefined = cert;
  for (let hops = 0; c && hops < 8 && !isTrusted; hops++) {
    const at: Cert = c;
    if (trust.some((t) => equalBytes(t.der, at.der))) isTrusted = true;
    else {
      for (const t of trust) if (await issuedBy(at, t)) isTrusted = true;
      if (selfIssued(at)) break;
      c = chain.find((x) => x !== at && equalBytes(x.subject, at.issuer));
    }
  }
  return { commonName: cert.subjectName, issuer: cert.issuerName, selfSigned: selfIssued(cert), notBefore: cert.notBefore.toISOString(), notAfter: cert.notAfter.toISOString(), trusted: isTrusted };
}
