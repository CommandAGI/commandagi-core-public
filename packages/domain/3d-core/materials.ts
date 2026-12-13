// Moved here from old commandagi's sim-core (deleted in wave G finish, sim): material presets of a 3D document.
/**
 * Physically based materials of a 3D document. Each body may name one (`<body material>`): a preset, and the fields
 * it changes. The viewport shades it with three.js's physical material. The presets' values are
 * the golden the three SDKs hold (`sdk/typescript/src/design/materials.golden.json`).
 */
import type { OpGraph } from "@commandagi/document/graph/types";

export type MaterialPreset =
  | "aluminum"
  | "anodized-aluminum"
  | "steel"
  | "stainless-steel"
  | "plastic"
  | "abs"
  | "pbt"
  | "pc"
  | "petg"
  | "pla"
  | "brass"
  | "copper"
  | "chrome"
  | "rubber"
  | "glass"
  | "pcb"
  | "custom";

/**
 * A surface's small relief, drawn as a bump and never built as geometry: moulded grain (a VDI 3400 texture),
 * bead blasting, a brushed finish, a printer's layer lines.
 */
export interface SurfaceTexture {
  kind: "grain" | "bead-blast" | "brushed" | "layer-lines";
  /**
   * The relief's period: a grain's cell, a layer's height, a brush stroke's width.
   * @unit mm
   * @exclusiveMinimum 0
   */
  scale: number;
  /**
   * The relief's height, peak to valley.
   * @unit mm
   * @minimum 0
   */
  depth: number;
  /** The direction of the brush strokes or the build direction of the layers (a unit vector, the body's frame). @default [0,0,1] */
  direction?: [number, number, number];
}

/**
 * A surface's photographed maps: a physically based texture set (Poly Haven's CC0 textures,
 * `cloud://home/user-commandagi/assets/polyhaven/textures/<name>/1k/textures/…`), each image by its ref, a path from the
 * document's folder or an address. The images repeat over the body: each face takes them along the axis it is most
 * nearly normal to, in the body's own millimetres, so a box, a wall or a floor needs no unwrap and one copy of the image
 * covers `size` of it. A map multiplies its field: `color` tints the colour map (white when the material states none),
 * and `roughness` and `metalness` scale their maps (1 when it states none). A grey roughness map and Poly Haven's
 * packed `arm` map (occlusion, roughness, metalness in its red, green and blue) are read alike: roughness from green,
 * metalness from blue, occlusion from red.
 */
export interface SurfaceMaps {
  /** The base colour (sRGB): Poly Haven's `diff`. @pattern \S */
  color?: string;
  /** The tangent-space normal, OpenGL's convention (green up): Poly Haven's `nor_gl`. @pattern \S */
  normal?: string;
  /** The roughness, read from green: Poly Haven's `rough`, or its `arm`. @pattern \S */
  roughness?: string;
  /** The metalness, read from blue: Poly Haven's `metal`, or its `arm`. @pattern \S */
  metalness?: string;
  /** The ambient occlusion, read from red: Poly Haven's `ao`, or its `arm`. @pattern \S */
  ao?: string;
  /**
   * What is there, read from green: white where the surface is, black where it is open (a welded wire mesh's openings, a
   * perforated sheet's holes). The surface is drawn only where the map is over half, on both of its sides. @pattern \S
   */
  alpha?: string;
  /**
   * What one copy of the images covers on the surface, along its two directions.
   * @unit mm
   * @items {"exclusiveMinimum": 0}
   * @default [1000, 1000]
   */
  size?: [number, number];
}

