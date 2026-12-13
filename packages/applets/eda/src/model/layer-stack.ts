// THE LAYER STACK — the artifact that turns a planar design into a solid, and the ONE thing a PCB and an
// IC actually differ by.
//
// ── WHY THIS FILE HAS TO EXIST ──────────────────────────────────────────────────────────────────────
//
// A KiCad board states three things about its physical construction: the NAMES of its copper layers
// (`BoardView.copperLayers()`), the overall board THICKNESS (`BoardView.thickness`), and, in the
// project file, the design RULES (`DesignRules` — clearance, track width, via diameter/drill per net
// class). It states nothing else. There is no per-layer thickness, no copper weight, no dielectric
// constant, no loss tangent, no prepreg/core sequence, no via structure list, no process name. A GDSII
// stream is worse: it carries layer NUMBERS and polygons and no cross-section whatsoever.
//
// That gap is load-bearing, not cosmetic. `planar` geometry plus a stack IS the solid: extruding each
// layer's polygons between the elevations the stack gives yields the board's or the die's `brep`. So the
// 3D form of a board is DERIVED from the design, not acquired alongside it — and the only reason it is
// not derivable today is that nothing in the file format says how thick anything is. Every downstream
// generic stage wants the same numbers for a different reason: a thermal stage wants thermal conductivity,
// an EM stage wants Dk/Df and conductor thickness, a mechanical stage wants the laminate's modulus.
//
// So this is a NEW AUTHORED ARTIFACT. This file defines its SHAPE. It deliberately defines no VALUES:
// there are no default dielectric constants, no assumed 1oz copper, no nominal 0.035 mm foil, and no
// process node table. Those numbers belong to a fab house and a purchase order, and inventing them here
// would put a plausible number in front of a user who would then believe it. Everything is optional, and
// a stage that needs a number it was not given says so rather than guessing (see {@link layerElevations}).
//
// ── WHAT A PCB STACK NEEDS, AND WHAT AN IC STACK NEEDS ──────────────────────────────────────────────
//
// A PCB stack, in the terms a fabricator quotes:
//   • the ordered sequence of copper foils and dielectrics from top to bottom, by the SAME layer names the
//     board's planar geometry uses (`F.Cu`, `In1.Cu`, … `B.Cu`), interleaved with unnamed core/prepreg;
//   • per copper layer: finished thickness (mm) or copper WEIGHT in oz/ft², which is how it is actually
//     ordered — 0.5 oz / 1 oz / 2 oz;
//   • per dielectric: thickness, whether it is CORE or PREPREG, and the laminate's Dk and Df at the
//     frequency the datasheet quotes;
//   • solder mask and silkscreen as their own layers (they change the outside surface and the optics);
//   • the surface FINISH (HASL / ENIG / OSP), which is a layer with a thickness and a different metal;
//   • the via structures the fab allows: through-hole only, or blind/buried spans.
//
// An IC stack, in the terms a PDK states:
//   • the process NAME and its technology node, which together are the thing every rule is indexed by;
//   • the metal stack M1…Mn with per-metal thickness, sheet resistance and the intermetal dielectric
//     between them, plus which VIA layer connects which pair;
//   • the front-end cross-section: substrate, wells, active, poly/gate, gate-oxide thickness;
//   • passivation on top.
//
// Read the two lists side by side and the claim in the brief holds: they are the SAME SHAPE — an ordered
// sequence of layers, each with a role, a thickness and a material — differing in the names, the numbers,
// the units, and the process metadata attached. That is why `domain` is one field and not two types.
//
// DESIGN RULES ARE THE PROCESS EXPRESSED AS CONSTRAINTS. `lib/model/design-rules.ts` already models them
// (clearance / track width / via diameter / via drill, per net class) and this file does not duplicate
// them; {@link ProcessSpec} carries the process's IDENTITY and the geometry rules stay where they are.
//
// PURE: no DOM, no parsing, no IO. Types + arithmetic over them.

