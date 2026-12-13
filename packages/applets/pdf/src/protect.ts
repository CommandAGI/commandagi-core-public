/**
 * PROTECTION (ISO 32000-2 §7.6.4, the standard security handler): a password to open the file (the user password),
 * a password that grants every right (the owner, or permissions, password), and the permissions a person who opens
 * it with the user password has. Written with AES-256 (revision 6).
 *
 * Authority over a protected file: the owner password grants all of it. A file opened with its user password only
 * may be edited as its permissions say (annotating, filling forms, assembling pages, modifying), and its protection
 * may not be changed or removed. Which password opened it is computed here from the /Encrypt dictionary
 * (revisions 2 to 6), not taken on trust.
 */
import forge from "node-forge";
import { PDFDict, PDFName, PDFNumber, PDFString, PDFHexString, PDFDocument } from "@cantoo/pdf-lib";
import type { Pdf } from "./document.ts";
import { edit, type EditOptions, type Permissions, type Protection } from "./edit.ts";

export interface Rights {
  encrypted: boolean;
  /** The owner password opened it (or the file has no protection): every right. */
  owner: boolean;
  permissions: Required<Permissions>;
  /** The cipher: "AES-256", "AES-128", "RC4-128", "RC4-40". */
  cipher?: string;
}

const ALL: Required<Permissions> = { printing: "highResolution", modifying: true, copying: true, annotating: true, fillingForms: true, contentAccessibility: true, documentAssembly: true };

export const bin = (b: Uint8Array) => {
  let s = "";
  for (let i = 0; i < b.length; i += 8192) s += String.fromCharCode.apply(null, b.subarray(i, i + 8192) as unknown as number[]);
  return s;
};
export const bytes = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0) & 255);

function rc4(key: string, data: string): string {
  const s = [...Array(256).keys()];
  let j = 0;
  for (let i = 0; i < 256; i++) {
    j = (j + s[i]! + key.charCodeAt(i % key.length)) & 255;
    [s[i], s[j]] = [s[j]!, s[i]!];
  }
  let out = "";
  let i = 0;
  j = 0;
  for (let k = 0; k < data.length; k++) {
    i = (i + 1) & 255;
    j = (j + s[i]!) & 255;
    [s[i], s[j]] = [s[j]!, s[i]!];
    out += String.fromCharCode(data.charCodeAt(k) ^ s[(s[i]! + s[j]!) & 255]!);
  }
  return out;
}

const PAD = bin(new Uint8Array([0x28, 0xbf, 0x4e, 0x5e, 0x4e, 0x75, 0x8a, 0x41, 0x64, 0x00, 0x4e, 0x56, 0xff, 0xfa, 0x01, 0x08, 0x2e, 0x2e, 0x00, 0xb6, 0xd0, 0x68, 0x3e, 0x80, 0x2f, 0x0c, 0xa9, 0xfe, 0x64, 0x53, 0x69, 0x7a]));
const md5 = (s: string) => forge.md.md5.create().update(s).digest().getBytes();
const padded = (pw: string) => (pw + PAD).slice(0, 32);

/** Algorithm 2 of ISO 32000-2: the file key from a user password (revisions 2–4). */
export function fileKey(pw: string, o: string, p: number, id: string, r: number, len: number, encryptMetadata: boolean): string {
  let input = padded(pw) + o + String.fromCharCode(p & 255, (p >> 8) & 255, (p >> 16) & 255, (p >>> 24) & 255) + id;
  if (r >= 4 && !encryptMetadata) input += "\xff\xff\xff\xff";
  let h = md5(input);
  if (r >= 3) for (let i = 0; i < 50; i++) h = md5(h.slice(0, len));
  return h.slice(0, len);
}

/** Algorithms 4 and 5: the /U a user password gives. */
export function userValue(key: string, id: string, r: number): string {
  if (r === 2) return rc4(key, PAD);
  let x = rc4(key, md5(PAD + id));
  for (let i = 1; i <= 19; i++) x = rc4([...key].map((c) => String.fromCharCode(c.charCodeAt(0) ^ i)).join(""), x);
  return x;
}

