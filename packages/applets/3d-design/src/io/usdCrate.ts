/**
 * The USDC crate's fields that composition needs, read from the crate bytes.
 *
 * Three's `USDCParser` reads the crate's structure (tokens, strings, specs, compressed arrays) well, and
 * its paths unless the PATHS section encodes fewer paths than its table holds (`CrateParser` reads them as
 * OpenUSD does). It returns null for the value types that composition is made of: reference and payload list
 * ops, a single payload, string vectors (`subLayers`), layer offsets and token/string list ops. It also
 * counts the STRINGS section's length prefix as two strings, so every string it looks up by index
 * (a `string` value, a variant selection) is a neighbour of the one authored, and its dictionary reader
 * moves an undefined `position`. This reader extends it for exactly those types, following the crate
 * format of OpenUSD's `crateFile.cpp` (AOUSD Core Spec § 16.3).
 *
 * A value of a type it still cannot read is not guessed: the field is left out and named in `unread`,
 * so the caller can say what was not drawn.
 */

// @ts-ignore Three r184 ships this browser module without a declaration file (see usdThreeInternals.d.ts).
import { USDCParser } from "three/examples/jsm/loaders/usd/USDCParser.js";

/** Crate type enum values (`crateDataTypes.h`), by the name a warning uses. */
const TYPE_NAMES = [
  "Invalid", "Bool", "UChar", "Int", "UInt", "Int64", "UInt64", "Half", "Float", "Double", "String",
  "Token", "AssetPath", "Matrix2d", "Matrix3d", "Matrix4d", "Quatd", "Quatf", "Quath", "Vec2d", "Vec2f",
  "Vec2h", "Vec2i", "Vec3d", "Vec3f", "Vec3h", "Vec3i", "Vec4d", "Vec4f", "Vec4h", "Vec4i", "Dictionary",
  "TokenListOp", "StringListOp", "PathListOp", "ReferenceListOp", "IntListOp", "Int64ListOp",
  "UIntListOp", "UInt64ListOp", "PathVector", "TokenVector", "Specifier", "Permission", "Variability",
  "VariantSelectionMap", "TimeSamples", "Payload", "DoubleVector", "LayerOffsetVector", "StringVector",
  "ValueBlock", "Value", "UnregisteredValue", "UnregisteredValueListOp", "PayloadListOp", "TimeCode",
  "PathExpression", "Relocates", "Spline", "AnimationBlock",
] as const;

const T = Object.fromEntries(TYPE_NAMES.map((name, index) => [name, index])) as Record<
  (typeof TYPE_NAMES)[number],
  number
>;

/** A composition arc as authored: `@assetPath@<primPath>`. An empty asset path is an internal arc. */
export interface CrateArc {
  assetPath: string;
  primPath: string;
}

/** An `SdfListOp` as authored in one layer. */
export interface CrateListOp<Item> {
  isExplicit: boolean;
  explicit: Item[];
  added: Item[];
  prepended: Item[];
  appended: Item[];
  deleted: Item[];
  ordered: Item[];
}

/** The list a list op makes in a layer with nothing weaker under it. */
export function listOpItems<Item>(op: CrateListOp<Item>): Item[] {
  if (op.isExplicit) return op.explicit;
  return [...op.prepended, ...op.added, ...op.appended];
}

export function isCrateListOp(value: unknown): value is CrateListOp<unknown> {
  return typeof value === "object" && value !== null && "prepended" in value && "isExplicit" in value;
}

export interface CrateSpec {
  /** `SdfSpecType`: 1 attribute, 6 prim, 7 pseudo-root, 8 relationship, 10 variant, 11 variant set. */
  specType: number;
  fields: Record<string, unknown>;
}

export interface CrateData {
  specsByPath: Record<string, CrateSpec>;
  /** `<spec path>:<field>` → the crate type this reader did not read. */
  unread: Map<string, string>;
}

export const USDC_MAGIC = "PXR-USDC";

export function isUsdCrate(bytes: Uint8Array): boolean {
  if (bytes.length < 8) return false;
  for (let i = 0; i < 8; i++) if (bytes[i] !== USDC_MAGIC.charCodeAt(i)) return false;
  return true;
}

// Three's parser keeps these members untyped; this is the part of them the subclass touches.
interface CrateReaderInternals {
  readUint8(): number;
  readInt8(): number;
  readUint16(): number;
  readInt32(): number;
  readUint32(): number;
  readInt64(): number;
  readUint64(): number;
  readFloat32(): number;
  readFloat64(): number;
  seek(offset: number): void;
  tell(): number;
}

interface CrateValueRep {
  isArray: boolean;
  isInlined: boolean;
  isCompressed: boolean;
  typeEnum: number;
  payload: number;
  getInlinedValue(): number;
}

