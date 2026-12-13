/**
 * THE BOARD AS A STEP ASSEMBLY (`boardStep`): the board with its holes, and the body of each part, each a named
 * product under the assembly. The text is written by `step-assembly.ts`.
 *
 * Pure: a board view in, text and a report out. The 3D design service reads the text with OpenCascade to draw the
 * board, and a mechanical CAD reads it as an assembly.
 *
 * World coordinates: KiCad's (x, y) is (x, -y), millimetres; the board's bottom face is z = 0 and its top face
 * z = thickness (the frame of `model3d.ts` and the board's 3D view).
 */
import { KICAD_FOLDERS, KICAD_LIBRARY_ADDRESS, kicadModelStem } from "@commandagi/world/kicad-refs.js";
import type { BoardView } from "../model/board-view";
import { boardProfile, toWorld, type BoardProfile } from "../model/board-outline";
import { distSegSeg, pointInPoly, rotate } from "../core/geometry";
import type { FootprintView } from "../model/types";
import { packageBody } from "../model/package-body";
import { footprintModelReferences, type PcbModelReference } from "../model/board-3d-bridge";
import {
  loopPolygon,
  polygonLoop,
  slotLoop,
  stepAssembly,
  type P2,
  type ProfileLoop,
  type ProfileSegment,
  type StepModel,
  type StepPlacement,
  type StepPrism,
} from "./step-assembly";

/** A part's bounding body as a box in the world: its four corners and its heights. */
export function packageWorldBox(fp: FootprintView, topZ: number, botZ: number): { corners: [number, number][]; z0: number; z1: number } | null {
  const body = packageBody(fp);
  if (!body) return null;
  // KiCad turns counter-clockwise on the board (Y down), which is counter-clockwise in the world (Y up) too.
  const theta = (body.rotDeg * Math.PI) / 180;
  const c = Math.cos(theta), s = Math.sin(theta);
  const wx = body.w / 2, wy = body.h / 2;
  const local: [number, number][] = [[-wx, -wy], [wx, -wy], [wx, wy], [-wx, wy]];
  const corners = local.map(([lx, ly]): [number, number] => [body.cx + lx * c - ly * s, -body.cy + lx * s + ly * c]);
  return { corners, z0: body.top ? topZ : botZ - body.height, z1: body.top ? topZ + body.height : botZ };
}

// ── the parts' 3D models ──────────────────────────────────────────────────────────────────────────────────────────

/** A footprint's `(model …)` form, by the one reader of it: the path as written, and where KiCad puts the model. */
type ModelForm = PcbModelReference;
const modelForms = footprintModelReferences;

/**
 * The files a model path may be, by their paths from the board's file. KiCad names a model under a variable
 * (`${KICAD8_3DMODEL_DIR}/Resistor_SMD.3dshapes/R_0805_2012Metric.wrl`) and often by its mesh; the STEP file is beside
 * the mesh under the same name. So the variable is left out (the `.3dshapes` folder is beside the board, as a
 * `.pretty` folder is) and a mesh's name is tried as `.step`, then `.stp`. A path that leaves the board's folder
 * (absolute, or through `..`) names no file here.
 */
export function modelFileCandidates(path: string): string[] {
  const local = path
    .trim()
    .replace(/\\/g, "/")
    .replace(/^(?:\$\{[^}]*\}|\$\([^)]*\))\/+/, "");
  if (!local || local.startsWith("/") || /^[A-Za-z]:/.test(local) || local.split("/").includes("..")) return [];
  if (/\.(?:step|stp)$/i.test(local)) return [local];
  const stem = local.replace(/\.[A-Za-z0-9]+$/, "");
  return [`${stem}.step`, `${stem}.stp`];
}

/**
 * Where a model of KiCad's own library is on the platform, by its address. A footprint of KiCad's libraries names its
 * model under KiCad's model-library variable (`${KICAD10_3DMODEL_DIR}/…`); the platform ships that library at one
 * address (docs/cad-seed.md § KiCad's libraries), as STEP. A model the design names another way has no file there.
 */
export function modelLibraryCandidates(path: string): string[] {
  const stem = kicadModelStem(path.replace(/\\/g, "/"));
  return stem ? [`${KICAD_LIBRARY_ADDRESS}/${KICAD_FOLDERS.model}/${stem}.step`] : [];
}