/** Algorithm 2.B (revision 6): the hash of a password with a salt (and the user key for an owner check). */
export function hash6(pw: string, salt: string, u: string): string {
  let k = forge.md.sha256.create().update(pw + salt + u).digest().getBytes();
  for (let round = 0; ; round++) {
    const k1 = (pw + k + u).repeat(64);
    const cipher = forge.cipher.createCipher("AES-CBC", k.slice(0, 16));
    cipher.start({ iv: k.slice(16, 32) });
    cipher.update(forge.util.createBuffer(k1));
    cipher.finish();
    const e = cipher.output.getBytes().slice(0, k1.length);
    let sum = 0;
    for (let i = 0; i < 16; i++) sum += e.charCodeAt(i);
    const md = [forge.md.sha256, forge.md.sha384, forge.md.sha512][sum % 3]!;
    k = md.create().update(e).digest().getBytes();
    if (round >= 63 && e.charCodeAt(e.length - 1) <= round - 31) break;
  }
  return k.slice(0, 32);
}

/** Algorithm 7 (revisions 2–4): the padded user password an owner password's key decrypts from /O. */
export function ownerToUser(enc: PDFDict, password: string): string {
  const r = (enc.lookup(PDFName.of("R")) as PDFNumber).asNumber();
  const o = strOf(enc, "O");
  const len = ((enc.lookup(PDFName.of("Length")) as PDFNumber | undefined)?.asNumber() ?? 40) / 8;
  let h = md5(padded(password));
  if (r >= 3) for (let i = 0; i < 50; i++) h = md5(h);
  const key = h.slice(0, r === 2 ? 5 : len);
  let user = o;
  if (r === 2) user = rc4(key, o);
  else for (let i = 19; i >= 0; i--) user = rc4([...key].map((c) => String.fromCharCode(c.charCodeAt(0) ^ i)).join(""), user);
  return user;
}

const strOf = (enc: PDFDict, k: string) => {
  const v = enc.lookup(PDFName.of(k));
  return v instanceof PDFString || v instanceof PDFHexString ? bin(v.asBytes()) : "";
};

/** Whether `password` is the owner password of an /Encrypt dictionary. */
function isOwnerPassword(enc: PDFDict, id: string, password: string): boolean {
  const r = (enc.lookup(PDFName.of("R")) as PDFNumber).asNumber();
  const o = strOf(enc, "O"), u = strOf(enc, "U");
  if (r >= 5) {
    const pw = unescape(encodeURIComponent(password)).slice(0, 127);
    const salt = o.slice(32, 40), uKey = u.slice(0, 48);
    const h = r === 5 ? forge.md.sha256.create().update(pw + salt + uKey).digest().getBytes() : hash6(pw, salt, uKey);
    return h === o.slice(0, 32);
  }
  const p = (enc.lookup(PDFName.of("P")) as PDFNumber).asNumber();
  const len = ((enc.lookup(PDFName.of("Length")) as PDFNumber | undefined)?.asNumber() ?? 40) / 8;
  const em = (enc.lookup(PDFName.of("EncryptMetadata")) as { asBoolean?: () => boolean } | undefined)?.asBoolean?.() !== false;
  const fk = fileKey(ownerToUser(enc, password), o, p, id, r, r === 2 ? 5 : len, em);
  const uv = userValue(fk, id, r);
  return r === 2 ? uv === u : uv.slice(0, 16) === u.slice(0, 16);
}