interface CrateParserInternals {
  reader: CrateReaderInternals;
  tokens: string[];
  strings: number[];
  paths: string[];
  fields: Array<{ tokenIndex: number; valueRep: CrateValueRep }>;
  fieldSets: number[];
  version: { major: number; minor: number; patch: number };
  sections: Record<string, { start: number; size: number } | undefined>;
  _readPaths(): void;
  _readCompressedArray(type: number, size: number): Int32Array;
  _buildPathsFromCompressed(pathIndices: Int32Array, elementTokenIndices: Int32Array, jumps: Int32Array): void;
  _readValue(rep: CrateValueRep): unknown;
  _readScalarValue(type: number): unknown;
  _readInlinedValue(rep: CrateValueRep): unknown;
  _readArrayValue(rep: CrateValueRep): unknown;
  _readHalf(): number;
  _getFieldsForSpec(spec: { pathIndex: number; fieldSetIndex: number }): Record<string, unknown>;
  parseData(buffer: ArrayBuffer): { specsByPath: Record<string, CrateSpec> };
}

const Base = USDCParser as unknown as new () => CrateParserInternals;

/** Array element types three reads itself (uncompressed), and the compressed ones it reads. */
const THREE_ARRAYS = new Set([
  T.Int, T.UInt, T.Float, T.Double, T.Vec2f, T.Vec3f, T.Vec4f, T.Vec3h, T.Quatf, T.Quath, T.Matrix4d,
  T.Token, T.Half,
]);
const THREE_COMPRESSED = new Set([T.Int, T.UInt, T.Float]);

/**
 * Three's crate parser with OpenUSD's reading of the PATHS section. Every crate is read through it: the
 * composing reader below and the standalone and USDZ import (`usdBinary.ts`).
 */
export class CrateParser extends Base {
  /**
   * The PATHS section holds two counts: the size of the path table, then the number of paths encoded in
   * its three integer streams. OpenUSD (`_ReadCompressedPaths`) decodes the streams by the second count,
   * which is smaller when the table keeps an index no spec uses. Three decodes them by the first, so the
   * integer decoder reads past each stream and every path is wrong: NVIDIA's chair_office_amf_black_a01
   * (29 in the table, 28 encoded) then put no prim at its path and the stage had no meshes.
   */
  override _readPaths(): void {
    const section = this.sections.PATHS;
    if (!section || (this.version.major === 0 && this.version.minor < 4)) return super._readPaths();
    this.reader.seek(section.start);
    this.paths = new Array<string>(this.reader.readUint64()).fill("");
    const encoded = this.reader.readUint64();
    const pathIndices = this._readCompressedArray(T.Int, encoded);
    const elementTokenIndices = this._readCompressedArray(T.Int, encoded);
    const jumps = this._readCompressedArray(T.Int, encoded);
    this._buildPathsFromCompressed(pathIndices, elementTokenIndices, jumps);
  }
}

class ComposingCrateParser extends CrateParser {
  /** The type of the last value this reader declined, reset per field. */
  private declined: number | null = null;
  readonly unread = new Map<string, string>();

  private decline(type: number): null {
    this.declined = type;
    return null;
  }

  /** Three keeps the STRINGS section's u64 count as the table's first two entries; a string index counts
   *  from after it (OpenUSD reads the section as a `vector<TokenIndex>`). */
  private string(index: number): string {
    return this.tokens[this.strings[index + 2] ?? -1] ?? "";
  }

  private vector<Item>(item: () => Item): Item[] {
    const count = this.reader.readUint64();
    const out: Item[] = [];
    for (let i = 0; i < count; i++) out.push(item());
    return out;
  }

  private listOp<Item>(item: () => Item): CrateListOp<Item> {
    // Header bits, then the item vectors in this order: explicit, added, prepended, appended, deleted, ordered.
    const bits = this.reader.readUint8();
    const read = (bit: number) => ((bits & bit) !== 0 ? this.vector(item) : []);
    const explicit = read(0x02);
    const added = read(0x04);
    const prepended = read(0x20);
    const appended = read(0x40);
    const deleted = read(0x08);
    const ordered = read(0x10);
    return { isExplicit: (bits & 0x01) !== 0, explicit, added, prepended, appended, deleted, ordered };
  }

