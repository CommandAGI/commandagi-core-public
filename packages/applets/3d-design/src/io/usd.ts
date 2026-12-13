/**
 * USD (OpenUSD) importer → 3D document {@link MeshBodyFeature} objects.
 *
 * SCOPE — HONEST: this reads the **ASCII `.usda`** text form of a USD stage, and composes it with the
 * layers it names, text or binary crates, then extracts triangle geometry from `def Mesh` prims. It is
 * deliberately a *geometry* importer, NOT a USD runtime:
 *
 *   SUPPORTED
 *     • `def Mesh` prims (arbitrarily nested under `def Xform`/`def Scope`/… — the hierarchy is walked).
 *     • `point3f[] points`               → vertices (mm, after unit + up-axis conversion).
 *     • `int[] faceVertexIndices`        → polygon corner indices.
 *     • `int[] faceVertexCounts`         → polygon sizes; polygons are fan-triangulated.
 *     • `normal3f[] normals`             → kept only when authored per-VERTEX (count === point count);
 *                                          faceVarying normals are dropped (renderer recomputes).
 *     • Per-prim transform stack: `xformOp:transform` (matrix4d), `xformOp:translate`,
 *       `xformOp:scale`, `xformOp:rotateXYZ` / `rotateX|Y|Z`, `xformOp:orient` (quat), ordered by
 *       `xformOpOrder` when present. Transforms compose down the prim tree (parent → child).
 *     • Stage metadata: `upAxis` (Y default → converted to the 3D **Z-up** convention) and
 *       `metersPerUnit` (default 0.01 per the USD spec → converted to **mm**).
 *     • Comments (`# …`, `// …`, C-style block), and arrays that span many lines.
 *
 *   This module owns the dependency-free ASCII parser. Browser-compatible binary `.usdc`/`.usdz`
 *   composition is implemented by `./usdBinary` and re-exported below.
 *     • Composition arcs (references / payloads / sublayers / variants / inherits / specializes) —
 *       {@link parseUsda} reads only the *single layer* it is given. {@link importUsdLayer} composes
 *       the layers a stage names (`subLayers`), and the layers its prims reference or payload
 *       (relative `@…@` paths with an optional `<Prim/Path>`), through a caller-supplied reader.
 *     • Materials: {@link importUsdLayer} reads `UsdPreviewSurface` + `UsdUVTexture` shader networks
 *       into {@link SourceMaterial} textures. A material that binds an MDL shader instead falls back to
 *       the PNG textures that shader names (`inputs:diffuse_texture`, `normalmap_texture`,
 *       `ORM_texture`, …) and, when those are absent, to the image files the `.mdl` source names. An MDL
 *       file is never evaluated — only its texture references are used, and the import says so.
 *     • GeomSubsets: a mesh's `materialBind` face subsets bind their faces' materials (one `materialGroups` range
       each); the faces no subset names keep the mesh's own binding.
     • UVsets: `primvars:st` per vertex, or per face-corner (indexed by `primvars:st:indices`, or in
 *       corner order); the mesh is split at the seams, since a texture needs one UV pair per vertex.
 *     • Binary crates: {@link importUsdLayer} reads a crate layer (`.usd`/`.usdc`, "PXR-USDC") — the root
 *       or any layer it names — into the same prim tree as a text layer (`./usdCrate` reads the crate's
 *       references, payloads, sublayers and list ops), so text and crate layers compose by one set of
 *       rules. A crate value of a type it does not read is left out and named in `warnings`; a mesh
 *       whose geometry was not read is not drawn and is named too.
 *     • Variants: a prim's `variantSets`, text or crate, compose by the selections the stage authors (the
 *       strongest selection wins, so a referencing layer may choose another variant), in USD's strength
 *       order: local opinions, then the selected variants (and the arcs they author), then references,
 *       then payloads (LIVRPS). A referenced layer's own `subLayers` compose into it first (its layer stack).
 *     • Physics: the UsdPhysics opinions the composed stage holds (rigid bodies, colliders and their
 *       approximation, mass properties, physics materials, and fixed, revolute and prismatic joints) are read
 *       into {@link UsdLayerImport.physics}.
 *     • Textures over {@link UsdLayerOptions.maxTextureBytes}: a PNG is read at a smaller size (`./pngDownscale`,
 *       row by row), any other image is left out; both are named in `warnings`.
 *     • Inherits and specializes: a prim composes the class prims its `inherits` / `specializes` name, by
 *       absolute path, in the layer stack that authors the arc and in the stronger stacks that reference it (the
 *       implied inherit: a class the root stage overrides wins over the referenced layer's own). Strength is
 *       LIVRPS: local, inherits, variants, references, payloads, then specializes, which stay weakest even
 *       under a reference. A `class` prim is abstract: it composes into what inherits it and is not drawn.
 *     • List ops: `references`, `payload`, `inherits`, `specializes` and `apiSchemas` apply layer by layer,
 *       weakest first, as `explicit`, `delete`, `add`, `prepend` and `append`. A `reorder`, an internal
 *       reference (`references = </Prim>`) and a delete of any other field are named in `warnings` and left out.
 *     • Not read: subdivision surfaces, skeletons+skinning, animation (time samples), instancing
 *       (PointInstancer), other joint kinds, cameras and lights.
 *
 * PURE, in the house parser style (see ./scientific.ts, ./molecular.ts): no DOM, no network. The crate
 * reader extends three's `USDCParser`, a plain module of this package's `three` dependency.
 * `parseUsda`/`importUsdFile` stay synchronous; `importUsdLayer` is async only because the referenced
 * files are read through the caller's reader. Malformed input throws an Error with a clear message
 * rather than emitting NaN geometry.
 *
 * MULTI-MESH POLICY: {@link parseUsda} returns ONE {@link MeshBodyFeature} PER `Mesh` prim — a single
 * feature when the stage has one mesh, an array when it has several (so callers may keep them distinct).
 * The single-feature import pipeline uses {@link importUsdFile}, which **merges** all mesh prims into one
 * meshBody (mirroring how the OBJ importer merges every mesh child into one buffer).
 */

import { newId } from "@commandagi/3d-core/ids";
import type { SourceMaterial, SourceTexture, SourceTextureSlot } from "@commandagi/3d-core/source-materials";
import type { Feature, MeshBodyFeature } from "@commandagi/3d-core/types";
import { downscalePng, isPng } from "./pngDownscale";
import { type CrateArc, type CrateData, isCrateListOp, isUsdCrate, listOpItems, readCrate } from "./usdCrate";

// ============================================================================
// 4×4 matrix helpers — column-major (OpenGL layout), column-vector convention.
//
// USD's GfMatrix4d is row-major with the row-vector convention (v' = v · M, translation in the LAST
// ROW). That memory layout is byte-identical to an OpenGL column-major matrix under the column-vector
// convention (v' = M · v, translation in elements 12/13/14) — so a USD `matrix4d` literal read in
// written order is used verbatim as a column-major matrix here (no transpose needed).
// ============================================================================

type Mat4 = number[]; // length 16, column-major

function matIdentity(): Mat4 {
  return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
}

/** a · b (column-major). */
function matMul(a: Mat4, b: Mat4): Mat4 {
  const out = new Array<number>(16).fill(0);
  for (let c = 0; c < 4; c++) {
    for (let r = 0; r < 4; r++) {
      let s = 0;
      for (let k = 0; k < 4; k++) s += a[k * 4 + r]! * b[c * 4 + k]!;
      out[c * 4 + r] = s;
    }
  }
  return out;
}

function matTranslate(x: number, y: number, z: number): Mat4 {
  const m = matIdentity();
  m[12] = x;
  m[13] = y;
  m[14] = z;
  return m;
}

function matScale(x: number, y: number, z: number): Mat4 {
  const m = matIdentity();
  m[0] = x;
  m[5] = y;
  m[10] = z;
  return m;
}

const DEG2RAD = Math.PI / 180;

function matRotX(deg: number): Mat4 {
  const a = deg * DEG2RAD;
  const c = Math.cos(a);
  const s = Math.sin(a);
  const m = matIdentity();
  // column-major: element (row r, col c) = m[c*4 + r]
  m[5] = c;
  m[6] = s;
  m[9] = -s;
  m[10] = c;
  return m;
}

function matRotY(deg: number): Mat4 {
  const a = deg * DEG2RAD;
  const c = Math.cos(a);
  const s = Math.sin(a);
  const m = matIdentity();
  m[0] = c;
  m[2] = -s;
  m[8] = s;
  m[10] = c;
  return m;
}

function matRotZ(deg: number): Mat4 {
  const a = deg * DEG2RAD;
  const c = Math.cos(a);
  const s = Math.sin(a);
  const m = matIdentity();
  m[0] = c;
  m[1] = s;
  m[4] = -s;
  m[5] = c;
  return m;
}

/** Rotation from a quaternion (w, x, y, z), normalized. Column-major. */
function matQuat(w: number, x: number, y: number, z: number): Mat4 {
  const n = Math.hypot(w, x, y, z) || 1;
  w /= n;
  x /= n;
  y /= n;
  z /= n;
  const xx = x * x,
    yy = y * y,
    zz = z * z;
  const xy = x * y,
    xz = x * z,
    yz = y * z;
  const wx = w * x,
    wy = w * y,
    wz = w * z;
  const m = matIdentity();
  // Standard rotation matrix (row r, col c) → m[c*4 + r].
  m[0] = 1 - 2 * (yy + zz);
  m[1] = 2 * (xy + wz);
  m[2] = 2 * (xz - wy);
  m[4] = 2 * (xy - wz);
  m[5] = 1 - 2 * (xx + zz);
  m[6] = 2 * (yz + wx);
  m[8] = 2 * (xz + wy);
  m[9] = 2 * (yz - wx);
  m[10] = 1 - 2 * (xx + yy);
  return m;
}

function transformPoint(m: Mat4, x: number, y: number, z: number): [number, number, number] {
  return [
    m[0]! * x + m[4]! * y + m[8]! * z + m[12]!,
    m[1]! * x + m[5]! * y + m[9]! * z + m[13]!,
    m[2]! * x + m[6]! * y + m[10]! * z + m[14]!,
  ];
}

/** Transform a direction (ignore translation) — used for normals. */
function transformDir(m: Mat4, x: number, y: number, z: number): [number, number, number] {
  return [
    m[0]! * x + m[4]! * y + m[8]! * z,
    m[1]! * x + m[5]! * y + m[9]! * z,
    m[2]! * x + m[6]! * y + m[10]! * z,
  ];
}

// ============================================================================
// Tokenizer / cursor over the (comment-stripped) USDA text.
// ============================================================================

/** Strip USDA comments: C-style `/* … *\/`, `// …` line, and `# …` line comments. */
function stripComments(src: string): string {
  let out = "";
  let i = 0;
  const n = src.length;
  while (i < n) {
    const c = src[i]!;
    const c2 = src[i + 1];
    // String literals — copy verbatim so a '#' inside a quoted path/name isn't eaten.
    if (c === '"' || c === "'") {
      const q = c;
      out += c;
      i++;
      while (i < n) {
        out += src[i]!;
        if (src[i] === q) {
          i++;
          break;
        }
        i++;
      }
      continue;
    }
    // Asset path @…@ — copy verbatim.
    if (c === "@") {
      out += c;
      i++;
      while (i < n && src[i] !== "@") {
        out += src[i]!;
        i++;
      }
      if (i < n) {
        out += src[i]!;
        i++;
      }
      continue;
    }
    if (c === "/" && c2 === "*") {
      i += 2;
      while (i < n && !(src[i] === "*" && src[i + 1] === "/")) i++;
      i += 2;
      out += " ";
      continue;
    }
    if (c === "/" && c2 === "/") {
      i += 2;
      while (i < n && src[i] !== "\n") i++;
      continue;
    }
    if (c === "#") {
      i++;
      while (i < n && src[i] !== "\n") i++;
      continue;
    }
    out += c;
    i++;
  }
  return out;
}

interface Cursor {
  s: string;
  i: number;
}

function isWs(ch: string | undefined): boolean {
  return ch === " " || ch === "\t" || ch === "\r" || ch === "\n" || ch === ",";
}

/** Skip whitespace + commas; returns true if a newline was crossed. */
function skipWs(cur: Cursor): boolean {
  let nl = false;
  while (cur.i < cur.s.length && isWs(cur.s[cur.i])) {
    if (cur.s[cur.i] === "\n") nl = true;
    cur.i++;
  }
  return nl;
}

function peek(cur: Cursor): string | undefined {
  return cur.s[cur.i];
}

/** Read a bare word: runs until whitespace or one of the structural delimiters. `[ ] :` stay in words
 *  (so `int[]` and `xformOp:transform` read whole). */
function readWord(cur: Cursor): string {
  const start = cur.i;
  while (cur.i < cur.s.length) {
    const c = cur.s[cur.i]!;
    if (
      isWs(c) ||
      c === "{" ||
      c === "}" ||
      c === "(" ||
      c === ")" ||
      c === "=" ||
      c === '"' ||
      c === "'"
    )
      break;
    cur.i++;
  }
  return cur.s.slice(start, cur.i);
}

/** Read a `"…"` / `'…'` quoted string (cursor must be on the quote). */
function readQuoted(cur: Cursor): string {
  const q = cur.s[cur.i]!;
  cur.i++;
  const start = cur.i;
  while (cur.i < cur.s.length && cur.s[cur.i] !== q) cur.i++;
  const v = cur.s.slice(start, cur.i);
  if (cur.i < cur.s.length) cur.i++; // closing quote
  return v;
}

/** Skip a balanced `(...)` / `[...]` / `{...}` starting at the open char (cursor on it). */
function skipBalanced(cur: Cursor, open: string, close: string): void {
  let depth = 0;
  while (cur.i < cur.s.length) {
    const c = cur.s[cur.i]!;
    if (c === '"' || c === "'") {
      readQuoted(cur);
      continue;
    }
    if (c === open) depth++;
    else if (c === close) {
      depth--;
      cur.i++;
      if (depth === 0) return;
      continue;
    }
    cur.i++;
  }
}

/** Read the raw substring of a balanced `(...)` or `[...]` value (inclusive of the delimiters). */
function readBalanced(cur: Cursor, open: string, close: string): string {
  const start = cur.i;
  skipBalanced(cur, open, close);
  return cur.s.slice(start, cur.i);
}

/** Read an attribute value after `=`: a bracketed array, a parenthesized tuple, a quoted string, an
 *  asset path, or a bare scalar token. Returns the raw text. */
