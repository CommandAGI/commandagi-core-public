// Client for the fabrication engines. Three engines, chosen by an operation's `engine`:
//   • slicer  — additive FDM print       → POST /platform/v1/fab/slice → deployments/workloads/kernels/slicer (PrusaSlicer), STL in
//   • cam     — 3D subtractive (drill/mill) → POST /platform/v1/fab/cam → deployments/workloads/functions/cam-eval (FreeCAD Path), STEP in
//   • planar  — 2D cutting (laser/plasma/waterjet) → generated IN-BROWSER from the selected face/edges
//               (see planarCam.ts), no server: a 2D cut is just "trace this outline with the beam on".
// The slicer + cam engines are server-side and env-gated (a GPL engine is fine there, network-served);
// the planar engine is first-party + client-only, so it always works.

import type { PlanarCutParams } from "./planarCam";

export type FabMethod = "additive" | "subtractive" | "cutting";
export type FabEngine = "slicer" | "cam" | "planar";

/** A named machine/material/strategy config the UI offers for an operation. */
export interface FabProfile {
  id: string;
  label: string;
  machine: string;
  material?: string;
  /** Planar (client-side) cut parameters — present only on `planar`-engine profiles. */
  cut?: PlanarCutParams;
}

/** A producible fabrication operation — its engine, the geometry it needs, and its profiles. */
export interface FabOperation {
  id: string;
  label: string;
  method: FabMethod;
  engine: FabEngine;
  /** Grouping in the selector. */
  group: "Print" | "Drill" | "Mill" | "Cut";
  /** What the target contributes: a mesh (STL, slicer), exact B-rep (STEP, cam), or the current
   *  face/edge SELECTION (planar). */
  geometry: "stl" | "step" | "selection";
  /** Button verb. */
  verb: string;
  profiles: FabProfile[];
}

const P = (feed: number, passes: number, power: number, safeZ = 5): PlanarCutParams => ({
  feed,
  passes,
  power,
  safeZ,
});

// One flat list; the panel groups by `group`. Planar (Cut) ops act on the selected face/edges.
export const FAB_OPERATIONS: FabOperation[] = [
  {
    id: "print",
    label: "3D print (FDM)",
    method: "additive",
    engine: "slicer",
    group: "Print",
    geometry: "stl",
    verb: "Slice",
    profiles: [
      {
        id: "fdm_pla_0.20_draft",
        label: "PLA · 0.20mm draft",
        machine: "Generic FDM",
        material: "PLA",
      },
      {
        id: "fdm_pla_0.12_fine",
        label: "PLA · 0.12mm fine",
        machine: "Generic FDM",
        material: "PLA",
      },
      { id: "fdm_petg_0.20", label: "PETG · 0.20mm", machine: "Generic FDM", material: "PETG" },
    ],
  },
  {
    id: "drill",
    label: "CNC drill",
    method: "subtractive",
    engine: "cam",
    group: "Drill",
    geometry: "step",
    verb: "Drill",
    profiles: [
      {
        id: "drill_std",
        label: "Standard through-holes",
        machine: "3-axis mill",
        material: "Aluminium",
      },
      {
        id: "drill_peck",
        label: "Peck (deep holes)",
        machine: "3-axis mill",
        material: "Aluminium",
      },
    ],
  },
  {
    id: "mill_face",
    label: "Mill — face",
    method: "subtractive",
    engine: "cam",
    group: "Mill",
    geometry: "step",
    verb: "Mill",
    profiles: [
      {
        id: "face_alu",
        label: "Facing · aluminium",
        machine: "3-axis mill",
        material: "Aluminium",
      },
      { id: "face_wood", label: "Facing · wood/MDF", machine: "3-axis router", material: "Wood" },
    ],
  },
  {
    id: "mill_pocket",
    label: "Mill — pocket",
    method: "subtractive",
    engine: "cam",
    group: "Mill",
    geometry: "step",
    verb: "Mill",
    profiles: [
      {
        id: "pocket_alu",
        label: "Pocket · aluminium",
        machine: "3-axis mill",
        material: "Aluminium",
      },
      { id: "pocket_wood", label: "Pocket · wood/MDF", machine: "3-axis router", material: "Wood" },
    ],
  },
  {
    id: "mill_contour",
    label: "Mill — contour/profile",
    method: "subtractive",
    engine: "cam",
    group: "Mill",
    geometry: "step",
    verb: "Mill",
    profiles: [
      {
        id: "contour_alu",
        label: "Profile · aluminium",
        machine: "3-axis mill",
        material: "Aluminium",
      },
      {
        id: "contour_wood",
        label: "Profile · wood/MDF",
        machine: "3-axis router",
        material: "Wood",
      },
    ],
  },
  {
    id: "mill_helix",
    label: "Mill — helix/bore",
    method: "subtractive",
    engine: "cam",
    group: "Mill",
    geometry: "step",
    verb: "Bore",
    profiles: [
      {
        id: "helix_alu",
        label: "Bore · aluminium",
        machine: "3-axis mill",
        material: "Aluminium",
      },
      { id: "helix_wood", label: "Bore · wood/MDF", machine: "3-axis router", material: "Wood" },
    ],
  },
  {
    id: "mill_adaptive",
    label: "Mill — adaptive clearing",
    method: "subtractive",
    engine: "cam",
    group: "Mill",
    geometry: "step",
    verb: "Rough",
    profiles: [
      {
        id: "adaptive_alu",
        label: "Adaptive · aluminium",
        machine: "3-axis mill",
        material: "Aluminium",
      },
      {
        id: "adaptive_wood",
        label: "Adaptive · wood/MDF",
        machine: "3-axis router",
        material: "Wood",
      },
    ],
  },
  {
    id: "engrave",
    label: "CNC engrave (V-bit)",
    method: "subtractive",
    engine: "cam",
    group: "Mill",
    geometry: "step",
    verb: "Engrave",
    profiles: [
      {
        id: "engrave_wood",
        label: "Engrave · wood/MDF",
        machine: "3-axis router",
        material: "Wood",
      },
      {
        id: "engrave_alu",
        label: "Engrave · aluminium",
        machine: "3-axis mill",
        material: "Aluminium",
      },
    ],
  },
  {
    id: "chamfer",
    label: "CNC chamfer / deburr",
    method: "subtractive",
    engine: "cam",
    group: "Mill",
    geometry: "step",
    verb: "Chamfer",
    profiles: [
      {
        id: "chamfer_alu",
        label: "Chamfer · aluminium",
        machine: "3-axis mill",
        material: "Aluminium",
      },
      {
        id: "chamfer_wood",
        label: "Chamfer · wood/MDF",
        machine: "3-axis router",
        material: "Wood",
      },
    ],
  },
  {
    id: "laser",
    label: "Laser cut",
    method: "cutting",
    engine: "planar",
    group: "Cut",
    geometry: "selection",
    verb: "Cut",
    profiles: [
      {
        id: "laser_3mm_ply",
        label: "3mm plywood",
        machine: "CO₂ laser",
        material: "Plywood",
        cut: P(900, 2, 90),
      },
      {
        id: "laser_1mm_acrylic",
        label: "1mm acrylic",
        machine: "CO₂ laser",
        material: "Acrylic",
        cut: P(700, 1, 70),
      },
    ],
  },
  {
    id: "plasma",
    label: "Plasma cut",
    method: "cutting",
    engine: "planar",
    group: "Cut",
    geometry: "selection",
    verb: "Cut",
    profiles: [
      {
        id: "plasma_2mm_steel",
        label: "2mm steel",
        machine: "Plasma",
        material: "Steel",
        cut: P(1800, 1, 100, 8),
      },
      {
        id: "plasma_6mm_steel",
        label: "6mm steel",
        machine: "Plasma",
        material: "Steel",
        cut: P(1000, 1, 100, 8),
      },
    ],
  },
  {
    id: "waterjet",
    label: "Waterjet cut",
    method: "cutting",
    engine: "planar",
    group: "Cut",
    geometry: "selection",
    verb: "Cut",
    profiles: [
      {
        id: "waterjet_10mm",
        label: "10mm (metal/stone)",
        machine: "Waterjet",
        material: "Metal",
        cut: P(300, 1, 100),
      },
      {
        id: "waterjet_25mm",
        label: "25mm (thick)",
        machine: "Waterjet",
        material: "Metal",
        cut: P(120, 1, 100),
      },
    ],
  },
];

