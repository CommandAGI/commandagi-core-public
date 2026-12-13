"use client";
/**
 * THE DRAWING SHEETS OF THE OPEN DOCUMENT, as any surface shows them (the workbench's Drawing tab, VibeCAD's Drawing
 * workspace): the sheet drawn from the page's own rebuild by the pure renderer, its edits written into the code as
 * `<sheet>`, its export written in the page (SVG, PDF, DXF: the picture is the file, and no sign-in is needed), and
 * the annotations a person places by clicking the drawing itself (`pickOnSheet`): each is stored on the model's edges,
 * so its value follows the model (docs/engineering.md § engineering drawings).
 */
import { useMemo, useState } from "react";
import type { DrawingSheet, DrawingTitle } from "@commandagi/3d-core/drawing-sheet";
import { fitScale, renderSheet, type SheetScene, type SheetView } from "@commandagi/3d-core/drawing-render";
import { sheetFile, sheetSvg, type SheetFormat } from "@commandagi/3d-core/drawing-output";
import { pickOnSheet, type SheetPick } from "@commandagi/3d-core/drawing-pick";
import { withMass } from "@commandagi/3d-core/engineering";
import type { Anchor, Annotation, GdtCharacteristic } from "@commandagi/3d-core/annotations";
import type { BodyObservation } from "@commandagi/3d-core/observation";
import { newId } from "@commandagi/3d-core/ids";
import type { TopoRef } from "@commandagi/3d-core/types";
import { useDocumentStore } from "../store/context";
import { observeRebuild } from "../model/observe";
import { useSearchPathMaterials } from "./useSearchPathMaterials";
import type { ThreeDHost } from "./host";

/** What a surface lays its sheet controls out from: the papers, the standard scales and the fitting scale. */
export { fitScale, ISO_SCALES, SHEET_SIZES } from "@commandagi/3d-core/drawing-render";

type V3 = [number, number, number];

/** An id the list does not use yet: `base`, else `base2`, `base3` … */
export const freeId = (base: string, used: readonly string[]) => {
  let id = base;
  for (let n = 2; used.includes(id); n++) id = `${base}${n}`;
  return id;
};

/** A new sheet's declaration: three views round the front view, first angle, on A4 unless another paper is asked. */
export function draftSheet(id: string, opts: { size?: DrawingSheet["size"]; title?: DrawingTitle; views?: DrawingSheet["views"] } = {}): DrawingSheet {
  return {
    id,
    size: opts.size ?? "A4",
    scale: 1,
    projection: "first-angle",
    views: opts.views ?? [
      { id: "front", view: "front" },
      { id: "top", view: "top" },
      { id: "right", view: "right" },
    ],
    hiddenLines: true,
    holeCallouts: true,
    overallDimensions: true,
    ...(opts.title && Object.keys(opts.title).length ? { title: opts.title } : {}),
  };
}