export interface MaterialDef {
  preset: MaterialPreset;
  /** Hex color string, e.g. "#9aa6b4": the base colour (a metal's reflectance, a plastic's diffuse colour). */
  color: string;
  /** @minimum 0 @maximum 1 */
  metalness: number;
  /** The microfacet roughness, 0 a mirror. @minimum 0 @maximum 1 */
  roughness: number;
  /** environment map intensity */
  envIntensity: number;
  /** Surface opacity 0..1 (1 = fully opaque; <1 renders the body translucent). Optional/defaulted. */
  opacity?: number;
  /** The index of refraction of a dielectric (1.5 for most plastics and glass). @minimum 1 @maximum 3 @default 1.5 */
  ior?: number;
  /** The share of light that passes through (glass 1, an opal diffuser between). @minimum 0 @maximum 1 @default 0 */
  transmission?: number;
  /**
   * The thickness a transmissive body's light passes through.
   * @unit mm
   * @minimum 0
   */
  thickness?: number;
  /** A clear lacquer over the base (a solder mask's gloss, a car's clear coat). @minimum 0 @maximum 1 @default 0 */
  clearcoat?: number;
  /** @minimum 0 @maximum 1 @default 0 */
  clearcoatRoughness?: number;
  /** Anisotropy of the highlight along the texture's direction (a brushed metal). @minimum 0 @maximum 1 @default 0 */
  anisotropy?: number;
  /** Hex colour of the light the surface gives off (an LED, a screen). */
  emissive?: string;
  /** @minimum 0 @default 0 */
  emissiveIntensity?: number;
  /** The surface's small relief. */
  texture?: SurfaceTexture;
  /** The surface's photographed maps: a wood's grain, a carpet's pile, a brick wall. */
  maps?: SurfaceMaps;
}

/**
 * A `<body material>` as a document writes it: a preset and the fields it changes, or only a colour. What it leaves
 * out is its preset's (`resolveMaterial`).
 */
export interface BodyMaterial {
  preset?: MaterialPreset;
  /** Hex color string, e.g. "#9aa6b4". */
  color?: string;
  /** @minimum 0 @maximum 1 */
  metalness?: number;
  /** @minimum 0 @maximum 1 */
  roughness?: number;
  envIntensity?: number;
  /** @minimum 0 @maximum 1 */
  opacity?: number;
  /** @minimum 1 @maximum 3 */
  ior?: number;
  /** @minimum 0 @maximum 1 */
  transmission?: number;
  /** @unit mm @minimum 0 */
  thickness?: number;
  /** @minimum 0 @maximum 1 */
  clearcoat?: number;
  /** @minimum 0 @maximum 1 */
  clearcoatRoughness?: number;
  /** @minimum 0 @maximum 1 */
  anisotropy?: number;
  emissive?: string;
  /** @minimum 0 */
  emissiveIntensity?: number;
  texture?: SurfaceTexture;
  maps?: SurfaceMaps;
}

// Values from measured optical data: a metal's colour is its normal-incidence reflectance (sRGB), a dielectric's IOR
// its refractive index at 589 nm (PC 1.586, PMMA 1.49, ABS 1.54, PBT 1.57, PETG 1.57, PLA 1.46, soda-lime glass 1.52).
export const MATERIAL_PRESETS: Record<
  Exclude<MaterialPreset, "custom">,
  Omit<MaterialDef, "preset">
