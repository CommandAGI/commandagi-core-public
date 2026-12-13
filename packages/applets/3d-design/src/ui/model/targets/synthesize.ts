// @ts-nocheck — verbatim cad-x engine/UI; predates our stricter tsconfig (noUncheckedIndexedAccess/noImplicitOverride). Preserve as-is per port rules.
import type { Kernel } from "../../kernel";
import { V, type Vec3 } from "../../kernel/geom";
import { newId } from "@commandagi/3d-core/ids";
import { addFeature, newDocument, BASE_PLANE_IDS } from "@commandagi/3d-core/document";
import type { ThreeDDocument, Feature, TopoRef } from "@commandagi/3d-core/types";
import { rebuild } from "../rebuild";
import { captureEdgeRef, captureFaceRef } from "../topology";
import { rectangleSketch, circleGridSketch, circleSketch } from "../sketch/builders";
import { solveScalar } from "./optimize";
import type { Goal, SynthesisReport, TargetSpec } from "./spec";

interface SynthState {
  doc: ThreeDDocument;
  /** The base solid feature whose dimension we can tune for quantitative goals. */
  baseFeature: string | null;
  /** Footprint of the base solid for placing hole patterns, in mm. */
  footprint: { width: number; height: number; thickness: number };
  report: SynthesisReport;
}

/**
 * Construct a feature graph that satisfies a TargetSpec. Constructive goals
 * (plate, bolt pattern, pocket…) append features directly. Conditions that need
 * geometry that doesn't exist yet (fillet the vertical edges, remove the top
 * face) are resolved *dynamically*: we rebuild the partial model, inspect the
 * B-rep, capture topology references, then append the dependent feature.
 * Quantitative goals (volume, mass, bounding box) drive a closed-loop optimizer
 * that tunes a free parameter against kernel measurements.
 */
export function synthesize(
  spec: TargetSpec,
  kernel: Kernel,
): { doc: ThreeDDocument; report: SynthesisReport } {
  const state: SynthState = {
    doc: newDocument(spec.name ?? "Synthesized Part"),
    baseFeature: null,
    footprint: { width: 0, height: 0, thickness: 0 },
    report: { steps: [], measurements: [], optimizedParameters: [], warnings: [] },
  };

  // 1. Seed solid first.
  const seed = spec.goals.find(
    (g) => g.kind === "plate" || g.kind === "block" || g.kind === "cylinder",
  );
  if (seed) applySeed(state, seed);
  else {
    // Default to a plate if a footprint can be inferred, else warn.
    state.report.warnings.push("No base shape goal; defaulting to a 50×50×10 plate.");
    applySeed(state, { kind: "plate", width: 50, height: 50, thickness: 10 });
  }

  // 2. Constructive material-removal / interface goals.
  for (const g of spec.goals) {
    if (g.kind === "boltPattern") applyBoltPattern(state, g);
    else if (g.kind === "centralBore") applyCentralBore(state, g);
    else if (g.kind === "pocket") applyPocket(state, g);
  }

  // 3. Dynamic conditions that need existing geometry.
  for (const g of spec.goals) {
    if (g.kind === "filletVerticalEdges") applyFilletVerticalEdges(state, g, kernel);
    else if (g.kind === "shell") applyShell(state, g, kernel);
  }

  // 4. Quantitative conditions — optimize a free parameter.
  for (const g of spec.goals) {
    if (g.kind === "targetVolume")
      optimizeVolume(state, g.value, g.tolerance ?? g.value * 0.01, kernel);
    else if (g.kind === "targetMass")
      optimizeVolume(
        state,
        g.value / g.density,
        (g.tolerance ?? g.value * 0.01) / g.density,
        kernel,
        `mass=${g.value}`,
      );
    else if (g.kind === "targetBoundingBox") applyTargetBoundingBox(state, g.size);
  }

  return { doc: state.doc, report: state.report };
}

function push(state: SynthState, feature: Feature, msg: string, goal: Goal["kind"]): void {
  state.doc = addFeature(state.doc, feature);
  state.report.steps.push({ goal, message: msg });
}

