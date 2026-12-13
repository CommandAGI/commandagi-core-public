/**
 * HOW AN EDIT IS WRITTEN INTO THE .pdf ITSELF. A PDF is an open standard and stays itself: an edit is written into the
 * file, never beside it.
 *
 *   incremental   the default. The changed and new objects are appended after the file's last byte with a new
 *                 cross-reference section (ISO 32000-2 §7.5.6), so every byte before stays as it was: an existing
 *                 signature still covers what it signed, and the previous version is still in the file.
 *   rewrite       the whole file written again, every object still referenced kept and nothing else. An edit that
 *                 must not leave the previous content readable (a redaction, removing pages, protecting) rewrites.
 *
 * An encrypted file keeps its own protection either way (./security.ts): the same /Encrypt, /ID and file key, so
 * both its passwords and its permissions stay as they were, whichever password opened it.
 *
 * Which objects changed is found by comparing each object's bytes before and after the edit, so an edit made through
 * pdf-lib's low-level dictionaries is never lost from an incremental update.
 */
import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFRef, PDFStream, PDFString, type PDFObject } from "@cantoo/pdf-lib";
import { openPdf, type Pdf } from "./document.ts";
import { requireRight } from "./protect.ts";
import { keptSecurity, type KeptSecurity } from "./security.ts";

export type SaveMode = "incremental" | "rewrite";

export interface Protection {
  userPassword?: string;
  ownerPassword?: string;
  permissions?: Permissions;
}

/** What a person who opens a protected file with the open password may do (the permissions password may do all). */
export interface Permissions {
  printing?: boolean | "lowResolution" | "highResolution";
  modifying?: boolean;
  copying?: boolean;
  annotating?: boolean;
  fillingForms?: boolean;
  contentAccessibility?: boolean;
  documentAssembly?: boolean;
}

export interface EditOptions {
  mode?: SaveMode;
  /** Write the result encrypted with these passwords (a rewrite). */
  protect?: Protection;
  /** Write the result without encryption (a rewrite; the file must have been opened with its permissions password, or have none). */
  unprotect?: boolean;
  /** Leave the Info dictionary's ModDate as it is. */
  keepModified?: boolean;
  /** The right a protected file must grant for this edit (./protect.ts); the owner password grants all. */
  needs?: keyof Permissions;
}

/** pdf-lib's view of one version, ready to edit. */
export async function loadForEdit(pdf: Pdf, incremental: boolean): Promise<PDFDocument> {
  // A file protected by an owner password only opens with the empty user password.
  const password = pdf.password ?? (pdf.encrypted ? "" : undefined);
  // preserveXFA: pdf-lib would otherwise drop an XFA form's packet as soon as its form is read, so every edit of such a
  // file lost it. An edit of the AcroForm keeps the packet as it was (the packet's own data is not updated).
  return PDFDocument.load(pdf.bytes, { forIncrementalUpdate: incremental, updateMetadata: false, preserveXFA: true, ...(password !== undefined ? { password } : { ignoreEncryption: true }) });
}