> = {
  aluminum: { color: "#c8ccd0", metalness: 0.9, roughness: 0.35, envIntensity: 1 },
  "anodized-aluminum": { color: "#3a3d42", metalness: 1, roughness: 0.42, envIntensity: 1, texture: { kind: "bead-blast", scale: 0.05, depth: 0.004 } },
  steel: { color: "#9fa6ad", metalness: 0.95, roughness: 0.28, envIntensity: 1 },
  "stainless-steel": { color: "#c6c3bf", metalness: 1, roughness: 0.24, envIntensity: 1, anisotropy: 0.6, texture: { kind: "brushed", scale: 0.02, depth: 0.002 } },
  plastic: { color: "#3a7bd5", metalness: 0.0, roughness: 0.5, envIntensity: 0.6 },
  abs: { color: "#e9e6df", metalness: 0, roughness: 0.48, envIntensity: 1, ior: 1.54, texture: { kind: "grain", scale: 0.25, depth: 0.012 } },
  pbt: { color: "#ece9e2", metalness: 0, roughness: 0.66, envIntensity: 1, ior: 1.57, texture: { kind: "grain", scale: 0.12, depth: 0.01 } },
  pc: { color: "#f3f3f1", metalness: 0, roughness: 0.18, envIntensity: 1, ior: 1.586 },
  petg: { color: "#ece7dc", metalness: 0, roughness: 0.34, envIntensity: 1, ior: 1.57, texture: { kind: "layer-lines", scale: 0.2, depth: 0.025, direction: [0, 0, 1] } },
  pla: { color: "#ece7dc", metalness: 0, roughness: 0.42, envIntensity: 1, ior: 1.46, texture: { kind: "layer-lines", scale: 0.2, depth: 0.025, direction: [0, 0, 1] } },
  brass: { color: "#d4af5a", metalness: 0.9, roughness: 0.3, envIntensity: 1 },
  copper: { color: "#c87f4f", metalness: 0.92, roughness: 0.32, envIntensity: 1 },
  chrome: { color: "#e8edf2", metalness: 1.0, roughness: 0.05, envIntensity: 1.2 },
  rubber: { color: "#1c1c20", metalness: 0.0, roughness: 0.95, envIntensity: 0.2 },
  glass: { color: "#ffffff", metalness: 0, roughness: 0.02, envIntensity: 1, ior: 1.52, transmission: 1, thickness: 2 },
  pcb: { color: "#1d4d2a", metalness: 0, roughness: 0.4, envIntensity: 1, ior: 1.5, clearcoat: 0.7, clearcoatRoughness: 0.15 },
};

export const DEFAULT_MATERIAL: MaterialDef = { preset: "steel", ...MATERIAL_PRESETS.steel };

export function materialFromPreset(preset: MaterialPreset): MaterialDef {
  if (preset === "custom") return { ...DEFAULT_MATERIAL, preset: "custom" };
  return { preset, ...MATERIAL_PRESETS[preset] };
}

/**
 * A body's whole material: its preset's values under the fields it states. A material that names no preset is a
 * colour on a plain dielectric (the look a `<body material={{ color }}>` always had).
 */
export function resolveMaterial(m: BodyMaterial | MaterialDef | undefined): MaterialDef {
  if (!m) return DEFAULT_MATERIAL;
  const preset = m.preset ?? "custom";
  const base: MaterialDef = preset === "custom" ? { preset, color: "#b8b8b8", metalness: 0, roughness: 1, envIntensity: 1 } : materialFromPreset(preset);
  const out = { ...base } as MaterialDef & Record<string, unknown>;
  for (const [k, v] of Object.entries(m)) if (v !== undefined) out[k] = v;
  return out;
}

/** A rigid (+uniform-scale) placement transform produced by the gizmo. */
export interface BodyTransform {
  /** World position the body's pivot is moved to. */
  position: [number, number, number];
  /** Orientation as a quaternion [x, y, z, w]. */
  quaternion: [number, number, number, number];
  /** Uniform scale factor. */
  scale: number;
  /** The pivot (body centroid at capture time) the transform is composed about. */
  pivot: [number, number, number];
}

/**
 * THE ELECTRICAL HALF OF A CONDUCTOR, declared on an ORDINARY 3D body.
 *
 * There is no copper GEOMETRY type. A PCB trace, a via barrel and a pour are ordinary bodies; what
 * makes one of them copper is the {@link MaterialDef} already on {@link BodyMeta} plus these three
 * numbers. The alternative the tree carried until this landed — `EdaCopper`'s
 * `{start, end, width, layer}` track list — is a private 2D geometry format for one domain, parallel
 * to and disconnected from any solid, and it is precisely what makes a conformal (moulded) conductor
 * inexpressible: it models copper against a REFERENCE PLANE.
 *
 * WHY EXACTLY THESE THREE, and no more:
 *   - `conductivitySPerM` is what an IR-drop, Joule-heating or EM stage integrates over the body.
 *   - `finishedThicknessMm` is what the conductor's own extrusion travelled through. It is stated
 *     HERE rather than read back off a layer stack because the stack lives one package up (a board's
 *     cross-section is EDA's artifact) and a number restated in two places is a number that disagrees.
 *   - `dielectricEpsR` is a property of what SURROUNDS the conductor, not of the conductor, and it is
 *     on the body because that is the only place that knows which dielectric this particular run is
 *     buried in. An inner-layer trace and an outer-layer one on the same board have different answers.
 *
 * NOTHING IS DEFAULTED. `layer-stack.ts` states the rule this follows: a nominal foil thickness or an
 * assumed Dk is a number a fab house quotes, and one invented here would be believed. A consumer that
 * needs a number it was not given refuses and says which.
 */
