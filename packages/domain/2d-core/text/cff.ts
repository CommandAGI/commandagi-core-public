/**
 * CFF OUTLINES — Type 2 charstrings, interpreted rather than approximated.
 *
 * An `OTTO`-flavoured OpenType font keeps its outlines in a `CFF ` table: a small self-describing
 * container (INDEX structures and key/value DICTs) wrapping one Type 2 charstring per glyph. A
 * charstring is a stack program, not a point list, so there is no such thing as reading it "partially"
 * — a subroutine call you decline to follow simply deletes part of the letter, and the result looks
 * like a plausible glyph. That is exactly why this file either interprets the whole language it claims
 * to, or refuses the font by name.
 *
 * ## Implemented, in full
 *
 * INDEX and DICT parsing (including the nibble-encoded real-number operand form); the Private DICT and
 * its local Subrs; global and local subroutines with the correct size-dependent BIAS; `hstem`/`vstem`/
 * `hstemhm`/`vstemhm` and the `hintmask`/`cntrmask` mask bytes, whose LENGTH depends on how many stem
 * hints have been declared — mis-count them and the interpreter reads mask bytes as operators; the
 * optional leading WIDTH argument on the first stack-clearing operator; every path operator
 * (`rmoveto`, `hmoveto`, `vmoveto`, `rlineto`, `hlineto`, `vlineto`, `rrcurveto`, `hhcurveto`,
 * `vvcurveto`, `hvcurveto`, `vhcurveto`, `rcurveline`, `rlinecurve`); the four flex operators
 * (`flex`, `hflex`, `hflex1`, `flex1`); `callsubr`, `callgsubr`, `return` and `endchar`. CID-keyed
 * fonts are supported through `FDSelect` (formats 0 and 3) and `FDArray`, so each glyph gets its own
 * Private DICT and local subrs.
 *
 * ## Refused by name
 *
 * - **CFF2** (`major` version 2): a different header, no per-charstring width, and `blend` operators
 *   for variable fonts. Reading it with this interpreter would produce wrong glyphs, not fewer ones.
 * - **`seac`** — the deprecated four-argument `endchar` that composes an accented character out of two
 *   StandardEncoding glyphs. Resolving it needs the charset and the Adobe standard encoding table;
 *   ignoring it silently drops the accent, which is a plausible-looking wrong letter.
 * - **The arithmetic and storage operators** (`add`, `div`, `random`, `put`/`get`, `ifelse`, `roll`, …).
 *   They are vanishingly rare in shipped fonts and `random` is not even deterministic, which this
 *   package's reference backend promises to be.
 * ## The `FontMatrix`, and why it is READ but not APPLIED
 *
 * The CFF spec says charstring coordinates are mapped to em by the Top DICT's `FontMatrix`, whose
 * default is `[0.001 0 0 0.001 0 0]` — 1000 units per em. Inside an OpenType `OTTO` wrapper that must
 * agree with `head`'s `unitsPerEm`, and in shipped fonts it does not always: Hiragino's `head` says
 * 1083 while its `FontMatrix` says 1000. Measured, `head` is the one that is right — the raw
 * charstring top of 'H' in `Hiragino Sans GB` is 766, and `OS/2`'s `sCapHeight`, which is defined in
 * `head` units, is also exactly 766. So the matrix is stale metadata and `head` is the truth, which is
 * also what FreeType concluded for SFNT-wrapped CFF. `unitsPerEm` here therefore reports what the
 * MATRIX claims, and `ParsedFont` uses `head` and records the disagreement instead of applying it.
 * This is not a small correction: applying the matrix would draw those 12 faces 8.3% too large.
 *
 * Coordinates come out in the charstring's own units, y UP — the same convention `glyf` uses, so the
 * layer above scales both the same way.
 */

import { emptyPath, type Path, type SubPath, type Vec2 } from "../2d/geometry.js";
import { Reader, type SfntFont } from "./sfnt.js";

interface CffIndex {
  /** Absolute [start, end) byte ranges of each entry. */
  entries: Array<{ start: number; end: number }>;
  /** The first byte after the whole INDEX. */
  end: number;
}

