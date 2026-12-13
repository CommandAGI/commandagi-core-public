// THE FILES AN ASSEMBLY PLACES, SENT BY THEIR ADDRESS (docs/formats.md § a 3D document as it is built).
//
// A placed STEP or IGES file is megabytes, and a cloud place takes a request of about 6 MB (a Lambda function URL).
// So a caller may name such a file by its address and the sha256 of its bytes (`{ format, address, sha256 }`) instead
// of sending its text (`{ format, data }`). The request then also carries `partsFrom: { url, grant }`: where this
// service reads a file by its address, and the short-lived grant that lets it read exactly the addresses that request
// names (the api worker mints it at its kernel door, routes/threed.ts, for the caller's own reads).
//
// Each distinct file is read once per request, and kept here by its sha256 (a bounded LRU), so the next request that
// names the same bytes reads nothing. A changed file has another sha256: a miss, read again and built again. What is read
// must hash to the sha256 the request named: otherwise the file changed between the caller's read and this one, and
// the request is refused by the file's address, never built from bytes nobody asked for.
import { createHash } from "node:crypto";
import { ObserveCache } from "./observe-cache.js";

/** Where a request's placed files are read by their address, and the grant that reads them. */
export interface PartsFrom {
  url: string;
  grant: string;
}

/** A placed file the service could not read by its address, named by it. */
export class PartRefused extends Error {
  constructor(
    readonly address: string,
    reason: string,
  ) {
    super(`${address}: ${reason}`);
    this.name = "PartRefused";
  }
}

/**
 * The files read by address, by their sha256: at most 256 MiB of text (an instance has 3008 MB, most of it the OCCT heap;
 * the LabRat bench places 38 MB) and at most 512 files.
 */
export const partCache = new ObserveCache<string>({ maxEntries: 512, maxBytes: 256 * 1024 * 1024 });
/** Files read by address and files answered from the cache, for the checks. */
export const partReads = { fetched: 0, kept: 0 };

const SHA256 = /^[0-9a-f]{64}$/;
const sha256Of = (bytes: Uint8Array | string) => createHash("sha256").update(bytes).digest("hex");
const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/**
 * `params` with each placed file named by its address read in (`{ format, data }`), and the version each placed file
 * with an address was built from (`versions`: address → sha256). Throws a {@link PartRefused} naming the file that
 * cannot be read, or whose bytes are not the ones the request named.
 */
export async function resolvePartsByAddress(
  params: Record<string, unknown>,
  { fetchImpl = fetch, cache = partCache }: { fetchImpl?: typeof fetch; cache?: ObserveCache<string> } = {},
): Promise<{ params: Record<string, unknown>; versions: Record<string, string> }> {
  const { partsFrom, ...rest } = params;
  const parts = rest.parts;
  const versions: Record<string, string> = {};
  if (!isObject(parts)) return { params: rest, versions };
  const from = isObject(partsFrom) && typeof partsFrom.url === "string" && typeof partsFrom.grant === "string" ? (partsFrom as unknown as PartsFrom) : null;
  // One read per distinct file, however many keys (placements) name it.
  const reads = new Map<string, Promise<string>>();
  const read = (address: string, sha256: string): Promise<string> => {
    let got = reads.get(sha256);
    if (!got) {
      got = readOne(address, sha256, from, fetchImpl, cache);
      reads.set(sha256, got);
    }
    return got;
  };
  const out: Record<string, unknown> = {};
  await Promise.all(
    Object.entries(parts).map(async ([key, part]) => {
      if (!isObject(part) || typeof part.address !== "string") {
        out[key] = part;
        return;
      }
      const address = part.address;
      const named = typeof part.sha256 === "string" ? part.sha256 : null;
      if (named !== null && !SHA256.test(named)) throw new PartRefused(address, "its sha256 is not 64 hexadecimal digits");
      if (typeof part.data === "string") {
        // Sent whole beside its address (a local host's request): its version is the bytes sent.
        const sha256 = sha256Of(part.data);
        if (named !== null && named !== sha256) throw new PartRefused(address, `the text sent is sha256 ${sha256}, and the request names ${named}`);
        versions[address] = sha256;
        out[key] = { format: part.format, data: part.data };
        return;
      }
      if (named === null) throw new PartRefused(address, "a file placed by its address needs its sha256");
      versions[address] = named;
      out[key] = { format: part.format, data: await read(address, named) };
    }),
  );
  return { params: { ...rest, parts: out }, versions };
}

async function readOne(address: string, sha256: string, from: PartsFrom | null, fetchImpl: typeof fetch, cache: ObserveCache<string>): Promise<string> {
  const kept = cache.get(sha256);
  if (kept !== undefined) {
    partReads.kept++;
    return kept;
  }
  if (!from) throw new PartRefused(address, "it is placed by its address, and the request names no reader for it (partsFrom)");
  const url = new URL(from.url);
  url.searchParams.set("address", address);
  url.searchParams.set("sha256", sha256);
  let r: Response;
  try {
    r = await fetchImpl(url, { headers: { authorization: `Bearer ${from.grant}` } });
  } catch (e) {
    throw new PartRefused(address, `it could not be read (${e instanceof Error ? e.message : String(e)})`);
  }
  if (!r.ok) {
    const text = await r.text().catch(() => "");
    let why = text.slice(0, 240);
    try {
      const body = JSON.parse(text) as { detail?: unknown; error?: unknown };
      why = String(body.detail ?? body.error ?? why);
    } catch {
      /* the reader's words as it sent them */
    }
    throw new PartRefused(address, `it could not be read (${r.status}${why ? `: ${why}` : ""})`);
  }
  const bytes = new Uint8Array(await r.arrayBuffer());
  const got = sha256Of(bytes);
  if (got !== sha256) throw new PartRefused(address, `it changed since the request named it (it is sha256 ${got} now, the request named ${sha256}); ask again`);
  const text = new TextDecoder().decode(bytes);
  partReads.fetched++;
  cache.set(sha256, text, bytes.byteLength);
  return text;
}