/** Where a model is looked for, in order: beside the board (a copy the design holds), then the shipped KiCad library. */
const modelCandidates = (path: string): string[] => [...modelFileCandidates(path), ...modelLibraryCandidates(path)];

/**
 * What a host reads before it makes the STEP: for each model the board's footprints name, the files it may be, in
 * the order they are looked for. A candidate is a path from the board's file, or the address of a file of the shipped
 * KiCad model library. A host reads a model's candidates in order and stops at the first that is there, so a model
 * the design holds a copy of asks the library nothing.
 */
export function boardModelFiles(doc: BoardView): string[][] {
  const out = new Map<string, string[]>();
  for (const fp of doc.footprints())
    for (const m of modelForms(fp)) {
      const files = modelCandidates(m.source);
      if (files.length) out.set(files.join("\n"), files);
    }
  return [...out.values()];
}

type M4 = number[][];
const mul = (a: M4, b: M4): M4 => a.map((row) => [0, 1, 2, 3].map((j) => row[0]! * b[0]![j]! + row[1]! * b[1]![j]! + row[2]! * b[2]![j]! + row[3]! * b[3]![j]!));
const translation = (x: number, y: number, z: number): M4 => [
  [1, 0, 0, x],
  [0, 1, 0, y],
  [0, 0, 1, z],
  [0, 0, 0, 1],
];
function rotation(axis: "x" | "y" | "z", radians: number): M4 {
  const c = Math.cos(radians), s = Math.sin(radians);
  if (axis === "x") return [[1, 0, 0, 0], [0, c, -s, 0], [0, s, c, 0], [0, 0, 0, 1]];
  if (axis === "y") return [[c, 0, s, 0], [0, 1, 0, 0], [-s, 0, c, 0], [0, 0, 0, 1]];
  return [[c, -s, 0, 0], [s, c, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]];
}

/**
 * Where a footprint's model sits in the world, as KiCad's own STEP export places it: the model's rotation (about X,
 * then Y, then Z, each negated), its offset, the board's thickness for a part on top or a half turn about X for a
 * part on the bottom, the footprint's rotation about Z, then its position.
 */
function modelPlacement(fp: FootprintView, m: ModelForm, thickness: number): StepPlacement {
  const rad = Math.PI / 180;
  const top = fp.layer !== "B.Cu";
  let t = translation(fp.at.x, -fp.at.y, 0);
  t = mul(t, rotation("z", fp.rot * rad));
  if (!top) t = mul(t, rotation("x", Math.PI));
  const { offset, rotationDegrees: turn } = m.transform;
  t = mul(t, translation(offset[0], offset[1], offset[2] + (top ? thickness : 0)));
  t = mul(t, rotation("z", -turn[2] * rad));
  t = mul(t, rotation("y", -turn[1] * rad));
  t = mul(t, rotation("x", -turn[0] * rad));
  return { origin: [t[0]![3]!, t[1]![3]!, t[2]![3]!], axis: [t[0]![2]!, t[1]![2]!, t[2]![2]!], refDirection: [t[0]![0]!, t[1]![0]!, t[2]![0]!] };
}

// ── the holes ─────────────────────────────────────────────────────────────────────────────────────────────────────

/** A hole through the board: a circle, or a slot (its round ends at `centre` ± `half`). */
export interface BoardHole {
  what: string;
  centre: P2;
  half: P2;
  radius: number;
}
const ends = (h: BoardHole): [P2, P2] => [
  { x: h.centre.x - h.half.x, y: h.centre.y - h.half.y },
  { x: h.centre.x + h.half.x, y: h.centre.y + h.half.y },
];