function readValue(cur: Cursor): string {
  skipWs(cur);
  const c = peek(cur);
  if (c === "[") return readBalanced(cur, "[", "]");
  if (c === "(") return readBalanced(cur, "(", ")");
  if (c === '"' || c === "'") return readQuoted(cur);
  if (c === "@") {
    const start = cur.i;
    cur.i++;
    while (cur.i < cur.s.length && cur.s[cur.i] !== "@") cur.i++;
    if (cur.i < cur.s.length) cur.i++;
    return cur.s.slice(start, cur.i);
  }
  // Bare scalar: read to end of line (handles `1.0`, `true`, `"Y"` handled above, tokens).
  const start = cur.i;
  while (cur.i < cur.s.length && cur.s[cur.i] !== "\n" && cur.s[cur.i] !== "(") cur.i++;
  return cur.s.slice(start, cur.i).trim();
}

// ============================================================================
// Prim tree
// ============================================================================

interface Prim {
  type: string; // "Mesh", "Xform", "Scope", … (empty when untyped)
  name: string;
  /** `def`, `over` or `class`. The strongest `def` or `class` among a composed prim's opinions is its own;
   *  a `class` prim is abstract: it is not on the stage, and its opinions reach it only through an arc. */
  specifier: "def" | "over" | "class";
  /** What its `specializes` arcs bring in, composed. Weaker than every other opinion, the references' too,
   *  so it stays apart until the stage is settled (`settle`). */
  weakest?: Prim;
  attrs: Map<string, string>;
  children: Prim[];
  /** The prim's authored metadata block, without its parentheses ("" when it authored none). The
   *  composition arcs — `references`, `payload` — live there, not among the attributes. */
  meta: string;
  /** The folder of the layer that authored this prim, relative to the root layer's folder. Once the layer
   *  is read, every `@…@` asset path in its attributes and metadata is rewritten relative to the root
   *  layer's folder (`stampDir`), so an opinion keeps its meaning wherever composition moves it. */
  dir: string;
  /** Applied API schemas (`apiSchemas`): the list ops of every opinion, applied by `settle`. */
  schemas: string[];
  /** Variant selections this prim authors (`variants = { string PhysX = "Enabled" }`). */
  selections: Record<string, string>;
  /** The variant sets this prim defines: set name → variant name → the variant's body (its metadata,
   *  attributes and children, as a prim). The authored `variantSets` order comes first: an earlier set is
   *  the stronger one. */
  variantSets: Map<string, Map<string, Prim>>;
  /** The paths, in the layers they were authored in, of the prims a reference or payload composed into this one.
   *  A relationship authored in a referenced layer names that layer's paths: these map them onto the stage. */
  origins?: string[];
}

/** A prim from its parsed parts; its selections and variant-set order are read from its metadata unless the
 *  caller (the crate reader) gives them. */
function makePrim(parts: {
  type: string;
  name: string;
  attrs?: Map<string, string>;
  children?: Prim[];
  meta?: string;
  variantSets?: Map<string, Map<string, Prim>>;
  specifier?: Prim["specifier"];
  selections?: Record<string, string>;
  setOrder?: string[];
}): Prim {
  const meta = parts.meta ?? "";
  const selections: Record<string, string> = { ...(parts.selections ?? {}) };
  const chosen = /\bvariants\s*=\s*\{([^}]*)\}/.exec(meta);
  if (chosen)
    for (const entry of chosen[1]!.matchAll(/\bstring\s+([^\s=]+)\s*=\s*"([^"]*)"/g)) selections[entry[1]!] = entry[2]!;
  let order = parts.setOrder;
  if (!order) {
    const authored = /\bvariantSets\s*=\s*(\[[^\]]*\]|"[^"]*")/.exec(meta);
    order = authored ? [...authored[1]!.matchAll(/"([^"]+)"/g)].map((m) => m[1]!) : [];
  }
  const sets = parts.variantSets ?? new Map<string, Map<string, Prim>>();
  const variantSets = new Map<string, Map<string, Prim>>();
  for (const name of order) if (sets.has(name)) variantSets.set(name, sets.get(name)!);
  for (const [name, variants] of sets) if (!variantSets.has(name)) variantSets.set(name, variants);
  return {
    type: parts.type,
    name: parts.name,
    specifier: parts.specifier ?? "def",
    attrs: parts.attrs ?? new Map(),
    children: parts.children ?? [],
    meta,
    dir: "",
    schemas: [],
    selections,
    variantSets,
  };
}

const PRIM_SPECIFIERS = new Set(["def", "over", "class"]);

/**
 * Parse a run of statements. When `topLevel` is true we parse until EOF (skipping a leading stage
 * `(…)` metadata block); otherwise we parse the body of a prim until the matching `}`.
 * Returns the child prims + this scope's authored attributes.
 */
function parseBlock(
  cur: Cursor,
  topLevel: boolean,
): { attrs: Map<string, string>; children: Prim[]; variantSets: Map<string, Map<string, Prim>> } {
  const attrs = new Map<string, string>();
  const children: Prim[] = [];
  const variantSets = new Map<string, Map<string, Prim>>();

  for (;;) {
    skipWs(cur);
    if (cur.i >= cur.s.length) break;
    const c = peek(cur);
    if (c === "}") {
      cur.i++; // consume block close
      break;
    }
    // A stray `(…)` at statement start is metadata (stage-level or prim-level leftovers) — skip it.
    if (c === "(") {
      skipBalanced(cur, "(", ")");
      continue;
    }

    const w = readWord(cur);
    if (w === "") {
      // Unexpected char we don't consume via readWord — advance to avoid an infinite loop.
      cur.i++;
      continue;
    }

    if (PRIM_SPECIFIERS.has(w)) {
      const prim = parsePrim(cur, w as Prim["specifier"]);
      if (prim) children.push(prim);
      continue;
    }

    if (w === "variantSet") {
      const parsed = parseVariantSet(cur);
      if (parsed) variantSets.set(parsed.name, parsed.variants);
      continue;
    }

    // Otherwise it's an attribute/relationship declaration head. Gather head words until `=`, a
    // newline (declaration with no value), or a block boundary.
    const head: string[] = [w];
    for (;;) {
      const nl = skipWs(cur);
      const pc = peek(cur);
      if (pc === undefined) break;
      if (pc === "=") {
        cur.i++; // consume '='
        const name = head[head.length - 1]!;
        const value = readValue(cur);
        // Dotted names are shader connections (`inputs:diffuseColor.connect`) — the material reader
        // needs them to know which texture feeds which surface input.
        attrs.set(name, value);
        // Optional trailing `( … )` per-attribute metadata.
        skipWs(cur);
        if (peek(cur) === "(") skipBalanced(cur, "(", ")");
        break;
      }
      if (nl) break; // declaration ended without a value
      if (pc === "}" || pc === "{") break;
      if (pc === "(") {
        // Metadata block on a value-less declaration.
        skipBalanced(cur, "(", ")");
        break;
      }
      // A quoted word in a declaration head is not one this reader knows; step over it rather than stall.
      if (pc === '"' || pc === "'") {
        readQuoted(cur);
        continue;
      }
      head.push(readWord(cur));
    }
  }

  return { attrs, children, variantSets };
}

/** `variantSet "name" = { "variant" (meta) { body } … }`, after the keyword. */
function parseVariantSet(cur: Cursor): { name: string; variants: Map<string, Prim> } | null {
  skipWs(cur);
  const name = peek(cur) === '"' || peek(cur) === "'" ? readQuoted(cur) : readWord(cur);
  skipWs(cur);
  if (peek(cur) === "=") cur.i++;
  skipWs(cur);
  if (peek(cur) !== "{") return null;
  cur.i++;
  const variants = new Map<string, Prim>();
  for (;;) {
    skipWs(cur);
    const c = peek(cur);
    if (c === undefined) break;
    if (c === "}") {
      cur.i++;
      break;
    }
    if (c !== '"' && c !== "'") {
      cur.i++;
      continue;
    }
    const variant = readQuoted(cur);
    skipWs(cur);
    let meta = "";
    if (peek(cur) === "(") {
      meta = readBalanced(cur, "(", ")").slice(1, -1);
      skipWs(cur);
    }
    if (peek(cur) !== "{") continue;
    cur.i++;
    const body = parseBlock(cur, false);
    variants.set(variant, makePrim({ type: "", name: "", meta, specifier: "over", ...body }));
  }
  return { name, variants };
}

/** Parse a prim after its `def`/`over`/`class` keyword was consumed: `[Type] "Name" (meta)? { … }`. */
function parsePrim(cur: Cursor, specifier: Prim["specifier"]): Prim | null {
  skipWs(cur);
  let type = "";
  // Optional type identifier (anything that isn't the quoted name).
  if (peek(cur) !== '"' && peek(cur) !== "'") {
    type = readWord(cur);
    skipWs(cur);
  }
  // Prim name (quoted).
  let name = "";
  if (peek(cur) === '"' || peek(cur) === "'") name = readQuoted(cur);
  skipWs(cur);
  // Prim metadata: kept verbatim — `references` and `payload` are composition arcs and live here.
  let meta = "";
  if (peek(cur) === "(") {
    const raw = readBalanced(cur, "(", ")");
    meta = raw.slice(1, -1);
    skipWs(cur);
  }
  // Body.
  if (peek(cur) !== "{") {
    // A prim with no body (e.g. `over "Foo"`); nothing to read.
    return makePrim({ type, name, meta, specifier });
  }
  cur.i++; // consume '{'
  const body = parseBlock(cur, false);
  return makePrim({ type, name, meta, specifier, ...body });
}

// ============================================================================
// Numeric extraction from raw value text
// ============================================================================

const NUM_RE = /-?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g;

/** Pull every float out of a raw array/tuple value string, in order. */
function extractFloats(raw: string): number[] {
  const out: number[] = [];
  const matches = raw.match(NUM_RE);
  if (matches) for (const m of matches) out.push(Number(m));
  return out;
}

// ============================================================================
// Transform composition per prim
// ============================================================================

const XFORM_ORDER_DEFAULT = [
  "xformOp:transform",
  "xformOp:translate",
  "xformOp:orient",
  "xformOp:rotateXYZ",
  "xformOp:rotateZYX",
  "xformOp:rotateX",
  "xformOp:rotateY",
  "xformOp:rotateZ",
  "xformOp:scale",
];

/** Build the local (child→parent) transform for a prim from its xformOp attributes. */
function localTransform(attrs: Map<string, string>): Mat4 {
  // Ordering: honor xformOpOrder when authored, else a conventional TRS default.
  let order: string[];
  const orderRaw = attrs.get("xformOpOrder");
  if (orderRaw !== undefined) {
    order = (orderRaw.match(/"([^"]*)"|'([^']*)'/g) ?? []).map((t) => t.replace(/["']/g, ""));
  } else {
    order = XFORM_ORDER_DEFAULT.filter((k) => attrs.has(k));
  }

  let m = matIdentity();
  for (const op of order) {
    // Inverted ops (e.g. "!invert!xformOp:scale") are ignored beyond stripping the marker.
    const key = op.replace(/^!invert!/, "");
    const raw = attrs.get(key);
    if (raw === undefined) continue;
    const opMat = opToMatrix(key, raw);
    if (opMat) m = matMul(m, opMat);
  }
  return m;
}

function opToMatrix(op: string, raw: string): Mat4 | null {
  const nums = extractFloats(raw);
  // Strip the "xformOp:" prefix and any ":suffix" (named op like xformOp:translate:pivot).
  const base = op.replace(/^xformOp:/, "").split(":")[0]!;
  switch (base) {
    case "transform":
      return nums.length >= 16 ? (nums.slice(0, 16) as Mat4) : null;
    case "translate":
      return matTranslate(nums[0] ?? 0, nums[1] ?? 0, nums[2] ?? 0);
    case "scale":
      return matScale(nums[0] ?? 1, nums[1] ?? 1, nums[2] ?? 1);
    case "rotateX":
      return matRotX(nums[0] ?? 0);
    case "rotateY":
      return matRotY(nums[0] ?? 0);
    case "rotateZ":
      return matRotZ(nums[0] ?? 0);
    case "rotateXYZ":
      // Rotate about X, then Y, then Z. Column-vector: apply X first → M = Rz·Ry·Rx.
      return matMul(matMul(matRotZ(nums[2] ?? 0), matRotY(nums[1] ?? 0)), matRotX(nums[0] ?? 0));
    case "rotateZYX":
      return matMul(matMul(matRotX(nums[0] ?? 0), matRotY(nums[1] ?? 0)), matRotZ(nums[2] ?? 0));
    case "orient":
      // quat literal `(w, x, y, z)`.
      return matQuat(nums[0] ?? 1, nums[1] ?? 0, nums[2] ?? 0, nums[3] ?? 0);
    default:
      return null;
  }
}

// ============================================================================
// Mesh extraction
// ============================================================================

interface StageInfo {
  /** Up-axis conversion matrix (Y-up USD → Z-up 3D; identity when already Z-up). */
  upMat: Mat4;
  /** Scalar taking authored units → mm (metersPerUnit · 1000). */
  toMm: number;
  /** Scalar taking authored mass units → kg (`kilogramsPerUnit`, default 1). */
  toKg: number;
  /** Layers the stage names in `subLayers`, in authored order (the first is the strongest). */
  subLayers: string[];
  /** The prim a reference without a `<Prim/Path>` composes (`defaultPrim`). */
  defaultPrim?: string;
}

/** Y-up → Z-up: (x, y, z) → (x, -z, y). Column-major. */
const Y_UP_TO_Z_UP: Mat4 = [1, 0, 0, 0, 0, 0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1];

function readStageInfo(text: string): StageInfo {
  // Scan only the leading stage-metadata region for upAxis / metersPerUnit (before the first `def`).
  const defIdx = text.search(/\bdef\b|\bover\b|\bclass\b/);
  const head = defIdx >= 0 ? text.slice(0, defIdx) : text;

  const upMatch = head.match(/\bupAxis\s*=\s*"?([XYZ])"?/);
  const up = upMatch ? upMatch[1] : "Y"; // USD default up-axis is Y
  const upMat = up === "Z" ? matIdentity() : Y_UP_TO_Z_UP; // X-up is non-standard → treat like Y fallback

  const mpuMatch = head.match(/\bmetersPerUnit\s*=\s*([-\d.eE+]+)/);
  const mpu = mpuMatch ? Number(mpuMatch[1]) : 0.01; // USD spec default = 0.01 (centimeters)
  const toMm = (Number.isFinite(mpu) && mpu > 0 ? mpu : 0.01) * 1000;

  const subMatch = head.match(/\bsubLayers\s*=\s*\[([\s\S]*?)\]/);
  const subLayers = subMatch ? [...subMatch[1]!.matchAll(/@([^@]+)@/g)].map((m) => m[1]!) : [];
  const defaultMatch = head.match(/\bdefaultPrim\s*=\s*"([^"]+)"/);
  const kpuMatch = head.match(/\bkilogramsPerUnit\s*=\s*([-\d.eE+]+)/);
  const kpu = kpuMatch ? Number(kpuMatch[1]) : 1;

  return {
    upMat,
    toMm,
    toKg: Number.isFinite(kpu) && kpu > 0 ? kpu : 1,
    subLayers,
    ...(defaultMatch ? { defaultPrim: defaultMatch[1]! } : {}),
  };
}

