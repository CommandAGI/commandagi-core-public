/**
 * A PROTECTED FILE'S OWN ENCRYPTION, KEPT (ISO 32000-2 §7.6): the file key from the password that opened it, and the
 * ciphers its /Encrypt dictionary names, so an edit is written with the same /Encrypt, /ID and key. Both passwords and
 * the permissions stay exactly as the file had them, whichever password opened it, and an edit can be appended as an
 * incremental update.
 *
 * pdf-lib decrypts with its own key derivation but does not export it, and its writer re-encrypts only with a new key
 * of its own (`encrypt`); this module gives the writer the file's key instead (`context.security`).
 */
import forge from "node-forge";
import { PDFArray, PDFBool, PDFDict, PDFDocument, PDFHexString, PDFName, PDFNumber, PDFRef, PDFStream, PDFString, type PDFContext, type PDFObject } from "@cantoo/pdf-lib";
import { fileKey, hash6, ownerToUser, userValue, bin, bytes } from "./protect.ts";

type Method = "none" | "rc4" | "aesv2" | "aesv3";
type Crypt = (data: Uint8Array) => Uint8Array;

/** What pdf-lib's writer asks of `context.security`, and what the string pass of edit.ts uses. */
export interface KeptSecurity {
  getEncryptFn(num: number, gen: number): Crypt;
  encryptString(num: number, gen: number): Crypt;
  /** The raw /Encrypt dictionary and /ID, as the file has them. */
  encrypt: PDFDict;
  id: PDFArray;
  /** Streams of /Type /Metadata stay plain (/EncryptMetadata false). */
  plainMetadata: boolean;
}

const strOf = (o: PDFObject | undefined) => (o instanceof PDFString || o instanceof PDFHexString ? bin(o.asBytes()) : "");
const num = (d: PDFDict, k: string) => (d.lookup(PDFName.of(k)) as PDFNumber | undefined)?.asNumber();

function aesCbcDecryptNoPad(key: string, data: string): string {
  const d = forge.cipher.createDecipher("AES-CBC", key);
  d.start({ iv: "\0".repeat(16) });
  d.update(forge.util.createBuffer(data));
  // No padding: /UE and /OE are exactly two blocks.
  (d.finish as (unpad: () => boolean) => boolean)(() => true);
  return d.output.getBytes().slice(0, data.length);
}

/** The file key from a password (user or owner). Throws when it is neither. */
function deriveKey(enc: PDFDict, id: string, password: string): string {
  const r = num(enc, "R")!;
  const o = strOf(enc.lookup(PDFName.of("O"))), u = strOf(enc.lookup(PDFName.of("U")));
  if (r >= 5) {
    const pw = unescape(encodeURIComponent(password)).slice(0, 127);
    const h = (salt: string, extra: string) => (r === 5 ? forge.md.sha256.create().update(pw + salt + extra).digest().getBytes() : hash6(pw, salt, extra));
    const uKey = u.slice(0, 48);
    if (h(o.slice(32, 40), uKey) === o.slice(0, 32)) return aesCbcDecryptNoPad(h(o.slice(40, 48), uKey), strOf(enc.lookup(PDFName.of("OE"))));
    if (h(u.slice(32, 40), "") === u.slice(0, 32)) return aesCbcDecryptNoPad(h(u.slice(40, 48), ""), strOf(enc.lookup(PDFName.of("UE"))));
    throw new Error("the password is not this file's password");
  }
  const p = num(enc, "P")! | 0;
  const len = r === 2 ? 5 : (num(enc, "Length") ?? 40) / 8;
  const em = (enc.lookup(PDFName.of("EncryptMetadata")) as PDFBool | undefined)?.asBoolean() !== false;
  const matches = (user: string) => {
    const key = fileKey(user, o, p, id, r, len, em);
    const uv = userValue(key, id, r);
    return (r === 2 ? uv === u : uv.slice(0, 16) === u.slice(0, 16)) ? key : null;
  };
  const key = matches(password) ?? matches(ownerToUser(enc, password));
  if (!key) throw new Error("the password is not this file's password");
  return key;
}