/** Everything a downstream generic stage might need to know about what a layer is MADE OF. */
export interface LayerMaterial {
  /** The material as its supplier names it — "FR-4 370HR", "electrodeposited copper", "SiO2", "ENIG". */
  name: string;
  /** Relative permittivity (Dk) at the frequency the datasheet quotes. Absent = the user has not said. */
  dk?: number;
  /** Loss tangent (Df) at the same frequency. */
  df?: number;
  /** The frequency, in Hz, that `dk`/`df` were quoted at. Dk without it is a number with no meaning. */
  dkAtHz?: number;
  /** Bulk electrical conductivity, S/m. What a planar-EM or IR-drop stage integrates. */
  conductivity?: number;
  /** Thermal conductivity, W/(m·K). What a thermal stage integrates. */
  thermalConductivity?: number;
  /**
   * RELATIVE PERMEABILITY, dimensionless — µ/µ₀.
   *
   * Read by every specialised method whose window is a SKIN DEPTH, `δ = sqrt(1/(π f µ σ))`: the
   * thin-conductor sheet boundary condition is admissible only while the conductor is thin against
   * it, and that quantity cannot be formed without µ_r. It is a bulk property of the material and
   * belongs here beside `conductivity` for the same reason: a stage that needs it must be able to
   * read it off the cross-section rather than assume a number on the material's behalf.
   *
   * ABSENT MEANS THE USER HAS NOT SAID, and a precondition treats that as MISSING rather than as 1 —
   * which is right, because "copper is non-magnetic" is a statement about copper and not a default a
   * solver is entitled to make for nickel, mu-metal or a ferrite-loaded plating.
   */
  relativePermeability?: number;
  /** Density, kg/m³ — mass properties for a mechanical stage. */
  density?: number;
  /** Young's modulus, Pa. */
  youngsModulus?: number;
}

/**
 * WHAT A LAYER IS FOR. The role, not the name: `F.Cu` and `M1` are both `conductor`, and every generic
 * stage downstream keys off the role rather than off a per-domain layer-name convention.
 */
export type StackLayerRole =
  /** Metal that carries current — a copper foil, an IC metal level. Planar geometry lives on these. */
  | "conductor"
  /** Insulator between conductors — prepreg, core, intermetal oxide. */
  | "dielectric"
  /** Solder mask / passivation: the outermost insulating coat. */
  | "mask"
  /** Silkscreen / marking. No electrical role; it changes what the surface looks like. */
  | "silkscreen"
  /** Solder paste stencil aperture layer. Not part of the finished solid; part of the fab output. */
  | "paste"
  /** Surface finish plated onto the outer conductor (HASL, ENIG, OSP). */
  | "finish"
  /** The bulk the whole thing is built on — a laminate core, a silicon wafer. */
  | "substrate"
  /** IC front-end: implant / well / active. */
  | "implant"
  /** IC front-end: polysilicon gate level. */
  | "poly"
  /** A via level: the connections BETWEEN two conductor layers, not a plane of its own. */
  | "via";

/** One layer of the cross-section, top of the stack first. */
export interface StackLayer {
  /**
   * The layer's name AS THE DESIGN'S PLANAR GEOMETRY REFERS TO IT — `F.Cu`, `In1.Cu`, `B.Mask`, `M1`,
   * `via1`. This is the join key: a `planar` representation says which layer it is on, and this says what
   * that layer physically is. A dielectric that no geometry lives on still needs a name, because the
   * sequence is what fixes the elevations.
   */
  name: string;
  role: StackLayerRole;
  /**
   * Thickness in the stack's own {@link LayerStack.units}. ABSENT means the user has not stated it, which
   * is the ordinary state of a stack read out of a board file — and it is exactly why
   * {@link layerElevations} refuses rather than assuming.
   */
  thickness?: number;
  material?: LayerMaterial;
  /**
   * PCB copper only: finished weight in oz/ft², which is the unit copper is actually ordered in. Carried
   * ALONGSIDE `thickness` rather than converted into it: the oz→mm conversion depends on the plating
   * process, and doing it here would manufacture a thickness the user never stated.
   */
  copperWeightOz?: number;
  /** PCB dielectric only: whether this ply is a rigid CORE or a bonding PREPREG. Changes the fab stackup. */
  ply?: "core" | "prepreg";
  /** IC conductor only: sheet resistance in ohms/square, the number a PDK states directly. */
  sheetResistanceOhmSq?: number;
  /** For a `via` layer: the two conductor layer names it connects. */
  connects?: [string, string];
}

/**
 * THE PROCESS — the identity every rule is indexed by.
 *
 * Deliberately thin, and deliberately free-text where the world is free-text. There is no enum of process
 * nodes here because a node name is a marketing string that means something different at every foundry,
 * and an enum would be this repo pretending to know a taxonomy it does not have.
 */
export interface ProcessSpec {
  /** What the fab calls it: "JLC04161H-7628", "TSMC N7", "SKY130A", "Standard 4-layer 1oz". */
  name: string;
  /**
   * Technology node, in the stack's own units. Meaningful for an IC and meaningless for a board — a PCB
   * has no node, and the honest encoding of that is an absent field rather than a zero.
   */
  node?: number;
  /** Routable conductor levels the process offers. For a PCB, the finished copper count. */
  conductorLevels?: number;
  /**
   * Via spans the process allows, named the way the process names them: `"through"`, `"blind:1-2"`,
   * `"buried:2-3"`, `"V1"`, `"V2"`. A router or a DRC stage reads these; nothing here interprets them.
   */
  viaStructures?: string[];
  /** Anything else the fab quotes that this repo has no opinion about. Values, never units-by-convention. */
  params?: Record<string, number | string>;
}