function boardHoles(doc: BoardView, omitted: BoardStepReport["omitted"]): BoardHole[] {
  const holes: BoardHole[] = [];
  for (const fp of doc.footprints())
    for (const pad of fp.pads) {
      if (!pad.drill) continue;
      const w = pad.drill.w, h = pad.drill.h || pad.drill.w;
      if (!(w > 0) || !(h > 0)) continue;
      const across = Math.min(w, h), reach = (Math.max(w, h) - across) / 2;
      // A slot's long side is the drill's wider side, turned as the pad is.
      const axis = toWorld(rotate(w >= h ? { x: 1, y: 0 } : { x: 0, y: 1 }, pad.rot));
      holes.push({ what: `the hole of ${fp.ref} pad ${pad.number || "(no number)"}`, centre: toWorld(pad.at), half: { x: axis.x * reach, y: axis.y * reach }, radius: across / 2 });
    }
  const copper = doc.copperLayers();
  for (const via of doc.vias()) {
    if (!(via.drill > 0)) continue;
    const what = `the via at ${via.at.x}, ${via.at.y}`;
    const through = via.layers.includes("*.Cu") || (via.layers.includes("F.Cu") && via.layers.includes("B.Cu")) || copper.every((l) => via.layers.includes(l));
    if (through) holes.push({ what, centre: toWorld(via.at), half: { x: 0, y: 0 }, radius: via.drill / 2 });
    else omitted.push({ what, reason: "it does not go through the board (a blind or buried via is not cut)" });
  }
  return holes;
}

// ── the assembly ──────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * The board's holes, as every picture of the board reads them: its cutouts and the holes drilled through it. A hole
 * is cut when it is wholly inside the outline, outside every cutout, and clear of every hole before it; the others are
 * named in `omitted`. The STEP assembly and the OBJ mesh both take their holes here, so the two files agree.
 */
export interface BoardHoles {
  /** The cutouts inside the outline, as loops. */
  cutouts: ProfileLoop[];
  /** The drilled holes (a slot for an oval drill) and the vias that go through, as loops. */
  holes: ProfileLoop[];
  omitted: BoardStepReport["omitted"];
}

/** The board's holes, cut as the STEP assembly cuts them (`boardStep`), for any writer that cuts the board. */
export function boardThroughHoles(doc: BoardView): BoardHoles {
  const profile = boardProfile(doc);
  const omitted: BoardStepReport["omitted"] = [...profile.omitted];
  const outline = loopPolygon(profile.outer);
  const cutouts = profile.cutouts.map((c) => loopPolygon(c));
  const clearOf = (h: BoardHole, ring: readonly P2[]) => ring.every((p, i) => distSegSeg(...ends(h), p, ring[(i + 1) % ring.length]!) > h.radius + 1e-6);
  const cut: BoardHole[] = [];
  for (const h of boardHoles(doc, omitted)) {
    const over = cut.find((o) => distSegSeg(...ends(h), ...ends(o)) <= h.radius + o.radius + 1e-6);
    if (!pointInPoly(h.centre, outline) || !clearOf(h, outline)) omitted.push({ what: h.what, reason: "it is not wholly inside the board's outline" });
    else if (cutouts.some((c) => pointInPoly(h.centre, c) || !clearOf(h, c))) omitted.push({ what: h.what, reason: "it is in a cutout of the outline, or crosses its edge" });
    else if (over) omitted.push({ what: h.what, reason: `it overlaps ${over.what}` });
    else cut.push(h);
  }
  return { cutouts: profile.cutouts, holes: cut.map((h) => slotLoop(h.centre, h.half, h.radius)), omitted };
}

export interface BoardStepOptions {
  /** The assembly's name: the board file's name without its extension. Absent: "Board assembly". */
  name?: string;
  /**
   * The STEP text of a footprint's 3D model, by its path from the board's file or its address in the shipped KiCad
   * model library (`boardModelFiles` lists what a board names); null when there is no such file. Absent: every part
   * is a bounding body.
   */
  model?: (path: string) => string | null;
}

/** What the STEP holds, and what it does not: a body is the part's own model, or a bounding body that says so. */
export interface BoardStepReport {
  outline: BoardProfile["source"];
  /** The holes through the board: the cutouts of the outline, the drilled pads, and the vias that go through. */
  holes: number;
  bodies: {
    ref: string;
    /** The occurrence's name in the file: the reference, or `<reference> (bounding body)`. */
    name: string;
    shape: "model" | "bounding body";
    /** The model's file (`shape: "model"`): its path from the board's file, or its address in the shipped KiCad library. */
    file?: string;
    /** Why it is a bounding body and not the part's model. */
    reason?: string;
  }[];
  /** What the board has and the file leaves out, each with the reason. */
  omitted: { what: string; reason: string }[];
}