function applySeed(
  state: SynthState,
  g: Extract<Goal, { kind: "plate" | "block" | "cylinder" }>,
): void {
  if (g.kind === "plate") {
    const sketchId = newId("feat");
    push(
      state,
      {
        id: sketchId,
        name: "Base Profile",
        type: "sketch",
        plane: { type: "datum", plane: BASE_PLANE_IDS.XY },
        sketch: rectangleSketch(g.width, g.height, true),
      },
      `Base profile rectangle ${g.width}×${g.height} mm on XY`,
      "plate",
    );
    const extrudeId = newId("feat");
    push(
      state,
      {
        id: extrudeId,
        name: "Base Plate",
        type: "extrude",
        profile: { sketch: sketchId },
        distance: g.thickness,
        operation: "new",
      },
      `Extrude base plate ${g.thickness} mm`,
      "plate",
    );
    state.baseFeature = extrudeId;
    state.footprint = { width: g.width, height: g.height, thickness: g.thickness };
  } else if (g.kind === "block") {
    const id = newId("feat");
    push(
      state,
      {
        id,
        name: "Block",
        type: "box",
        center: [0, 0, g.size[2] / 2],
        size: g.size,
        operation: "new",
      },
      `Block ${g.size.join("×")} mm`,
      "block",
    );
    state.baseFeature = id;
    state.footprint = { width: g.size[0], height: g.size[1], thickness: g.size[2] };
  } else {
    const id = newId("feat");
    push(
      state,
      {
        id,
        name: "Cylinder",
        type: "cylinder",
        center: [0, 0, 0],
        axis: [0, 0, 1],
        radius: g.diameter / 2,
        height: g.height,
        operation: "new",
      },
      `Cylinder Ø${g.diameter} × ${g.height} mm`,
      "cylinder",
    );
    state.baseFeature = id;
    state.footprint = { width: g.diameter, height: g.diameter, thickness: g.height };
  }
}

function applyBoltPattern(state: SynthState, g: Extract<Goal, { kind: "boltPattern" }>): void {
  const centers: [number, number][] = [];
  const gx = (g.cols - 1) * g.spacingX;
  const gy = (g.rows - 1) * g.spacingY;
  for (let r = 0; r < g.rows; r++) {
    for (let c = 0; c < g.cols; c++) {
      centers.push([-gx / 2 + c * g.spacingX, -gy / 2 + r * g.spacingY]);
    }
  }
  const sketchId = newId("feat");
  push(
    state,
    {
      id: sketchId,
      name: "Bolt Pattern",
      type: "sketch",
      plane: { type: "datum", plane: BASE_PLANE_IDS.XY },
      sketch: circleGridSketch(centers, g.holeDiameter / 2),
    },
    `${g.cols}×${g.rows} bolt pattern Ø${g.holeDiameter} mm, ${g.spacingX}×${g.spacingY} spacing`,
    "boltPattern",
  );
  const depth = g.depth ?? state.footprint.thickness + 2;
  push(
    state,
    {
      id: newId("feat"),
      name: "Bolt Holes",
      type: "extrude",
      profile: { sketch: sketchId },
      distance: depth,
      operation: "cut",
    },
    `Cut bolt holes ${g.depth ? `${g.depth} mm deep` : "through-all"}`,
    "boltPattern",
  );
}

function applyCentralBore(state: SynthState, g: Extract<Goal, { kind: "centralBore" }>): void {
  const sketchId = newId("feat");
  push(
    state,
    {
      id: sketchId,
      name: "Central Bore",
      type: "sketch",
      plane: { type: "datum", plane: BASE_PLANE_IDS.XY },
      sketch: circleSketch(0, 0, g.diameter / 2),
    },
    `Central bore Ø${g.diameter} mm`,
    "centralBore",
  );
  push(
    state,
    {
      id: newId("feat"),
      name: "Bore Cut",
      type: "extrude",
      profile: { sketch: sketchId },
      distance: g.depth ?? state.footprint.thickness + 2,
      operation: "cut",
    },
    "Cut central bore",
    "centralBore",
  );
}

function applyPocket(state: SynthState, g: Extract<Goal, { kind: "pocket" }>): void {
  // Pocket cut downward from the top face via a datum plane at the top.
  const datumId = newId("feat");
  push(
    state,
    {
      id: datumId,
      name: "Top Datum",
      type: "datumPlane",
      base: BASE_PLANE_IDS.XY,
      offset: state.footprint.thickness,
    },
    "Top datum plane",
    "pocket",
  );
  const sketchId = newId("feat");
  push(
    state,
    {
      id: sketchId,
      name: "Pocket Profile",
      type: "sketch",
      plane: { type: "datum", plane: datumId },
      sketch: rectangleSketch(g.width, g.height, true),
    },
    `Pocket profile ${g.width}×${g.height} mm`,
    "pocket",
  );
  push(
    state,
    {
      id: newId("feat"),
      name: "Pocket",
      type: "extrude",
      profile: { sketch: sketchId },
      distance: g.depth,
      reverse: true,
      operation: "cut",
    },
    `Cut pocket ${g.depth} mm deep`,
    "pocket",
  );
}