/** Convert one `Mesh` prim (with its accumulated world matrix) into a MeshBodyFeature, and the authored face
 *  each of its triangles came from (a GeomSubset names faces). */
function meshPrimToFeature(
  prim: Prim,
  world: Mat4,
  stage: StageInfo,
  fileName: string | undefined,
): { feature: MeshBodyFeature; faces: number[] } | null {
  const pointsRaw = prim.attrs.get("points");
  if (pointsRaw === undefined) return null;
  const rawPts = extractFloats(pointsRaw);
  const pointCount = Math.floor(rawPts.length / 3);
  if (pointCount === 0) return null;

  // The full point→world→up→mm transform.
  const worldUp = matMul(stage.upMat, world);

  const positions: number[] = new Array(pointCount * 3);
  for (let i = 0; i < pointCount; i++) {
    const [wx, wy, wz] = transformPoint(
      worldUp,
      rawPts[i * 3]!,
      rawPts[i * 3 + 1]!,
      rawPts[i * 3 + 2]!,
    );
    positions[i * 3] = wx * stage.toMm;
    positions[i * 3 + 1] = wy * stage.toMm;
    positions[i * 3 + 2] = wz * stage.toMm;
  }

  // Face indices → triangles (fan-triangulate polygons via faceVertexCounts). `corners` records the
  // faceVertexIndices corner each output vertex came from, so a per-corner UV set can be applied.
  const fviRaw = prim.attrs.get("faceVertexIndices");
  const fvcRaw = prim.attrs.get("faceVertexCounts");
  const fvi = fviRaw ? extractFloats(fviRaw).map((n) => Math.trunc(n)) : [];
  const indices: number[] = [];
  const corners: number[] = [];
  const faces: number[] = [];
  if (fvi.length === 0) {
    return null; // no connectivity → not a renderable mesh body
  }
  if (fvcRaw) {
    const counts = extractFloats(fvcRaw).map((n) => Math.trunc(n));
    let cursor = 0;
    for (let face = 0; face < counts.length; face++) {
      const cnt = counts[face]!;
      if (cnt < 3 || cursor + cnt > fvi.length) {
        cursor += cnt;
        continue;
      }
      const a = fvi[cursor]!;
      for (let k = 1; k < cnt - 1; k++) {
        const b = fvi[cursor + k]!;
        const c = fvi[cursor + k + 1]!;
        if (a < pointCount && b < pointCount && c < pointCount) {
          indices.push(a, b, c);
          corners.push(cursor, cursor + k, cursor + k + 1);
          faces.push(face);
        }
      }
      cursor += cnt;
    }
  } else {
    // No counts authored → assume the index list is already triangles.
    for (let i = 0; i + 2 < fvi.length; i += 3) {
      const a = fvi[i]!,
        b = fvi[i + 1]!,
        c = fvi[i + 2]!;
      if (a < pointCount && b < pointCount && c < pointCount) {
        indices.push(a, b, c);
        corners.push(i, i + 1, i + 2);
        faces.push(i / 3);
      }
    }
  }
  if (indices.length === 0) return null;

  // Per-VERTEX normals only (count === point count). faceVarying normals are skipped.
  let normals: number[] | undefined;
  const normalsRaw = prim.attrs.get("normals") ?? prim.attrs.get("primvars:normals");
  if (normalsRaw !== undefined) {
    const rawN = extractFloats(normalsRaw);
    if (Math.floor(rawN.length / 3) === pointCount) {
      normals = new Array(pointCount * 3);
      for (let i = 0; i < pointCount; i++) {
        let [nx, ny, nz] = transformDir(worldUp, rawN[i * 3]!, rawN[i * 3 + 1]!, rawN[i * 3 + 2]!);
        const len = Math.hypot(nx, ny, nz) || 1;
        nx /= len;
        ny /= len;
        nz /= len;
        normals[i * 3] = nx;
        normals[i * 3 + 1] = ny;
        normals[i * 3 + 2] = nz;
      }
    }
  }

  // Authored UVs. USD stores them per point, or per face corner (`primvars:st:indices` indexes the same
  // st array with faceVertexIndices positions). The second form needs one vertex per corner: a texture
  // looks up its UV per VERTEX, so the seams become real splits.
  const stRaw = prim.attrs.get("primvars:st") ?? prim.attrs.get("primvars:UVMap");
  const stIdxRaw = prim.attrs.get("primvars:st:indices");
  let outPositions = positions;
  let outIndices = indices;
  let outNormals = normals;
  let sourceUv: number[] | undefined;
  if (stRaw !== undefined) {
    const st = extractFloats(stRaw);
    const pairCount = Math.floor(st.length / 2);
    // A face-corner UV set is one UV per faceVertexIndices entry: indexed by `primvars:st:indices`, or
    // listed in corner order. Counted against faceVertexIndices, not against the triangles: a quad has
    // four corners and makes six triangle corners.
    const stIdx =
      stIdxRaw !== undefined
        ? extractFloats(stIdxRaw).map((n) => Math.trunc(n))
        : pairCount === fvi.length && pairCount !== pointCount
          ? fvi.map((_, corner) => corner)
          : undefined;
    if (stIdx !== undefined) {
      if (stIdx.length === fvi.length) {
        const splitPositions: number[] = [];
        const splitNormals: number[] | undefined = normals ? [] : undefined;
        const splitUv: number[] = [];
        for (let v = 0; v < corners.length; v++) {
          const point = indices[v]!;
          const uv = stIdx[corners[v]!]!;
          splitPositions.push(positions[point * 3]!, positions[point * 3 + 1]!, positions[point * 3 + 2]!);
          if (splitNormals && normals)
            splitNormals.push(normals[point * 3]!, normals[point * 3 + 1]!, normals[point * 3 + 2]!);
          if (uv < pairCount) splitUv.push(st[uv * 2]!, st[uv * 2 + 1]!);
          else splitUv.push(0, 0);
        }
        outPositions = splitPositions;
        outNormals = splitNormals;
        outIndices = corners.map((_, index) => index);
        sourceUv = splitUv;
      }
    } else if (pairCount === pointCount) {
      sourceUv = st.slice(0, pointCount * 2);
    }
  }

  const feature: MeshBodyFeature = {
    id: newId("feat"),
    name: prim.name || "Mesh",
    type: "meshBody",
    positions: outPositions,
    indices: outIndices,
  };
  if (outNormals) feature.normals = outNormals;
  if (sourceUv) feature.sourceUv = sourceUv;

  if (fileName) feature.source = { fileName };
  return { feature, faces };
}

/** One mesh prim and the feature it became; the prim is needed to resolve its material binding. */
interface MeshEntry {
  feature: MeshBodyFeature;
  /** The authored face of each triangle of `feature`, in order. */
  faces: number[];
  prim: Prim;
  /** The prim's path on the composed stage. */
  path: string;
}

/** Walk the prim tree, accumulating transforms, collecting a MeshBodyFeature per `Mesh` prim. */
function collectMeshes(
  prims: Prim[],
  parentWorld: Mat4,
  stage: StageInfo,
  fileName: string | undefined,
  out: MeshEntry[],
  refused?: { warnings: string[]; parent: string },
): void {
  const parent = refused?.parent ?? "";
  for (const prim of prims) {
    const world = matMul(parentWorld, localTransform(prim.attrs));
    const path = `${parent}/${prim.name}`;
    if (prim.type === "Mesh") {
      const mesh = meshPrimToFeature(prim, world, stage, fileName);
      if (mesh) out.push({ ...mesh, prim, path });
      // A mesh whose geometry was not read is left out and named; nothing stands in for it.
      else refused?.warnings.push(`USD: Mesh ${path} has no points and faces this import read; it was not drawn.`);
    }
    if (prim.children.length > 0)
      collectMeshes(prim.children, world, stage, fileName, out, { warnings: refused?.warnings ?? [], parent: path });
  }
}

// ============================================================================
// Composition — subLayers, references and payloads, read through the caller's reader
// ============================================================================

/** Reads one file a stage names, relative to the root layer's folder ("" is the root's own folder). */
export type UsdAssetReader = (relativePath: string) => Promise<ArrayBuffer | Uint8Array | null>;

export interface UsdLayerOptions {
  /** Recorded on the imported body (`source.fileName`). */
  fileName?: string;
  /** Resolves the layers the stage composes and the textures its materials bind. Without it the import
   *  reads the single layer it was given, like {@link parseUsda}. */
  readAsset?: UsdAssetReader;
  /** Most files one import may read. A broken reference graph stops here instead of walking a Drive.
   *  Default 96. */
  maxAssets?: number;
  /** The largest texture file read at full size, in bytes (the `3d.textureCapMiB` setting). A PNG over it is
   *  read at a smaller size that fits; another image over it is left out. Both are named in `warnings`.
   *  Default {@link DEFAULT_TEXTURE_CAP_BYTES}. */
  maxTextureBytes?: number;
}

/** 4 MiB: a SimReady texture of 2 to 33 MB per map, carried whole, stalls a placement. */
const DEFAULT_TEXTURE_CAP_BYTES = 4 * 1024 * 1024;

/** A physics material (`PhysicsMaterialAPI`) as the composed stage holds it. */
export interface UsdPhysicsMaterial {
  path: string;
  /** kg/m³ */
  density?: number;
  staticFriction?: number;
  dynamicFriction?: number;
  restitution?: number;
}

/** Mass properties as authored (`PhysicsMassAPI`), in the prim's own frame. */
export interface UsdMassProperties {
  /** kg */
  mass?: number;
  /** kg/m³, as `PhysicsMassAPI` authors it on the prim (a physics material's density is the material's). */
  density?: number;
  /** mm, in the prim's own frame (before its transform). */
  centerOfMass?: [number, number, number];
  /** kg·mm², about the principal axes. */
  diagonalInertia?: [number, number, number];
  /** The principal axes' rotation, a quaternion (w, x, y, z). */
  principalAxes?: [number, number, number, number];
}

/** A collider (`PhysicsCollisionAPI`). */
export interface UsdCollider extends UsdMassProperties {
  path: string;
  schemas: string[];
  /** `physics:approximation` (none, convexHull, convexDecomposition, sdf …); absent when none is authored. */
  approximation?: string;
  collisionEnabled?: boolean;
  /** The physics material bound to it, or to its nearest ancestor (`material:binding:physics`). */
  material?: UsdPhysicsMaterial;
  /** Its triangles in the imported body's `indices` (start and count, in indices), when it is a drawn mesh. */
  triangles?: { start: number; count: number };
}

/** A rigid body (`PhysicsRigidBodyAPI`) and the colliders under it. */
export interface UsdRigidBody extends UsdMassProperties {
  path: string;
  schemas: string[];
  rigidBodyEnabled?: boolean;
  kinematicEnabled?: boolean;
  material?: UsdPhysicsMaterial;
  colliders: UsdCollider[];
  /** Where the body's prim is on the stage (Z-up, mm): the frame its centre of mass and principal axes are in. */
  frame: UsdFrame;
  /** Every drawn mesh under the body, colliders or not: their triangles in the imported body's `indices`. */
  triangles: Array<{ start: number; count: number }>;
}

/** A prim's frame on the composed stage, in the import's space (Z-up, mm). */
export interface UsdFrame {
  /** mm */
  position: [number, number, number];
  /** A quaternion (w, x, y, z). */
  orientation: [number, number, number, number];
}

/**
 * A physics joint (`PhysicsFixedJoint`, `PhysicsRevoluteJoint`, `PhysicsPrismaticJoint`) between two rigid bodies,
 * in the import's space (Z-up, mm). `body0` is the body `body1` moves relative to; absent, the world.
 */
export interface UsdJoint {
  path: string;
  kind: "fixed" | "revolute" | "prismatic";
  /** The rigid bodies the joint's `physics:body0` and `physics:body1` name (the body owning the targeted prim). */
  body0?: string;
  body1?: string;
  /** `physics:localPos0` on the stage: the joint's anchor. mm */
  anchor: [number, number, number];
  /** The joint's axis (`physics:axis` in its frame on `body0`) on the stage. Absent for a fixed joint. */
  axis?: [number, number, number];
  /** `physics:lowerLimit` and `physics:upperLimit`: degrees for a revolute joint, mm for a prismatic one. */
  limits?: [number, number];
  /** The joint's value where the stage places its bodies: degrees for a revolute joint, mm for a prismatic one. */
  value: number;
  jointEnabled?: boolean;
}

/** The physics a composed stage carries: what a simulation of the imported part needs. */
export interface UsdPhysics {
  bodies: UsdRigidBody[];
  /** Colliders under no rigid body (static geometry). */
  staticColliders: UsdCollider[];
  materials: UsdPhysicsMaterial[];
  joints: UsdJoint[];
}

export interface UsdLayerImport {
  /** The merged body, or null when the composed stage has no renderable mesh. */
  feature: Feature | null;
  /** The composed stage's physics, with each collider's triangles in `feature`. */
  physics: UsdPhysics;
  /** What the import could not do: a referenced file that was not found, a crate value it did not read,
   *  a mesh it did not draw, a texture it read smaller or left out, an MDL it did not evaluate. Empty when
   *  everything named resolved. */
  warnings: string[];
}

/** A path with forward slashes, normalized (`a/./b/../c` → `a/c`). A `..` that leaves the root layer's
 *  folder is KEPT: `payloads/base.usda` naming `../Textures/x.png` must reach the asset folder above it,
 *  and only the reader that owns the Drive knows where that is. */
function normalizePath(path: string): string {
  const out: string[] = [];
  for (const segment of path.replace(/\\/g, "/").split("/")) {
    if (!segment || segment === ".") continue;
    if (segment === "..") {
      if (out.length > 0 && out[out.length - 1] !== "..") out.pop();
      else out.push("..");
    } else out.push(segment);
  }
  return out.join("/");
}

function dirOf(path: string): string {
  const slash = path.lastIndexOf("/");
  return slash < 0 ? "" : path.slice(0, slash);
}

