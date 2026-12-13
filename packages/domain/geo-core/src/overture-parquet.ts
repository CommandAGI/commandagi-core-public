// OVERTURE'S BUILDINGS BY RANGE READS — the pure half of reading Overture Maps' buildings theme from its GeoParquet
// release, one tile at a time, with no publish step (docs/worlds-and-runs.md § buildings filled; docs/research/
// matrix-photoreal.md § Overture read in the worker). The api worker's door does the reads and parses Parquet
// (api-worker `data/overture-geoparquet.ts`); this names the bucket, reads its listings, holds the release's index of
// row-group boxes and turns a row into the feature `mergeOverture` takes.
//
// The release: Overture keeps each release 60 days (`x-amz-expiration: … "release data 60 day retention"` on every
// file), so the reader takes the newest release the bucket lists, not a pinned one.
//
// The index: each file's footer holds every row group's `bbox.*` statistics (GeoParquet 1.1's covering). A row group
// whose box meets the tile is read; the others are not. The index keeps those boxes rounded outward to 1e-5° (about
// 1 m), so a group it rules out has no row in the tile.
//
// Licence (checked 2026-11-03 and 2026-11-04 on docs.overturemaps.org/attribution): the buildings theme is ODbL; each
// row's `sources` names its dataset and licence, and the feature keeps them (building-fill.ts `FOOTPRINT_CREDITS`).

import type { OvertureFeature } from "./building-fill.js";

/** Overture's AWS Open Data bucket, read anonymously over HTTPS. */
export const OVERTURE_BUCKET_URL = "https://overturemaps-us-west-2.s3.us-west-2.amazonaws.com";

/** The prefix of a release's buildings files. */
export const overtureBuildingsPrefix = (release: string): string => `release/${release}/theme=buildings/type=building/`;

/** A ListObjectsV2 request of the bucket: the keys under `prefix`, or (with `delimiter`) its sub-prefixes. */
export function overtureListUrl(prefix: string, opts: { delimiter?: string; token?: string } = {}): string {
  const q = new URLSearchParams({ "list-type": "2", prefix });
  if (opts.delimiter) q.set("delimiter", opts.delimiter);
  if (opts.token) q.set("continuation-token", opts.token);
  return `${OVERTURE_BUCKET_URL}/?${q}`;
}

export interface OvertureFile {
  key: string;
  size: number;
}

const XML_ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const unescapeXml = (s: string) => s.replace(/&(amp|lt|gt|quot|apos);/g, (_, e: string) => XML_ENTITIES[e]!);

/** The elements named `tag` in `xml`, each element's text (S3's ListBucketResult has no attributes or nesting of one name). */
function elements(xml: string, tag: string): string[] {
  const out: string[] = [];
  const open = `<${tag}>`, close = `</${tag}>`;
  for (let at = xml.indexOf(open); at >= 0; at = xml.indexOf(open, at)) {
    const end = xml.indexOf(close, at);
    if (end < 0) break;
    out.push(xml.slice(at + open.length, end));
    at = end + close.length;
  }
  return out;
}

/** One page of a ListObjectsV2 answer: its files, its common prefixes, and the token of the next page. */
export function s3Listing(xml: string): { files: OvertureFile[]; prefixes: string[]; next: string | null } {
  if (!xml.includes("<ListBucketResult")) throw new Error("not an S3 listing");
  const files = elements(xml, "Contents").map((c) => ({ key: unescapeXml(elements(c, "Key")[0] ?? ""), size: Number(elements(c, "Size")[0]) }));
  const prefixes = elements(xml, "CommonPrefixes").map((c) => unescapeXml(elements(c, "Prefix")[0] ?? ""));
  const truncated = elements(xml, "IsTruncated")[0] === "true";
  return { files: files.filter((f) => f.key && Number.isFinite(f.size)), prefixes, next: truncated ? unescapeXml(elements(xml, "NextContinuationToken")[0] ?? "") || null : null };
}