  private dictionary(): Record<string, unknown> {
    // u64 count; each entry: a string index, then OpenUSD's recursive write of the value: an int64 offset
    // (from the offset's own position) past the value's out-of-line data to its ValueRep. The next entry
    // starts after that ValueRep.
    const out: Record<string, unknown> = {};
    const count = this.reader.readUint64();
    for (let i = 0; i < count; i++) {
      const key = this.string(this.reader.readUint32());
      const at = this.reader.tell();
      const offset = this.reader.readInt64();
      this.reader.seek(at + offset);
      const lo = this.reader.readUint32();
      const hi = this.reader.readUint32();
      const rep: CrateValueRep = {
        isArray: (hi & 0x80000000) !== 0,
        isInlined: (hi & 0x40000000) !== 0,
        isCompressed: (hi & 0x20000000) !== 0,
        typeEnum: (hi >> 16) & 0xff,
        payload: lo + (hi & 0xffff) * 0x100000000,
        getInlinedValue: () => lo,
      };
      const value = this._readValue(rep);
      this.reader.seek(at + offset + 8);
      if (value !== null) out[key] = value;
    }
    return out;
  }

  private arc(withOffset: boolean, withCustomData: boolean): CrateArc {
    const assetPath = this.string(this.reader.readUint32());
    const primPath = this.paths[this.reader.readUint32()] ?? "";
    if (withOffset) {
      this.reader.readFloat64(); // time offset
      this.reader.readFloat64(); // time scale
    }
    if (withCustomData) this.dictionary();
    return { assetPath, primPath: primPath === "/" ? "" : primPath };
  }

  /** A payload carries its layer offset from crate version 0.8. */
  private payloadHasOffset(): boolean {
    const { major, minor } = this.version;
    return major > 0 || minor >= 8;
  }

  override _readInlinedValue(rep: CrateValueRep): unknown {
    // An inlined value lives in the rep's low 32 bits. A vector whose components are small integers is
    // inlined as one signed byte per component; three reads that for float and int vectors only, and
    // hands back the raw bits for every type it does not list.
    const bits = rep.getInlinedValue();
    const bytes = new DataView(new ArrayBuffer(4));
    bytes.setUint32(0, bits, true);
    const int8s = (count: number) => Array.from({ length: count }, (_, i) => bytes.getInt8(i));
    switch (rep.typeEnum) {
      case T.String:
        return this.string(bits);
      case T.Dictionary:
        return {};
      case T.Vec2d:
        return int8s(2);
      case T.Vec3d:
      case T.Vec3h:
        return int8s(3);
      case T.Vec4d:
      case T.Vec4h:
        return int8s(4);
      case T.Half:
        return this.halfBits(bits & 0xffff);
      case T.Int64:
        return bits | 0;
      case T.UInt64:
        return bits >>> 0;
      case T.Bool:
      case T.UChar:
      case T.Int:
      case T.UInt:
      case T.Float:
      case T.Double:
      case T.Token:
      case T.AssetPath:
      case T.Specifier:
      case T.Permission:
      case T.Variability:
      case T.Vec2h:
      case T.Vec2f:
      case T.Vec2i:
      case T.Vec3f:
      case T.Vec3i:
      case T.Vec4f:
      case T.Vec4i:
      case T.Matrix2d:
      case T.Matrix3d:
      case T.Matrix4d:
        return super._readInlinedValue(rep);
      default:
        return this.decline(rep.typeEnum);
    }
  }

  private halfBits(half: number): number {
    return (this as unknown as { _halfToFloat(h: number): number })._halfToFloat(half);
  }

  override _readScalarValue(type: number): unknown {
    const r = this.reader;
    switch (type) {
      case T.String:
        return this.string(r.readUint32());
      case T.Dictionary:
        return this.dictionary();
      case T.TokenListOp:
        return this.listOp(() => this.tokens[r.readUint32()] ?? "");
      case T.StringListOp:
        return this.listOp(() => this.string(r.readUint32()));
      case T.IntListOp:
      case T.UIntListOp:
        return this.listOp(() => (type === T.IntListOp ? r.readInt32() : r.readUint32()));
      case T.Int64ListOp:
      case T.UInt64ListOp:
        return this.listOp(() => (type === T.Int64ListOp ? r.readInt64() : r.readUint64()));
      case T.PathListOp:
        // Three's reader keeps one of the lists and drops the deletes; composition needs every list.
        return this.listOp(() => this.paths[r.readUint32()] ?? "");
      case T.ReferenceListOp:
        return this.listOp(() => this.arc(true, true));
      case T.PayloadListOp:
        return this.listOp(() => this.arc(this.payloadHasOffset(), false));
      case T.Payload:
        return this.arc(this.payloadHasOffset(), false);
      case T.StringVector:
        return this.vector(() => this.string(r.readUint32()));
      case T.LayerOffsetVector:
        return this.vector(() => [r.readFloat64(), r.readFloat64()]);
      case T.ValueBlock:
        return null;
      case T.VariantSelectionMap: {
        const map: Record<string, string> = {};
        const count = r.readUint64();
        for (let i = 0; i < count; i++) {
          const key = this.string(r.readUint32());
          map[key] = this.string(r.readUint32());
        }
        return map;
      }
      case T.Quath:
        return [this._readHalf(), this._readHalf(), this._readHalf(), this._readHalf()];
      case T.Vec2h:
        return [this._readHalf(), this._readHalf()];
      case T.Vec3h:
        return [this._readHalf(), this._readHalf(), this._readHalf()];
      case T.Vec4h:
        return [this._readHalf(), this._readHalf(), this._readHalf(), this._readHalf()];
      case T.Vec4i:
        return [r.readInt32(), r.readInt32(), r.readInt32(), r.readInt32()];
      case T.Matrix2d:
        return Array.from({ length: 4 }, () => r.readFloat64());
      case T.Matrix3d:
        return Array.from({ length: 9 }, () => r.readFloat64());
      case T.Invalid:
      case T.Bool:
      case T.UChar:
      case T.Int:
      case T.UInt:
      case T.Int64:
      case T.UInt64:
      case T.Half:
      case T.Float:
      case T.Double:
      case T.Token:
      case T.AssetPath:
      case T.Vec2f:
      case T.Vec2d:
      case T.Vec2i:
      case T.Vec3f:
      case T.Vec3d:
      case T.Vec3i:
      case T.Vec4f:
      case T.Vec4d:
      case T.Quatf:
      case T.Quatd:
      case T.Matrix4d:
      case T.TokenVector:
      case T.PathVector:
      case T.DoubleVector:
        return super._readScalarValue(type);
      default:
        return this.decline(type);
    }
  }