/** A cross-section: what the design is physically built out of, top layer first. */
export interface LayerStack {
  id: string;
  /**
   * WHICH KIND OF CROSS-SECTION. The one field a PCB and an IC differ by at this level — it selects the
   * vocabulary of the layer names and the units, and nothing else. Both are the same ordered sequence of
   * (role, thickness, material).
   */
  domain: "pcb" | "ic";
  /** The length unit every `thickness` in this stack is expressed in. A board is mm; a die is µm or nm. */
  units: "mm" | "um" | "nm";
  /** Top of the stack first — the order IS the cross-section. */
  layers: StackLayer[];
  process?: ProcessSpec;
  /**
   * The overall finished thickness, when the document states a total but no per-layer breakdown. This is
   * what a `.kicad_pcb` actually carries (`(general (thickness 1.6))`), and it is kept SEPARATE from the
   * sum of the layers so that "the board is 1.6 mm and I do not know how that is divided up" is a state
   * the model can hold rather than a set of thicknesses somebody invented to make it add up.
   */
  overallThickness?: number;
}

/** Millimetres per unit — the one conversion, so a stage can compare a die stack with a board stack. */
export const UNIT_MM: Readonly<Record<LayerStack["units"], number>> = Object.freeze({
  mm: 1,
  um: 1e-3,
  nm: 1e-6,
});

/** The conductor layers, top first — the planes a `planar` representation can actually sit on. */
export function conductorLayers(stack: LayerStack): StackLayer[] {
  return stack.layers.filter((l) => l.role === "conductor");
}

/** The layer of this name, or undefined. The join between a planar representation and the cross-section. */
export function stackLayer(stack: LayerStack, name: string): StackLayer | undefined {
  return stack.layers.find((l) => l.name === name);
}

/**
 * WHY a stack cannot yet be extruded into a solid. `null` when it can.
 *
 * A named refusal rather than a boolean, because the two failures have different fixes and the whole point
 * of this file is that nobody fills the gap with a plausible number. Both are the ordinary state of a
 * stack derived from a board file, so both have to read as "you have not said yet", not as "broken".
 */
export function unextrudableReason(stack: LayerStack): string | null {
  if (stack.layers.length === 0) {
    return `the ${stack.domain} stack "${stack.id}" declares no layers, so there is no cross-section to extrude`;
  }
  const silent = stack.layers.filter((l) => l.thickness === undefined).map((l) => l.name);
  if (silent.length) {
    return (
      `the ${stack.domain} stack "${stack.id}" states no thickness for ${silent.slice(0, 8).join(", ")}` +
      (silent.length > 8 ? ` (+${silent.length - 8} more)` : "") +
      `. Planar geometry plus a cross-section IS the solid, so a layer with no thickness is a layer this ` +
      `cannot place in Z. This is refused rather than defaulted: a nominal foil thickness is a number a ` +
      `fab house quotes, and one invented here would be believed.`
    );
  }
  return null;
}

/** One layer's placement in Z, in the stack's own units, measured from the BOTTOM of the stack up. */
export interface LayerElevation {
  name: string;
  role: StackLayerRole;
  /** Bottom of this layer. */
  z0: number;
  /** Top of this layer. */
  z1: number;
}

/**
 * Where every layer sits in Z — the missing half of "planar + stack = solid".
 *
 * Throws the named {@link unextrudableReason} when the stack does not state enough, because a caller that
 * gets elevations back has a licence to build geometry with them, and handing back a partial answer is how
 * a solid ends up with invented thicknesses in it.
 */
export function layerElevations(stack: LayerStack): LayerElevation[] {
  const why = unextrudableReason(stack);
  if (why) throw new Error(why);
  // `layers` is top-first, so accumulate from the END to get elevations measured from the bottom up.
  const out: LayerElevation[] = [];
  let z = 0;
  for (let i = stack.layers.length - 1; i >= 0; i--) {
    const l = stack.layers[i]!;
    const t = l.thickness!;
    out.push({ name: l.name, role: l.role, z0: z, z1: z + t });
    z += t;
  }
  return out.reverse();
}

// ── THE DESIGN DATUM ────────────────────────────────────────────────────────────────────────────────
//
// {@link layerElevations} answers "where is every layer in the finished SOLID", measured from the
// bottom of the cross-section. That is the right question for extruding a board into a brep and it is
// the reason it refuses when ANY layer is silent: a solid with an invented ply is a lie about the part.
//
// It is the WRONG question for placing sketch planes, and the difference is not academic. A real
// `.kicad_pcb` stackup states a thickness for its copper, its core and its prepreg — and states none
// for `F.SilkS`, `F.Paste`, `B.Paste` or `B.SilkS`, because a fab does not quote silkscreen ink as a
// ply. Under `layerElevations` every ordinary board therefore refuses, which would make a generator
// built on it dead in the product and its refusal never exercised.
//
// What a designer actually references is the COPPER: the separation between conductors is what the
// fab controls, what the impedance depends on, and what every downstream stage integrates. So the
// datum is the BOTTOM-MOST CONDUCTOR's bottom face, offsets accumulate outward from it, and the only
// thicknesses that must be stated are the ones that lie between two conductors. A silkscreen with no
// thickness is not a defaulted number — it is a number nothing here reads.
//
// This is NOT a second elevation model: `layerElevations` is still the one answer for the solid, and
// nothing below assumes a value it was not given.