export function operationById(id: string): FabOperation | undefined {
  return FAB_OPERATIONS.find((o) => o.id === id);
}

export interface FabResult {
  ok: boolean;
  gcode?: string;
  error?: string;
  /** Marks the env-gated 503 (SLICER_URL / CAM_URL unset) so the UI can explain. */
  notConfigured?: boolean;
}

/** The API worker's /fab/* response: JSON in every case (the gcode rides in the body, not raw text). */
type FabEdgeResponse =
  | { status: "ok"; gcode: string; lines: number; unvalidated?: boolean }
  | { status: "unconfigured"; detail?: string }
  | { status: "failed"; reason: string }
  | { error: string };

/** Run a SERVER-engine op (slicer/cam): geometry bytes (STL/STEP) + profile → G-code. Planar ops never
 *  call this — they're generated client-side (see planarCam.ts + the panel). */
export async function runFabrication(
  op: FabOperation,
  geometry: Uint8Array | string,
  profileId: string,
  /** Which CONTROLLER the G-code is for (grbl, linuxcnc, mach3_mach4, …). Omit and the engine applies
   *  its own default; naming one here is what lets two people on different machines share this app.
   *  The api worker refuses an id it does not know, by name — see deployments/platform/cloudflare/api-worker/src/cam-params.ts. */
  post?: string,
): Promise<FabResult> {
  const route =
    op.engine === "slicer"
      ? `/platform/v1/fab/slice?profile=${encodeURIComponent(profileId)}`
      : `/platform/v1/fab/cam?op=${encodeURIComponent(op.id)}&profile=${encodeURIComponent(profileId)}` +
        (post ? `&post=${encodeURIComponent(post)}` : "");
  const contentType = op.geometry === "stl" ? "model/stl" : "application/step";
  const body = typeof geometry === "string" ? geometry : geometry.slice().buffer;
  try {
    const res = await fetch(route, {
      method: "POST",
      headers: { "content-type": contentType },
      body,
    });
    const j = (await res.json().catch(() => null)) as FabEdgeResponse | null;
    if (j && "status" in j && j.status === "unconfigured") {
      return {
        ok: false,
        notConfigured: true,
        error: j.detail ?? "This fabrication engine isn't configured yet.",
      };
    }
    if (!res.ok || !j || !("status" in j) || j.status !== "ok") {
      const detail =
        j && ("status" in j ? (j.status === "failed" ? j.reason : undefined) : j.error);
      return { ok: false, error: detail ?? `${op.verb} failed (HTTP ${res.status}).` };
    }
    if (!j.gcode.trim()) return { ok: false, error: "The engine returned empty G-code." };
    return { ok: true, gcode: j.gcode };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "Fabrication request failed." };
  }
}
