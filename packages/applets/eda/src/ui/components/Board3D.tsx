"use client";

import { Ghost } from "lucide-react";
import { useCallback, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { ExternalPartRef, ThreeDDocument } from "@commandagi/3d-core/types";
import { createPcbModelResolver } from "../lib/pcb-model-resolver";
import type { EditorSurfaceProps } from "@commandagi/appkit-ui/contract";
import { ThreeDScene, type ThreeDSceneProps } from "@commandagi/app-3d-design/ui/ThreeDScene";
import { DerivedOverlayPanel } from "@commandagi/app-3d-design/ui/DerivedOverlayPanel";
import { DerivedAnnotationLayer } from "@commandagi/3d-core/derived-annotations";
import type { OpGraph } from "@commandagi/document/graph";
import { RATSNEST_PRODUCER_ID, RatsnestOverlay, type RatsnestDiff } from "../../model/ratsnest";
import RatsnestPanel from "./RatsnestPanel";
import ThermalPanel from "./ThermalPanel";
import { ratsnestView } from "../lib/ratsnest-view";
import { BoardThermalOverlay, THERMAL_PRODUCER_ID } from "../../model/board-thermal-overlay";
import {
  benchFromBoard,
  defaultSupplyEntry,
  electrodesForPart,
  powerPinsOf,
  thermalView,
  type BoardBench,
  type ProjectedBoard,
  type ThermalView,
} from "../lib/thermal-view";
import { simulateBoard } from "../../lib/engine/board-simulation";
import { readParts } from "../../model/circuit";
import type { ProjectBundle, RefFileMeta, RefScope } from "@commandagi/document/references";
import { useTranslations } from "../../messages";
import { projectPcbToThreeD } from "../../lib/model/board-3d-bridge";
import { pcbLayerRows, setLayerVisible } from "../../model/layer-planes";
import { conductorLayers } from "../../model/layer-stack";
import { documentPads, type Pad } from "@commandagi/3d-core/terminals";
import { documentPlane } from "@commandagi/3d-core/datum-planes";
import { planePoint } from "@commandagi/3d-core/field-overlay";
import { ghostedBodyMeta } from "@commandagi/3d-core/ghost";
import { planarMates, setPlanarMateParams } from "@commandagi/3d-core/planar-mate";
import {
  IPC7351B_NOMINAL_COURTYARD_EXCESS_MM,
  optimizePlanarPlacement,
} from "../../model/planar-autoplace";
import { graphWithMates, pcbModeView } from "../lib/pcb-mode-view";
import { pcbDragCommit, pcbDragSurface } from "../lib/pcb-drag";
import PcbLayerList from "./PcbLayerList";
import PcbModePanel from "./PcbModePanel";

import { literals } from "@commandagi/document/graph";
/**
 * A standard epoxy moulding compound, W/(m·K). Published range 0.6-1.0; 0.8 is the middle of it.
 *
 * It is a fact about the PART and the board document carries none, so it is stated HERE — at the
 * surface, where a reader can see the number the picture was drawn with — rather than defaulted inside
 * the model, which refuses a body whose material nobody stated.
 */
const EPOXY_MOULDING_COMPOUND = {
  thermalConductivity: 0.8,
  source: "epoxy moulding compound, 0.6-1.0 W/(m·K)",
} as const;

export interface BoardTheme {
  board: string;
}

// The object's own keys ("green-hasl", "green-enig", …) double as i18n key SUFFIXES, resolved at the
// render site below via the literal template `t(`themes.${key}`)` — matching app-draw/src/ui/modes.ts's
// TOOLS `toolKey` pattern, so check-catalog-freshness.mjs's static resolver can still see the "themes.*"
// wildcard. There is no baked-in English `label` field here on purpose; the display label always comes
// from the catalog.
export const BOARD_THEMES: Record<string, BoardTheme> = {
  "green-hasl": { board: "#1d653d" },
  "green-enig": { board: "#155b38" },
  "red-enig": { board: "#8a2024" },
  "blue-hasl": { board: "#153b7e" },
  "black-enig": { board: "#141519" },
  "purple-enig": { board: "#4b2468" },
  "white-hasl": { board: "#d7d5cf" },
};

interface Props {
  fileId?: string;
  observeThreeD?: EditorSurfaceProps["observeThreeD"];
  /**
   * THE CIRCUIT whose board this shows: the projection's source, and the intent half of the ratsnest
   * (the difference between its schematic intent and its binding graph is what surface (c) draws).
   */
  circuit: OpGraph;
  name?: string;
  readSibling?: (name: string) => Promise<ArrayBuffer | null>;
  readFileById?: (id: string) => Promise<ArrayBuffer | null>;
  resolveProject?: () => Promise<ProjectBundle>;
  listFiles?: (scope: RefScope, pathPrefix?: string) => Promise<RefFileMeta[]>;
  canEdit?: boolean;
  /**
   * SAVE THE CIRCUIT — the door that makes PCB mode a MODE rather than a computation.
   *
   * This embed re-derives its `ThreeDDocument` from the circuit on every render, so a mate parameter
   * written into that derived document alone is discarded on the next keystroke. The answer is to
   * write the parameter back where the board lives: `graphWithMates` turns every held mate's
   * (u, v, θ) into the part's placement, the editor saves the circuit through the same door
   * `PcbEditor` saves through, and the next projection re-derives pads, bodies and traces from it.
   *
   * Absent means read-only, which is a real state (a board with no editing rights, an embed).
   */
  onSave?: (graph: OpGraph) => void | Promise<void>;
  /**
   * Why the code cannot say the document a placement gesture would make, or null — refused here, before the save, so
   * that a refusal does not remount the board views and throw away the 2D board's history (as `PcbEditor`'s `admit`).
   */
  admit?: (graph: OpGraph) => string | null;
  /**
   * (d) — THE OPERATING CONDITION a thermal run is OF.
   *
   * Absent means "nobody has asked for a thermal picture", which is a real state and not a refusal: a
   * board carries no supply, no load and no ambient, so a default here would make every heat map a
   * picture of numbers nobody chose. `ThermalControl` below is where a person states them.
   */
  bench?: BoardBench;
  /** The shell's left dock target, when hosted (hosts the PCB layer list instead of floating over the 3D view). */
  leftTarget?: HTMLElement | null;
  /** The shell's right dock target, when hosted (hosts PCB mode, thermal controls, and derived overlays). */
  rightTarget?: HTMLElement | null;
}

/**
 * EDA's 3D tab is an embedded, read-only 3D scene. EDA only projects PCB-domain
 * geometry and footprint references; the 3D app owns importing, linking, tessellation,
 * materials, lighting, camera interaction, and rendering.
 */
export default function Board3D({
  fileId,
  observeThreeD,
  circuit,
  name = "PCB assembly",
  readSibling,
  readFileById,
  resolveProject,
  listFiles,
  canEdit = false,
  onSave,
  admit,
  bench,
  leftTarget,
  rightTarget,
}: Props) {
  const t = useTranslations("editors.eda.board3d");
  const [themeKey, setThemeKey] = useState("green-hasl");
  const theme = BOARD_THEMES[themeKey] ?? BOARD_THEMES["green-hasl"]!;
  const document = circuit;
  const projection = useMemo(
    () => projectPcbToThreeD(document, { name, boardColor: theme.board }),
    [name, document, theme.board],
  );
  // The eye is a VIEW preference of THIS embed. It is held here rather than written into the
  // projection, because the projection is re-derived from the circuit on every edit and a
  // preference stored in a derived document would be lost the moment anything changed.
  const [hiddenLayers, setHiddenLayers] = useState<readonly string[]>([]);
  // GHOSTING IS A RENDER MODE — the same component bodies, drawn translucent so the copper under
  // them is readable. There is no ghost geometry and no ghost feature: `ghostedBodyMeta` transforms
  // the resolved body-meta map and never sees a document, so it cannot touch geometry, and it writes
  // `visible` nowhere, because a ghost you cannot see is a hide. Like the layer eye above it, this
  // is a view preference of THIS embed rather than a document edit — the projection is re-derived
  // from the circuit on every keystroke and a preference stored in a derived document is lost.
  const [ghostComponents, setGhostComponents] = useState(false);

  /**
   * PCB MODE — "Add Planes", then hold every footprint on the plane it is drawn on.
   *
   * This is W7's mode, and this embed is the one surface in the product that holds both halves of it:
   * a `LayerStack` and a `ThreeDDocument`. Without it `enterPcbMode` was a function only tests
   * called, `planarMateOf(doc, …)` was null on every document the product could produce, and the
   * board's own components sat in the scene held by nothing.
   *
   * `projection.layers.planeOptions` rather than a literal `{ base: "plane_xy", datumOffsetMm: 0 }`:
   * the anchor is arithmetic off the mesh path's board thickness and guessing it would regenerate
   * every layer plane a board thickness away from the copper tagged onto the same layer — and look
   * right. Entering the mode is idempotent, so running it on a document the projection already
   * generated planes for changes nothing but the mates and the bands.
   *
   * A REFUSAL IS SHOWN, NOT SWALLOWED. `enterPcbMode` throws when a mate cannot be derived at all;
   * that sentence is the whole value of it, and this returns it rather than silently rendering an
   * unheld board — the failure `RatsnestPanel`'s own `catch` was rewritten to stop.
   */
  const pcbMode = useMemo(() => pcbModeView(projection), [projection]);

  /**
   * THE JOIN BACK TO THE PARTS, declared by the projection rather than recomputed here.
   *
   * `PcbThreeDComponent.placementId` is the placement feature a footprint became, and `footprintId`
   * is the part it came from. A write-back that re-derived the feature id would be a second account
   * of one relation.
   */
  const placementOf = useMemo(() => {
    const out = new Map<string, string>();
    const labels = new Map<string, string>();
    for (const component of projection.components) {
      if (!component.placementId) continue;
      out.set(component.placementId, component.footprintId);
      labels.set(component.placementId, component.footprintRef || component.footprintId);
    }
    return { part: out, label: labels };
  }, [projection]);

  /** Every held component's three parameters, read off the mate rather than off the placement. */
  const mateParams = useMemo(() => {
    const out = new Map<string, { u: number; v: number; rotationDeg: number; plane: string }>();
    if (!pcbMode.doc) return out;
    for (const mate of planarMates(pcbMode.doc)) {
      out.set(mate.component, {
        u: mate.u,
        v: mate.v,
        rotationDeg: mate.rotationDeg,
        plane: mate.plane,
      });
    }
    return out;
  }, [pcbMode.doc]);

  const [placementStatus, setPlacementStatus] = useState<{
    kind: "ok" | "error";
    message: string;
  } | null>(null);

  /**
   * ONE DOOR FOR EVERY PLACEMENT GESTURE, and it ends in a SAVE.
   *
   * A gesture produces a new HELD document, never a placement write — `setPlanarMateParams` and
   * `optimizePlanarPlacement` are the only two writers, and both re-derive the pose so the pads, the
   * component's model bodies and any trace pinned to a pad follow. The result is then written back
   * into the circuit, because this embed's document is derived and would otherwise discard it.
   */
  /**
   * SAVE THE CIRCUIT A GESTURE PRODUCED, and say synchronously whether the save STARTED.
   *
   * The boolean is what the 3D drag needs and the numeric fields do not: the viewport holds a preview
   * of the moved bodies and has to decide, at pointer-up, whether to leave it standing (a repaint is
   * coming) or put it back (nothing was written). `await`ing first would answer that a frame late, by
   * which time the preview has either flickered or told a lie.
   */
  const saveBoard = useCallback(
    (graph: OpGraph, describe: () => string): boolean => {
      if (!onSave) return false;
      // Refused here, before the save: a refused save would remount the board views on the document as it is, and the
      // 2D board's own history would go with the remount. `false` puts the drag's preview back.
      const refusal = admit?.(graph);
      if (refusal) {
        setPlacementStatus({ kind: "error", message: refusal });
        return false;
      }
      void Promise.resolve(onSave(graph))
        .then(() => setPlacementStatus({ kind: "ok", message: describe() }))
        .catch((error: unknown) =>
          setPlacementStatus({
            kind: "error",
            message: error instanceof Error ? error.message : String(error),
          }),
        );
      return true;
    },
    [onSave, admit],
  );

  const commitMates = useCallback(
    (next: ThreeDDocument, describe: (moved: number) => string): boolean => {
      if (!onSave) return false;
      try {
        const graph = graphWithMates(circuit, next, placementOf.part);
        return saveBoard(graph, () => describe(planarMates(next).length));
      } catch (error) {
        setPlacementStatus({
          kind: "error",
          message: error instanceof Error ? error.message : String(error),
        });
        return false;
      }
    },
    [onSave, placementOf, saveBoard, circuit],
  );

  const moveComponent = useCallback(
    (component: string, params: { u: number; v: number; rotationDeg: number }) => {
      if (!pcbMode.doc) return;
      try {
        commitMates(setPlanarMateParams(pcbMode.doc, component, params), () =>
          t("pcbMode.status.moved", {
            name: placementOf.label.get(component) ?? component,
          }),
        );
      } catch (error) {
        setPlacementStatus({
          kind: "error",
          message: error instanceof Error ? error.message : String(error),
        });
      }
    },
    [commitMates, pcbMode.doc, placementOf, t],
  );

  const autoplaceOn = useCallback(
    (plane: string) => {
      if (!pcbMode.doc) return;
      try {
        const outline = projection.boardBounds;
        const run = optimizePlanarPlacement(pcbMode.doc, {
          plane,
          board: outline,
          // The fab's component-to-component clearance. Stated, never invented — see
          // `footprintCourtyard`, which refuses a missing one rather than defaulting it.
          courtyardClearanceMm: IPC7351B_NOMINAL_COURTYARD_EXCESS_MM,
        });
        commitMates(run.doc, () =>
          t("pcbMode.status.autoplaced", {
            count: run.moves.length,
            percent: Math.round(run.improvement * 100),
          }),
        );
      } catch (error) {
        setPlacementStatus({
          kind: "error",
          message: error instanceof Error ? error.message : String(error),
        });
      }
    },
    [commitMates, pcbMode.doc, projection.boardBounds, t],
  );

  /* ── W7/W8 CLAUSE 3 — THE 3D-VIEWPORT DRAG ─────────────────────────────────────────────────────── */

  /**
   * WHICH BODIES THE VIEWPORT MAY DRAG, AND ON WHICH PLANE — `ui/lib/pcb-drag.ts`, where a test can
   * call it. Armed only when this embed can actually write: a drag that moved a picture and saved
   * nothing is worse than a viewport that only orbits.
   *
   * `pcbMode.doc` rather than `sceneDocument`: the mates and the layer planes are the same in both,
   * and the commit must be taken from the document the mode holds rather than from one carrying this
   * embed's own view preferences (the layer eyes, the ghost).
   */
  const dragSurface = useMemo(
    () => pcbDragSurface(canEdit && onSave ? pcbMode.doc : null, projection.components),
    [canEdit, onSave, pcbMode.doc, projection.components],
  );

  /**
   * THE COMMIT — the one place a pointer gesture becomes a mate parameter and then bytes.
   *
   * The boolean answers the viewport's only question: was this accepted, so the preview it is holding
   * can stand until the repaint arrives? A refusal returns `false`, the bodies go back where they
   * were, and the sentence goes to the panel — the component does NOT sit where no document put it.
   */
  const commitDrag = useCallback(
    (component: string, translation: [number, number, number]): boolean => {
      if (!pcbMode.doc) return false;
      try {
        const result = pcbDragCommit({
          doc: pcbMode.doc,
          graph: circuit,
          component,
          translation,
          placementOf: placementOf.part,
        });
        return saveBoard(result.graph, () =>
          t("pcbMode.status.dragged", {
            name: placementOf.label.get(component) ?? component,
            u: result.u.toFixed(3),
            v: result.v.toFixed(3),
            points: result.movedPoints,
          }),
        );
      } catch (error) {
        setPlacementStatus({
          kind: "error",
          message: error instanceof Error ? error.message : String(error),
        });
        return false;
      }
    },
    [pcbMode.doc, placementOf, saveBoard, t, circuit],
  );

  const planarDrag = useMemo(
    () =>
      dragSurface.targets.size > 0
        ? { targetOf: dragSurface.targetOf, onCommit: commitDrag }
        : undefined,
    [commitDrag, dragSurface],
  );

  const sceneDocument = useMemo(() => {
    let doc = pcbMode.doc ?? projection.document;
    const stack = projection.layers.stack;
    if (stack && !projection.layers.refusal) {
      for (const row of pcbLayerRows(stack, doc.semanticVisibility)) {
        doc = setLayerVisible(doc, stack, row.name, !hiddenLayers.includes(row.name));
      }
    }
    if (ghostComponents) {
      // A LINKED part's body id IS its feature id — `rebuild.ts` tessellates it "into a FIRST-CLASS
      // body whose id === feature.id" — so no lineage lookup is needed or wanted here. A procedural
      // fallback is a generated solid rather than the real part and is left alone.
      const bodies = projection.components
        .filter((component) => component.representation === "linked")
        .flatMap((component) => component.featureIds);
      if (bodies.length)
        doc = { ...doc, bodyMeta: ghostedBodyMeta(doc.bodyMeta ?? {}, { bodies }) };
    }
    return doc;
  }, [ghostComponents, hiddenLayers, pcbMode, projection]);
  const toggleLayer = useCallback((layer: string, visible: boolean) => {
    setHiddenLayers((current) =>
      visible ? current.filter((name) => name !== layer) : [...current, layer],
    );
  }, []);

  // ── (c) THE RATSNEST, LIVE ────────────────────────────────────────────────────────────────────────
  //
  // The layer and the overlay live in refs for the same reason the store holds them one level up:
  // they are SESSION state, and putting them in the projected document would put them in a value
  // that is rebuilt from the circuit on every keystroke. They survive a re-render; the annotations
  // they hold do not survive an edit to either document, which is the whole point.
  const layerRef = useRef<DerivedAnnotationLayer | null>(null);
  layerRef.current ??= new DerivedAnnotationLayer();
  const ratsnestRef = useRef<RatsnestOverlay | null>(null);
  ratsnestRef.current ??= new RatsnestOverlay(layerRef.current);

  /**
   * THE LAST DIFF, because `refresh` returns one only when it RECOMPUTED.
   *
   * A refresh that finds nothing moved returns `diff: null` — correctly, since recomputing to say the
   * same thing is the cache this design removes — but the panel must keep saying what the design says
   * across renders that changed nothing. The ref holds the last COMPUTED answer and is cleared by a
   * refusal, so it can never show a diff for a document that no longer produces one.
   */
  const diffRef = useRef<RatsnestDiff | null>(null);

  // WHICH PRODUCERS ARE DRAWN. A view preference of this embed, like the layer eyes and the ghost
  // toggle above it — never a document edit, because the projection is rebuilt on every keystroke.
  const [hiddenProducers, setHiddenProducers] = useState<readonly string[]>([]);

  // RECOMPUTED ON EVERY CHANGE OF EITHER DOCUMENT, and by the diff rather than by a refresh button:
  // `refresh` republishes only when W11 reports the 3D half stale, when `circuitSubstance` says the
  // schematic moved, or when the producer's own input set changed. A crosshair therefore appears when
  // a net is unrouted and is gone on the render after the trace binds.
  const derived = useMemo(() => {
    // THE VIEW ITSELF IS `ui/lib/ratsnest-view.ts`, not this closure. Everything that decides whether
    // a crosshair or a refusal reaches a user — the diff carried across a render that recomputed
    // nothing, and the refusal's own sentence surviving the catch — lives there because a React
    // component cannot be driven by a test in this package and that function can. Both halves had
    // already been wrong once (the diff discarded outright, the catch a bare `catch {}`), and both
    // were repaired here with nothing watching.
    const view = ratsnestView({
      overlay: ratsnestRef.current!,
      layer: layerRef.current!,
      circuit,
      doc: sceneDocument,
      lastDiff: diffRef.current,
    });
    diffRef.current = view.diff;
    return view;
  }, [circuit, sceneDocument]);

  // ── (d) THE THERMAL OVERLAY ───────────────────────────────────────────────────────────────────────
  //
  // The same shape as the ratsnest above it and for the same reasons: the layer and the overlay are
  // SESSION state held in refs (a derived annotation has no home in the document and must not acquire
  // one), the decision-making lives in `ui/lib/thermal-view.ts` where a test can call it, and a
  // REFUSAL is rendered rather than swallowed — on a real four-layer board the coupled solve refuses
  // at the grid today, and a surface that drew nothing there would report "no heat" about a board
  // nobody has solved.
  // THE OPERATING CONDITION IS TYPED IN, and it starts ABSENT. A board carries no supply, no load and
  // no ambient, so a default here would make every heat map a picture of numbers nobody chose — and a
  // coupled electrothermal fixed point is not free either. `null` means "nobody has asked", which is a
  // real state that the panel renders as silence rather than as a refusal.
  const [heat, setHeat] = useState<{
    ref: string;
    supplyV: number;
    outputV: number;
    loadMa: number;
  } | null>(null);
  const thermalRef = useRef<BoardThermalOverlay | null>(null);
  thermalRef.current ??= new BoardThermalOverlay(layerRef.current!);
  /**
   * The electrodes, DERIVED from the part the user named rather than placed by hand.
   *
   * The coupled family refuses fewer than two distinct potentials, and on this board the two that are
   * known exactly are the regulator's own input and output pads: it holds one at the supply and the
   * other at its output, which is what a regulator IS. They are read off the projection's pad
   * positions, so they move with the part.
   */
  const projectedBoard = useMemo<ProjectedBoard>(
    () => ({
      document: sceneDocument,
      stack: projection.layers.stack,
      planeIds: projection.layers.planeIds,
      components: projection.components.map((component) => ({
        footprintRef: component.footprintRef,
        featureIds: component.featureIds,
      })),
      boardBounds: projection.boardBounds,
    }),
    [projection, sceneDocument],
  );
  /**
   * THE CONDITION THIS RUN IS OF — the caller's, else the one the control below states.
   *
   * The electrodes are DERIVED from the named part's own DECLARED PIN FUNCTION (`electrodesForPart`,
   * `ui/lib/thermal-view.ts`, where a test can drive it): the pin whose symbol says `power_out` is the
   * output, and the supply is the one `power_in` pin that is not a ground name. Reading them off the
   * projection's pad positions means they move with the placement instead of being coordinates
   * somebody typed. The ambient is 293.15 K — the standard reference condition every datasheet's
   * thermal figure is quoted at, stated here rather than in the model, which has no business having
   * one. A part whose pins do not settle this unambiguously is REFUSED by name rather than guessed at
   * — see `electrodesForPart`'s own docstring for why a pad-id sort was a defect and not merely a
   * simplification.
   */
  /**
   * WHICH COPPER LAYER THE RETURN CURRENT FLOWS IN — the stack's own, by POSITION.
   *
   * The first INNER conductor ply when the board has one, else the far outer ply. Read off the
   * cross-section rather than written as `"In1.Cu"`, so an `ic` stack or a two-layer board answers for
   * itself. It is a required fact of the extraction and it is stated, never guessed at per-track.
   */
  const returnLayer = useMemo(() => {
    const plies = conductorLayers(
      projection.layers.stack ?? { id: "", domain: "pcb", units: "mm", layers: [] },
    );
    return (plies.length > 2 ? plies[1] : plies[plies.length - 1])?.name ?? "";
  }, [projection]);

  const benchOfControl = useMemo<BoardBench | { refusal: string } | undefined>(() => {
    if (!heat) return undefined;
    const component = projection.components.find((c) => c.footprintRef === heat.ref);
    const pads = component?.placementId
      ? documentPads(sceneDocument).filter((pad) => pad.producer === component.placementId)
      : [];
    if (pads.length < 2) return undefined;
    const part = readParts(document).find((p) => p.params.ref === heat.ref);
    const electrodes = electrodesForPart(heat.ref, part, pads);
    if ("refusal" in electrodes) return electrodes;
    // world(pad) has no fallback: a pad whose plane is missing from this rebuild is a REFUSAL, never a
    // point silently plotted from the pad's own (u,v) as though it were a world coordinate.
    const world = (pad: Pad): [number, number, number] | null => {
      const plane = documentPlane(sceneDocument, pad.plane);
      return plane ? planePoint(plane, pad.at[0], pad.at[1]) : null;
    };
    const supplyAt = world(electrodes.supplyPad);
    const outputAt = world(electrodes.outputPad);
    if (!supplyAt || !outputAt)
      return {
        refusal:
          `"${heat.ref}"'s electrode pad references a datum plane this rebuild does not hold, so ` +
          `there is nowhere in world space to put it.`,
      };
    const stack = projection.layers.stack;
    if (!stack)
      return {
        refusal: `this board states no cross-section, so there is no copper to suggest a supply entry on.`,
      };
    const pins = powerPinsOf(heat.ref, part!);
    if ("refusal" in pins) return pins;
    // THE ENTRY IS A CONTROL (see BoardBench.entry's own docblock) — this surface has no picker yet,
    // so it PRE-FILLS the same farthest-pin suggestion the engine used to choose silently, as the
    // value a picker would let a person override rather than a fact `benchFromBoard` asserts itself.
    const entry = defaultSupplyEntry(
      simulateBoard(document, stack, { referencePlaneLayer: returnLayer, frequencyHz: 1e3 }),
      heat.ref,
      pins.supply,
    );
    if (!entry)
      return {
        refusal:
          `"${heat.ref}"'s supply pin has no copper on this board reaching any other pin, so there is ` +
          `no rail entry to suggest — the bench's supply source would have nowhere but the regulator's ` +
          `own pad to attach to.`,
      };
    return {
      graph: document,
      ref: heat.ref,
      supplyV: heat.supplyV,
      outputV: heat.outputV,
      loadA: heat.loadMa / 1000,
      ambientK: 293.15,
      packages: EPOXY_MOULDING_COMPOUND,
      // WHICH LAYER THE RETURN FLOWS IN. The stack's own inner conductor plies, outermost first: on a
      // four-layer board that is the plane directly under the top copper, which is what a rail's
      // return actually uses. Naming it here rather than defaulting inside the extraction is the same
      // rule `simulateBoard` states — guessing "the nearest copper layer" gives a two-layer board and
      // a four-layer one different answers for identical tracks.
      referencePlaneLayer: returnLayer,
      // The extraction frequency, and the electrical length quoted AT it. A board this size at 1 kHz
      // is lumped by orders of magnitude.
      frequencyHz: 1e3,
      electricalLength: 0.01,
      entry,
      electrodes: [
        { id: `${heat.ref}-in`, at: supplyAt, radiusMm: 0.5, potentialV: heat.supplyV },
        { id: `${heat.ref}-out`, at: outputAt, radiusMm: 0.5, potentialV: heat.outputV },
      ],
      maxIterations: 400,
    };
  }, [heat, projection, sceneDocument, document, returnLayer]);

  const condition = bench ?? benchOfControl;
  const thermal: ThermalView = useMemo(() => {
    if (!condition)
      return thermalView({ overlay: thermalRef.current!, board: projectedBoard, bench: undefined });
    if ("refusal" in condition)
      return {
        annotations: [],
        legend: null,
        degradations: [],
        appliedW: 0,
        unplaced: [],
        refusal: condition.refusal,
        route: "none" as const,
        clause: null,
      };
    const built = benchFromBoard(projectedBoard, condition);
    if ("refusal" in built)
      return {
        annotations: [],
        legend: null,
        degradations: [],
        appliedW: 0,
        unplaced: [],
        refusal: built.refusal,
        route: "none" as const,
        clause: null,
      };
    return thermalView({ overlay: thermalRef.current!, board: projectedBoard, bench: built });
  }, [condition, projectedBoard]);

  const shownAnnotations = useMemo(
    () => [
      ...(hiddenProducers.includes(RATSNEST_PRODUCER_ID) ? [] : derived.annotations),
      ...(hiddenProducers.includes(THERMAL_PRODUCER_ID) ? [] : thermal.annotations),
    ],
    [derived.annotations, hiddenProducers, thermal.annotations],
  );
  const toggleProducer = useCallback((producer: string, next: boolean) => {
    setHiddenProducers((current) =>
      next ? current.filter((id) => id !== producer) : [...current, producer],
    );
  }, []);

  const { resolvePart, resolveCompanion } = useMemo(
    () => createPcbModelResolver({ fileId, readSibling, readFileById, resolveProject, listFiles }),
    [fileId, document, readSibling, readFileById, resolveProject, listFiles],
  );

  const unsupported = projection.unsupportedModelCount;
  return (
    <div className="eda-threed-stage">
      <ThreeDScene
        document={sceneDocument}
        observe={
          observeThreeD && fileId
            ? (text, digest) =>
                observeThreeD(fileId, text, digest) as ReturnType<
                  NonNullable<ThreeDSceneProps["observe"]>
                >
            : undefined
        }
        planarDrag={planarDrag}
        resolvePart={resolvePart}
        resolveCompanion={resolveCompanion}
        readFileById={readFileById}
        className="h-full w-full"
        showGrid
        derivedAnnotations={shownAnnotations}
      />
      {(() => {
        const derivedOverlays =
          derived.reads.length > 0 ? (
            <div className="eda-derived-overlays threed-root cagi-stage-safe-left">
              <DerivedOverlayPanel
                reads={derived.reads}
                visible={derived.reads
                  .map((read) => read.producer.id)
                  .filter((id) => !hiddenProducers.includes(id))}
                onToggle={toggleProducer}
              />
              <RatsnestPanel
                diff={derived.diff}
                refusal={derived.refusal ?? pcbMode.refusal}
                padRefusals={projection.pads.refusals}
                unheld={pcbMode.skipped}
              />
              <ThermalPanel view={thermal} />
            </div>
          ) : derived.refusal ||
            pcbMode.refusal ||
            thermal.refusal ||
            projection.pads.refusals.length > 0 ||
            pcbMode.skipped.length > 0 ? (
            // A REFUSAL BEFORE ANYTHING WAS EVER PUBLISHED still has to reach the screen. `readAll` is
            // empty on the first refresh, so gating every word behind it is how the loudest failures
            // became invisible.
            <div className="eda-derived-overlays threed-root cagi-stage-safe-left">
              <RatsnestPanel
                diff={null}
                refusal={derived.refusal ?? pcbMode.refusal}
                padRefusals={projection.pads.refusals}
                unheld={pcbMode.skipped}
              />
              <ThermalPanel view={thermal} />
            </div>
          ) : null;

        const layerList = (
          <PcbLayerList
            stack={projection.layers.stack}
            visibility={sceneDocument.semanticVisibility}
            refusal={projection.layers.refusal}
            onToggle={toggleLayer}
          />
        );

        const modePanel = (
          <PcbModePanel
            view={pcbMode}
            labelOf={placementOf.label}
            paramsOf={mateParams}
            canEdit={canEdit && !!onSave}
            onMove={moveComponent}
            onAutoplace={autoplaceOn}
            draggable={dragSurface.targets.size}
            undraggable={dragSurface.excluded}
            status={placementStatus}
          />
        );

        const thermalControl = (
          <div className="eda-thermal-control cagi-stage-safe-right">
            <label>
              {t("thermal.part")}
              <select
                value={heat?.ref ?? ""}
                onChange={(event) =>
                  setHeat(
                    event.target.value
                      ? { ref: event.target.value, supplyV: 5, outputV: 3.3, loadMa: 40 }
                      : null,
                  )
                }
                aria-label={t("thermal.part")}
              >
                <option value="">{t("thermal.off")}</option>
                {projection.components.map((component) => (
                  <option key={component.footprintUuid} value={component.footprintRef}>
                    {component.footprintRef}
                  </option>
                ))}
              </select>
            </label>
            {heat && (
              <>
                <label>
                  {t("thermal.supply")}
                  <input
                    type="number"
                    step="0.1"
                    value={heat.supplyV}
                    onChange={(e) => setHeat({ ...heat, supplyV: Number(e.target.value) })}
                  />
                </label>
                <label>
                  {t("thermal.output")}
                  <input
                    type="number"
                    step="0.1"
                    value={heat.outputV}
                    onChange={(e) => setHeat({ ...heat, outputV: Number(e.target.value) })}
                  />
                </label>
                <label>
                  {t("thermal.load")}
                  <input
                    type="number"
                    step="1"
                    value={heat.loadMa}
                    onChange={(e) => setHeat({ ...heat, loadMa: Number(e.target.value) })}
                  />
                </label>
              </>
            )}
          </div>
        );

        const rightPanels = (
          <div className="eda-board3d-dock">
            {modePanel}
            {thermalControl}
            {derivedOverlays}
          </div>
        );

        return (
          <>
            {leftTarget === undefined ? layerList : leftTarget ? createPortal(layerList, leftTarget) : null}
            {rightTarget === undefined ? (
              <>
                {derivedOverlays}
                {modePanel}
                {thermalControl}
              </>
            ) : rightTarget ? (
              createPortal(rightPanels, rightTarget)
            ) : null}
          </>
        );
      })()}
      <div className="board3d-theme cagi-stage-safe-right" role="toolbar" aria-label={t("theme.ariaLabel")}>
        <button
          type="button"
          className="board3d-ghost"
          title={`${t("ghost.label")}\n${t("ghost.title")}`}
          aria-label={t("ghost.label")}
          aria-pressed={ghostComponents}
          onClick={() => setGhostComponents((on) => !on)}
        >
          <Ghost size={14} />
        </button>
        <span>{t("theme.label")}</span>
        <select
          value={themeKey}
          onChange={(event) => setThemeKey(event.target.value)}
          title={t("theme.title")}
          aria-label={t("theme.ariaLabel")}
        >
          {Object.entries(BOARD_THEMES).map(([key]) => (
            <option key={key} value={key}>
              {t(`themes.${key}`)}
            </option>
          ))}
        </select>
      </div>
      <div className="eda-threed-status cagi-stage-safe-left" aria-live="polite">
        <span>{t("status.linked", { count: projection.linkedModelCount })}</span>
        <span>{t("status.generated", { count: projection.proceduralFallbackCount })}</span>
        {unsupported > 0 && <span>{t("status.unsupported", { count: unsupported })}</span>}
      </div>
    </div>
  );
}