export interface ConductorElectrical {
  /** Bulk electrical conductivity, S/m. */
  conductivitySPerM: number;
  /** Finished conductor thickness, mm — the distance the body's extrusion travelled. */
  finishedThicknessMm: number;
  /** Relative permittivity of the dielectric SURROUNDING this conductor. Dimensionless. */
  dielectricEpsR: number;
}

/**
 * ANNEALED COPPER'S CONDUCTIVITY, S/m at 20 °C — and THE ONLY ACCOUNT OF IT IN THE TREE.
 *
 * ANCHORED, not measured off any code here: IEC 60028 defines the International Annealed Copper
 * Standard (100 % IACS) as a resistivity of exactly `1/58 Ω·mm²/m` at 20 °C — i.e. `1.724137…e-8
 * Ω·m`, whose reciprocal is `5.8e7 S/m` exactly. `app-3d-design`'s `conductor.test.ts` asserts that
 * reciprocal against the published RESISTIVITY rather than against this constant, so the number has
 * a second derivation and a typo here fails rather than becoming the new truth.
 *
 * IT LIVES HERE, BESIDE {@link ConductorElectrical}, BECAUSE IT WAS TWO NUMBERS.
 * `3d-core/conductor.ts` declared it; `app-eda`'s `conductor-lowering.ts` stamped it on
 * every conductor whose stack states none (KiCad's stackup format carries no conductivity, so that
 * is EVERY real board); and `app-eda`'s `lib/engine/parasitics.ts` independently declared
 * `RHO_COPPER_20C = 1.68e-8` — the CRC figure for pure annealed bar stock — and used it as ITS
 * fallback for the same conductor. So one lowered trace declared σ = 5.8e7 while the extraction that
 * read it computed with σ = 5.952e7: a 2.6 % disagreement between two accounts of one constant,
 * inside one conductor, reported by nothing. IACS is the surviving one because finished plated foil
 * is not bar stock, and IACS is the number a board house quotes.
 *
 * It is a starting VALUE an author may override — plated copper on a finished board is not annealed
 * bar stock — and `app-3d-design`'s `unstatedConductorProperty` still REFUSES a conductor that
 * states no conductivity rather than quietly giving it this one.
 */
export const COPPER_CONDUCTIVITY_S_PER_M = 5.8e7;

/** Per-body metadata persisted in the document (name, visibility, material, placement). */
export interface BodyMeta {
  name?: string;
  visible?: boolean;
  material?: MaterialDef;
  /**
   * What the part IS: its material grade, process, finish, vendor and cost (`./engineering.ts`). Separate from
   * {@link material}, which is how it looks.
   */
  engineering?: import("./engineering").PartEngineering;
  transform?: BodyTransform;
  /**
   * Where the body goes in the exploded view (mm, from its place, when fully exploded): an engine's stages along its
   * shaft, a canopy up. A placed file's bodies go with their placement's. Absent: away from the middle of the bodies
   * (`app-3d-design` `ui/ui/explode.ts`).
   */
  explode?: [number, number, number];
  /** Surface paint (UV-atlas Draw op-graph + baked texture). See {@link BodyPaint}. */
  paint?: BodyPaint;
  /**
   * The body's ELECTRICAL properties, when it is a conductor. Absent on every other body, which is
   * the honest encoding of "this is not carrying current" — see {@link ConductorElectrical}.
   */
  electrical?: ConductorElectrical;
}