/** The document's sheets, the chosen one drawn from the page's rebuild, and what edits and writes them. */
export function useDrawingSheets(host: Pick<ThreeDHost, "fileName" | "onExport">, control?: { chosen: string | null; choose: (id: string | null) => void; enabled?: boolean }) {
  const useStore = useDocumentStore();
  const doc = useStore((s) => s.doc);
  const rebuildResult = useStore((s) => s.rebuildResult);
  const rebuilding = useStore((s) => s.rebuilding);
  const commitDoc = useStore((s) => s.commitDoc);
  const sheets = doc.drawings ?? [];
  // The chosen sheet: this hook's own, or the caller's when two parts of a surface show one sheet (a ribbon, a stage).
  const own = useState<string | null>(null);
  const [chosen, setChosen] = control ? [control.chosen, control.choose] : own;
  const sheet = sheets.find((s) => s.id === chosen) ?? sheets[0];

  // What the sheet is drawn from: the rebuild the view shows, observed as the 3D service observes it, with the
  // materials tables along the document's search path (the title block's material and mass).
  const materials = useSearchPathMaterials(doc.id);
  // The rebuild is observed once per rebuild, never on an edit alone: between an edit and its rebuild the kernel is
  // busy with the next build, and a page kernel's synchronous query of the previous one then waits on it (the page
  // froze when a parameter changed with a sheet open). The document the sheet reads is the one now.
  const observed = useMemo(() => {
    if (!rebuildResult || rebuilding || control?.enabled === false) return null;
    try {
      const now = useStore.getState().doc;
      const observation = withMass(now, observeRebuild(rebuildResult, now.id, ""), materials);
      const meshes = rebuildResult.meshes.map((m) => ({ id: m.id, positions: m.mesh.positions, indices: m.mesh.indices }));
      return { observation, meshes };
    } catch {
      return null;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rebuildResult, rebuilding, materials, control?.enabled]);
  const input = useMemo(() => (observed ? { doc, ...observed, materials } : null), [doc, observed, materials]);
  const drawn = useMemo((): { scene: SheetScene; svgs: string[] } | { error: string } | null => {
    if (!sheet || !input) return null;
    try {
      const scene = renderSheet({ sheet, ...input });
      // A hole table too long for the sheet goes on further sheets (`continued`): each is drawn, in order.
      return { scene, svgs: [scene, ...(scene.continued ?? [])].map(sheetSvg) };
    } catch (e) {
      return { error: e instanceof Error ? e.message : String(e) };
    }
  }, [sheet, input]);

  const writeSheet = (next: DrawingSheet | null, tag?: string, of: DrawingSheet | undefined = sheet) => {
    if (!of) return;
    const now = useStore.getState().doc;
    const list = now.drawings ?? [];
    commitDoc({ ...now, drawings: list.flatMap((s) => (s.id !== of.id ? [s] : next ? [next] : [])) }, tag);
  };
  /** A new sheet at the largest standard scale that fits its paper. */
  const newSheet = (opts: Parameters<typeof draftSheet>[1] = {}) => {
    const now = useStore.getState().doc;
    const list = now.drawings ?? [];
    const draft = draftSheet(freeId("sheet", list.map((s) => s.id)), opts);
    const scale = input ? fitScale({ sheet: draft, ...input }) : 1;
    commitDoc({ ...now, drawings: [...list, { ...draft, scale }] }, "new drawing sheet");
    setChosen(draft.id);
    return draft.id;
  };
  const fit = (of: DrawingSheet | undefined = sheet) => {
    if (!of || !input) return;
    writeSheet({ ...of, scale: fitScale({ sheet: of, ...input }) }, `sheet:${of.id}:scale`, of);
  };

  const stem = host.fileName.replace(/\.3d\.(?:[jt]sx|py|rs)$/i, "").replace(/\.[^.]+$/, "") || host.fileName;
  /**
   * The sheet as a file, written in the page from the picture shown: `<stem> <sheet>.<ext>`. A PDF holds every sheet
   * of a long hole table as a page; an SVG or a DXF writes each further sheet as a file of its own.
   */
  const exportSheet = async (format: SheetFormat) => {
    if (!sheet || !drawn || !("scene" in drawn)) throw new Error("The sheet is drawn when the part is rebuilt.");
    const file = sheetFile(drawn.scene, format);
    const name = `${stem} ${sheet.id}.${file.extension}`;
    await host.onExport(file.bytes ?? file.text ?? "", name, file.mime);
    const count = 1 + (file.continued?.length ?? 0);
    for (const [i, more] of (file.continued ?? []).entries()) await host.onExport(more, `${stem} ${sheet.id} (${i + 2} of ${count}).${file.extension}`, file.mime);
    return name;
  };
  /** Print the sheet at its paper size: each sheet a page, from a frame of the page's own. */
  const printSheet = () => {
    if (!sheet || !drawn || !("scene" in drawn)) return;
    const { width, height } = drawn.scene;
    const frame = document.createElement("iframe");
    frame.setAttribute("aria-hidden", "true");
    frame.style.cssText = "position:fixed;width:0;height:0;border:0;right:0;bottom:0";
    document.body.append(frame);
    const page = frame.contentDocument!;
    page.open();
    page.write(
      `<!doctype html><title>${stem} ${sheet.id}</title><style>@page{size:${width}mm ${height}mm;margin:0}html,body{margin:0}svg{display:block;width:${width}mm;height:${height}mm;page-break-after:always}</style>${drawn.svgs.join("")}`,
    );
    page.close();
    const done = () => setTimeout(() => frame.remove(), 1000);
    frame.contentWindow!.addEventListener("afterprint", done);
    frame.contentWindow!.focus();
    frame.contentWindow!.print();
  };

  return { doc, sheets, sheet, choose: setChosen, input, drawn, writeSheet, newSheet, fit, exportSheet, printSheet, stem };
}

// ── annotations placed on the drawing ───────────────────────────────────────────────────────────────────────────

/** What a click on the drawing adds: a dimension, a bolt circle, a note or a feature control frame. */
export type SheetTool = "linear" | "aligned" | "diameter" | "radius" | "angle" | "boltCircle" | "note" | "gdt";

/** How many clicks each tool takes, and what each click must name. */
export const SHEET_TOOL_PICKS: Record<SheetTool, readonly ("edge" | "edgeOrCorner" | "round" | "straight")[]> = {
  linear: ["edgeOrCorner", "edgeOrCorner"],
  aligned: ["edgeOrCorner", "edgeOrCorner"],
  diameter: ["round"],
  radius: ["round"],
  angle: ["straight", "straight"],
  boltCircle: ["round", "round"],
  note: ["edgeOrCorner"],
  gdt: ["edgeOrCorner"],
};

/** A click on the drawing that named something: the sheet point and what is there. */
export interface SheetClick {
  at: [number, number];
  pick: SheetPick;
}

/** What a click names, for a tool's step: the pick, or the sentence that says why it is not usable. */
export function clickOnSheet(scene: SheetScene, bodies: readonly BodyObservation[], at: [number, number], want: (typeof SHEET_TOOL_PICKS)[SheetTool][number]): SheetClick | string {
  const pick = pickOnSheet(scene, bodies, at, 2.5, want === "edgeOrCorner" ? undefined : "edge");
  if (!pick) return "Click on a line of a view.";
  const edge = pick.kind === "edge" ? bodies.find((b) => b.id === pick.bodyId)?.edges.find((e) => e.index === pick.index) : undefined;
  if (want === "round" && edge?.curve?.type !== "circle") return "Click on a circle or an arc.";
  if (want === "straight" && edge?.curve?.type !== "line") return "Click on a straight line.";
  return { at, pick };
}

const sub = (a: readonly number[], b: readonly number[]): V3 => [a[0]! - b[0]!, a[1]! - b[1]!, a[2]! - b[2]!];
const dotOf = (a: readonly number[], b: readonly number[]) => a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!;
const round4 = (v: readonly number[]) => v.map((c) => Number(c.toFixed(4))) as V3;

/** The model axis a direction runs along, when it runs along one. */
const axisOf = (d: readonly number[]) => (["x", "y", "z"] as const).find((_, k) => Math.abs(Math.abs(d[k]!) - 1) < 1e-6);

export interface SheetAnnotationContext {
  scene: SheetScene;
  bodies: readonly BodyObservation[];
  /** The editor's reference of a body's edge (`store.edgeRef`): what a dimension is stored on. */
  edgeRef: (sel: { bodyId: string; edgeIndex: number }) => TopoRef | null;
  /** A note's text. */
  text?: string;
  /** A frame's characteristic, tolerance and datums. */
  frame?: { characteristic: GdtCharacteristic; tolerance: number; diameterZone?: boolean; datums?: string[] };
}

/**
 * The annotation a tool's clicks make, stored on the model (edges, corners, a round edge's centre), or why the clicks
 * make none. Linear is horizontal or vertical on the sheet, as the two clicks lie; aligned is the true distance.
 */
export function sheetAnnotation(tool: SheetTool, clicks: readonly SheetClick[], ctx: SheetAnnotationContext): Annotation | string {
  const body = (p: SheetPick) => ctx.bodies.find((b) => b.id === p.bodyId);
  const anchorOf = (p: SheetPick): Anchor | null => {
    const b = body(p);
    if (!b) return null;
    if (p.kind === "vertex") {
      const v = b.vertices.find((x) => x.index === p.index);
      return v ? { type: "topo", ref: { kind: "vertex", feature: b.featureIds.at(-1), signature: { point: round4(v.position) } } } : null;
    }
    const ref = ctx.edgeRef({ bodyId: p.bodyId, edgeIndex: p.index });
    return ref ? { type: "topo", ref } : null;
  };
  const anchors = clicks.map((c) => anchorOf(c.pick));
  if (anchors.some((a) => !a)) return "The part changed while you clicked: click again.";
  const [a, b] = anchors as Anchor[];
  const view = (c: SheetClick): SheetView => ctx.scene.views.find((v) => v.id === c.pick.view)!;
  const id = newId("ann");
  switch (tool) {
    case "linear": {
      // Across or up the view, as the clicks lie on the sheet; the model axis that is.
      const v = view(clicks[0]!);
      const dx = Math.abs(clicks[1]!.at[0] - clicks[0]!.at[0]), dy = Math.abs(clicks[1]!.at[1] - clicks[0]!.at[1]);
      const axis = axisOf(dx >= dy ? v.basis.right : v.basis.up);
      if (!axis) return "This view is not square to the model: use Aligned here, or dimension in an orthographic view.";
      return { id, type: "linearDimension", a: a!, b: b!, axis };
    }
    case "aligned":
      return { id, type: "linearDimension", a: a!, b: b! };
    case "diameter":
    case "radius":
      return { id, type: "radialDimension", measure: tool, center: a! };
    case "boltCircle":
      // From the centre of the first circle (the bore, the hub) to the centre of the second (a hole of the pattern).
      return { id, type: "radialDimension", measure: "diameter", center: { type: "group", kind: "centre", of: [a!] }, rim: { type: "group", kind: "centre", of: [b!] } };
    case "angle": {
      const lines = clicks.map((c) => body(c.pick)!.edges.find((e) => e.index === c.pick.index)!.curve as { type: "line"; start: V3; end: V3 });
      // The vertex where the two lines meet (nearest points of the two), and on each line the end away from it.
      const [l1, l2] = lines as unknown as [{ start: V3; end: V3 }, { start: V3; end: V3 }];
      const d1 = sub(l1.end, l1.start), d2 = sub(l2.end, l2.start), r = sub(l1.start, l2.start);
      const aa = dotOf(d1, d1), bb = dotOf(d1, d2), cc = dotOf(d2, d2), dd = dotOf(d1, r), ee = dotOf(d2, r);
      const den = aa * cc - bb * bb;
      if (Math.abs(den) < 1e-9 * aa * cc) return "The two lines are parallel: they make no angle.";
      const s = (bb * ee - cc * dd) / den;
      const vertex = round4([l1.start[0] + d1[0] * s, l1.start[1] + d1[1] * s, l1.start[2] + d1[2] * s]);
      const far = (l: { start: V3; end: V3 }) => round4(Math.hypot(...sub(l.start, vertex)) > Math.hypot(...sub(l.end, vertex)) ? l.start : l.end);
      return { id, type: "angularDimension", vertex: { type: "point", at: vertex }, a: { type: "point", at: far(l1) }, b: { type: "point", at: far(l2) } };
    }
    case "note":
      if (!ctx.text?.trim()) return "Type the note's text first.";
      return { id, type: "note", text: ctx.text.trim(), anchor: a! };
    case "gdt": {
      const f = ctx.frame;
      if (!f || !(f.tolerance > 0)) return "Give the frame's tolerance first.";
      return {
        id,
        type: "featureControlFrame",
        characteristic: f.characteristic,
        tolerance: f.tolerance,
        ...(f.diameterZone ? { diameterZone: true } : {}),
        ...(f.datums?.length ? { datums: f.datums.map((letter) => ({ letter })) } : {}),
        anchor: a!,
      };
    }
  }
}

