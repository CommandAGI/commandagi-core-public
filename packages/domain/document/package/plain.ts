// THE VALUES A DOCUMENT HOLDS BESIDE IT. Pure + portable (Node + browser); no archive codec.
//
// A document is its code file (docs/formats.md § code as the source of truth): nothing here reads or
// writes a document file. What remains is the shared vocabulary for the few things the code names as a
// file instead of a literal — a node's backing bytes by relative path (`$file`), and a large numeric
// array in a sibling `.f64` file.

import {
  isPathRef,
  type DocumentFiles,
  type PathRef,
} from "./types.js";

/**
 * The largest numeric array written inline as JSON numbers. Past this a flat array goes to a sibling
 * `.f64` file (little-endian doubles, exact) — a 3D scan's vertex buffer is not something to read as
 * text, and the JSON stays small enough to open, diff and review.
 */
export const INLINE_NUMBERS_MAX = 65536;

const encoder = new TextEncoder();

// ── References ───────────────────────────────────────────────────────────────────────────────────────

function isPrimitive(value: unknown): boolean {
  return value === null || typeof value !== "object";
}

function walkRefs(value: unknown, visit: (ref: PathRef) => void, depth: number): void {
  if (depth > 256 || isPrimitive(value)) return;
  if (Array.isArray(value)) {
    if (value.length && isPrimitive(value[0]) && value.every(isPrimitive)) return;
    for (const v of value) walkRefs(v, visit, depth + 1);
    return;
  }
  if (isPathRef(value)) visit(value);
  for (const v of Object.values(value as Record<string, unknown>)) walkRefs(v, visit, depth + 1);
}

/** Every relative path the document references (`$file`), de-duplicated, in document order. */
export function referencedPaths(document: unknown): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  walkRefs(document, (ref) => {
    if (!seen.has(ref.$file)) {
      seen.add(ref.$file);
      out.push(ref.$file);
    }
  }, 0);
  return out;
}

// ── Read ─────────────────────────────────────────────────────────────────────────────────────────────

/** Read a file relative to the document's folder; `null` when it does not exist. */
export type ReadRelative = (path: string) => Promise<Uint8Array | ArrayBuffer | null>;

/** The bytes of a referenced file, or undefined when the reader did not supply it. */
export function fileBytes(input: DocumentFiles, ref: PathRef | string): Uint8Array | undefined {
  const value = input.files[typeof ref === "string" ? ref : ref.$file];
  if (value === undefined) return undefined;
  return typeof value === "string" ? encoder.encode(value) : value;
}

// ── Numbers ──────────────────────────────────────────────────────────────────────────────────────────

/** Encode numbers as little-endian Float64 bytes (exact for any JS number). */
export function encodeF64(values: ArrayLike<number>): Uint8Array {
  const f = Float64Array.from(values);
  const out = new Uint8Array(f.byteLength);
  const view = new DataView(out.buffer);
  for (let i = 0; i < f.length; i++) view.setFloat64(i * 8, f[i]!, true);
  return out;
}

/** Decode little-endian Float64 bytes. */
export function decodeF64(bytes: Uint8Array): Float64Array {
  const n = Math.floor(bytes.byteLength / 8);
  const out = new Float64Array(n);
  const view = new DataView(bytes.buffer, bytes.byteOffset, n * 8);
  for (let i = 0; i < n; i++) out[i] = view.getFloat64(i * 8, true);
  return out;
}

/** A number JSON can hold, with the three it cannot spelled as strings (`"NaN"`, `"Infinity"`, `"-Infinity"`). */
export type JsonNumber = number | "NaN" | "Infinity" | "-Infinity";

function toJsonNumber(v: number): JsonNumber {
  if (Number.isFinite(v)) return v;
  return Number.isNaN(v) ? "NaN" : v > 0 ? "Infinity" : "-Infinity";
}

function fromJsonNumber(v: unknown): number {
  if (typeof v === "number") return v;
  if (v === "NaN") return Number.NaN;
  if (v === "Infinity") return Number.POSITIVE_INFINITY;
  if (v === "-Infinity") return Number.NEGATIVE_INFINITY;
  throw new Error(`not a number: ${JSON.stringify(v)}`);
}

/**
 * A numeric array as the document should hold it: inline JSON numbers when it is small (a NaN or an
 * infinity — an unknown reading — is kept as the string `"NaN"` / `"Infinity"`, never collapsed to
 * null), otherwise a `.f64` file registered in `files` under `name` and referenced from the JSON.
 */
export function numbersToJson(
  values: ArrayLike<number>,
  name: string,
  files: Record<string, Uint8Array | string>,
  inlineMax = INLINE_NUMBERS_MAX,
): JsonNumber[] | PathRef {
  if (values.length <= inlineMax) return Array.from(values, toJsonNumber);
  files[name] = encodeF64(values);
  return { $file: name, mime: "application/octet-stream", encoding: "f64le", len: values.length };
}

/** The inverse of {@link numbersToJson}. Throws when a referenced `.f64` file was not supplied. */
export function numbersFromJson(value: unknown, input: DocumentFiles, what: string): Float64Array {
  if (Array.isArray(value)) return Float64Array.from(value, fromJsonNumber);
  if (isPathRef(value)) {
    const bytes = fileBytes(input, value);
    if (!bytes) throw new Error(`${what}: the file ${value.$file} it references is missing`);
    const arr = decodeF64(bytes);
    if (value.len !== undefined && value.len !== arr.length) {
      throw new Error(`${what}: ${value.$file} holds ${arr.length} numbers, expected ${value.len}`);
    }
    return arr;
  }
  throw new Error(`${what}: expected a number array or a file reference`);
}
