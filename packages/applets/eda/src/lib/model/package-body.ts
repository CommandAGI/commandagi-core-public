// Approximate 3D package bodies for footprints. A footprint's copper pads say WHERE a part sits but
// not its 3D volume; this derives a plausible extruded body (an oriented box sitting on the board
// surface) from the pad cluster + a height inferred from the package family in the footprint id/name.
//
// Shared (pure, no DOM) so the Board3D viewer AND the OBJ export render identical component bodies.
// Heights are nominal handbook-ish values — enough to read a populated board at a glance, not a
// mechanical model of any specific part.

import { rotate } from "../core/geometry";
import type { FootprintView } from "./types";

export interface PackageBody {
  /** Body center in board (KiCad, Y-down) coordinates, mm. */
  cx: number;
  cy: number;
  /** Local (unrotated) extents of the body footprint, mm. */
  w: number;
  h: number;
  /** Footprint rotation, degrees (KiCad's: counter-clockwise on the board, so counter-clockwise in the Y-up world too). */
  rotDeg: number;
  /** Extrusion height above the board surface, mm. */
  height: number;
  /** True if the part sits on the top (F.Cu) side, false for bottom (B.Cu). */
  top: boolean;
  /** Suggested body color (0xRRGGBB). */
  color: number;
  /** Visual family used by the board viewer when an exact STEP model is unavailable. */
  kind: "chip" | "ic" | "connector" | "radial" | "led" | "crystal" | "power" | "generic";
  /** PBR hints for the primary package material. */
  roughness: number;
  metalness: number;
  /** Whether the footprint's pads should be represented as visible package leads. */
  leads: boolean;
}

/** Infer an extrusion height (mm) from the footprint id/value and pad technology. */
function inferHeight(id: string, hasThruHole: boolean, maxPadDim: number): number {
  const s = id.toLowerCase();
  if (s.includes("to-220") || s.includes("to220")) return 13;
  if (s.includes("to-92") || s.includes("to92")) return 5;
  if (s.includes("radial") || s.includes("_cp_") || s.includes("electrolytic")) return 11;
  if (s.includes("screwterminal") || s.includes("terminal")) return 10;
  if (s.includes("pinheader") || s.includes("header") || s.includes("conn")) return 8.5;
  if (s.includes("crystal") || s.includes("xtal")) return 3;
  if (s.includes("dip-") || s.includes("_dip")) return 4;
  if (s.includes("soic") || s.includes("_so-") || s.includes("sop")) return 1.75;
  if (s.includes("tssop") || s.includes("msop") || s.includes("ssop")) return 1.1;
  if (s.includes("qfp") || s.includes("lqfp") || s.includes("tqfp")) return 1.4;
  if (s.includes("qfn") || s.includes("dfn")) return 0.9;
  if (s.includes("sot-223") || s.includes("sot223")) return 1.6;
  if (s.includes("sot")) return 1.1;
  if (s.includes("led")) return 0.9;
  // Chip passives — scale with the larger pad dimension (bigger case → taller).
  if (
    /(^|:)(r|c|l|d|cap|res|ind|led)[_-]/.test(s) ||
    /_(0201|0402|0603|0805|1206|1210|2512)/.test(s)
  ) {
    return Math.min(1.2, 0.35 + maxPadDim * 0.25);
  }
  if (hasThruHole) return 6;
  return 1.2;
}