type Dict = Map<number, number[]>;

function readIndex(bytes: Uint8Array, at: number): CffIndex {
  const r = new Reader(bytes, at);
  const count = r.u16();
  if (count === 0) return { entries: [], end: at + 2 };
  const offSize = r.u8();
  if (offSize < 1 || offSize > 4) throw new Error(`corrupt CFF: INDEX offSize is ${offSize}`);
  const offsets: number[] = [];
  for (let i = 0; i <= count; i++) {
    let v = 0;
    for (let k = 0; k < offSize; k++) v = v * 256 + r.u8();
    offsets.push(v);
  }
  // Offsets are 1-based from the byte AFTER the offset array.
  const dataAt = r.position - 1;
  const entries: Array<{ start: number; end: number }> = [];
  for (let i = 0; i < count; i++) entries.push({ start: dataAt + offsets[i]!, end: dataAt + offsets[i + 1]! });
  return { entries, end: dataAt + offsets[count]! };
}

/** A DICT is operands-then-operator, with two-byte operators escaped by a leading 12. */
function readDict(bytes: Uint8Array, start: number, end: number): Dict {
  const dict: Dict = new Map();
  let operands: number[] = [];
  let i = start;
  while (i < end) {
    const b0 = bytes[i]!;
    if (b0 <= 21) {
      const op = b0 === 12 ? 1200 + bytes[i + 1]! : b0;
      i += b0 === 12 ? 2 : 1;
      dict.set(op, operands);
      operands = [];
      continue;
    }
    if (b0 === 28) {
      operands.push(((bytes[i + 1]! << 8) | bytes[i + 2]!) << 16 >> 16);
      i += 3;
    } else if (b0 === 29) {
      operands.push(
        ((bytes[i + 1]! << 24) | (bytes[i + 2]! << 16) | (bytes[i + 3]! << 8) | bytes[i + 4]!) | 0,
      );
      i += 5;
    } else if (b0 === 30) {
      // A real number, one nibble at a time: 0-9, `.`, `E`, `E-`, reserved, `-`, terminator.
      let s = "";
      i += 1;
      let done = false;
      while (i < end && !done) {
        const b = bytes[i++]!;
        for (const nib of [b >> 4, b & 0x0f]) {
          if (nib <= 9) s += String(nib);
          else if (nib === 0x0a) s += ".";
          else if (nib === 0x0b) s += "E";
          else if (nib === 0x0c) s += "E-";
          else if (nib === 0x0e) s += "-";
          else if (nib === 0x0f) {
            done = true;
            break;
          } else throw new Error(`corrupt CFF: reserved nibble 0x${nib.toString(16)} in a real operand`);
        }
      }
      const v = Number(s);
      if (!Number.isFinite(v)) throw new Error(`corrupt CFF: unparseable real operand "${s}"`);
      operands.push(v);
    } else if (b0 >= 32 && b0 <= 246) {
      operands.push(b0 - 139);
      i += 1;
    } else if (b0 >= 247 && b0 <= 250) {
      operands.push((b0 - 247) * 256 + bytes[i + 1]! + 108);
      i += 2;
    } else if (b0 >= 251 && b0 <= 254) {
      operands.push(-(b0 - 251) * 256 - bytes[i + 1]! - 108);
      i += 2;
    } else {
      throw new Error(`corrupt CFF: reserved DICT byte ${b0}`);
    }
  }
  return dict;
}

/** The subroutine index bias — the whole reason a Type 2 subr number can be negative. */
function subrBias(count: number): number {
  return count < 1240 ? 107 : count < 33900 ? 1131 : 32768;
}

interface PrivateContext {
  subrs: CffIndex;
  bias: number;
  nominalWidthX: number;
  defaultWidthX: number;
}