/** Resolve `uri` against a layer's folder; both are relative to the root layer's folder. */
function resolveAssetPath(folder: string, uri: string): string {
  const clean = uri.split(/[?#]/, 1)[0] ?? uri;
  return normalizePath(folder ? `${folder}/${clean}` : clean);
}

interface CompositionRef {
  path: string;
  primPath?: string;
  payload: boolean;
}

/** Between two layers' metadata in a composed prim's `meta`, strongest first: a list op combines per layer. */
const LAYER_BREAK = "\n\u001e\n";

type ListOpKind = "explicit" | "prepend" | "append" | "add" | "delete" | "reorder";

interface MetaStatement {
  /** 0 is the strongest layer's opinion. */
  layer: number;
  kind: ListOpKind;
  key: string;
  value: string;
}

const META_STATEMENT = /^(?:(prepend|append|add|delete|reorder)\s+)?([A-Za-z_][\w:]*)\s*=\s*([\s\S]*)$/;

/**
 * The `[op] key = value` statements of a prim's metadata, each with the layer that authored it. A statement
 * ends at a newline outside brackets, strings and asset paths, so a word inside a `doc` string is no statement.
 */
function metaStatements(meta: string): MetaStatement[] {
  const out: MetaStatement[] = [];
  let layer = 0;
  let depth = 0;
  let from = 0;
  const flush = (to: number) => {
    const found = META_STATEMENT.exec(meta.slice(from, to).trim());
    if (found) out.push({ layer, kind: (found[1] as ListOpKind | undefined) ?? "explicit", key: found[2]!, value: found[3]!.trim() });
  };
  for (let i = 0; i < meta.length; i++) {
    const ch = meta[i]!;
    if (ch === '"' || ch === "'" || ch === "@") {
      const close = meta.startsWith(ch.repeat(3), i) ? ch.repeat(3) : ch;
      i += close.length;
      while (i < meta.length && !meta.startsWith(close, i)) {
        if (ch !== "@" && meta[i] === "\\") i++;
        i++;
      }
      i += close.length - 1;
    } else if (ch === "[" || ch === "(" || ch === "{") depth++;
    else if (ch === "]" || ch === ")" || ch === "}") depth = Math.max(0, depth - 1);
    else if ((ch === "\n" || ch === "\u001e") && depth === 0) {
      flush(i);
      from = i + 1;
      if (ch === "\u001e") layer++;
    }
  }
  flush(meta.length);
  return out;
}

/**
 * The list a field's list ops make across the layers that author it: weakest layer first, each layer's ops
 * applied to what the weaker ones made. A layer's explicit list replaces it; otherwise its deletes, adds,
 * prepends and appends apply in that order (SdfListOp). `reorder` is not read: the caller names it.
 */
function resolveListOp<T>(statements: MetaStatement[], key: string, parse: (value: string) => T[], keyOf: (item: T) => string): T[] {
  const mine = statements.filter((statement) => statement.key === key);
  let list: T[] = [];
  for (const layer of [...new Set(mine.map((statement) => statement.layer))].sort((a, b) => b - a)) {
    const here = mine.filter((statement) => statement.layer === layer);
    const items = (kind: ListOpKind) => here.filter((statement) => statement.kind === kind).flatMap((statement) => parse(statement.value));
    const explicit = items("explicit");
    if (here.some((statement) => statement.kind === "explicit")) {
      list = explicit;
      continue;
    }
    const keys = (kind: ListOpKind) => new Set(items(kind).map(keyOf));
    const deleted = keys("delete");
    list = list.filter((item) => !deleted.has(keyOf(item)));
    for (const item of items("add")) if (!list.some((held) => keyOf(held) === keyOf(item))) list.push(item);
    const prepended = keys("prepend");
    list = [...items("prepend"), ...list.filter((item) => !prepended.has(keyOf(item)))];
    const appended = keys("append");
    list = [...list.filter((item) => !appended.has(keyOf(item))), ...items("append")];
  }
  return list;
}

/** Fields whose list ops this reader composes. */
const LIST_OP_FIELDS = new Set(["references", "payload", "inherits", "specializes", "apiSchemas"]);

/**
 * Name, once, each list op this reader does not compose: a `reorder`, and a `delete` of a field it does not
 * read. Returns the arc fields whose list a `reorder` makes unknowable; the caller leaves those out.
 */
function refuseListOps(statements: MetaStatement[], prim: string, warnings: string[]): Set<string> {
  const refused = new Set<string>();
  for (const { kind, key } of statements) {
    if (kind !== "reorder" && !(kind === "delete" && !LIST_OP_FIELDS.has(key))) continue;
    if (kind === "reorder" && key !== "apiSchemas") refused.add(key);
    const message =
      kind === "reorder"
        ? `USD: ${prim} reorders ${key}; a reorder is not composed, so ${key === "apiSchemas" ? "the list kept its order" : `that prim's ${key} were left out`}.`
        : `USD: ${prim} deletes from ${key}; list-op deletes of that field are not composed, so the delete was ignored.`;
    if (!warnings.includes(message)) warnings.push(message);
  }
  return refused;
}

const ARC_ITEM = /@([^@\n]+)@(?:<([^>]+)>)?|<([^>]+)>/g;

/** The references or payloads a value names; an internal one (`</Prim>`, no asset) has an empty `path`. */
function parseAssetArcs(value: string): Array<{ path: string; primPath?: string; internal?: string }> {
  return [...value.matchAll(ARC_ITEM)].map((item) =>
    item[1] === undefined ? { path: "", internal: item[3]! } : { path: item[1], ...(item[2] ? { primPath: item[2] } : {}) },
  );
}

function parsePathArcs(value: string): string[] {
  return [...value.matchAll(/<([^>]+)>/g)].map((item) => item[1]!);
}

/**
 * The arcs a prim's metadata authors, strongest first, after the list ops of every layer applied:
 * references, then payloads (the R before the P of LIVRPS), and the paths its `inherits` and `specializes` name.
 */
function compositionArcs(
  meta: string,
  prim: string,
  warnings: string[],
): { refs: CompositionRef[]; inherits: string[]; specializes: string[] } {
  const statements = metaStatements(meta);
  const refused = refuseListOps(statements, prim, warnings);
  const assets = (key: string): CompositionRef[] => {
    if (refused.has(key)) return [];
    const items = resolveListOp(statements, key, parseAssetArcs, (item) => (item.internal ? `<${item.internal}>` : `${item.path}#${item.primPath ?? ""}`));
    const out: CompositionRef[] = [];
    for (const item of items) {
      if (item.internal) {
        const message = `USD: ${prim} has an internal ${key === "payload" ? "payload" : "reference"} to <${item.internal}>; internal arcs are not composed, so it was left out.`;
        if (!warnings.includes(message)) warnings.push(message);
      } else out.push({ path: item.path, ...(item.primPath ? { primPath: item.primPath } : {}), payload: key === "payload" });
    }
    return out;
  };
  const paths = (key: string) => (refused.has(key) ? [] : resolveListOp(statements, key, parsePathArcs, (path) => path));
  return { refs: [...assets("references"), ...assets("payload")], inherits: paths("inherits"), specializes: paths("specializes") };
}

/** A prim's applied API schemas: the list ops of every opinion in its metadata, applied weakest first. */
function schemasOf(meta: string): string[] {
  return resolveListOp(
    metaStatements(meta),
    "apiSchemas",
    (value) => [...value.matchAll(/"([^"]+)"/g)].map((token) => token[1]!),
    (token) => token,
  );
}

interface Layer {
  prims: Prim[];
  info: StageInfo;
}

function parseLayerText(text: string): Layer {
  const info = readStageInfo(text);
  const cur: Cursor = { s: stripComments(text), i: 0 };
  const { children } = parseBlock(cur, true);
  return { prims: children, info };
}

/** Every `@…@` asset path in `text`, resolved against `dir` (both relative to the root layer's folder). */
function rootRelative(text: string, dir: string): string {
  return text.includes("@") ? text.replace(/@([^@\n]+)@/g, (_, uri: string) => `@${resolveAssetPath(dir, uri)}@`) : text;
}

/**
 * Stamp the authoring folder on every prim of a layer (its variants' bodies too) and rewrite its asset paths
 * relative to the root layer's folder. Composition moves opinions between layers in other folders (a
 * sublayer's attribute under a referencing prim, a variant's payload), so a path must not depend on where
 * it ends up. Called once per layer read.
 */
function stampDir(prims: Prim[], dir: string): void {
  for (const prim of prims) {
    prim.dir = dir;
    prim.meta = rootRelative(prim.meta, dir);
    for (const [key, value] of prim.attrs) {
      const trimmed = value.trimStart();
      if (trimmed.startsWith("@") || (trimmed.startsWith("[") && trimmed.includes("@")))
        prim.attrs.set(key, rootRelative(value, dir));
    }
    stampDir(prim.children, dir);
    for (const variants of prim.variantSets.values()) stampDir([...variants.values()], dir);
  }
}

/**
 * Reads the files one import names, once each, within its budget. A layer is ASCII text or a binary
 * crate; both become the same prim tree. A USDZ package is reported and left out.
 */
class LayerReader {
  private readonly layers = new Map<string, Layer | null>();
  private readonly files = new Map<string, Uint8Array | null>();
  private reads = 0;
  readonly warnings: string[] = [];

  constructor(
    private readonly read: UsdAssetReader | undefined,
    private readonly maxAssets: number,
  ) {}

  private budget(path: string): boolean {
    if (this.read !== undefined && this.reads < this.maxAssets) {
      this.reads++;
      return true;
    }
    if (this.read !== undefined)
      this.warnings.push(`USD: stopped after ${this.maxAssets} files; ${path} was not read.`);
    return false;
  }

  /** Read a file once. `keep: false` (a texture) does not hold its bytes after the caller is done. */
  async bytes(path: string, keep = true): Promise<Uint8Array | null> {
    if (this.files.has(path)) return this.files.get(path)!;
    if (this.read === undefined || !this.budget(path)) {
      this.files.set(path, null);
      return null;
    }
    let value: ArrayBuffer | Uint8Array | null = null;
    try {
      value = await this.read(path);
    } catch {
      value = null;
    }
    const bytes = value === null ? null : value instanceof Uint8Array ? value : new Uint8Array(value);
    if (keep || bytes === null) this.files.set(path, bytes);
    return bytes;
  }

  private readonly images = new Map<string, Promise<CarriedImage | null>>();

  /**
   * A texture as the document carries it: a data URL of the file, or of a smaller PNG when the file is over
   * the cap. Read once per path; one packed ORM image serves three slots.
   */
  image(path: string, maxBytes: number): Promise<CarriedImage | null> {
    let pending = this.images.get(path);
    if (!pending) {
      pending = this.bytes(path, false).then((bytes) => (bytes ? carriedImage(bytes, path, maxBytes, this.warnings) : null));
      this.images.set(path, pending);
    }
    return pending;
  }

  private readonly stacks = new Map<string, Promise<Layer | null>>();

  /**
   * A layer with its own `subLayers` composed into it (its layer stack), the first sublayer the strongest
   * under the layer itself. A layer that references or payloads another composes against this stack, so a
   * payload's sublayer (SimReady's `Physics/physics.usda` under `base.usda`) reaches the stage.
   */
  stack(path: string, within: ReadonlySet<string> = new Set()): Promise<Layer | null> {
    let pending = this.stacks.get(path);
    if (!pending) {
      pending = this.layer(path).then((layer) => (layer ? this.stackOf(layer, dirOf(path), new Set([...within, path])) : null));
      this.stacks.set(path, pending);
    }
    return pending;
  }

  async stackOf(layer: Layer, dir: string, within: ReadonlySet<string>): Promise<Layer> {
    let weaker: Prim[] = [];
    for (const sub of [...layer.info.subLayers].reverse()) {
      const path = resolveAssetPath(dir, sub);
      if (within.has(path)) {
        this.warnings.push(`USD: subLayer ${path} names a layer above it; the cycle was cut.`);
        continue;
      }
      const subLayer = await this.stack(path, within);
      if (!subLayer) {
        if (!this.warnings.some((w) => w.includes(path))) this.warnings.push(`USD: subLayer ${path} was not found.`);
        continue;
      }
      weaker = mergeUnder(subLayer.prims, weaker);
    }
    return { prims: weaker.length > 0 ? mergeUnder(layer.prims, weaker) : layer.prims, info: layer.info };
  }

  async layer(path: string): Promise<Layer | null> {
    if (this.layers.has(path)) return this.layers.get(path)!;
    const bytes = await this.bytes(path);
    let layer: Layer | null = null;
    if (bytes) {
      if (isUsdCrate(bytes)) {
        layer = crateLayer(bytes, path, this.warnings);
      } else {
        const text = new TextDecoder().decode(bytes);
        if (isUsda(text)) layer = parseLayerText(text);
        else
          this.warnings.push(
            `USD: ${path} is not a USD layer (a USDZ package, or another format); its content was left out.`,
          );
      }
      if (layer) stampDir(layer.prims, dirOf(path));
    }
    this.layers.set(path, layer);
    return layer;
  }
}

// ============================================================================
// Binary crates — the same prim tree as a text layer, so they compose by the same rules
// ============================================================================

/** A crate value written as the USDA literal the text parser would have read for it. */
function crateLiteral(typeName: string, value: unknown): string | undefined {
  if (value === null || value === undefined) return undefined;
  if (typeof value === "object" && !Array.isArray(value) && !ArrayBuffer.isView(value)) return undefined;
  const array = typeName.endsWith("[]");
  const base = array ? typeName.slice(0, -2) : typeName;
  const items = (array ? Array.from(value as ArrayLike<unknown>) : [value]) as unknown[];
  if (base === "token" || base === "string") {
    const quoted = items.map((item) => JSON.stringify(String(item)));
    return array ? `[${quoted.join(", ")}]` : quoted[0];
  }
  if (base === "asset") {
    const paths = items.map((item) => `@${String(item)}@`);
    return array ? `[${paths.join(", ")}]` : paths[0];
  }
  const numbers: number[] = [];
  const flatten = (item: unknown): void => {
    if (typeof item === "number") numbers.push(item);
    else if (typeof item === "boolean") numbers.push(item ? 1 : 0);
    else if (Array.isArray(item) || ArrayBuffer.isView(item))
      for (const inner of Array.from(item as ArrayLike<unknown>)) flatten(inner);
  };
  flatten(value);
  // A crate holds a quaternion in its memory layout (imaginary x, y, z, then real w); text writes (w, x, y, z).
  if (base.startsWith("quat"))
    for (let i = 0; i + 3 < numbers.length; i += 4)
      numbers.splice(i, 4, numbers[i + 3]!, numbers[i]!, numbers[i + 1]!, numbers[i + 2]!);
  if (numbers.length === 0) return array ? "[]" : undefined;
  return array ? `[${numbers.join(", ")}]` : `(${numbers.join(", ")})`;
}

/** Connection or relationship targets as the text writes them: `<path>`, or a list of them. */
function targetsLiteral(value: unknown): string | undefined {
  const paths = (Array.isArray(value) ? value : isCrateListOp(value) ? listOpItems(value) : []).filter(
    (item): item is string => typeof item === "string" && item !== "",
  );
  if (paths.length === 0) return undefined;
  return paths.length === 1 ? `<${paths[0]}>` : `[${paths.map((target) => `<${target}>`).join(", ")}]`;
}

/**
 * A crate field's list op as the statements a text layer would author for it: one per kind of operation, so
 * the composer applies deletes and prepends by the same rule for both. A single payload is an explicit list.
 */
/** @internal exported for the composition tests. */
export function crateStatements(key: string, value: unknown, show: (item: never) => string | undefined): string[] {
  const list = (items: unknown[]) => `[${items.map((item) => show(item as never)).filter(Boolean).join(", ")}]`;
  if (value && typeof value === "object" && "assetPath" in value) return [`${key} = ${list([value])}`];
  if (!isCrateListOp(value)) return [];
  if (value.isExplicit) return [`${key} = ${list(value.explicit)}`];
  const out: string[] = [];
  for (const [kind, items] of [
    ["prepend", value.prepended],
    ["add", value.added],
    ["append", value.appended],
    ["delete", value.deleted],
    ["reorder", value.ordered],
  ] as const)
    if (items.length > 0) out.push(`${kind} ${key} = ${list(items)}`);
  return out;
}

/** @internal exported for the composition tests. */
export const showArc = (arc: CrateArc) =>
  arc.assetPath ? `@${arc.assetPath}@${arc.primPath ? `<${arc.primPath}>` : ""}` : `<${arc.primPath}>`;
/** @internal exported for the composition tests. */
export const showPath = (path: string) => (path ? `<${path}>` : undefined);
/** @internal exported for the composition tests. */
export const showToken = (token: string) => (token ? JSON.stringify(token) : undefined);

/** `SdfSpecifier`: def 0, over 1, class 2. */
const CRATE_SPECIFIERS: ReadonlyArray<Prim["specifier"]> = ["def", "over", "class"];

/**
 * A binary crate layer as the prim tree a text layer makes: attribute values become the literals the
 * text would hold, connections and relationship targets become `<path>`, and the references and payloads
 * become the metadata the composer follows by path. What the crate holds that this reader did not read,
 * and what it composes that this import does not (internal arcs), is named in `warnings`.
 */
function crateLayer(bytes: Uint8Array, path: string, warnings: string[]): Layer | null {
  let data: CrateData;
  try {
    data = readCrate(bytes);
  } catch (error) {
    warnings.push(
      `USD: ${path} is a binary crate this reader could not read (${(error as Error).message}); its content was left out.`,
    );
    return null;
  }
  const specs = data.specsByPath;
  const rootFields = specs["/"]?.fields ?? {};
  const mpu =
    typeof rootFields.metersPerUnit === "number" && rootFields.metersPerUnit > 0 ? rootFields.metersPerUnit : 0.01;
  const kpu =
    typeof rootFields.kilogramsPerUnit === "number" && rootFields.kilogramsPerUnit > 0 ? rootFields.kilogramsPerUnit : 1;
  const info: StageInfo = {
    upMat: rootFields.upAxis === "Z" ? matIdentity() : Y_UP_TO_Z_UP,
    toMm: mpu * 1000,
    toKg: kpu,
    subLayers: Array.isArray(rootFields.subLayers) ? rootFields.subLayers.map(String) : [],
    ...(typeof rootFields.defaultPrim === "string" && rootFields.defaultPrim
      ? { defaultPrim: rootFields.defaultPrim }
      : {}),
  };

  const tokens = (value: unknown): string[] =>
    (Array.isArray(value) ? value : isCrateListOp(value) ? listOpItems(value) : []).filter(
      (item): item is string => typeof item === "string" && item !== "",
    );

  // A variant's spec lives at `<prim>/{set=variant}` in three's path form, its children below it.
  const build = (primPath: string, name = primPath.split("/").pop() ?? ""): Prim | null => {
    const fields = specs[primPath]?.fields ?? {};
    // A deactivated prim is not on the stage.
    if (fields.active === false) return null;
    const attrs = new Map<string, string>();
    for (const property of Array.isArray(fields.properties) ? (fields.properties as string[]) : []) {
      const spec = specs[`${primPath}.${property}`];
      if (!spec) continue;
      for (const list of [spec.fields.targetPaths, spec.fields.connectionPaths])
        if (isCrateListOp(list) && (list.deleted.length > 0 || list.ordered.length > 0))
          warnings.push(
            `USD: ${path} ${primPath}.${property} deletes or reorders targets; target list ops of that kind are not composed, so they were ignored.`,
          );
      if (spec.specType === 8) {
        const targets = targetsLiteral(spec.fields.targetPaths);
        if (targets) attrs.set(property, targets);
        continue;
      }
      const literal = crateLiteral(String(spec.fields.typeName ?? ""), spec.fields.default);
      if (literal !== undefined) attrs.set(property, literal);
      const connection = targetsLiteral(spec.fields.connectionPaths);
      if (connection) attrs.set(`${property}.connect`, connection);
    }
    const arcs = [
      ...crateStatements("references", fields.references, showArc),
      ...crateStatements("payload", fields.payload, showArc),
      ...crateStatements("inherits", fields.inheritPaths, showPath),
      ...crateStatements("specializes", fields.specializes, showPath),
      ...crateStatements("apiSchemas", fields.apiSchemas, showToken),
    ];
    const selection = fields.variantSelection;
    const selections: Record<string, string> = {};
    if (selection && typeof selection === "object")
      for (const [set, chosen] of Object.entries(selection as Record<string, unknown>))
        if (typeof chosen === "string") selections[set] = chosen;
    const setOrder = tokens(fields.variantSetNames);
    const variantSets = new Map<string, Map<string, Prim>>();
    for (const set of [...new Set([...tokens(fields.variantSetChildren), ...setOrder])]) {
      const variants = new Map<string, Prim>();
      for (const variant of tokens(specs[`${primPath}/{${set}=}`]?.fields.variantChildren)) {
        const body = build(`${primPath}/{${set}=${variant}}`, name);
        if (body) variants.set(variant, body);
      }
      if (variants.size > 0) variantSets.set(set, variants);
    }
    const children: Prim[] = [];
    for (const child of Array.isArray(fields.primChildren) ? (fields.primChildren as string[]) : []) {
      const prim = build(`${primPath}/${child}`);
      if (prim) children.push(prim);
    }
    return makePrim({
      type: typeof fields.typeName === "string" ? fields.typeName : "",
      name,
      attrs,
      children,
      meta: arcs.join("\n"),
      // A variant's body only adds opinions; it never makes the prim.
      specifier: primPath.includes("{") ? "over" : (CRATE_SPECIFIERS[Number(fields.specifier)] ?? "def"),
      selections,
      variantSets,
      setOrder,
    });
  };

  const prims: Prim[] = [];
  for (const child of Array.isArray(rootFields.primChildren) ? (rootFields.primChildren as string[]) : []) {
    const prim = build(`/${child}`);
    if (prim) prims.push(prim);
  }
  for (const [field, type] of data.unread)
    warnings.push(`USD: ${path} ${field} holds a ${type} value this reader does not read; it was left out.`);
  return { prims, info };
}

/** Merge two opinions of one prim: `local` is the stronger. */
function mergePrim(local: Prim, base: Prim): Prim {
  // The stronger opinion wins attribute by attribute, the transform too: a referencing prim's own
  // xformOpOrder replaces the referenced prim's transform, it does not add to it. OpenUSD composes it so;
  // the composition tests hold this against OpenUSD's numbers.
  const attrs = new Map(base.attrs);
  for (const [key, value] of local.attrs) attrs.set(key, value);
  const children = mergeUnder(local.children, base.children);
  // A prim that only carries the reference (an empty body) has no authored content of its own, so its
  // asset paths belong to the referenced layer.
  const dir = local.attrs.size > 0 || local.children.length > 0 ? local.dir : base.dir;
  // Variant sets merge by set and by variant: a stronger layer's body of a variant composes over a weaker one's.
  const variantSets = new Map<string, Map<string, Prim>>();
  for (const [set, variants] of local.variantSets) variantSets.set(set, new Map(variants));
  for (const [set, variants] of base.variantSets) {
    const merged = variantSets.get(set) ?? new Map<string, Prim>();
    for (const [name, body] of variants) merged.set(name, merged.has(name) ? mergePrim(merged.get(name)!, body) : body);
    variantSets.set(set, merged);
  }
  const weakest = local.weakest && base.weakest ? mergePrim(local.weakest, base.weakest) : (local.weakest ?? base.weakest);
  return {
    type: local.type || base.type,
    name: local.name,
    specifier: local.specifier !== "over" ? local.specifier : base.specifier,
    attrs,
    children,
    // Opinions from every layer, strongest first: a weaker layer of the stack may author an arc the stronger one
    // does not, and a list op combines with the weaker layers' lists one layer at a time.
    meta: !base.meta || base.meta === local.meta ? local.meta : local.meta ? `${local.meta}${LAYER_BREAK}${base.meta}` : base.meta,
    dir,
    schemas: [],
    ...(weakest ? { weakest } : {}),
    selections: { ...base.selections, ...local.selections },
    variantSets,
    ...(local.origins || base.origins ? { origins: [...(local.origins ?? []), ...(base.origins ?? [])] } : {}),
  };
}

/** Merge a weaker prim list under a stronger one, prim by prim, by name. */
function mergeUnder(stronger: Prim[], weaker: Prim[]): Prim[] {
  const out = stronger.map((prim) => ({
    ...prim,
    attrs: new Map(prim.attrs),
    children: [...prim.children],
  }));
  for (const base of weaker) {
    const index = out.findIndex((prim) => prim.name === base.name);
    if (index < 0) out.push(base);
    else out[index] = mergePrim(out[index]!, base);
  }
  return out;
}

function findPrimByPath(prims: Prim[], path: string): Prim | undefined {
  const segments = path.split("/").filter(Boolean);
  let list = prims;
  let found: Prim | undefined;
  for (const segment of segments) {
    found = list.find((prim) => prim.name === segment);
    if (!found) return undefined;
    list = found.children;
  }
  return found;
}

/**
 * The variant selections stronger sites author for a prim and the prims under it. A selection is resolved
 * across the whole prim index, the strongest opinion winning: a layer that references an asset may select
 * another variant than the asset's own default.
 */
interface Selections {
  chosen: Record<string, string>;
  children: Map<string, Selections>;
}

/** The selections a prim's subtree authors; null when it authors none. */
function selectionsOf(prim: Prim): Selections | null {
  const children = new Map<string, Selections>();
  for (const child of prim.children) {
    const below = selectionsOf(child);
    if (below) children.set(child.name, below);
  }
  if (Object.keys(prim.selections).length === 0 && children.size === 0) return null;
  return { chosen: prim.selections, children };
}

/** `stronger` over `weaker`. */
function overlay(stronger: Selections | null | undefined, weaker: Selections | null | undefined): Selections | null {
  if (!stronger) return weaker ?? null;
  if (!weaker) return stronger;
  const children = new Map(weaker.children);
  for (const [name, below] of stronger.children) children.set(name, overlay(below, children.get(name))!);
  return { chosen: { ...weaker.chosen, ...stronger.chosen }, children };
}

/**
 * Compose one prim in USD's strength order (LIVRPS): its local opinions (and its children's), then the
 * classes it inherits, the variants its selections choose (with the arcs they author), its references, its
 * payloads, and last the classes it specializes. Each arc's target is composed against its layer stack,
 * under the selections the stronger sites author (`outer`).
 *
 * `spaces` are the layer stacks' root prims, outermost (strongest) first: the stage's, then each referenced
 * layer's down to the one holding this prim. An `inherits` path is looked up in every one of them (the
 * stage's class is the implied inherit, and wins over the referenced layer's own). Specializes stay in
 * `weakest` until `settle`, because they are weaker than the references' opinions too.
 */
async function composePrim(
  prim: Prim,
  reader: LayerReader,
  stack: Set<string>,
  outer: Selections | null = null,
  spaces: readonly (readonly Prim[])[] = [],
): Promise<Prim> {
  const children: Prim[] = [];
  for (const child of prim.children)
    children.push(await composePrim(child, reader, stack, outer?.children.get(child.name) ?? null, spaces));
  const local: Prim = { ...prim, children };
  // What this site authors becomes the stronger selection for everything it brings in (read only when it
  // brings something in: a walk of the subtree at every prim would cost a deep stage dearly).
  let selectionsBelow: Selections | null | undefined;
  const belowOf = () => (selectionsBelow === undefined ? (selectionsBelow = overlay(outer, selectionsOf(prim))) : selectionsBelow);
  const chosen = { ...prim.selections, ...(outer?.chosen ?? {}) };
  const arcs = compositionArcs(prim.meta, prim.name, reader.warnings);

  // The classes a path list names, the first listed strongest. Each is looked up in every layer stack that
  // holds the arc, the outermost first; a class nobody defines adds nothing, as in USD, and is said.
  const classesOf = async (kind: "inherits" | "specializes", paths: string[]): Promise<Prim | undefined> => {
    let merged: Prim | undefined;
    for (const classPath of paths) {
      const key = `${kind}:${classPath}`;
      if (stack.has(key)) {
        reader.warnings.push(`USD: ${prim.name} ${kind} <${classPath}>, which leads back here; the cycle was cut.`);
        continue;
      }
      const next = new Set(stack);
      next.add(key);
      let held = false;
      for (let at = 0; at < spaces.length; at++) {
        const classPrim = findPrimByPath(spaces[at] as Prim[], classPath);
        if (!classPrim) continue;
        held = true;
        const composed = await composePrim(classPrim, reader, next, belowOf(), spaces.slice(0, at + 1));
        merged = merged ? mergePrim(merged, composed) : composed;
      }
      if (!held) reader.warnings.push(`USD: ${prim.name} ${kind} <${classPath}>, which no layer defines; nothing was added.`);
    }
    return merged;
  };
  const inherited = await classesOf("inherits", arcs.inherits);

  let variants: Prim | undefined;
  for (const [set, bodies] of prim.variantSets) {
    const name = chosen[set];
    if (name === undefined || name === "") continue;
    const body = bodies.get(name);
    if (!body) {
      reader.warnings.push(
        `USD: ${prim.name} selects ${set} = ${name}, which its variant set does not define; nothing was added.`,
      );
      continue;
    }
    const composed = await composePrim({ ...body, name: prim.name }, reader, stack, belowOf(), spaces);
    // An earlier set is the stronger one.
    variants = variants ? mergePrim(variants, composed) : composed;
  }

  let base: Prim | undefined;
  const seen = new Set<string>();
  for (const ref of arcs.refs) {
    const target = resolveAssetPath("", ref.path);
    const key = `${target}#${ref.primPath ?? ""}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (stack.has(key)) {
      reader.warnings.push(`USD: ${target} references itself back here; the cycle was cut.`);
      continue;
    }
    const layer = await reader.stack(target);
    if (!layer) {
      if (!reader.warnings.some((w) => w.includes(target)))
        reader.warnings.push(`USD: referenced file ${target} was not found.`);
      continue;
    }
    // A reference with a prim path means THAT prim; only a whole-file reference falls back to the
    // layer's defaultPrim (or its one prim). Substituting a layer's single root for a missing prim would
    // compose a different asset silently.
    const wanted = ref.primPath ?? layer.info.defaultPrim;
    const targetPrim = wanted
      ? findPrimByPath(layer.prims, wanted)
      : layer.prims.length === 1
        ? layer.prims[0]
        : undefined;
    if (!targetPrim) {
      reader.warnings.push(`USD: ${target} has no prim "${wanted ?? ""}" to compose.`);
      continue;
    }
    const next = new Set(stack);
    next.add(key);
    const composed = await composePrim(targetPrim, reader, next, belowOf(), [...spaces, layer.prims]);
    composed.origins = [...(composed.origins ?? []), wanted ? `/${wanted.replace(/^\//, "")}` : `/${targetPrim.name}`];
    // The first arc is the strongest; a later one composes under it.
    base = base ? mergePrim(base, composed) : composed;
  }

  let weaker = base;
  if (variants) weaker = weaker ? mergePrim(variants, weaker) : variants;
  if (inherited) weaker = weaker ? mergePrim(inherited, weaker) : inherited;
  const specialized = await classesOf("specializes", arcs.specializes);
  const own: Prim = specialized
    ? { ...local, weakest: local.weakest ? mergePrim(specialized, local.weakest) : specialized }
    : local;
  return weaker ? mergePrim(own, weaker) : own;
}

/** A prim with its `weakest` opinions merged under it, however deep they nest. */
function underneath(prim: Prim): Prim {
  if (!prim.weakest) return prim;
  const { weakest, ...rest } = prim;
  return underneath(mergePrim(rest, underneath(weakest)));
}

/**
 * The stage a composition leaves: specializes under everything else, applied API schemas read from the
 * list ops of every opinion, and abstract (`class`) prims left out with what they hold.
 */
function settle(prims: readonly Prim[]): Prim[] {
  const out: Prim[] = [];
  for (const prim of prims) {
    const whole = underneath(prim);
    if (whole.specifier === "class") continue;
    out.push({ ...whole, children: settle(whole.children), schemas: schemasOf(whole.meta) });
  }
  return out;
}

/** Compose a stage: its layer stack (its sublayers under it), then every prim's arcs. */
async function composeStage(layer: Layer, reader: LayerReader): Promise<Prim[]> {
  const stacked = await reader.stackOf(layer, "", new Set());
  const out: Prim[] = [];
  for (const prim of stacked.prims) out.push(await composePrim(prim, reader, new Set(), null, [stacked.prims]));
  return settle(out);
}

// ============================================================================
// Authored appearance — UsdPreviewSurface textures, with the MDL → PNG fallback
// ============================================================================

/** What connects a surface input to a texture, and how that texture feeds the document material. */
const SURFACE_TEXTURE_INPUTS: ReadonlyArray<readonly [string, SourceTextureSlot, number?]> = [
  ["inputs:diffuseColor.connect", "map"],
  ["inputs:normal.connect", "normalMap"],
  ["inputs:roughness.connect", "roughnessMap", 1],
  ["inputs:metallic.connect", "metalnessMap", 2],
  ["inputs:occlusion.connect", "aoMap", 0],
  ["inputs:emissiveColor.connect", "emissiveMap"],
  ["inputs:opacity.connect", "alphaMap", 3],
];

/** MDL shader inputs that name a PNG serving a PBR slot, used when no UsdPreviewSurface is authored. */
const MDL_TEXTURE_INPUTS: ReadonlyArray<readonly [string, SourceTextureSlot, number?]> = [
  ["inputs:diffuse_texture", "map"],
  ["inputs:normalmap_texture", "normalMap"],
  ["inputs:ORM_texture", "aoMap", 0],
  ["inputs:ORM_texture", "roughnessMap", 1],
  ["inputs:ORM_texture", "metalnessMap", 2],
  ["inputs:reflectionroughness_texture", "roughnessMap"],
  ["inputs:metallic_texture", "metalnessMap"],
  ["inputs:opacity_texture", "alphaMap", 3],
  ["inputs:emissive_texture", "emissiveMap"],
];

/** A texture one material names, before its bytes are read. */
interface TextureRequest {
  slot: SourceTextureSlot;
  url: string;
  colorSpace?: string;
  channel?: number;
}

interface MaterialPlan {
  material: SourceMaterial;
  /** The folder of the layer that authored the material; its asset paths are relative to it. */
  dir: string;
  requests: TextureRequest[];
  /** `.mdl` files the material binds, to read for the fallback when the shader names no textures. */
  mdlUrls: string[];
}

function assetPathOf(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const match = /@([^@]+)@/.exec(raw) ?? /^"?([^"@\s]+)"?$/.exec(raw);
  return match?.[1];
}

function connectionTarget(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const match = /<([^>]+)>/.exec(raw);
  return match?.[1];
}

/** The prim a connection names: `</Materials/m/Albedo.outputs:rgb>` → `Albedo`. */
function connectionPrimName(raw: string | undefined): string | undefined {
  const target = connectionTarget(raw);
  const last = target?.split("/").filter(Boolean).pop();
  return last?.split(".")[0];
}

function previewColor(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const nums = extractFloats(raw);
  if (nums.length < 3) return undefined;
  const hex = nums
    .slice(0, 3)
    .map((value) =>
      Math.round(Math.min(1, Math.max(0, value)) * 255)
        .toString(16)
        .padStart(2, "0"),
    )
    .join("");
  return `#${hex}`;
}

function previewNumber(raw: string | undefined): number | undefined {
  if (raw === undefined) return undefined;
  const value = extractFloats(raw)[0];
  return value === undefined ? undefined : value;
}

/** Shader prims anywhere under a material prim (shaders nest under a NodeGraph or a Scope in exports). */
function shadersUnder(prim: Prim): Prim[] {
  const out: Prim[] = [];
  const walk = (prims: Prim[]) => {
    for (const child of prims) {
      if (child.type === "Shader") out.push(child);
      walk(child.children);
    }
  };
  walk(prim.children);
  return out;
}

function shaderByName(shaders: Prim[], name: string): Prim | undefined {
  return shaders.find((shader) => shader.name === name);
}

/**
 * Read one material prim into a document material. Textures are requested, not read: the caller reads
 * their bytes (they may be many megabytes, and a missing file is a warning, not a failed import).
 */
function planMaterial(material: Prim): MaterialPlan {
  const shaders = shadersUnder(material);
  const surface = shaders.find((shader) => {
    const id = shader.attrs.get("info:id");
    return id === "UsdPreviewSurface" || id === "ND_UsdPreviewSurface_surfaceshader";
  });
  const source: SourceMaterial = { kind: "physical" };
  if (material.name) source.name = material.name;
  const requests: TextureRequest[] = [];
  const filled = new Set<SourceTextureSlot>();

  const addTexture = (slot: SourceTextureSlot, url: string, colorSpace: string | undefined, channel: number | undefined) => {
    if (filled.has(slot)) return;
    filled.add(slot);
    requests.push({ slot, url, ...(colorSpace ? { colorSpace } : {}), ...(channel === undefined ? {} : { channel }) });
  };

  if (surface) {
    const attrs = surface.attrs;
    const color = previewColor(attrs.get("inputs:diffuseColor"));
    if (color) source.color = color;
    const emissive = previewColor(attrs.get("inputs:emissiveColor"));
    if (emissive && emissive !== "#000000") source.emissive = emissive;
    const metalness = previewNumber(attrs.get("inputs:metallic"));
    if (metalness !== undefined) source.metalness = metalness;
    const roughness = previewNumber(attrs.get("inputs:roughness"));
    if (roughness !== undefined) source.roughness = roughness;
    const opacity = previewNumber(attrs.get("inputs:opacity"));
    if (opacity !== undefined) {
      source.opacity = opacity;
      if (opacity < 1) source.transparent = true;
    }
    const ior = previewNumber(attrs.get("inputs:ior"));
    if (ior !== undefined) source.ior = ior;
    const clearcoat = previewNumber(attrs.get("inputs:clearcoat"));
    if (clearcoat !== undefined) source.clearcoat = clearcoat;
    const clearcoatRoughness = previewNumber(attrs.get("inputs:clearcoatRoughness"));
    if (clearcoatRoughness !== undefined) source.clearcoatRoughness = clearcoatRoughness;

    for (const [connection, slot, channel] of SURFACE_TEXTURE_INPUTS) {
      const shader = shaderByName(shaders, connectionPrimName(attrs.get(connection)) ?? "");
      if (!shader) continue;
      const url = assetPathOf(shader.attrs.get("inputs:file"));
      if (!url) continue;
      const colorSpace =
        slot === "map" || slot === "emissiveMap"
          ? (shader.attrs.get("inputs:sourceColorSpace")?.includes("raw") ? undefined : "srgb")
          : undefined;
      addTexture(slot, resolveAssetPath("", url), colorSpace, channel);
    }
  }

  // MDL fallback. A SimReady export binds OmniPBR (and its like) as the surface and also authors a
  // PreviewSurface; an export that authors only the MDL still names its PNGs on the shader. The MDL is
  // never evaluated — these are the textures it points at, and the import says so in its warnings.
  const mdlUrls: string[] = [];
  for (const shader of shaders) {
    const id = shader.attrs.get("info:id") ?? "";
    if (!id.startsWith("mdl:")) continue;
    const mdl = assetPathOf(shader.attrs.get("info:mdl:sourceAsset"));
    if (mdl) mdlUrls.push(resolveAssetPath("", mdl));
    for (const [input, slot, channel] of MDL_TEXTURE_INPUTS) {
      const url = assetPathOf(shader.attrs.get(input));
      if (!url) continue;
      addTexture(
        slot,
        resolveAssetPath("", url),
        slot === "map" || slot === "emissiveMap" ? "srgb" : undefined,
        channel,
      );
    }
  }

  return { material: source, dir: material.dir, requests, mdlUrls };
}

const IMAGE_TYPES: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
};

/** PBR slot a texture file serves, from the naming the asset libraries use (`_alb`, `_nor`, `_orm`). */
function slotsForImage(path: string): Array<{ slot: SourceTextureSlot; channel?: number }> {
  const name = path.split("/").pop() ?? path;
  if (/(?:^|[_.-])(?:alb|albedo|basecolor|base_color|diffuse|bc)(?:[_.-]|$)/i.test(name))
    return [{ slot: "map" }];
  if (/(?:^|[_.-])(?:nor|normal|nrm)(?:[_.-]|$)/i.test(name)) return [{ slot: "normalMap" }];
  if (/(?:^|[_.-])(?:orm|mra|arm)(?:[_.-]|$)/i.test(name))
    return [
      { slot: "aoMap", channel: 0 },
      { slot: "roughnessMap", channel: 1 },
      { slot: "metalnessMap", channel: 2 },
    ];
  if (/(?:^|[_.-])(?:rou|rough|roughness)(?:[_.-]|$)/i.test(name)) return [{ slot: "roughnessMap" }];
  if (/(?:^|[_.-])(?:met|metal|metallic)(?:[_.-]|$)/i.test(name)) return [{ slot: "metalnessMap" }];
  if (/(?:^|[_.-])(?:ao|occlusion)(?:[_.-]|$)/i.test(name)) return [{ slot: "aoMap" }];
  if (/(?:^|[_.-])(?:emi|emissive)(?:[_.-]|$)/i.test(name)) return [{ slot: "emissiveMap" }];
  if (/(?:^|[_.-])(?:opa|opacity)(?:[_.-]|$)/i.test(name)) return [{ slot: "alphaMap" }];
  return [];
}

/** Image files an MDL source names (`texture_2d("Textures/x_alb.png")`), which MDL itself cannot show. */
function mdlImagePaths(text: string): string[] {
  const out = new Set<string>();
  for (const match of text.matchAll(/"([^"\n]+\.(?:png|jpe?g|webp))"/gi)) out.add(match[1]!);
  return [...out];
}

function dataUrl(bytes: Uint8Array, type: string): string {
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  return `data:${type};base64,${btoa(binary)}`;
}

/** A texture file as the document carries it; `data` is absent when it was left out (and said so). */
interface CarriedImage {
  data?: string;
}

const MIB = 1024 * 1024;
const mib = (bytes: number) => `${(bytes / MIB).toFixed(1)} MiB`;

/**
 * The image a texture file becomes. A file within the cap is carried as it is. A PNG over the cap is read at
 * a smaller size, row by row (never decoded whole), and the warnings say so; any other image over the cap is
 * left out, said, and the material shows without it. Nothing stands in for a texture silently.
 */
async function carriedImage(bytes: Uint8Array, path: string, maxBytes: number, warnings: string[]): Promise<CarriedImage> {
  const ext = (path.split(".").pop() ?? "").toLowerCase();
  const type = IMAGE_TYPES[ext];
  if (!type) {
    warnings.push(`USD: texture ${path} is not a format the document can carry.`);
    return {};
  }
  if (bytes.length <= maxBytes) return { data: dataUrl(bytes, type) };
  const cap = `the ${mib(maxBytes)} texture cap (the 3d.textureCapMiB setting)`;
  if (!isPng(bytes)) {
    warnings.push(
      `USD: texture ${path} is ${mib(bytes.length)}, over ${cap}; only a PNG is read at a smaller size, so it was left out and its material shows without it.`,
    );
    return {};
  }
  try {
    const small = await downscalePng(bytes, maxBytes);
    warnings.push(
      `USD: texture ${path} is ${mib(bytes.length)}, over ${cap}; it was read at 1/${small.factor} of its size (${small.sourceWidth}×${small.sourceHeight} → ${small.width}×${small.height}, ${mib(small.bytes.length)}).`,
    );
    return { data: dataUrl(small.bytes, "image/png") };
  } catch (error) {
    warnings.push(
      `USD: texture ${path} is ${mib(bytes.length)}, over ${cap}, and could not be read at a smaller size (${(error as Error).message}); it was left out and its material shows without it.`,
    );
    return {};
  }
}

/**
 * Read the images a material names and attach them. The MDL fallback tries the shader's own texture
 * inputs first, then the image files the `.mdl` source names (matched by the `_alb`/`_nor`/`_orm`
 * naming the asset libraries use).
 */
async function fillMaterial(
  plan: MaterialPlan,
  reader: LayerReader,
  warnings: string[],
  maxTextureBytes: number,
): Promise<SourceMaterial> {
  const textureFrom = (image: CarriedImage, request: Omit<TextureRequest, "url">): SourceTexture | undefined =>
    image.data === undefined
      ? undefined
      : {
          kind: "image",
          data: image.data,
          ...(request.colorSpace ? { colorSpace: request.colorSpace } : {}),
          ...(request.channel === undefined ? {} : { channel: request.channel }),
        };

  const textures: Partial<Record<SourceTextureSlot, SourceTexture>> = {};
  for (const request of plan.requests) {
    const image = await reader.image(request.url, maxTextureBytes);
    if (!image) {
      warnings.push(`USD: texture ${request.url} was not found.`);
      continue;
    }
    const texture = textureFrom(image, request);
    if (texture) textures[request.slot] = texture;
  }

  // The fallback's second half: an MDL that names no textures on the shader may still name them in the
  // .mdl file. Read it as text and take the image files it points at — never as an evaluated material.
  if (!textures.map && plan.mdlUrls.length > 0) {
    for (const mdlUrl of plan.mdlUrls) {
      const bytes = await reader.bytes(mdlUrl);
      if (!bytes) {
        warnings.push(`USD: MDL ${mdlUrl} was not found, so its PNG textures were not carried.`);
        continue;
      }
      for (const name of mdlImagePaths(new TextDecoder().decode(bytes))) {
        // MDL does not resolve texture paths relative to its own file; the asset's own folders are the
        // useful guesses, and the first one that holds the file wins.
        const candidates = [
          resolveAssetPath(plan.dir, name),
          resolveAssetPath("", name),
          resolveAssetPath(dirOf(mdlUrl), name),
        ];
        let found: CarriedImage | null = null;
        for (const url of candidates) {
          found = await reader.image(url, maxTextureBytes);
          if (found) break;
        }
        if (!found) {
          warnings.push(`USD: texture ${name}, named by ${mdlUrl}, was not found.`);
          continue;
        }
        for (const { slot, channel } of slotsForImage(name)) {
          if (textures[slot]) continue;
          const texture = textureFrom(found, { slot, channel, ...(slot === "map" ? { colorSpace: "srgb" } : {}) });
          if (texture) textures[slot] = texture;
        }
      }
      warnings.push(`USD: MDL ${mdlUrl} was not evaluated; its PNG textures stand in for it.`);
      if (textures.map) break;
    }
  }

  if (Object.keys(textures).length > 0) plan.material.textures = textures;
  return plan.material;
}

/** Materials anywhere in the composed stage, by prim name, so a binding path can find its material. */
function materialsByName(prims: Prim[], out: Map<string, Prim[]> = new Map()): Map<string, Prim[]> {
  for (const prim of prims) {
    if (prim.type === "Material") {
      const list = out.get(prim.name) ?? [];
      list.push(prim);
      out.set(prim.name, list);
    }
    materialsByName(prim.children, out);
  }
  return out;
}

/** The material a prim's `material:binding` names, as authored. */
function bindingTarget(prim: Prim): string | undefined {
  const binding = prim.attrs.get("material:binding");
  return binding ? (connectionTarget(binding) ?? binding.replace(/^<|>$/g, "")) : undefined;
}

/**
 * The mesh's GeomSubsets that bind a material to some of its faces: `familyName = "materialBind"`, faces by
 * index (`elementType = "face"`, the only element a material binds), and a `material:binding` of their own.
 * UsdShade binds a mesh's faces this way; the faces no such subset names keep the mesh's own binding.
 */
function materialBindSubsets(mesh: Prim): Array<{ target: string; faces: number[] }> {
  const out: Array<{ target: string; faces: number[] }> = [];
  for (const child of mesh.children) {
    if (child.type !== "GeomSubset") continue;
    const token = (name: string) => child.attrs.get(name)?.replace(/^"|"$/g, "");
    if (token("familyName") !== "materialBind" || (token("elementType") ?? "face") !== "face") continue;
    const target = bindingTarget(child);
    const indices = child.attrs.get("indices");
    if (!target || indices === undefined) continue;
    out.push({ target, faces: extractFloats(indices).map((n) => Math.trunc(n)) });
  }
  return out;
}

/**
 * Attach each mesh's bound materials, resolved by path or (an instance's local path) by prim name: the mesh's
 * own binding, and each materialBind subset's for the faces it names. The mesh's triangles are put in order
 * of their material, so that each material is one range (`materialGroups`); the mesh's own material first,
 * then its subsets' in the order they are authored. Triangles that nothing binds come last, in no group.
 */
async function attachMaterials(
  entries: MeshEntry[],
  stagePrims: Prim[],
  reader: LayerReader,
  warnings: string[],
  maxTextureBytes: number,
): Promise<void> {
  const byName = materialsByName(stagePrims);
  for (const entry of entries) {
    const { feature, prim } = entry;
    const own = bindingTarget(prim);
    const subsets = materialBindSubsets(prim);
    if (!own && subsets.length === 0) continue;

    // Each authored target to its material prim; a target named twice (the mesh and a subset) is one material.
    const resolved = new Map<string, Prim | null>();
    const resolve = (target: string): Prim | null => {
      if (!resolved.has(target)) {
        const name = target.split("/").filter(Boolean).pop() ?? "";
        const found = findPrimByPath(stagePrims, target) ?? byName.get(name)?.[0] ?? null;
        if (!found) warnings.push(`USD: material ${target} was not found for mesh ${prim.name}.`);
        resolved.set(target, found);
      }
      return resolved.get(target)!;
    };
    const ownMaterial = own ? resolve(own) : null;
    const faceMaterial = new Map<number, Prim | null>();
    for (const subset of subsets) {
      const material = resolve(subset.target);
      // A family of type nonOverlapping names each face once; were one named twice, the first subset keeps it.
      for (const face of subset.faces) if (!faceMaterial.has(face)) faceMaterial.set(face, material);
    }

    const order: Prim[] = [];
    if (ownMaterial) order.push(ownMaterial);
    for (const subset of subsets) {
      const material = resolved.get(subset.target);
      if (material && !order.includes(material)) order.push(material);
    }
    if (order.length === 0) continue;

    const triangleCount = feature.indices.length / 3;
    const buckets: number[][] = order.map(() => []);
    const unbound: number[] = [];
    for (let triangle = 0; triangle < triangleCount; triangle++) {
      const face = entry.faces[triangle]!;
      const material = faceMaterial.has(face) ? faceMaterial.get(face)! : ownMaterial;
      const slot = material ? order.indexOf(material) : -1;
      (slot >= 0 ? buckets[slot]! : unbound).push(triangle);
    }

    const indices: number[] = [];
    const faces: number[] = [];
    const groups: NonNullable<MeshBodyFeature["materialGroups"]> = [];
    const materials: SourceMaterial[] = [];
    for (let slot = 0; slot < order.length; slot++) {
      const triangles = buckets[slot]!;
      if (triangles.length === 0) continue;
      groups.push({ start: indices.length, count: triangles.length * 3, materialIndex: materials.length });
      materials.push(await fillMaterial(planMaterial(order[slot]!), reader, warnings, maxTextureBytes));
      for (const triangle of triangles) {
        indices.push(feature.indices[triangle * 3]!, feature.indices[triangle * 3 + 1]!, feature.indices[triangle * 3 + 2]!);
        faces.push(entry.faces[triangle]!);
      }
    }
    for (const triangle of unbound) {
      indices.push(feature.indices[triangle * 3]!, feature.indices[triangle * 3 + 1]!, feature.indices[triangle * 3 + 2]!);
      faces.push(entry.faces[triangle]!);
    }
    feature.indices = indices;
    entry.faces = faces;
    feature.sourceMaterials = materials;
    feature.materialGroups = groups;
  }
}

// ============================================================================
// Physics — the UsdPhysics opinions of the composed stage
// ============================================================================

function vec3(raw: string | undefined, scale: number): [number, number, number] | undefined {
  if (raw === undefined) return undefined;
  const values = extractFloats(raw);
  return values.length >= 3 ? [values[0]! * scale, values[1]! * scale, values[2]! * scale] : undefined;
}

function scalar(raw: string | undefined, scale = 1): number | undefined {
  if (raw === undefined) return undefined;
  const value = extractFloats(raw)[0];
  return value === undefined ? undefined : value * scale;
}

function flag(raw: string | undefined): boolean | undefined {
  if (raw === undefined) return undefined;
  const value = raw.trim().replace(/^"|"$/g, "");
  return value === "1" || value === "true" ? true : value === "0" || value === "false" ? false : undefined;
}

/** kg/m³ from the stage's density units (kg per unit³). */
function densityScale(stage: StageInfo): number {
  return stage.toKg / (stage.toMm / 1000) ** 3;
}

function massProperties(attrs: Map<string, string>, stage: StageInfo): UsdMassProperties {
  const out: UsdMassProperties = {};
  const mass = scalar(attrs.get("physics:mass"), stage.toKg);
  if (mass !== undefined) out.mass = mass;
  const density = scalar(attrs.get("physics:density"), densityScale(stage));
  if (density !== undefined) out.density = density;
  const center = vec3(attrs.get("physics:centerOfMass"), stage.toMm);
  if (center) out.centerOfMass = center;
  const inertia = vec3(attrs.get("physics:diagonalInertia"), stage.toKg * stage.toMm * stage.toMm);
  if (inertia) out.diagonalInertia = inertia;
  const axes = extractFloats(attrs.get("physics:principalAxes") ?? "");
  if (axes.length >= 4) out.principalAxes = [axes[0]!, axes[1]!, axes[2]!, axes[3]!];
  return out;
}

type Quat = [number, number, number, number]; // (w, x, y, z)

/** The rotation of a matrix's linear part (its scale divided out), as a quaternion (w, x, y, z). */
function quatOfMatrix(m: Mat4): Quat {
  const c0 = Math.hypot(m[0]!, m[1]!, m[2]!) || 1, c1 = Math.hypot(m[4]!, m[5]!, m[6]!) || 1, c2 = Math.hypot(m[8]!, m[9]!, m[10]!) || 1;
  const r00 = m[0]! / c0, r10 = m[1]! / c0, r20 = m[2]! / c0;
  const r01 = m[4]! / c1, r11 = m[5]! / c1, r21 = m[6]! / c1;
  const r02 = m[8]! / c2, r12 = m[9]! / c2, r22 = m[10]! / c2;
  const trace = r00 + r11 + r22;
  let q: Quat;
  if (trace > 0) {
    const t = Math.sqrt(trace + 1) * 2;
    q = [0.25 * t, (r21 - r12) / t, (r02 - r20) / t, (r10 - r01) / t];
  } else if (r00 > r11 && r00 > r22) {
    const t = Math.sqrt(1 + r00 - r11 - r22) * 2;
    q = [(r21 - r12) / t, 0.25 * t, (r01 + r10) / t, (r02 + r20) / t];
  } else if (r11 > r22) {
    const t = Math.sqrt(1 + r11 - r00 - r22) * 2;
    q = [(r02 - r20) / t, (r01 + r10) / t, 0.25 * t, (r12 + r21) / t];
  } else {
    const t = Math.sqrt(1 + r22 - r00 - r11) * 2;
    q = [(r10 - r01) / t, (r02 + r20) / t, (r12 + r21) / t, 0.25 * t];
  }
  const n = Math.hypot(...q) || 1;
  return q.map((v) => v / n) as Quat;
}

function quatMul(a: Quat, b: Quat): Quat {
  const [aw, ax, ay, az] = a, [bw, bx, by, bz] = b;
  return [
    aw * bw - ax * bx - ay * by - az * bz,
    aw * bx + ax * bw + ay * bz - az * by,
    aw * by - ax * bz + ay * bw + az * bx,
    aw * bz + ax * by - ay * bx + az * bw,
  ];
}

/** A point in a prim's own frame (mm) on the stage (Z-up, mm), through the prim's world matrix `m` (stage units). */
function stagePoint(m: Mat4, stage: StageInfo, p: [number, number, number]): [number, number, number] {
  const k = 1 / stage.toMm;
  const [x, y, z] = transformPoint(matMul(stage.upMat, m), p[0] * k, p[1] * k, p[2] * k);
  return [x * stage.toMm, y * stage.toMm, z * stage.toMm];
}

const AXIS_TOKENS: Record<string, [number, number, number]> = { X: [1, 0, 0], Y: [0, 1, 0], Z: [0, 0, 1] };
const JOINT_KINDS: Record<string, UsdJoint["kind"] | undefined> = {
  PhysicsFixedJoint: "fixed",
  PhysicsRevoluteJoint: "revolute",
  PhysicsPrismaticJoint: "prismatic",
};

/**
 * The rigid bodies, colliders, physics materials and joints of the composed stage. A collider's material is the
 * one bound to it or to its nearest ancestor (`material:binding:physics`); a collider that is a drawn mesh names
 * its triangles in the imported body. A joint names the rigid bodies that own the prims its `physics:body0` and
 * `physics:body1` target; a joint of a kind this import does not read is named in `warnings`.
 */
function readPhysics(prims: Prim[], stage: StageInfo, entries: MeshEntry[], warnings: string[]): UsdPhysics {
  const physics: UsdPhysics = { bodies: [], staticColliders: [], materials: [], joints: [] };
  const materials = new Map<string, UsdPhysicsMaterial>();
  const materialAt = (path: string): UsdPhysicsMaterial | undefined => {
    if (materials.has(path)) return materials.get(path);
    const prim = findPrimByPath(prims, path);
    if (!prim) return undefined;
    const material: UsdPhysicsMaterial = { path };
    const density = scalar(prim.attrs.get("physics:density"), densityScale(stage));
    if (density !== undefined) material.density = density;
    const staticFriction = scalar(prim.attrs.get("physics:staticFriction"));
    if (staticFriction !== undefined) material.staticFriction = staticFriction;
    const dynamicFriction = scalar(prim.attrs.get("physics:dynamicFriction"));
    if (dynamicFriction !== undefined) material.dynamicFriction = dynamicFriction;
    const restitution = scalar(prim.attrs.get("physics:restitution"));
    if (restitution !== undefined) material.restitution = restitution;
    materials.set(path, material);
    physics.materials.push(material);
    return material;
  };

  const triangles = new Map<string, { start: number; count: number }>();
  let start = 0;
  for (const entry of entries) {
    triangles.set(entry.path, { start, count: entry.feature.indices.length });
    start += entry.feature.indices.length;
  }

  // Where each referenced prim landed on the stage, by its path in its own layer (the first prim to claim a path keeps it).
  const landed = new Map<string, string>();
  const index = (list: Prim[], parent: string) => {
    for (const prim of list) {
      const path = `${parent}/${prim.name}`;
      for (const origin of prim.origins ?? []) if (!landed.has(origin)) landed.set(origin, path);
      index(prim.children, path);
    }
  };
  index(prims, "");
  /** A relationship's target on the stage: as authored, else mapped through the reference that brought it in. */
  const onStage = (target: string): string => {
    if (findPrimByPath(prims, target)) return target;
    let best = "";
    for (const origin of landed.keys())
      if ((target === origin || target.startsWith(`${origin}/`)) && origin.length > best.length) best = origin;
    return best ? landed.get(best)! + target.slice(best.length) : target;
  };

  const worlds = new Map<string, Mat4>();
  const owners = new Map<string, UsdRigidBody>();
  const jointPrims: Array<{ prim: Prim; path: string }> = [];
  const walk = (list: Prim[], parent: string, parentWorld: Mat4, body: UsdRigidBody | undefined, bound: string | undefined) => {
    for (const prim of list) {
      const path = `${parent}/${prim.name}`;
      const world = matMul(parentWorld, localTransform(prim.attrs));
      worlds.set(path, world);
      const authored = connectionTarget(prim.attrs.get("material:binding:physics"));
      const binding = authored ? onStage(authored) : undefined;
      const material = binding ?? bound;
      let owner = body;
      if (prim.schemas.includes("PhysicsRigidBodyAPI")) {
        owner = {
          path,
          schemas: prim.schemas,
          ...massProperties(prim.attrs, stage),
          colliders: [],
          frame: { position: stagePoint(world, stage, [0, 0, 0]), orientation: quatOfMatrix(matMul(stage.upMat, world)) },
          triangles: [],
        };
        const enabled = flag(prim.attrs.get("physics:rigidBodyEnabled"));
        if (enabled !== undefined) owner.rigidBodyEnabled = enabled;
        const kinematic = flag(prim.attrs.get("physics:kinematicEnabled"));
        if (kinematic !== undefined) owner.kinematicEnabled = kinematic;
        const own = binding ? materialAt(binding) : undefined;
        if (own) owner.material = own;
        physics.bodies.push(owner);
      }
      if (owner) owners.set(path, owner);
      const range = triangles.get(path);
      if (range && owner) owner.triangles.push(range);
      if (prim.schemas.includes("PhysicsCollisionAPI")) {
        const collider: UsdCollider = { path, schemas: prim.schemas, ...massProperties(prim.attrs, stage) };
        const approximation = prim.attrs.get("physics:approximation");
        if (approximation !== undefined) collider.approximation = approximation.replace(/^"|"$/g, "");
        const enabled = flag(prim.attrs.get("physics:collisionEnabled"));
        if (enabled !== undefined) collider.collisionEnabled = enabled;
        const used = material ? materialAt(material) : undefined;
        if (used) collider.material = used;
        if (range) collider.triangles = range;
        (owner ? owner.colliders : physics.staticColliders).push(collider);
      }
      if (/^Physics\w*Joint$/.test(prim.type)) jointPrims.push({ prim, path });
      walk(prim.children, path, world, owner, material);
    }
  };
  walk(prims, "", matIdentity(), undefined, undefined);
  // A physics material no collider uses is still the stage's.
  const listed = (list: Prim[], parent: string) => {
    for (const prim of list) {
      const path = `${parent}/${prim.name}`;
      if (prim.schemas.includes("PhysicsMaterialAPI")) materialAt(path);
      listed(prim.children, path);
    }
  };
  listed(prims, "");

  for (const { prim, path } of jointPrims) {
    const kind = JOINT_KINDS[prim.type];
    if (!kind) {
      warnings.push(`USD: physics joint ${path} is a ${prim.type}; this import reads fixed, revolute and prismatic joints, and left it out.`);
      continue;
    }
    const authored0 = connectionTarget(prim.attrs.get("physics:body0"));
    const authored1 = connectionTarget(prim.attrs.get("physics:body1"));
    const target0 = authored0 && onStage(authored0), target1 = authored1 && onStage(authored1);
    // A side with no target is the world. A target must be a rigid body's prim or a prim under one.
    const side = (target: string | undefined): { owner?: UsdRigidBody; world: Mat4 } | null => {
      if (!target) return { world: matIdentity() };
      const owner = owners.get(target), world = worlds.get(target);
      return owner && world ? { owner, world } : null;
    };
    const s0 = side(target0), s1 = side(target1);
    if (!s0 || !s1 || (!s0.owner && !s1.owner)) {
      warnings.push(`USD: physics joint ${path} names ${[target0, target1].filter(Boolean).join(" and ") || "no body"}, which is not a rigid body of this stage; it was left out.`);
      continue;
    }
    const pos0 = vec3(prim.attrs.get("physics:localPos0"), stage.toMm) ?? [0, 0, 0];
    const pos1 = vec3(prim.attrs.get("physics:localPos1"), stage.toMm) ?? [0, 0, 0];
    const rot = (raw: string | undefined): Quat => {
      const q = extractFloats(raw ?? "");
      return q.length >= 4 ? [q[0]!, q[1]!, q[2]!, q[3]!] : [1, 0, 0, 0];
    };
    const frame0 = quatMul(quatOfMatrix(matMul(stage.upMat, s0.world)), rot(prim.attrs.get("physics:localRot0")));
    const frame1 = quatMul(quatOfMatrix(matMul(stage.upMat, s1.world)), rot(prim.attrs.get("physics:localRot1")));
    const anchor = stagePoint(s0.world, stage, pos0);
    const joint: UsdJoint = { path, kind, anchor, value: 0 };
    if (s0.owner) joint.body0 = s0.owner.path;
    if (s1.owner) joint.body1 = s1.owner.path;
    const enabled = flag(prim.attrs.get("physics:jointEnabled"));
    if (enabled !== undefined) joint.jointEnabled = enabled;
    if (kind !== "fixed") {
      const token = (prim.attrs.get("physics:axis") ?? "X").replace(/["']/g, "").trim();
      const local = AXIS_TOKENS[token] ?? [1, 0, 0];
      const axis = transformDir(matQuat(...frame0), local[0], local[1], local[2]);
      joint.axis = axis;
      const unit = kind === "prismatic" ? stage.toMm : 1;
      const lower = scalar(prim.attrs.get("physics:lowerLimit"), unit);
      const upper = scalar(prim.attrs.get("physics:upperLimit"), unit);
      // USD: an infinite limit, or a lower limit above the upper one, leaves the joint free.
      if (lower !== undefined && upper !== undefined && Number.isFinite(lower) && Number.isFinite(upper) && lower <= upper)
        joint.limits = [lower, upper];
      if (kind === "revolute") {
        // The turn of frame 1 relative to frame 0 about the axis (its twist), in degrees.
        const [w, x, y, z] = quatMul([frame0[0], -frame0[1], -frame0[2], -frame0[3]], frame1);
        let degrees = (2 * Math.atan2(x * local[0] + y * local[1] + z * local[2], w) * 180) / Math.PI;
        if (degrees > 180) degrees -= 360;
        if (degrees < -180) degrees += 360;
        joint.value = degrees;
      } else {
        const at1 = stagePoint(s1.world, stage, pos1);
        joint.value = (at1[0] - anchor[0]) * axis[0] + (at1[1] - anchor[1]) * axis[1] + (at1[2] - anchor[2]) * axis[2];
      }
    }
    physics.joints.push(joint);
  }
  return physics;
}

// ============================================================================
// Public API
// ============================================================================

/** True when the text looks like an ASCII USDA stage (`#usda …` magic, allowing a BOM / whitespace). */
export function isUsda(text: string): boolean {
  const head = text.replace(/^﻿/, "").slice(0, 64).trimStart();
  return head.startsWith("#usda");
}

/**
 * Parse an ASCII USDA stage into mesh geometry. Returns a single {@link MeshBodyFeature} when the stage
 * has exactly one `Mesh` prim, or an array (one per prim) when it has several. Throws a clear Error for
 * binary crates (`.usdc`/`.usdz`) or when no mesh geometry is found.
 */
export function parseUsda(
  text: string,
  opts?: { fileName?: string },
): MeshBodyFeature | MeshBodyFeature[] {
  if (!isUsda(text)) {
    // Detect the common binary crates to give a precise message.
    const magic = text.slice(0, 8);
    if (magic.startsWith("PXR-USDC")) {
      throw new Error(
        "USD: binary crate bytes were decoded as text; pass the original ArrayBuffer to parseUsdBinary().",
      );
    }
    if (text.charCodeAt(0) === 0x50 && text.charCodeAt(1) === 0x4b) {
      throw new Error(
        "USD: USDZ bytes were decoded as text; pass the original ArrayBuffer to parseUsdBinary().",
      );
    }
    throw new Error("USD: not an ASCII USDA stage (missing '#usda' magic).");
  }

  const stage = readStageInfo(text);
  const clean = stripComments(text);
  const cur: Cursor = { s: clean, i: 0 };
  const { children } = parseBlock(cur, true);

  const entries: MeshEntry[] = [];
  collectMeshes(children, matIdentity(), stage, opts?.fileName, entries);
  const meshes = entries.map((entry) => entry.feature);

  if (meshes.length === 0) {
    throw new Error("USD: no Mesh prims with geometry found in the stage.");
  }
  return meshes.length === 1 ? meshes[0]! : meshes;
}

/**
 * Import a stage — ASCII text, or the bytes of a binary crate — and compose the layers it names, text or
 * crates: its `subLayers`, the layers its prims `references` or `payload` (relative `@…@` paths,
 * optionally with a `<Prim/Path>`), and the variants its selections choose. Reads those files
 * and the textures its materials bind through `options.readAsset`, and carries the result as one
 * meshBody feature with its authored appearance, and the stage's physics beside it.
 *
 * The one thing this deliberately does NOT do is evaluate MDL: a material that binds an MDL shader takes
 * the PNG textures that shader (or the `.mdl` source) names, and the import says so in `warnings`.
 */
export async function importUsdLayer(
  name: string,
  source: string | ArrayBuffer | Uint8Array,
  options: UsdLayerOptions = {},
): Promise<UsdLayerImport> {
  const reader = new LayerReader(options.readAsset, options.maxAssets ?? 96);
  const bytes = typeof source === "string" ? null : source instanceof Uint8Array ? source : new Uint8Array(source);
  let root: Layer;
  if (bytes && isUsdCrate(bytes)) {
    const layer = crateLayer(bytes, name, reader.warnings);
    if (!layer) throw new Error(reader.warnings.join(" "));
    root = layer;
  } else {
    const text = typeof source === "string" ? source : new TextDecoder().decode(bytes!);
    // Reuse the precise byte-routing message parseUsda gives for packages and other bytes.
    if (!isUsda(text)) parseUsda(text);
    root = parseLayerText(text);
  }
  stampDir(root.prims, "");
  const composed = await composeStage(root, reader);
  const entries: MeshEntry[] = [];
  collectMeshes(composed, matIdentity(), root.info, options.fileName, entries, {
    warnings: reader.warnings,
    parent: "",
  });
  if (entries.length === 0) {
    const missing = reader.warnings.filter((warning) => /was not found|could not read|does not read|not drawn/.test(warning));
    throw new Error(
      missing.length > 0
        ? `USD: no Mesh prims with geometry found in the stage; ${missing.join(" ")}`
        : "USD: no Mesh prims with geometry found in the stage.",
    );
  }
  await attachMaterials(entries, composed, reader, reader.warnings, options.maxTextureBytes ?? DEFAULT_TEXTURE_CAP_BYTES);
  const physics = readPhysics(composed, root.info, entries, reader.warnings);
  const feature = mergeMeshBodies(
    entries.map((entry) => entry.feature),
    options.fileName,
  );
  return { feature, physics, warnings: reader.warnings };
}

/** Push in a loop: a real asset's mesh has more values than a spread may pass as arguments. */
function append(target: number[], source: ArrayLike<number>): void {
  for (let i = 0; i < source.length; i++) target.push(source[i]!);
}

/** Merge several mesh bodies into one (concatenate vertices; offset indices). Normals are kept only if
 *  every part authored them (else dropped so the renderer recomputes consistently). */
function mergeMeshBodies(parts: MeshBodyFeature[], fileName: string | undefined): MeshBodyFeature {
  if (parts.length === 1) return parts[0]!;
  const positions: number[] = [];
  const indices: number[] = [];
  const normals: number[] = [];
  const allHaveNormals = parts.every((p) => p.normals && p.normals.length === p.positions.length);
  // UVs are kept when ANY part authored them: a part without them (a physics collider, say) takes (0,0),
  // because dropping the set would leave every texture without a coordinate.
  const anyUv = parts.some((p) => p.sourceUv && p.sourceUv.length === (p.positions.length / 3) * 2);
  const sourceUv: number[] = [];
  const sourceMaterials: SourceMaterial[] = [];
  const materialGroups: NonNullable<MeshBodyFeature["materialGroups"]> = [];
  let offset = 0;
  let indexOffset = 0;
  for (const p of parts) {
    append(positions, p.positions);
    for (const idx of p.indices) indices.push(idx + offset);
    if (allHaveNormals) append(normals, p.normals!);
    if (anyUv) {
      if (p.sourceUv && p.sourceUv.length === (p.positions.length / 3) * 2) append(sourceUv, p.sourceUv);
      else for (let i = 0; i < (p.positions.length / 3) * 2; i++) sourceUv.push(0);
    }
    const materialBase = sourceMaterials.length;
    if (p.sourceMaterials) sourceMaterials.push(...p.sourceMaterials);
    if (p.materialGroups) {
      for (const group of p.materialGroups)
        materialGroups.push({
          start: group.start + indexOffset,
          count: group.count,
          materialIndex: group.materialIndex + materialBase,
        });
    }
    offset += p.positions.length / 3;
    indexOffset += p.indices.length;
  }
  const feature: MeshBodyFeature = {
    id: newId("feat"),
    name: parts[0]?.name || "Mesh",
    type: "meshBody",
    positions,
    indices,
  };
  if (allHaveNormals) feature.normals = normals;
  if (anyUv) feature.sourceUv = sourceUv;
  if (sourceMaterials.length > 0) feature.sourceMaterials = sourceMaterials;
  if (materialGroups.length > 0) feature.materialGroups = materialGroups;
  if (fileName) feature.source = { fileName };
  return feature;
}

/**
 * Import a `.usda`/`.usd` (ASCII) file → a single meshBody {@link Feature}. Multiple `Mesh` prims are
 * MERGED into one body (mirroring the OBJ importer). Returns null for anything that isn't ASCII USDA;
 * throws (from {@link parseUsda}) with a clear byte-routing message for binary crates.
 *
 * Reads the single layer; use {@link importUsdLayer} when the file names other files.
 */
export function importUsdFile(name: string, text: string): Feature | null {
  const dot = name.lastIndexOf(".");
  const ext = dot >= 0 ? name.slice(dot + 1).toLowerCase() : "";
  if (ext !== "usda" && ext !== "usd") return null;
  const parsed = parseUsda(text, { fileName: name });
  const parts = Array.isArray(parsed) ? parsed : [parsed];
  return mergeMeshBodies(parts, name);
}

export { isUsdCrate } from "./usdCrate";

export {
  importUsdBinaryFile,
  parseUsdBinary,
  type UsdBinaryImport,
  type UsdHierarchyNode,
  type UsdMaterialMetadata,
  type UsdStageMetadata,
  type UsdTextureMetadata,
} from "./usdBinary";