function applyFilletVerticalEdges(
  state: SynthState,
  g: Extract<Goal, { kind: "filletVerticalEdges" }>,
  kernel: Kernel,
): void {
  const r = rebuild(state.doc, kernel);
  const refs: TopoRef[] = [];
  for (const body of r.bodies) {
    for (const e of r.occ.getEdges(body.shape)) {
      try {
        const verts = r.occ.getVertices(e);
        if (verts.length < 2) continue;
        const a = r.occ.vertexPosition(verts[0]);
        const b = r.occ.vertexPosition(verts[verts.length - 1]);
        const dir = V.normalize(V.sub(b, a));
        // Vertical edges run along Z.
        if (Math.abs(dir[2]) > 0.95 && V.dist(a, b) > 1e-3) {
          refs.push(captureEdgeRef(r.occ, e, undefined, "vertical edge"));
        }
      } catch {
        /* skip */
      }
    }
  }
  if (refs.length === 0) {
    state.report.warnings.push("Fillet condition: no vertical edges found.");
    return;
  }
  push(
    state,
    { id: newId("feat"), name: "Edge Fillet", type: "fillet", edges: refs, radius: g.radius },
    `Fillet ${refs.length} vertical edges R${g.radius} mm`,
    "filletVerticalEdges",
  );
}

function applyShell(state: SynthState, g: Extract<Goal, { kind: "shell" }>, kernel: Kernel): void {
  const r = rebuild(state.doc, kernel);
  let topRef: TopoRef | null = null;
  let topZ = -Infinity;
  for (const body of r.bodies) {
    for (const f of r.occ.getFaces(body.shape)) {
      const n = r.occ.faceNormal(f);
      const c = r.occ.faceCenter(f);
      if (n[2] > 0.9 && c[2] > topZ) {
        topZ = c[2];
        topRef = captureFaceRef(r.occ, f, undefined, "top face");
      }
    }
  }
  if (!topRef) {
    state.report.warnings.push("Shell condition: no top face found.");
    return;
  }
  push(
    state,
    { id: newId("feat"), name: "Shell", type: "shell", faces: [topRef], thickness: g.thickness },
    `Shell, remove top face, wall ${g.thickness} mm`,
    "shell",
  );
}

function measureVolume(doc: ThreeDDocument, kernel: Kernel): number {
  const r = rebuild(doc, kernel);
  let vol = 0;
  for (const b of r.bodies) {
    try {
      vol += r.occ.getVolume(b.shape);
    } catch {
      /* ignore */
    }
  }
  return vol;
}

function optimizeVolume(
  state: SynthState,
  targetVolume: number,
  tol: number,
  kernel: Kernel,
  label = `volume=${targetVolume}`,
): void {
  const baseId = state.baseFeature;
  if (!baseId) {
    state.report.warnings.push("Volume target: no base feature to tune.");
    return;
  }
  const base = state.doc.features[baseId];
  if (!base) return;

  // Tune the natural free dimension of the base solid (thickness/height/Z size).
  const setThickness = (t: number) => {
    if (base.type === "extrude") state.doc.features[baseId] = { ...base, distance: t };
    else if (base.type === "box")
      state.doc.features[baseId] = {
        ...base,
        center: [base.center[0], base.center[1], t / 2],
        size: [base.size[0], base.size[1], t],
      };
    else if (base.type === "cylinder") state.doc.features[baseId] = { ...base, height: t };
    state.footprint.thickness = t;
  };

  const f = (t: number): number => {
    setThickness(t);
    return measureVolume(state.doc, kernel);
  };

  const res = solveScalar(f, targetVolume, {
    lo: 0.5,
    hi: Math.max(state.footprint.thickness * 4, 100),
    tolerance: tol,
  });
  setThickness(res.x);
  state.report.optimizedParameters.push({ name: "base thickness", value: round(res.x) });
  state.report.measurements.push({
    label,
    target: targetVolume,
    achieved: round(res.achieved),
    satisfied: Math.abs(res.achieved - targetVolume) <= tol,
  });
}

function applyTargetBoundingBox(state: SynthState, size: Vec3): void {
  const baseId = state.baseFeature;
  if (!baseId) return;
  const base = state.doc.features[baseId];
  if (base?.type === "box") {
    state.doc.features[baseId] = { ...base, center: [0, 0, size[2] / 2], size };
  } else if (base?.type === "extrude") {
    // Resize the base profile sketch + thickness.
    const sketchFeatId = base.profile.sketch;
    const sk = state.doc.features[sketchFeatId];
    if (sk?.type === "sketch") {
      state.doc.features[sketchFeatId] = { ...sk, sketch: rectangleSketch(size[0], size[1], true) };
    }
    state.doc.features[baseId] = { ...base, distance: size[2] };
  }
  state.footprint = { width: size[0], height: size[1], thickness: size[2] };
  state.report.steps.push({
    goal: "targetBoundingBox",
    message: `Set bounding box to ${size.join("×")} mm`,
  });
}

function round(x: number): number {
  return Math.round(x * 1000) / 1000;
}