/**
 * The layer the design is referenced TO — the bottom-most conductor, or null when the stack has no
 * conductor at all (in which case there is nowhere a trace could live and no datum to state).
 */
function datumConductor(stack: LayerStack): StackLayer | null {
  for (let i = stack.layers.length - 1; i >= 0; i--) {
    const l = stack.layers[i]!;
    if (l.role === "conductor") return l;
  }
  return null;
}

/** One layer's bottom face relative to the datum, in MILLIMETRES. `null` = not derivable. */
export interface DatumElevation {
  name: string;
  role: StackLayerRole;
  /** Position in `stack.layers` — top of the stack first, exactly as the cross-section is written. */
  index: number;
  /**
   * Millimetres from the datum conductor's bottom face to THIS layer's bottom face, positive upward.
   * `null` when a thickness between this layer and the datum is unstated — a gap, never a guess.
   */
  offsetMm: number | null;
}

/**
 * Every layer's bottom face relative to the datum conductor, top first.
 *
 * Never throws: an underivable offset is `null` and {@link undatumableReason} is the question that
 * refuses. Splitting them is what lets a mask layer above the top copper stay silent about its own
 * thickness while every conductor still knows exactly where it is.
 */
export function datumElevations(stack: LayerStack): DatumElevation[] {
  const mm = UNIT_MM[stack.units];
  const out: DatumElevation[] = stack.layers.map((l, index) => ({
    name: l.name,
    role: l.role,
    index,
    offsetMm: null,
  }));
  const datum = datumConductor(stack);
  if (!datum) return out;
  const d = stack.layers.lastIndexOf(datum);
  out[d]!.offsetMm = 0;
  // Upward: layer i sits directly on top of layer i+1, so it needs i+1's thickness.
  for (let i = d - 1; i >= 0; i--) {
    const below = stack.layers[i + 1]!;
    const anchor = out[i + 1]!.offsetMm;
    if (anchor === null || below.thickness === undefined) break;
    out[i]!.offsetMm = anchor + below.thickness * mm;
  }
  // Downward: layer i sits directly under layer i-1, so it needs its OWN thickness.
  for (let i = d + 1; i < stack.layers.length; i++) {
    const anchor = out[i - 1]!.offsetMm;
    const self = stack.layers[i]!;
    if (anchor === null || self.thickness === undefined) break;
    out[i]!.offsetMm = anchor - self.thickness * mm;
  }
  return out;
}

/**
 * WHY a stack cannot place its conductors against the datum. `null` when it can.
 *
 * Named, and it names the LAYER whose silence blocked which conductor — the two facts a person needs
 * to fix it. Refused rather than defaulted for the reason this whole file exists: a nominal foil or
 * prepreg thickness is a number a fab house quotes, and one invented here would be believed.
 */
export function undatumableReason(stack: LayerStack): string | null {
  if (stack.layers.length === 0) {
    return `the ${stack.domain} stack "${stack.id}" declares no layers, so there is no cross-section to place planes against`;
  }
  if (!datumConductor(stack)) {
    return (
      `the ${stack.domain} stack "${stack.id}" declares no conductor layer, so it states no datum and ` +
      `there is nowhere a conductor could live. Planes are generated for conductors and for nothing else.`
    );
  }
  const elevations = datumElevations(stack);
  const blocked = elevations.filter((e) => e.role === "conductor" && e.offsetMm === null);
  if (!blocked.length) return null;
  // The silent layers that actually stand between a conductor and the datum — not every silent layer.
  const d = stack.layers.lastIndexOf(datumConductor(stack)!);
  const lo = Math.min(d, ...blocked.map((b) => b.index));
  const hi = Math.max(d, ...blocked.map((b) => b.index));
  const silent = stack.layers
    .slice(lo, hi + 1)
    .filter((l) => l.thickness === undefined)
    .map((l) => l.name);
  return (
    `the ${stack.domain} stack "${stack.id}" states no thickness for ${silent.join(", ")}, which stands ` +
    `between the datum and ${blocked.map((b) => b.name).join(", ")}. A conductor whose offset from the ` +
    `datum is unknown cannot be given a plane, and this is refused rather than defaulted: a nominal ` +
    `thickness is a number a fab house quotes, and one invented here would be believed.`
  );
}