/** Type 2 charstring outlines for one CFF table. Coordinates are charstring units, y UP. */
export class CffOutlines {
  readonly numGlyphs: number;
  /** What the `FontMatrix` CLAIMS the charstring units per em are; `NaN` if it is not a uniform scale.
   *  Read for reporting only — see the header for why `head` wins inside an SFNT. */
  readonly unitsPerEm: number;
  /** The Top DICT's `FontMatrix`, verbatim. */
  readonly fontMatrix: readonly [number, number, number, number, number, number];
  readonly isCid: boolean;
  private readonly bytes: Uint8Array;
  private readonly charStrings: CffIndex;
  private readonly gsubrs: CffIndex;
  private readonly gsubrBias: number;
  private readonly privates: PrivateContext[];
  private readonly fdSelect: ((gid: number) => number) | null;
  private readonly cache = new Map<number, Path>();

  constructor(bytes: Uint8Array, start: number, length: number) {
    this.bytes = bytes;
    const major = bytes[start]!;
    if (major === 2)
      throw new Error(
        "unsupported CFF2 table: it has no per-glyph width, a different header and `blend` operators for variable fonts; this interpreter reads CFF (Type 2 charstrings) only",
      );
    if (major !== 1) throw new Error(`unsupported CFF major version ${major} (expected 1)`);
    const hdrSize = bytes[start + 2]!;

    const nameIndex = readIndex(bytes, start + hdrSize);
    const topIndex = readIndex(bytes, nameIndex.end);
    const stringIndex = readIndex(bytes, topIndex.end);
    this.gsubrs = readIndex(bytes, stringIndex.end);
    this.gsubrBias = subrBias(this.gsubrs.entries.length);

    const top0 = topIndex.entries[0];
    if (!top0) throw new Error("corrupt CFF: the Top DICT INDEX is empty");
    const top = readDict(bytes, top0.start, top0.end);

    const matrix = top.get(1207) ?? [0.001, 0, 0, 0.001, 0, 0];
    this.fontMatrix = [
      matrix[0] ?? 0.001,
      matrix[1] ?? 0,
      matrix[2] ?? 0,
      matrix[3] ?? 0.001,
      matrix[4] ?? 0,
      matrix[5] ?? 0,
    ];
    const [ma, mb, mc, md] = this.fontMatrix;
    // NaN when the matrix is not a positive uniform scale. Not a refusal: the matrix is not applied
    // inside an SFNT (see the header), so a strange one is a fact to report, not a font to reject.
    this.unitsPerEm = mb === 0 && mc === 0 && Math.abs(ma - md) <= 1e-12 && ma > 0 ? Math.round(1 / ma) : NaN;

    const charStringsAt = top.get(17)?.[0];
    if (charStringsAt == null) throw new Error("corrupt CFF: the Top DICT names no CharStrings offset");
    this.charStrings = readIndex(bytes, start + charStringsAt);
    this.numGlyphs = this.charStrings.entries.length;
    this.isCid = top.has(1230);

    const readPrivate = (dict: Dict): PrivateContext => {
      const priv = dict.get(18);
      if (!priv || priv.length < 2) return { subrs: { entries: [], end: 0 }, bias: 107, nominalWidthX: 0, defaultWidthX: 0 };
      const size = priv[0]!;
      const at = start + priv[1]!;
      const p = readDict(bytes, at, at + size);
      const subrsAt = p.get(19)?.[0];
      const subrs = subrsAt != null ? readIndex(bytes, at + subrsAt) : { entries: [], end: 0 };
      return {
        subrs,
        bias: subrBias(subrs.entries.length),
        nominalWidthX: p.get(21)?.[0] ?? 0,
        defaultWidthX: p.get(20)?.[0] ?? 0,
      };
    };

    if (this.isCid) {
      const fdArrayAt = top.get(1236)?.[0];
      const fdSelectAt = top.get(1237)?.[0];
      if (fdArrayAt == null || fdSelectAt == null)
        throw new Error("corrupt CID-keyed CFF: it declares a ROS but no FDArray/FDSelect");
      const fdArray = readIndex(bytes, start + fdArrayAt);
      this.privates = fdArray.entries.map((e) => readPrivate(readDict(bytes, e.start, e.end)));
      this.fdSelect = readFdSelect(bytes, start + fdSelectAt, this.numGlyphs);
    } else {
      this.privates = [readPrivate(top)];
      this.fdSelect = null;
    }
    void length;
  }