const RELEASE = /^release\/(\d{4}-\d{2}-\d{2})\.(\d+)\/$/;

/** The newest release among the bucket's `release/<name>/` prefixes (`2026-10-21.0`: a day, then a number that day). */
export function newestRelease(prefixes: readonly string[]): string | null {
  const names = prefixes.flatMap((p) => {
    const m = RELEASE.exec(p);
    return m ? [{ name: `${m[1]}.${m[2]}`, day: m[1]!, n: Number(m[2]) }] : [];
  });
  names.sort((a, b) => (a.day === b.day ? a.n - b.n : a.day < b.day ? -1 : 1));
  return names.at(-1)?.name ?? null;
}

/** One file of the release's index: its key, size, footer length and each row group's box (w, s, e, n, flat). */
export interface OvertureIndexFile extends OvertureFile {
  footer: number;
  boxes: number[];
}

/** A part of the index, stored apart so a request that is cut off keeps the parts it finished. */
export interface OvertureIndexPart {
  release: string;
  part: number;
  files: OvertureIndexFile[];
}

export const INDEX_FILES_PER_PART = 32;

/** A box rounded outward to 1e-5°, so a rounded box holds the box it was made from. */
export function outwardBox([w, s, e, n]: readonly number[]): [number, number, number, number] {
  const d = (v: number) => Math.floor(v * 1e5 - 1e-6) / 1e5, u = (v: number) => Math.ceil(v * 1e5 + 1e-6) / 1e5;
  return [d(w!), d(s!), u(e!), u(n!)];
}

/** Do two boxes (w, s, e, n) meet? Touching counts, as in matrix-overture.py. */
export const boxesMeet = (a: readonly number[], b: readonly number[]): boolean => a[0]! <= b[2]! && a[2]! >= b[0]! && a[1]! <= b[3]! && a[3]! >= b[1]!;

/** The row groups of each file whose box meets `box`. */
export function groupsMeeting(files: readonly OvertureIndexFile[], box: readonly number[]): Array<{ file: OvertureIndexFile; groups: number[] }> {
  const out: Array<{ file: OvertureIndexFile; groups: number[] }> = [];
  for (const file of files) {
    const groups: number[] = [];
    for (let g = 0; g * 4 < file.boxes.length; g++) if (boxesMeet(file.boxes.slice(g * 4, g * 4 + 4), box)) groups.push(g);
    if (groups.length) out.push({ file, groups });
  }
  return out;
}

/** The columns a feature is read from (matrix-overture.py's, without `bbox`, which only chooses the rows). */
export const OVERTURE_FEATURE_COLUMNS = Object.freeze([
  "id",
  "geometry",
  "height",
  "num_floors",
  "min_height",
  "roof_shape",
  "roof_height",
  "roof_direction",
  "roof_orientation",
  "subtype",
  "class",
  "has_parts",
  "sources",
]);

const SOURCE_KEYS = ["property", "dataset", "license", "record_id", "confidence"] as const;

function base64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

/**
 * A row as `mergeOverture` takes it, the same as matrix-overture.py writes it: the geometry as base64 WKB, no null
 * field, and each source's dataset, licence, record and confidence.
 */
export function overtureFeature(row: Record<string, unknown>): OvertureFeature {
  const out: Record<string, unknown> = {};
  for (const k of OVERTURE_FEATURE_COLUMNS) {
    const v = row[k];
    if (v === null || v === undefined) continue;
    if (k === "geometry") out.wkb = base64(v as Uint8Array);
    else if (k === "sources")
      out.sources = (v as Array<Record<string, unknown>>).map((s) => Object.fromEntries(SOURCE_KEYS.flatMap((sk) => (s[sk] === null || s[sk] === undefined ? [] : [[sk, s[sk]]]))));
    else out[k] = typeof v === "bigint" ? Number(v) : v;
  }
  out.sources ??= [];
  return out as unknown as OvertureFeature;
}