/**
 * THE BOARD AS A STEP ASSEMBLY.
 *
 * - The board (`Board`) is its Edge.Cuts outline (an arc is an arc) from z = 0 to z = thickness, with a hole through
 *   it for each cutout, each drilled pad (a slot for an oval drill) and each via that goes through. A round hole is a
 *   true cylinder. The copper, the mask and the silkscreen are not in the file.
 * - A part whose footprint names a 3D model (`(model …)`) that `opts.model` reads as STEP is that model, placed as
 *   KiCad places it, under the part's reference. Every other part with pads is a box around its pads with a nominal
 *   height (`packageBody`), named `<reference> (bounding body)`: it shows where the part is, not its shape.
 * - `report` says which is which, with the reason, and names what the file leaves out (a hole that crosses the edge
 *   or another hole, a blind via, an Edge.Cuts drawing that closes no loop).
 */
export function boardStep(doc: BoardView, opts: BoardStepOptions = {}): { text: string; report: BoardStepReport } {
  const thickness = doc.thickness > 0 ? doc.thickness : 1.6;
  const name = opts.name ?? "Board assembly";
  const profile = boardProfile(doc);
  const through = boardThroughHoles(doc);
  const omitted: BoardStepReport["omitted"] = through.omitted;
  const board: StepPrism = { name: "Board", outer: profile.outer, holes: [...through.cutouts, ...through.holes], z0: 0, z1: thickness };

  /** The model of a part as it would be placed, or the reason it has none. */
  const modelOf = (fp: FootprintView): { file: string; model: StepModel } | { reason: string } => {
    const named = modelForms(fp);
    if (!named.length) return { reason: "its footprint names no 3D model" };
    if (!opts.model) return { reason: `its model ${named[0]!.source} was not read here` };
    const unscaled = named.filter((form) => form.transform.scale.every((s) => Math.abs(s - 1) <= 1e-9));
    for (const form of unscaled)
      for (const file of modelCandidates(form.source)) {
        const text = opts.model(file);
        if (text != null) return { file, model: { name: fp.ref, text, placement: modelPlacement(fp, form, thickness) } };
      }
    if (!unscaled.length) return { reason: `its model ${named[0]!.source} is scaled, and a placement in STEP does not scale` };
    const tried = unscaled.flatMap((form) => modelCandidates(form.source));
    return { reason: tried.length ? `its model was not found (${tried.join(", ")})` : `its model ${named[0]!.source} is not a path from the board's file` };
  };

  const prisms: StepPrism[] = [board];
  const bodies: BoardStepReport["bodies"] = [];
  const bounding = (fp: FootprintView, reason: string) => {
    const box = packageWorldBox(fp, thickness, 0);
    if (!box) return void omitted.push({ what: `the body of ${fp.ref}`, reason: `${reason}, and it has no pads to bound` });
    const title = `${fp.ref} (bounding body)`;
    prisms.push({ name: title, outer: polygonLoop(box.corners.map(([x, y]) => ({ x, y }))), holes: [], z0: box.z0, z1: box.z1 });
    bodies.push({ ref: fp.ref, name: title, shape: "bounding body", reason });
  };
  const asked: { fp: FootprintView; file: string; model: StepModel }[] = [];
  for (const fp of doc.footprints()) {
    const found = modelOf(fp);
    if ("reason" in found) bounding(fp, found.reason);
    else asked.push({ fp, ...found });
  }
  // A model the writer cannot place (not a STEP file, no one root product) is a bounding body, with that reason.
  const placeable = asked.filter(({ fp, file, model }) => {
    const refusal = stepAssembly(name, [], [model]).refused[0];
    if (refusal) bounding(fp, `its model ${file} cannot be placed: ${refusal.reason}`);
    else bodies.push({ ref: fp.ref, name: fp.ref, shape: "model", file });
    return !refusal;
  });
  const made = stepAssembly(name, prisms, placeable.map((p) => p.model));
  return { text: made.text, report: { outline: profile.source, holes: board.holes.length, bodies, omitted } };
}