/** Build an approximate package body for a footprint, or null if it has no usable pads. */
export function packageBody(fp: FootprintView): PackageBody | null {
  if (!fp.pads.length) return null;
  const id = `${fp.libId} ${fp.ref} ${fp.value}`;
  const s = id.toLowerCase();
  // Mechanical openings are not components. Rendering the pad cluster as a black box hid the exact
  // feature the user needed to inspect in 3D.
  if (s.includes("mountinghole") || s.includes("mounting_hole") || s.includes("fiducial"))
    return null;

  // Local (unrotated) pad bbox → body extents and center. Transforming that center through the
  // footprint origin keeps asymmetric packages (terminal blocks, SOTs) aligned with their lands.
  let minLx = Infinity,
    minLy = Infinity,
    maxLx = -Infinity,
    maxLy = -Infinity;
  let hasThruHole = false;
  let maxPadDim = 0;
  for (const p of fp.pads) {
    const hw = p.size.w / 2;
    const hh = p.size.h / 2;
    minLx = Math.min(minLx, p.local.x - hw);
    maxLx = Math.max(maxLx, p.local.x + hw);
    minLy = Math.min(minLy, p.local.y - hh);
    maxLy = Math.max(maxLy, p.local.y + hh);
    if (p.padType.includes("thru")) hasThruHole = true;
    maxPadDim = Math.max(maxPadDim, p.size.w, p.size.h);
  }

  const margin = 0.3;
  let w = Math.max(0.4, maxLx - minLx + margin * 2);
  let h = Math.max(0.4, maxLy - minLy + margin * 2);
  const localCx = (minLx + maxLx) / 2;
  const localCy = (minLy + maxLy) / 2;
  // The turn is KiCad's (counter-clockwise on the board, whose Y runs down): the one `rotate` the pads are placed by.
  const centre = rotate({ x: localCx, y: localCy }, fp.rot);
  const cx = fp.at.x + centre.x;
  const cy = fp.at.y + centre.y;

  const height = inferHeight(id, hasThruHole, maxPadDim);
  const top = fp.layer !== "B.Cu";

  let kind: PackageBody["kind"] = "generic";
  let color = 0x17191c;
  let roughness = 0.4;
  let metalness = 0.04;
  let leads = true;

  if (
    /(?:^|[_:\s-])(0201|0402|0603|0805|1206|1210|2512)(?:mm)?(?:$|[_:\s-])/.test(s) ||
    /(?:^|[:\s])(r|c|l|res|cap|ind)[_-]/.test(s)
  ) {
    kind = "chip";
    color = s.includes("led")
      ? 0xe4edf2
      : s.includes("res") || /(?:^|[:\s])r[_-]/.test(s)
        ? 0x282a2c
        : 0xb58d64;
    roughness = 0.48;
    metalness = 0.02;
    // Pads describe the full termination span. The ceramic body sits between the metal end caps.
    if (w >= h) w = Math.max(0.45, w - maxPadDim * 0.55);
    else h = Math.max(0.45, h - maxPadDim * 0.55);
  } else if (s.includes("radial") || s.includes("electrolytic") || s.includes("_cp_")) {
    kind = "radial";
    color = 0x18212b;
    roughness = 0.32;
    metalness = 0.15;
  } else if (s.includes("led")) {
    kind = "led";
    color = 0xd7e7ed;
    roughness = 0.18;
    metalness = 0;
  } else if (s.includes("crystal") || s.includes("xtal")) {
    kind = "crystal";
    color = 0xb9bdc2;
    roughness = 0.26;
    metalness = 0.82;
  } else if (s.includes("header") || s.includes("conn") || s.includes("terminal")) {
    kind = "connector";
    color = s.includes("terminal") ? 0x245f3d : 0x1c1d20;
    roughness = 0.5;
    metalness = 0.02;
  } else if (
    s.includes("to-220") ||
    s.includes("to220") ||
    s.includes("sot-223") ||
    s.includes("sot223")
  ) {
    kind = "power";
    color = 0x151619;
    roughness = 0.38;
    metalness = 0.04;
  } else if (
    s.includes("dip-") ||
    s.includes("_dip") ||
    s.includes("soic") ||
    s.includes("tssop") ||
    s.includes("msop") ||
    s.includes("ssop") ||
    s.includes("qfp") ||
    s.includes("qfn") ||
    s.includes("dfn") ||
    s.includes("sot")
  ) {
    kind = "ic";
    color = 0x15171a;
    roughness = 0.42;
    metalness = 0.03;
  }

  return { cx, cy, w, h, rotDeg: fp.rot, height, top, color, kind, roughness, metalness, leads };
}