/**
 * A decal placed ON the model in the **material** mode — either a TEXT label or an IMAGE — projected
 * onto a target body's surface. Additive document content (not a solid feature): rendered over the
 * body, never altering its B-rep. The placement is a planar projector positioned in body/world space:
 * `position` is where the decal's center sits, `normal` is the projection direction (the face it faces),
 * `up` orients the decal, and `size` is its extent in mm. Genuine but basic — one planar projection per
 * decal (good enough for stamping a logo / part number onto a face).
 */
/**
 * A vector paint operation, in the decal's normalized plane space (0..1 across width/height). Paint is
 * kept as VECTOR data — strokes/shapes/text — and only rasterized to a texture for display/export, so
 * it stays resolution-independent and re-editable.
 */
export type VectorOp =
  | { kind: "stroke"; pts: [number, number][]; color: string; width: number; erase?: boolean }
  | { kind: "line"; from: [number, number]; to: [number, number]; color: string; width: number }
  | {
      kind: "rect";
      from: [number, number];
      to: [number, number];
      color: string;
      width: number;
      fill?: boolean;
    }
  | {
      kind: "ellipse";
      from: [number, number];
      to: [number, number];
      color: string;
      width: number;
      fill?: boolean;
    }
  | { kind: "text"; at: [number, number]; text: string; color: string; size: number }
  | { kind: "image"; at: [number, number]; size: [number, number]; src: string };

/**
 * Per-body surface paint. The authored artwork is a full **Draw op-graph** (`graph`) laid out over the
 * part's UV atlas — 3D paint reuses the SAME 2D op-graph engine as the Draw (Paint) editor (one drawing
 * system, not a lite fork), so strokes/shapes/text/images are op-graph LAYER nodes that composite through
 * the pure Draw rasterizer. The graph is the source of truth (plain JSON — it round-trips inside the
 * document). `tex` is the rasterized atlas (a data URL) the main viewport samples as a transparent overlay.
 * See ui/paintDraw.ts + ui/PaintMode.tsx.
 */
export interface BodyPaint {
  tex: string;
  graph?: OpGraph;
}

/**
 * A LIVE reference to a 2D document used as decal content.
 *
 * The artboard is NOT copied and NOT flattened on insertion: the decal stores where the source is and
 * what it hashed to, and the source stays a live, editable drawing (`.draw.tsx`). Editing it invalidates the
 * decal's render through `digest` and rewrites nothing here. See
 * `docs/records/decisions/2026-08-28-one-2d-graphics-substrate-below-every-authoring-app.md`.
 */
export interface DecalDocumentRef {
  /** Where the source lives — a drive path or a package-relative locator. */
  locator: string;
  /** Content digest of the source. The whole mechanism by which "the source changed" propagates. */
  digest?: string;
  /** Which artboard / page inside the source. Absent means the first. */
  view?: string;
  /** The source's file kind; `drawing` when absent. */
  fileKind?: string;
}

export interface Decal {
  id: string;
  /** The body this decal is stamped onto (rebuild body id). */
  bodyId: string;
  /**
   * "text"/"image" = a single sticker; "vector" = a freehand paint layer (see {@link ops});
   * "document" = a LIVE drawing's artboard (see {@link ref}), referenced rather than copied.
   */
  kind: "text" | "image" | "vector" | "document";
  /** Decal content: the label string (text) or a data-URL / image href (image). Empty for vector. */
  content: string;
  /** The referenced 2D document (kind "document"). */
  ref?: DecalDocumentRef;
  /** Vector paint ops (kind "vector"), in normalized 0..1 plane coords. */
  ops?: VectorOp[];
  /** Text color (text decals). */
  color?: string;
  /** Center of the projection, in the document's world space (mm). */
  position: [number, number, number];
  /** Projection direction (the outward face normal the decal faces along). */
  normal: [number, number, number];
  /** In-plane up vector that orients the decal. */
  up: [number, number, number];
  /** Decal footprint [width, height] in mm. */
  size: [number, number];
  /** In-plane rotation (radians). */
  rotation?: number;
  /** Opacity 0..1. */
  opacity?: number;
}