  has(glyphId: number): boolean {
    return glyphId >= 0 && glyphId < this.numGlyphs;
  }

  path(glyphId: number): Path {
    const cached = this.cache.get(glyphId);
    if (cached) return cached;
    const built = this.run(glyphId);
    this.cache.set(glyphId, built);
    return built;
  }

  /** The charstring's own width, when it carries one. `null` means "the Private DICT's default". */
  width(glyphId: number): number {
    if (!this.has(glyphId)) return 0;
    const priv = this.privateFor(glyphId);
    const state = this.interpret(glyphId);
    return state.width ?? priv.defaultWidthX;
  }

  private privateFor(glyphId: number): PrivateContext {
    const index = this.fdSelect ? this.fdSelect(glyphId) : 0;
    const priv = this.privates[index];
    if (!priv) throw new Error(`corrupt CID-keyed CFF: glyph ${glyphId} selects font dict ${index}, which does not exist`);
    return priv;
  }

  private run(glyphId: number): Path {
    if (!this.has(glyphId)) return emptyPath();
    return { subpaths: this.interpret(glyphId).subpaths };
  }

  private interpret(glyphId: number): CharstringState {
    const priv = this.privateFor(glyphId);
    const state = new CharstringState(priv);
    const entry = this.charStrings.entries[glyphId]!;
    execCharstring(this.bytes, entry.start, entry.end, state, this.gsubrs, this.gsubrBias, priv, 0);
    state.closeSubPath();
    return state;
  }
}

function readFdSelect(bytes: Uint8Array, at: number, numGlyphs: number): (gid: number) => number {
  const r = new Reader(bytes, at);
  const format = r.u8();
  switch (format) {
    case 0: {
      const table = bytes.subarray(at + 1, at + 1 + numGlyphs);
      return (gid) => table[gid] ?? 0;
    }
    case 3: {
      const nRanges = r.u16();
      const first: number[] = [];
      const fd: number[] = [];
      for (let i = 0; i < nRanges; i++) {
        first.push(r.u16());
        fd.push(r.u8());
      }
      const sentinel = r.u16();
      return (gid) => {
        if (gid >= sentinel) return 0;
        // Ranges are sorted; a binary search is what makes a CJK font's per-glyph lookup free.
        let lo = 0;
        let hi = nRanges - 1;
        let found = 0;
        while (lo <= hi) {
          const mid = (lo + hi) >> 1;
          if (first[mid]! <= gid) {
            found = fd[mid]!;
            lo = mid + 1;
          } else hi = mid - 1;
        }
        return found;
      };
    }
    default:
      throw new Error(`unsupported CFF FDSelect format ${format} (only 0 and 3 are defined)`);
  }
}

/** Everything a charstring mutates: the pen, the emitted subpaths, the stem count and the width. */
class CharstringState {
  readonly subpaths: SubPath[] = [];
  readonly stack: number[] = [];
  x = 0;
  y = 0;
  numStems = 0;
  width: number | null = null;
  widthParsed = false;
  open: SubPath | null = null;
  readonly priv: PrivateContext;

  constructor(priv: PrivateContext) {
    this.priv = priv;
  }

  /** Take the optional leading width argument off a stack-clearing operator. */
  takeWidth(evenArgs: number): void {
    if (this.widthParsed) return;
    this.widthParsed = true;
    const odd = evenArgs < 0 ? this.stack.length % 2 === 1 : this.stack.length > evenArgs;
    if (odd && this.stack.length > 0) this.width = this.priv.nominalWidthX + this.stack.shift()!;
  }

  closeSubPath(): void {
    if (this.open && this.open.segments.length) {
      this.open.closed = true;
      this.subpaths.push(this.open);
    }
    this.open = null;
  }

  moveTo(x: number, y: number): void {
    this.closeSubPath();
    this.x = x;
    this.y = y;
    this.open = { start: { x, y }, segments: [], closed: true };
  }

