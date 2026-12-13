/**
 * TIMESTAMPS (RFC 3161): ask a timestamp authority the person names to sign the hash of a signature value, and read
 * the token back. No authority is built in: the PDF app takes it from the `pdf.timestampAuthority` setting, and in
 * a browser through the local host (an authority sends no CORS headers), which posts only to that setting's URL.
 */
import { OID, algorithm, bool, checkSigner, digest, equalBytes, int, nul, octets, oidOf, readDer, readSignedData, seq, textOf, timeOf, HASH_OF_OID, type Der } from "./cms.ts";

/** A TimeStampReq (SHA-256 imprint, a nonce, and the authority's certificate asked for). */
export function timestampRequest(imprint: Uint8Array): { der: Uint8Array; nonce: Uint8Array } {
  const nonce = new Uint8Array(8);
  crypto.getRandomValues(nonce);
  nonce[0] = nonce[0]! & 0x7f || 1;
  return { der: seq(int(1), seq(algorithm(OID.sha256, nul()), octets(imprint)), int(nonce), bool(true)), nonce };
}

const STATUS = ["granted", "granted with modifications", "rejection", "waiting", "revocation warning", "revocation notification"];

/** The token of a TimeStampResp, checked to answer this request (status, nonce, imprint). */
export function tokenOfResponse(resp: Uint8Array, request: { nonce: Uint8Array; imprint: Uint8Array }): Uint8Array {
  const r = readDer(resp);
  const info = r.kids[0];
  const status = info?.kids[0] ? Number(BigInt(`0x${Array.from(info.kids[0].content, (b) => b.toString(16).padStart(2, "0")).join("") || "0"}`)) : -1;
  if (status !== 0 && status !== 1) {
    const text = info?.kids[1]?.kids.map(textOf).join("; ");
    throw new Error(`the timestamp authority refused: ${STATUS[status] ?? `status ${status}`}${text ? ` (${text})` : ""}`);
  }
  const token = r.kids[1];
  if (!token) throw new Error("the timestamp authority sent no token");
  const tst = tstInfo(token.bytes);
  if (!tst.nonce || !equalBytes(strip(tst.nonce), strip(request.nonce))) throw new Error("the timestamp answers another request (its nonce differs)");
  if (!equalBytes(tst.imprint, request.imprint)) throw new Error("the timestamp is of another hash");
  return token.bytes;
}
const strip = (b: Uint8Array) => {
  let i = 0;
  while (i < b.length - 1 && b[i] === 0) i++;
  return b.subarray(i);
};

/** Ask `url` for a token over `imprint` (the SHA-256 of a signature value). */
export async function requestTimestamp(url: string, imprint: Uint8Array, fetchImpl: typeof fetch = fetch): Promise<Uint8Array> {
  const req = timestampRequest(imprint);
  const res = await fetchImpl(url, { method: "POST", headers: { "Content-Type": "application/timestamp-query" }, body: req.der as BodyInit });
  if (!res.ok) throw new Error(`the timestamp authority ${url} answered ${res.status}${res.statusText ? ` ${res.statusText}` : ""}`);
  return tokenOfResponse(new Uint8Array(await res.arrayBuffer()), { nonce: req.nonce, imprint });
}

interface TstInfo {
  hashOid: string;
  imprint: Uint8Array;
  time: Date;
  nonce?: Uint8Array;
  tsa?: string;
}

function tstInfo(token: Uint8Array): TstInfo & { sd: ReturnType<typeof readSignedData> } {
  const sd = readSignedData(token);
  if (sd.eContentType !== OID.tstInfo || !sd.eContent) throw new Error("the token holds no TSTInfo");
  const t = readDer(sd.eContent).kids;
  const mi = t[2]!;
  const out: TstInfo & { sd: typeof sd } = { sd, hashOid: oidOf(mi.kids[0]!.kids[0]!), imprint: mi.kids[1]!.content, time: timeOf(t[4]!) };
  for (const k of t.slice(5)) {
    if (k.cls === 0 && k.tag === 2) out.nonce = k.content;
    else if (k.cls === 2 && k.tag === 0) out.tsa = nameOfGeneral(k.kids[0]);
  }
  return out;
}

function nameOfGeneral(g: Der | undefined): string | undefined {
  if (!g) return undefined;
  if (g.tag === 4) {
    const parts = g.kids[0]!.kids.flatMap((rdn) => rdn.kids.map((atv) => [oidOf(atv.kids[0]!), textOf(atv.kids[1]!)] as const));
    return parts.find(([o]) => o === OID.commonName)?.[1] ?? parts.map(([, v]) => v).join(", ");
  }
  return textOf(g);
}

export interface TimestampCheck {
  /** When the authority says the signature existed (ISO). */
  time: string;
  /** The authority (its certificate's common name). */
  authority: string;
  /** The token is of this signature value and the authority's key verifies it. */
  intact: boolean;
  why?: string;
}

/** Check a timestamp token against the signature value it should cover. */
export async function checkTimestamp(token: Uint8Array, signatureValue: Uint8Array): Promise<TimestampCheck> {
  let t: ReturnType<typeof tstInfo>;
  try {
    t = tstInfo(token);
  } catch (e) {
    return { time: "", authority: "", intact: false, why: (e as Error).message };
  }
  const signer = t.sd.signers[0];
  const base = { time: t.time.toISOString(), authority: t.tsa ?? "" };
  const hash = HASH_OF_OID[t.hashOid];
  if (!hash) return { ...base, intact: false, why: `the token's hash ${t.hashOid} is not read here` };
  if (!equalBytes(t.imprint, await digest(hash, signatureValue))) return { ...base, intact: false, why: "the token is of another signature" };
  if (!signer) return { ...base, intact: false, why: "the token has no signer" };
  const r = await checkSigner(t.sd, signer, t.sd.eContent!);
  const authority = r.cert?.subjectName ?? base.authority;
  return r.ok === true ? { ...base, authority, intact: true } : { ...base, authority, intact: false, why: r.why };
}