/** The method a crypt filter name stands for (V4/V5), or the file's one cipher (V1/V2). */
function methodOf(enc: PDFDict, which: "StmF" | "StrF"): Method {
  const v = num(enc, "V")!;
  if (v < 4) return "rc4";
  const name = (enc.lookup(PDFName.of(which)) as PDFName | undefined)?.decodeText() ?? "Identity";
  if (name === "Identity") return "none";
  const cf = (enc.lookup(PDFName.of("CF")) as PDFDict | undefined)?.lookup(PDFName.of(name));
  const cfm = cf instanceof PDFDict ? (cf.lookup(PDFName.of("CFM")) as PDFName | undefined)?.decodeText() : undefined;
  return cfm === "V2" ? "rc4" : cfm === "AESV2" ? "aesv2" : cfm === "AESV3" ? "aesv3" : "none";
}

function rc4(key: string, data: Uint8Array): Uint8Array {
  const s = [...Array(256).keys()];
  let j = 0;
  for (let i = 0; i < 256; i++) {
    j = (j + s[i]! + key.charCodeAt(i % key.length)) & 255;
    [s[i], s[j]] = [s[j]!, s[i]!];
  }
  const out = new Uint8Array(data.length);
  let i = 0;
  j = 0;
  for (let k = 0; k < data.length; k++) {
    i = (i + 1) & 255;
    j = (j + s[i]!) & 255;
    [s[i], s[j]] = [s[j]!, s[i]!];
    out[k] = data[k]! ^ s[(s[i]! + s[j]!) & 255]!;
  }
  return out;
}

function aesCbc(key: string, data: Uint8Array): Uint8Array {
  const iv = forge.random.getBytesSync(16);
  const c = forge.cipher.createCipher("AES-CBC", key);
  c.start({ iv });
  c.update(forge.util.createBuffer(bin(data)));
  c.finish();
  return bytes(iv + c.output.getBytes());
}

function cryptFor(method: Method, key: string, n: number, gen: number): Crypt {
  if (method === "none") return (d) => d;
  if (method === "aesv3") return (d) => aesCbc(key, d);
  // Algorithm 1: the object's own key.
  const ext = String.fromCharCode(n & 255, (n >> 8) & 255, (n >> 16) & 255, gen & 255, (gen >> 8) & 255) + (method === "aesv2" ? "sAlT" : "");
  const objKey = forge.md.md5.create().update(key + ext).digest().getBytes().slice(0, Math.min(key.length + 5, 16));
  return method === "rc4" ? (d) => rc4(objKey, d) : (d) => aesCbc(objKey, d);
}

/** The file's own encryption, from its raw bytes and the password that opened it (empty: the empty user password). */
export async function keptSecurity(raw: Uint8Array, password: string, context: PDFContext): Promise<KeptSecurity> {
  const plain = await PDFDocument.load(raw, { ignoreEncryption: true, updateMetadata: false });
  const enc = plain.context.lookup(plain.context.trailerInfo.Encrypt as PDFObject);
  const ids = plain.context.lookup(plain.context.trailerInfo.ID as PDFObject);
  if (!(enc instanceof PDFDict) || !(ids instanceof PDFArray)) throw new Error("the file has no /Encrypt dictionary and /ID to keep");
  if ((enc.lookup(PDFName.of("Filter")) as PDFName | undefined)?.decodeText() !== "Standard") throw new Error("only the standard security handler (passwords) is kept on edit");
  const key = deriveKey(enc, strOf(ids.get(0)), password);
  const stm = methodOf(enc, "StmF"), str = methodOf(enc, "StrF");
  const plainMetadata = (enc.lookup(PDFName.of("EncryptMetadata")) as PDFBool | undefined)?.asBoolean() === false;
  const isMetadata = (n: number, gen: number) => {
    const o = context.lookup(PDFRef.of(n, gen));
    return o instanceof PDFStream && (o.dict.lookup(PDFName.of("Type")) as PDFName | undefined)?.decodeText() === "Metadata";
  };
  return {
    getEncryptFn: (n, gen) => (plainMetadata && isMetadata(n, gen) ? (d) => d : cryptFor(stm, key, n, gen)),
    encryptString: (n, gen) => cryptFor(str, key, n, gen),
    encrypt: enc.clone(context),
    id: ids.clone(context),
    plainMetadata,
  };
}