/** What a person may do with this version, given the password it was opened with. */
export async function rightsOf(pdf: Pdf): Promise<Rights> {
  const doc = await PDFDocument.load(pdf.bytes, { ignoreEncryption: true, updateMetadata: false });
  const enc = doc.context.lookup(doc.context.trailerInfo.Encrypt as never);
  if (!(enc instanceof PDFDict)) return { encrypted: false, owner: true, permissions: ALL };
  const ids = doc.context.lookup(doc.context.trailerInfo.ID as never) as { get(i: number): PDFString | PDFHexString } | undefined;
  const id = ids ? bin(ids.get(0).asBytes()) : "";
  const p = (enc.lookup(PDFName.of("P")) as PDFNumber).asNumber() | 0;
  const on = (bit: number) => (p & (1 << (bit - 1))) !== 0;
  const v = (enc.lookup(PDFName.of("V")) as PDFNumber).asNumber();
  const len = (enc.lookup(PDFName.of("Length")) as PDFNumber | undefined)?.asNumber();
  const cipher = v === 5 ? "AES-256" : v === 4 ? "AES-128" : len && len > 40 ? "RC4-128" : "RC4-40";
  const owner = isOwnerPassword(enc, id, pdf.password ?? "");
  const permissions: Required<Permissions> = owner
    ? ALL
    : { printing: on(3) ? (on(12) ? "highResolution" : "lowResolution") : false, modifying: on(4), copying: on(5), annotating: on(6), fillingForms: on(9) || on(6), contentAccessibility: on(10), documentAssembly: on(11) || on(4) };
  return { encrypted: true, owner, permissions, cipher };
}

/** Refuse an edit the version's rights do not allow. */
export async function requireRight(pdf: Pdf, right: keyof Permissions | "owner"): Promise<void> {
  if (!pdf.encrypted) return;
  const r = await rightsOf(pdf);
  if (r.owner) return;
  if (right === "owner") throw new Error("changing a file's protection needs its permissions (owner) password");
  if (!r.permissions[right]) throw new Error(`this file's permissions do not allow ${RIGHT_WORDS[right]} (open it with its permissions password)`);
}
const RIGHT_WORDS: Record<keyof Permissions, string> = { printing: "printing", modifying: "changing it", copying: "copying its text", annotating: "commenting", fillingForms: "filling its form", contentAccessibility: "reading it aloud", documentAssembly: "changing its pages" };

/** Protect a PDF (the Protect operation's parameters): a password to open it, one to change it, what the first allows. */
export interface ProtectParams {
  /** Asked when the file is opened. Empty: it opens without one. @widget password @default "" */
  openPassword: string;
  /** Changes the protection and allows everything. Empty: the open password. @widget password @default "" */
  permissionsPassword: string;
  /** What a person who opens the file with the open password may change. @default "comment" */
  allow: "all" | "comment" | "fill" | "none";
  /** How they may print it. @default "highResolution" */
  printing: "highResolution" | "lowResolution" | "none";
}

const ALLOW: Record<ProtectParams["allow"], Permissions> = {
  all: {},
  comment: { modifying: false, documentAssembly: false },
  fill: { modifying: false, documentAssembly: false, annotating: false },
  none: { modifying: false, documentAssembly: false, annotating: false, fillingForms: false, copying: false },
};

/** The engine's Protection of the operation's parameters. */
export function protectionOf(p: ProtectParams): Protection {
  const userPassword = p.openPassword, ownerPassword = p.permissionsPassword || userPassword;
  return { ...(userPassword ? { userPassword } : {}), ...(ownerPassword ? { ownerPassword } : {}), permissions: { ...ALLOW[p.allow], printing: p.printing === "none" ? false : p.printing } };
}

/** Protect with passwords and permissions (AES-256). A protected file needs its owner password to be protected again. */
export async function protect(pdf: Pdf, protection: Protection, opts: EditOptions = {}): Promise<Pdf> {
  if (!protection.userPassword && !protection.ownerPassword) throw new Error("protection needs a password to open the file, or a permissions password, or both");
  await requireRight(pdf, "owner");
  return edit(pdf, () => {}, { ...opts, protect: { ...protection, ownerPassword: protection.ownerPassword || protection.userPassword } });
}

/** Remove the protection (the file opens without a password). Needs the owner password. */
export async function unprotect(pdf: Pdf, opts: EditOptions = {}): Promise<Pdf> {
  if (!pdf.encrypted) return pdf;
  await requireRight(pdf, "owner");
  return edit(pdf, () => {}, { ...opts, unprotect: true });
}