  lineTo(x: number, y: number): void {
    if (!this.open) this.moveTo(this.x, this.y);
    this.open!.segments.push({ to: { x, y } });
    this.x = x;
    this.y = y;
  }

  curveTo(c1: Vec2, c2: Vec2, to: Vec2): void {
    if (!this.open) this.moveTo(this.x, this.y);
    this.open!.segments.push({ c1, c2, to });
    this.x = to.x;
    this.y = to.y;
  }
}

const MAX_SUBR_DEPTH = 10;

function execCharstring(
  bytes: Uint8Array,
  start: number,
  end: number,
  s: CharstringState,
  gsubrs: CffIndex,
  gsubrBias: number,
  priv: PrivateContext,
  depth: number,
): boolean {
  if (depth > MAX_SUBR_DEPTH)
    throw new Error(`corrupt CFF: charstring subroutine nesting deeper than ${MAX_SUBR_DEPTH}`);
  let i = start;
  const st = s.stack;
  while (i < end) {
    const b0 = bytes[i++]!;
    if (b0 >= 32 || b0 === 28) {
      if (b0 === 28) {
        st.push(((bytes[i]! << 8) | bytes[i + 1]!) << 16 >> 16);
        i += 2;
      } else if (b0 <= 246) {
        st.push(b0 - 139);
      } else if (b0 <= 250) {
        st.push((b0 - 247) * 256 + bytes[i++]! + 108);
      } else if (b0 <= 254) {
        st.push(-(b0 - 251) * 256 - bytes[i++]! - 108);
      } else {
        st.push((((bytes[i]! << 24) | (bytes[i + 1]! << 16) | (bytes[i + 2]! << 8) | bytes[i + 3]!) | 0) / 65536);
        i += 4;
      }
      continue;
    }
    switch (b0) {
      case 1: // hstem
      case 3: // vstem
      case 18: // hstemhm
      case 23: { // vstemhm
        s.takeWidth(-1);
        s.numStems += st.length >> 1;
        st.length = 0;
        break;
      }
      case 19: // hintmask
      case 20: { // cntrmask
        // Any operands still on the stack here are an IMPLICIT vstem declaration, and they change how
        // many mask bytes follow. Miss that and the interpreter reads a mask byte as an operator.
        s.takeWidth(-1);
        s.numStems += st.length >> 1;
        st.length = 0;
        i += (s.numStems + 7) >> 3;
        break;
      }
      case 21: { // rmoveto
        s.takeWidth(2);
        s.moveTo(s.x + (st[0] ?? 0), s.y + (st[1] ?? 0));
        st.length = 0;
        break;
      }
      case 22: { // hmoveto
        s.takeWidth(1);
        s.moveTo(s.x + (st[0] ?? 0), s.y);
        st.length = 0;
        break;
      }
      case 4: { // vmoveto
        s.takeWidth(1);
        s.moveTo(s.x, s.y + (st[0] ?? 0));
        st.length = 0;
        break;
      }
      case 5: { // rlineto
        for (let k = 0; k + 1 < st.length; k += 2) s.lineTo(s.x + st[k]!, s.y + st[k + 1]!);
        st.length = 0;
        break;
      }
      case 6: // hlineto
      case 7: { // vlineto
        let horizontal = b0 === 6;
        for (let k = 0; k < st.length; k++) {
          if (horizontal) s.lineTo(s.x + st[k]!, s.y);
          else s.lineTo(s.x, s.y + st[k]!);
          horizontal = !horizontal;
        }
        st.length = 0;
        break;
      }
      case 8: { // rrcurveto
        for (let k = 0; k + 5 < st.length; k += 6) relCurve(s, st, k);
        st.length = 0;
        break;
      }
      case 24: { // rcurveline
        let k = 0;
        for (; k + 5 < st.length - 2; k += 6) relCurve(s, st, k);
        s.lineTo(s.x + (st[k] ?? 0), s.y + (st[k + 1] ?? 0));
        st.length = 0;
        break;
      }
      case 25: { // rlinecurve
        let k = 0;
        for (; k + 1 < st.length - 6; k += 2) s.lineTo(s.x + st[k]!, s.y + st[k + 1]!);
        relCurve(s, st, k);
        st.length = 0;
        break;
      }
      case 26: { // vvcurveto
        let k = 0;
        let dx1 = 0;
        if (st.length % 4 === 1) dx1 = st[k++]!;
        for (; k + 3 < st.length; k += 4) {
          const c1: Vec2 = { x: s.x + dx1, y: s.y + st[k]! };
          const c2: Vec2 = { x: c1.x + st[k + 1]!, y: c1.y + st[k + 2]! };
          s.curveTo(c1, c2, { x: c2.x, y: c2.y + st[k + 3]! });
          dx1 = 0;
        }
        st.length = 0;
        break;
      }
      case 27: { // hhcurveto
        let k = 0;
        let dy1 = 0;
        if (st.length % 4 === 1) dy1 = st[k++]!;
        for (; k + 3 < st.length; k += 4) {
          const c1: Vec2 = { x: s.x + st[k]!, y: s.y + dy1 };
          const c2: Vec2 = { x: c1.x + st[k + 1]!, y: c1.y + st[k + 2]! };
          s.curveTo(c1, c2, { x: c2.x + st[k + 3]!, y: c2.y });
          dy1 = 0;
        }
        st.length = 0;
        break;
      }
      case 30: // vhcurveto
      case 31: { // hvcurveto
        let horizontal = b0 === 31;
        let k = 0;
        while (st.length - k >= 4) {
          const last = st.length - k === 5;
          if (horizontal) {
            const c1: Vec2 = { x: s.x + st[k]!, y: s.y };
            const c2: Vec2 = { x: c1.x + st[k + 1]!, y: c1.y + st[k + 2]! };
            s.curveTo(c1, c2, { x: c2.x + (last ? st[k + 4]! : 0), y: c2.y + st[k + 3]! });
          } else {
            const c1: Vec2 = { x: s.x, y: s.y + st[k]! };
            const c2: Vec2 = { x: c1.x + st[k + 1]!, y: c1.y + st[k + 2]! };
            s.curveTo(c1, c2, { x: c2.x + st[k + 3]!, y: c2.y + (last ? st[k + 4]! : 0) });
          }
          k += 4;
          horizontal = !horizontal;
        }
        st.length = 0;
        break;
      }
      case 10: { // callsubr
        const n = st.pop();
        if (n == null) throw new Error("corrupt CFF: callsubr with an empty stack");
        const e = priv.subrs.entries[n + priv.bias];
        if (!e) throw new Error(`corrupt CFF: local subr ${n + priv.bias} does not exist`);
        if (execCharstring(bytes, e.start, e.end, s, gsubrs, gsubrBias, priv, depth + 1)) return true;
        break;
      }
      case 29: { // callgsubr
        const n = st.pop();
        if (n == null) throw new Error("corrupt CFF: callgsubr with an empty stack");
        const e = gsubrs.entries[n + gsubrBias];
        if (!e) throw new Error(`corrupt CFF: global subr ${n + gsubrBias} does not exist`);
        if (execCharstring(bytes, e.start, e.end, s, gsubrs, gsubrBias, priv, depth + 1)) return true;
        break;
      }
      case 11: // return
        return false;
      case 14: { // endchar
        s.takeWidth(0);
        if (st.length >= 4)
          throw new Error(
            "unsupported CFF `seac` (an endchar with accent arguments): composing an accented glyph from StandardEncoding needs the charset, and dropping the accent would be a plausible-looking wrong letter",
          );
        st.length = 0;
        s.closeSubPath();
        return true;
      }
      case 12: {
        const b1 = bytes[i++]!;
        switch (b1) {
          case 35: { // flex
            const c1: Vec2 = { x: s.x + st[0]!, y: s.y + st[1]! };
            const c2: Vec2 = { x: c1.x + st[2]!, y: c1.y + st[3]! };
            const p3: Vec2 = { x: c2.x + st[4]!, y: c2.y + st[5]! };
            s.curveTo(c1, c2, p3);
            const c3: Vec2 = { x: p3.x + st[6]!, y: p3.y + st[7]! };
            const c4: Vec2 = { x: c3.x + st[8]!, y: c3.y + st[9]! };
            s.curveTo(c3, c4, { x: c4.x + st[10]!, y: c4.y + st[11]! });
            st.length = 0;
            break;
          }
          case 34: { // hflex
            const y0 = s.y;
            const c1: Vec2 = { x: s.x + st[0]!, y: y0 };
            const c2: Vec2 = { x: c1.x + st[1]!, y: c1.y + st[2]! };
            const p3: Vec2 = { x: c2.x + st[3]!, y: c2.y };
            s.curveTo(c1, c2, p3);
            const c3: Vec2 = { x: p3.x + st[4]!, y: c2.y };
            const c4: Vec2 = { x: c3.x + st[5]!, y: y0 };
            s.curveTo(c3, c4, { x: c4.x + st[6]!, y: y0 });
            st.length = 0;
            break;
          }
          case 36: { // hflex1
            const y0 = s.y;
            const c1: Vec2 = { x: s.x + st[0]!, y: s.y + st[1]! };
            const c2: Vec2 = { x: c1.x + st[2]!, y: c1.y + st[3]! };
            const p3: Vec2 = { x: c2.x + st[4]!, y: c2.y };
            s.curveTo(c1, c2, p3);
            const c3: Vec2 = { x: p3.x + st[5]!, y: c2.y };
            const c4: Vec2 = { x: c3.x + st[6]!, y: c3.y + st[7]! };
            s.curveTo(c3, c4, { x: c4.x + st[8]!, y: y0 });
            st.length = 0;
            break;
          }
          case 37: { // flex1
            const x0 = s.x;
            const y0 = s.y;
            let dx = 0;
            let dy = 0;
            for (let k = 0; k < 10; k += 2) {
              dx += st[k]!;
              dy += st[k + 1]!;
            }
            const c1: Vec2 = { x: s.x + st[0]!, y: s.y + st[1]! };
            const c2: Vec2 = { x: c1.x + st[2]!, y: c1.y + st[3]! };
            const p3: Vec2 = { x: c2.x + st[4]!, y: c2.y + st[5]! };
            s.curveTo(c1, c2, p3);
            const c3: Vec2 = { x: p3.x + st[6]!, y: p3.y + st[7]! };
            const c4: Vec2 = { x: c3.x + st[8]!, y: c3.y + st[9]! };
            const last: Vec2 =
              Math.abs(dx) > Math.abs(dy)
                ? { x: c4.x + st[10]!, y: y0 }
                : { x: x0, y: c4.y + st[10]! };
            s.curveTo(c3, c4, last);
            st.length = 0;
            break;
          }
          default:
            throw new Error(
              `unsupported Type 2 operator 12 ${b1}: the arithmetic, storage and conditional operators are not interpreted (and \`random\` is not deterministic, which this package's reference backend promises to be)`,
            );
        }
        break;
      }
      default:
        throw new Error(`corrupt CFF: reserved Type 2 operator ${b0}`);
    }
  }
  return false;
}

function relCurve(s: CharstringState, st: number[], k: number): void {
  const c1: Vec2 = { x: s.x + st[k]!, y: s.y + st[k + 1]! };
  const c2: Vec2 = { x: c1.x + st[k + 2]!, y: c1.y + st[k + 3]! };
  s.curveTo(c1, c2, { x: c2.x + st[k + 4]!, y: c2.y + st[k + 5]! });
}

/** Read the `CFF ` table out of an `OTTO` font. */
export function readCff(font: SfntFont): CffOutlines {
  const rec = font.tables.get("CFF ");
  if (!rec)
    throw new Error(
      "corrupt OpenType/CFF font: no 'CFF ' table (a 'CFF2' table would be a variable font, which is refused by name)",
    );
  return new CffOutlines(font.bytes, rec.offset, rec.length);
}