  override _readArrayValue(rep: CrateValueRep): unknown {
    const type = rep.typeEnum;
    if (rep.isCompressed) {
      return THREE_COMPRESSED.has(type) ? super._readArrayValue(rep) : this.decline(type);
    }
    if (THREE_ARRAYS.has(type)) return super._readArrayValue(rep);
    const r = this.reader;
    const size = this.version.major === 0 && this.version.minor < 7 ? r.readUint32() : r.readUint64();
    if (!Number.isSafeInteger(size) || size < 0 || size > 0x7fffffff) return this.decline(type);
    const many = (width: number, read: () => number) => {
      const out = new Array<number>(size * width);
      for (let i = 0; i < size * width; i++) out[i] = read();
      return out;
    };
    switch (type) {
      case T.Bool:
      case T.UChar:
        return many(1, () => r.readUint8());
      case T.Int64:
        return many(1, () => r.readInt64());
      case T.UInt64:
        return many(1, () => r.readUint64());
      case T.Vec2d:
        return many(2, () => r.readFloat64());
      case T.Vec3d:
        return many(3, () => r.readFloat64());
      case T.Vec4d:
      case T.Quatd:
        return many(4, () => r.readFloat64());
      case T.Vec2i:
        return many(2, () => r.readInt32());
      case T.Vec3i:
        return many(3, () => r.readInt32());
      case T.Vec4i:
        return many(4, () => r.readInt32());
      case T.Vec2h:
        return many(2, () => this._readHalf());
      case T.Vec4h:
        return many(4, () => this._readHalf());
      case T.String:
        return Array.from({ length: size }, () => this.string(r.readUint32()));
      case T.AssetPath:
        return Array.from({ length: size }, () => this.tokens[r.readUint32()] ?? "");
      default:
        return this.decline(type);
    }
  }

  override _getFieldsForSpec(spec: { pathIndex: number; fieldSetIndex: number }): Record<string, unknown> {
    const fields: Record<string, unknown> = {};
    const path = this.paths[spec.pathIndex] ?? "";
    for (let index = spec.fieldSetIndex; index < this.fieldSets.length; index++) {
      const fieldIndex = this.fieldSets[index]!;
      if (fieldIndex === 0xffffffff || fieldIndex === -1) break;
      const field = this.fields[fieldIndex];
      if (!field) continue;
      const name = this.tokens[field.tokenIndex] ?? "";
      this.declined = null;
      const value = this._readValue(field.valueRep);
      if (this.declined !== null) {
        const typeName = TYPE_NAMES[this.declined] ?? `type ${this.declined}`;
        this.unread.set(`${path}:${name}`, field.valueRep.isArray ? `${typeName}[]` : typeName);
        continue;
      }
      fields[name] = value;
    }
    return fields;
  }
}

/** Read a crate's specs, with its composition fields, and the fields it could not read. */
export function readCrate(bytes: Uint8Array): CrateData {
  if (!isUsdCrate(bytes)) throw new Error("USDC: invalid binary crate (missing PXR-USDC magic).");
  const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  const parser = new ComposingCrateParser();
  const { specsByPath } = parser.parseData(buffer);
  return { specsByPath, unread: parser.unread };
}