/** A 53-bit hash of each indirect object's bytes, by object number. */
export function fingerprints(doc: PDFDocument): Map<number, number> {
  const out = new Map<number, number>();
  for (const [ref, obj] of doc.context.enumerateIndirectObjects()) out.set(ref.objectNumber, hashObject(obj));
  return out;
}
function hashObject(obj: PDFObject): number {
  const buf = new Uint8Array(obj.sizeInBytes());
  obj.copyBytesInto(buf, 0);
  let h1 = 0xdeadbeef ^ buf.length, h2 = 0x41c6ce57 ^ buf.length;
  for (let i = 0; i < buf.length; i++) {
    const c = buf[i]!;
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return 4294967296 * (2097151 & h2) + (h1 >>> 0);
}

/** Append what changed since `before` (fingerprints taken at load) as an incremental update; the whole file. */
export async function commitChanges(doc: PDFDocument, before: Map<number, number>): Promise<Uint8Array> {
  // An attachment, an embedded font or a document script is written into the file at flush time, which pdf-lib does
  // inside its own commit: flush here so the objects those make are in the set of what changed.
  await doc.flush();
  // pdf-lib marks every dictionary it sets, changed or not; what is written is what differs.
  const snapshot = doc.context.snapshot as unknown as { changedObjects: Set<number> };
  const now = fingerprints(doc);
  snapshot.changedObjects = new Set([...now].filter(([n, h]) => before.get(n) !== h).map(([n]) => n));
  const kept = (doc.context as unknown as { security?: KeptSecurity | unknown }).security;
  if (kept && typeof kept === "object" && "encryptString" in kept) encryptStrings(doc, snapshot.changedObjects);
  return doc.commit({ useObjectStreams: false });
}

/** Write with the file's own encryption: its /Encrypt and /ID as they are, and its key. */
async function keepProtection(doc: PDFDocument, pdf: Pdf): Promise<void> {
  const sec = await keptSecurity(pdf.bytes, pdf.password ?? "", doc.context);
  const t = doc.context.trailerInfo as { Encrypt?: PDFObject; ID?: PDFObject };
  // The decrypting parser may have read the /Encrypt strings as encrypted ones: the raw dictionary goes back.
  if (t.Encrypt instanceof PDFRef) doc.context.assign(t.Encrypt, sec.encrypt);
  else t.Encrypt = sec.encrypt;
  t.ID = sec.id;
  (doc.context as unknown as { security: KeptSecurity }).security = sec;
}

/** Every object reachable from the trailer (the catalog, the Info dictionary). */
export function reachable(doc: PDFDocument): Set<number> {
  const seen = new Set<number>();
  const stack: PDFObject[] = [];
  const t = doc.context.trailerInfo;
  for (const r of [t.Root, t.Info, t.Encrypt]) if (r) stack.push(r as PDFObject);
  while (stack.length) {
    const o = stack.pop()!;
    if (o instanceof PDFRef) {
      if (seen.has(o.objectNumber)) continue;
      seen.add(o.objectNumber);
      const target = doc.context.lookup(o);
      if (target) stack.push(target);
    } else if (o instanceof PDFDict) {
      for (const [, v] of o.entries()) stack.push(v);
    } else if (o instanceof PDFArray) {
      for (let i = 0; i < o.size(); i++) stack.push(o.get(i));
    } else if (o instanceof PDFStream) {
      stack.push(o.dict);
    }
  }
  return seen;
}

/** Drop every object nothing reaches, so a rewrite carries nothing a person removed. */
export function collectGarbage(doc: PDFDocument): number {
  const keep = reachable(doc);
  let dropped = 0;
  for (const [ref] of doc.context.enumerateIndirectObjects()) {
    if (!keep.has(ref.objectNumber)) {
      doc.context.delete(ref);
      dropped++;
    }
  }
  return dropped;
}

/**
 * Apply `change` to a version and write the next version. `change` may return a value (an id it made), which comes
 * back beside the new version.
 */
export async function editPdf<T = void>(pdf: Pdf, change: (doc: PDFDocument) => T | Promise<T>, opts: EditOptions = {}): Promise<{ pdf: Pdf; result: T }> {
  const encrypted = pdf.encrypted;
  if (encrypted && opts.needs) await requireRight(pdf, opts.needs);
  const keep = encrypted && !opts.protect && !opts.unprotect;
  const rewrite = opts.mode === "rewrite" || !!opts.protect || !!opts.unprotect;
  const doc = await loadForEdit(pdf, !rewrite);
  // pdf-lib looks for the object holding each changed dictionary through every object of the file (slow on a long
  // file, and done even when a stream's length is measured); what changed is found by fingerprints here instead.
  const ctx = doc.context as unknown as { registerObjectChange: (o: unknown) => void };
  if (!rewrite) ctx.registerObjectChange = () => {};
  let result: T;
  let bytes: Uint8Array;
  try {
    const before = rewrite ? null : fingerprints(doc);
    result = await change(doc);
    // What a change only queues (an attached file, a font) is written into the document by `flush`; it must be here,
    // before the fingerprints that say which objects the incremental update appends.
    await doc.flush();
    if (!opts.keepModified) doc.setModificationDate(new Date());
    if (keep) await keepProtection(doc, pdf);
    if (!rewrite) {
      bytes = await commitChanges(doc, before!);
    } else {
      if (!keep) delete (doc.context.trailerInfo as { Encrypt?: unknown }).Encrypt;
      collectGarbage(doc);
      if (opts.protect) {
        doc.encrypt({ ...opts.protect, algorithm: "AES-256" });
        encryptStrings(doc);
      } else if (keep) encryptStrings(doc);
      bytes = await doc.save({ useObjectStreams: !opts.protect && !keep, updateFieldAppearances: false });
    }
  } finally {
    delete (ctx as { registerObjectChange?: unknown }).registerObjectChange;
  }
  const password = opts.protect ? (opts.protect.userPassword || opts.protect.ownerPassword) : opts.unprotect ? undefined : pdf.password;
  return { pdf: await openPdf(bytes, password !== undefined ? { password } : {}), result };
}

/**
 * Encrypt every string of every object (ISO 32000-2 § 7.6.1): pdf-lib's writer encrypts streams only, so a reader
 * would decrypt plain strings into noise (a comment's text, its author, the title). Left as they are: the strings of
 * the /Encrypt dictionary, and a signature's /Contents.
 */
function encryptStrings(doc: PDFDocument, only?: Set<number>): void {
  const security = (doc.context as unknown as { security?: { getEncryptFn(obj: number, gen: number): (b: Uint8Array) => Uint8Array; encryptString?(obj: number, gen: number): (b: Uint8Array) => Uint8Array } }).security;
  if (!security) return;
  const enc = doc.context.trailerInfo.Encrypt;
  const skip = enc instanceof PDFRef ? enc.objectNumber : -1;
  const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
  for (const [ref, obj] of doc.context.enumerateIndirectObjects()) {
    if (ref.objectNumber === skip || (only && !only.has(ref.objectNumber))) continue;
    // A file's own crypt filters may treat strings and streams differently (StrF, StmF).
    const fn = (security.encryptString ?? security.getEncryptFn).call(security, ref.objectNumber, ref.generationNumber);
    const visit = (v: PDFObject): PDFObject | null => {
      if (v instanceof PDFString || v instanceof PDFHexString) return PDFHexString.of(hex(fn(v.asBytes())));
      if (v instanceof PDFArray) for (let i = 0; i < v.size(); i++) {
        const r = visit(v.get(i));
        if (r) v.set(i, r);
      }
      else if (v instanceof PDFDict) {
        const sig = ["Sig", "DocTimeStamp"].includes((v.get(PDFName.of("Type")) as PDFName | undefined)?.decodeText?.() ?? "");
        for (const [k, x] of v.entries()) {
          if (sig && k.decodeText() === "Contents") continue;
          const r = visit(x);
          if (r) v.set(k, r);
        }
      } else if (v instanceof PDFStream) visit(v.dict);
      return null;
    };
    visit(obj);
  }
}

/** The same edit, when it makes nothing to return. */
export async function edit(pdf: Pdf, change: (doc: PDFDocument) => void | Promise<void>, opts: EditOptions = {}): Promise<Pdf> {
  return (await editPdf(pdf, change, opts)).pdf;
}

/** Look up a ref given as pdf.js names it ("12R", "12R3" for generation 3). */
export function refOf(id: string): PDFRef {
  const m = /^(\d+)R(\d*)$/.exec(id);
  if (!m) throw new Error(`${id} does not name an object (pdf.js ids look like 12R)`);
  return PDFRef.of(Number(m[1]), m[2] ? Number(m[2]) : 0);
}
export const idOf = (ref: PDFRef) => `${ref.objectNumber}R${ref.generationNumber ? ref.generationNumber : ""}`;
