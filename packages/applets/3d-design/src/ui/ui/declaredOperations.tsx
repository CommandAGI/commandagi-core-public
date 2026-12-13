/**
 * THE 3D EDITOR'S SIDE OF THE DECLARED OPERATIONS (docs/operations-and-tools.md § migrating an editor).
 *
 * An operation is declared once (`../../operations.ts` for the features, `../../editor-operations.ts` for the editor's
 * own). This module gives those declarations what only the editor has:
 *
 *   the context   ThreeDEditorContext: a feature goes into the document through the store (its undo history, its
 *                 rebuild); the editor's own operations call the store's performers.
 *   the picks     one PickSource per `x-pick` kind: what is selected in the viewport now (faces, edges, a sketch's
 *                 regions), and what can be chosen from a list (the sketches, the planes, the axes). Every kind a
 *                 click can give arms a pick (a face, an edge, an axis or a plane by an edge or a face, a profile, a
 *                 sketch or a path by a sketch's region, a body, a feature by its body): the next click in a viewport
 *                 is its value (the store's `armedPick`; ArmedPickPrompt says so over the viewport; Escape cancels).
 *   tool first    every ribbon button is enabled: it opens its panel, and the panel asks in turn for each input the
 *                 selection did not fill (OperationPanelBody `pickInTurn`; the kit's `FormState.askInTurn`), as in
 *                 Onshape and Fusion. A valid selection made first fills its inputs at once.
 *   the preview   a feature's panel draws what Apply would make as its values change (the store's `previewFeature`,
 *                 on the page's kernel from the cached state before the feature), and Cancel leaves the file as it was.
 *   the panel     DeclaredOp: the ribbon's button and its op panel (OperationPanelBody in OpPanel). The palette opens
 *                 the same panel (`openOpPanel`, by the operation's id); an operation with no ribbon button in this
 *                 mode opens in PaletteOperationPanel, which the store's `openOperation` names.
 *   the commands  useOperationCommands: every operation of the current mode, for the palette.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { OpPanel, openOpPanel, toastError } from "@commandagi/appkit-ui";
import { NumberEntryContext, type NumberEntry } from "@commandagi/appkit-ui/operations";
import {
  OperationPanelBody,
  checkParams,
  initialParams,
  pickedParams,
  useDeclaredCommands,
  type Operation,
  type OperationPanelState,
  type PickContext,
  type PickSource,
  useToolOptions,
  type Tool,
} from "@commandagi/appkit-ui/operations";
import { BASE_PLANE_IDS } from "@commandagi/3d-core/document";
import { TAPPED_THREADS, tappedThread } from "@commandagi/3d-core/hole-sizes";
import { newId } from "@commandagi/3d-core/ids";
import type { AxisRef, Feature, PlaneRef, PointRef, TopoRef } from "@commandagi/3d-core/types";
import { captureEdgeRef } from "../model/topology";
import { fieldText, readTyped, withTypedFields } from "../model/typed-values";
import { featureName, THREED_OPERATIONS } from "../../operations";
import { SKETCH_OPERATION_IDS, THREED_EDITOR_OPERATIONS, VIEW_OPERATION_IDS, type ThreeDEditorContext } from "../../editor-operations";
import { useDocumentStore } from "../store/context";
import type { ArmedPick, DocumentStore, FaceSel, PickHit } from "../store/document";
import { useTranslations } from "../../messages";
import { targetsInWords } from "./SelectorEditor";
import { ModeBanner } from "./ModeBanner";
import { SquareDashedMousePointer } from "lucide-react";

export type AnyOperation = Operation<any, ThreeDEditorContext, unknown>;

/** An element of each editor (PaletteOperationPanel's mark), by its store: where `openOpPanel` finds the editor. */
const marks = new WeakMap<object, HTMLElement>();

/**
 * What a place that opens an operation's panel says (a menu's "Plane through three points" opens Datum plane with its
 * method set): `values` over the panel's own, and `ask`, the fields it asks for in the view one after another as it
 * opens, besides the required ones the selection did not fill. Taken once, by the panel that opens next.
 */
export interface OperationPreset {
  values?: Readonly<Record<string, unknown>>;
  ask?: readonly string[];
}
const presets = new WeakMap<object, { id: string } & OperationPreset>();

/** Open an operation's panel: its ribbon button's, else the palette's own (the operation has no button in this mode). */
export function openOperationPanel(store: DocumentStore, id: string, preset?: OperationPreset) {
  if (preset) presets.set(store, { id, ...preset });
  else presets.delete(store);
  if (!openOpPanel(marks.get(store), id)) store.getState().setOpenOperation(id);
}

const ALL: readonly AnyOperation[] = [...THREED_OPERATIONS, ...THREED_EDITOR_OPERATIONS] as readonly AnyOperation[];

export const operationById = (id: string): AnyOperation | undefined => ALL.find((op) => op.id === id);

/** The operations that turn the sketch being edited into a solid, and then leave it. */
export const SKETCH_SOLID_OPERATIONS: ReadonlySet<string> = new Set(["extrude", "revolve"]);

/**
 * Every operation with a panel: the features and the model's own while modelling; while sketching, the sketch's own
 * and the two that make a solid of it.
 */
function operationsFor(mode: "model" | "sketch"): AnyOperation[] {
  return ALL.filter(
    (op) =>
      op.form !== false &&
      (VIEW_OPERATION_IDS.has(op.id) || (mode === "sketch" ? SKETCH_OPERATION_IDS.has(op.id) || SKETCH_SOLID_OPERATIONS.has(op.id) : !SKETCH_OPERATION_IDS.has(op.id))),
  );
}

function editorContext(store: DocumentStore, viewName: (number: number) => string): ThreeDEditorContext {
  const st = () => store.getState();
  const failed = (e: unknown) => toastError(e instanceof Error ? e.message : String(e));
  return {
    addFeature: (draft) => {
      const id = newId("feat");
      st().addAndRebuild({ ...draft, id, name: featureName(draft.type) } as Feature);
      return id;
    },
    hasBodies: () => (st().rebuildResult?.bodies.length ?? 0) > 0,
    previewFeature: (draft) => st().previewFeature(draft as never),
    sketchActive: () => !!st().activeSketch,
    embossText: (p) => st().embossText(p).catch((e) => void failed(e)),
    filletAllEdges: (p) => st().filletAllEdges(p),
    chamferAllEdges: (p) => st().chamferAllEdges(p),
    sketchOffset: (p) => st().sketchOffset(p),
    sketchMove: (p) => st().sketchMove(p),
    sketchPattern: (p) => st().sketchPattern(p),
    sketchCircularPattern: (p) => st().sketchCircularPattern(p),
    sketchText: (p) => st().sketchText(p).catch((e) => void failed(e)),
    sketchScale: (p) => st().sketchScale(p),
    selectedEquation: () => {
      const id = st().activeSketch;
      const f = id ? st().doc.features[id] : undefined;
      if (f?.type !== "sketch") return undefined;
      const sk = f.sketch;
      for (const e of st().sketchSelection) {
        const from = sk.points[e]?.from ?? sk.segments[e]?.from;
        const eq = from ? sk.equations?.[from] : undefined;
        if (eq) return { id: eq.id, x: eq.x, y: eq.y, from: eq.from, to: eq.to, points: eq.points };
      }
      return undefined;
    },
    sketchEquation: (p) => {
      try {
        st().sketchEquation(p);
      } catch (e) {
        failed(e);
      }
    },
    sketchInsertDrawing: (p) => {
      try {
        st().sketchInsertDrawing(p);
      } catch (e) {
        failed(e);
      }
    },
    nextViewName: () => viewName((st().doc.views?.length ?? 0) + 1),
    currentRide: () => store.viewport.get()?.riding() ?? undefined,
    saveView: (p) => st().saveView(p),
  };
}

export function useOperationContext(): ThreeDEditorContext {
  const store = useDocumentStore();
  const t = useTranslations("editors.3d-design.viewCube");
  return useMemo(() => editorContext(store, (number) => t("viewName", { number })), [store, t]);
}

/**
 * What can be picked for each `x-pick` kind. Each source reads the store when it is asked (the panel opens, or "Use
 * selection" is pressed), so a face clicked in the viewport while a panel is open is what the next read sees.
 */
function pickContext(store: DocumentStore, planeName: (id: string) => string, prompt: (kind: string) => string, inspecting: boolean, inWords: (value: unknown) => string | undefined): PickContext {
  const st = () => store.getState();
  const faces = (): TopoRef[] => st().selFaces.flatMap((f) => st().faceRef(f) ?? []);
  const edges = (): TopoRef[] => st().selEdges.flatMap((e) => st().edgeRef(e) ?? []);
  /** The edges of faces: a face picked for a fillet rounds its boundary (its holes too), as in Fusion. */
  const edgesOf = (sels: readonly FaceSel[]): TopoRef[] => {
    const r = st().rebuildResult;
    if (!r) return [];
    return sels.flatMap((sel) => {
      const body = r.bodies.find((b) => b.id === sel.bodyId);
      const face = body ? r.occ.getFaces(body.shape)[sel.faceIndex] : undefined;
      return face == null ? [] : r.occ.getEdges(face).map((e) => captureEdgeRef(r.occ, e));
    });
  };
  const faceEdges = (): TopoRef[] => edgesOf(st().selFaces);
  /** What a click gave, as a sketch's region, an edge's ref, a face's ref or a body (undefined: it gave none). */
  const sketchHit = (hit: PickHit) => ("sketch" in hit ? hit : undefined);
  const edgeHit = (hit: PickHit) => ("edge" in hit ? (st().edgeRef(hit.edge) ?? undefined) : undefined);
  const faceHit = (hit: PickHit) => ("face" in hit ? (st().faceRef(hit.face) ?? undefined) : undefined);
  const bodyHit = (hit: PickHit) => ("body" in hit ? hit.body : "face" in hit ? hit.face.bodyId : "edge" in hit ? hit.edge.bodyId : undefined);
  const each = (v: unknown, multiple: boolean) => (v === undefined ? undefined : multiple ? [v] : v);
  /** A pick of a sketch's region: the field's value from the sketch (and its region) clicked. */
  const sketchPick = (kind: string, value: (h: { sketch: string; region?: number; ref?: string }) => unknown): PickSource["arm"] => (multiple, take, end) =>
    arm("sketch", (hit) => {
      const h = sketchHit(hit);
      return h ? each(value(h), multiple) : undefined;
    }, take, end, prompt(kind));
  /**
   * Arm a pick in the viewports; `read` makes the field's value of what was clicked (undefined: not usable, and the pick
   * stays armed). `says`: the banner's words, when they are not those of `kind`.
   */
  const arm = (kind: ArmedPick["kind"], read: (hit: PickHit) => unknown, take: (value: unknown) => void, end: () => void, says?: string) =>
    st().armPick({
      kind,
      ...(says ? { prompt: says } : {}),
      take: (hit) => {
        const value = read(hit);
        if (value === undefined) return false;
        take(value);
        return true;
      },
      end,
    });
  const sketches = () => Object.values(st().doc.features).filter((f): f is Extract<Feature, { type: "sketch" }> => f.type === "sketch");
  const datumPlanes = () => Object.values(st().doc.features).filter((f): f is Extract<Feature, { type: "datumPlane" }> => f.type === "datumPlane");
  const datumAxes = () => Object.values(st().doc.features).filter((f): f is Extract<Feature, { type: "datumAxis" }> => f.type === "datumAxis");
  const datumPoints = () => Object.values(st().doc.features).filter((f): f is Extract<Feature, { type: "datumPoint" }> => f.type === "datumPoint");
  const curves = () => Object.values(st().doc.features).filter((f): f is Extract<Feature, { type: "curve" }> => f.type === "curve");
  /** The sketch being edited, else the sketch selected in the tree or the viewport. */
  const sketchNow = (): string | undefined => {
    const s = st();
    if (s.mode === "sketch" && s.activeSketch) return s.activeSketch;
    return s.selectedFeature && s.doc.features[s.selectedFeature]?.type === "sketch" ? s.selectedFeature : undefined;
  };
  const planes = (): { id: string; label: string }[] => [
    ...Object.values(BASE_PLANE_IDS).map((id) => ({ id, label: planeName(id) })),
    ...datumPlanes().map((d) => ({ id: d.id, label: d.name })),
    // A curve is also the plane normal to it at its start: where a profile to sweep along it is drawn.
    ...curves().map((c) => ({ id: c.id, label: c.name })),
  ];
  const selectedDatum = () => {
    const id = st().selectedFeature;
    return id && st().doc.features[id]?.type === "datumPlane" ? id : undefined;
  };
  const one = <T,>(list: T[], multiple: boolean): T | T[] | undefined => (multiple ? (list.length ? list : undefined) : list[0]);

  const face: PickSource = {
    // A single face may be one picked before the sketch was opened ("up to face" from sketch mode). An inspector takes
    // only what is picked now: with nothing picked its field arms a pick, and no remembered face stands in for one.
    value: (multiple) => (multiple ? one(faces(), true) : (faces()[0] ?? (inspecting ? undefined : st().lastFaceRef) ?? undefined)),
    arm: (multiple, take, end) =>
      arm(
        "face",
        (hit) => {
          const ref = "face" in hit ? st().faceRef(hit.face) : null;
          return ref ? (multiple ? [ref] : ref) : undefined;
        },
        take,
        end,
      ),
    prompt: prompt("face"),
    // A query says its tests; picks alone say how many (the form's count).
    describe: inWords,
  };
  const edge: PickSource = {
    value: (multiple) => {
      const picked = edges();
      return one(picked.length || !multiple ? picked : faceEdges(), multiple);
    },
    // A clicked edge; where several are taken, a clicked face gives its edges, as a selected one does.
    arm: (multiple, take, end) =>
      arm(
        "edge",
        (hit) => {
          if ("edge" in hit) {
            const ref = st().edgeRef(hit.edge);
            return ref ? (multiple ? [ref] : ref) : undefined;
          }
          const refs = multiple && "face" in hit ? edgesOf([hit.face]) : [];
          return refs.length ? refs : undefined;
        },
        take,
        end,
      ),
    prompt: prompt("edge"),
    describe: inWords,
  };
  const profile: PickSource = {
    value: (multiple) => {
      const id = sketchNow();
      if (!id) return undefined;
      const sel = st().selectedSketchRegions;
      const built = st().rebuildResult?.sketches.get(id);
      const regions = sel?.sketchId === id ? sel.regions.map((i) => built?.regions[i]?.ref ?? i) : undefined;
      const v = { sketch: id, ...(regions?.length ? { regions: [...regions] } : {}) };
      return multiple ? [v] : v;
    },
    options: () => sketches().map((s) => ({ value: { sketch: s.id }, label: s.name })),
    // A region clicked is that profile of its sketch, named by its reference so an edit elsewhere in the sketch keeps it.
    arm: sketchPick("profile", (h) => ({ sketch: h.sketch, ...(h.ref !== undefined ? { regions: [h.ref] } : h.region !== undefined ? { regions: [h.region] } : {}) })),
    prompt: prompt("profile"),
  };
  const path: PickSource = { value: () => undefined, options: () => sketches().map((s) => ({ value: { sketch: s.id }, label: s.name })), arm: sketchPick("path", (h) => ({ sketch: h.sketch })), prompt: prompt("path") };
  // A sweep's path: a sketch's chain, or a curve in space (a selected curve is the path).
  const sweepPath: PickSource = {
    value: () => {
      const id = st().selectedFeature;
      return id && st().doc.features[id]?.type === "curve" ? { curve: id } : undefined;
    },
    options: () => [
      ...sketches().map((s) => ({ value: { sketch: s.id }, label: s.name })),
      ...curves().map((c) => ({ value: { curve: c.id }, label: c.name })),
    ],
    arm: sketchPick("path", (h) => ({ sketch: h.sketch })),
    prompt: prompt("path"),
  };
  const curve: PickSource = { value: () => undefined, options: () => curves().map((c) => ({ value: c.id, label: c.name })) };
  const sketch: PickSource = { value: () => sketchNow(), options: () => sketches().map((s) => ({ value: s.id, label: s.name })), arm: sketchPick("sketch", (h) => h.sketch), prompt: prompt("sketch") };
  const axis: PickSource = {
    // A picked straight edge; with none, the sketch's vertical axis (what Revolve turns about unless told otherwise),
    // which the picks in turn still ask to replace.
    value: () => {
      const e = edges()[0];
      return e ? ({ type: "edge", ref: e } satisfies AxisRef) : undefined;
    },
    fallback: () => ({ type: "datumAxis", axis: "Y" }) satisfies AxisRef,
    options: () => [
      ...(["X", "Y", "Z"] as const).map((a) => ({ value: { type: "datumAxis", axis: a } satisfies AxisRef, label: a })),
      // The construction axes (datumAxis features), by name.
      ...datumAxes().map((d) => ({ value: { type: "datum", axis: d.id } satisfies AxisRef, label: d.name })),
    ],
    arm: (_multiple, take, end) =>
      arm("edge", (hit) => {
        const ref = edgeHit(hit);
        return ref ? ({ type: "edge", ref } satisfies AxisRef) : undefined;
      }, take, end, prompt("axis")),
    prompt: prompt("axis"),
  };
  const plane: PickSource = {
    // A picked face (mirror about it, split by it), else a datum plane selected in the tree; with neither, the top plane
    // (XY), which the picks in turn still ask to replace.
    value: () => {
      const f = faces()[0];
      const d = selectedDatum();
      return f ? ({ type: "face", ref: f } satisfies PlaneRef) : d ? ({ type: "datum", plane: d } satisfies PlaneRef) : undefined;
    },
    fallback: () => ({ type: "datum", plane: BASE_PLANE_IDS.XY }) satisfies PlaneRef,
    options: () => planes().map((p) => ({ value: { type: "datum", plane: p.id } satisfies PlaneRef, label: p.label })),
    arm: (_multiple, take, end) =>
      arm("face", (hit) => {
        const ref = faceHit(hit);
        return ref ? ({ type: "face", ref } satisfies PlaneRef) : undefined;
      }, take, end, prompt("plane")),
    prompt: prompt("plane"),
  };
  const datum: PickSource = { value: () => selectedDatum() ?? BASE_PLANE_IDS.XY, options: () => planes().map((p) => ({ value: p.id, label: p.label })) };
  /** The feature a body clicked stands for: the feature that made it (a body is named by its first feature). */
  const featureOfBody = (id: string | undefined): string | undefined => {
    if (!id) return undefined;
    if (st().doc.features[id]) return id;
    const made = st().rebuildResult?.bodies.find((b) => b.id === id)?.featureIds?.[0];
    return made && st().doc.features[made] ? made : undefined;
  };
  const feature: PickSource = {
    value: () => st().selectedFeature ?? undefined,
    options: () => Object.values(st().doc.features).filter((f) => f.type !== "sketch" && f.type !== "datumPlane").map((f) => ({ value: f.id, label: f.name })),
    arm: (multiple, take, end) => arm("body", (hit) => each(featureOfBody(bodyHit(hit)), multiple), take, end, prompt("feature")),
    prompt: prompt("feature"),
  };
  const body: PickSource = {
    value: () => st().selectedBody ?? undefined,
    // A body by its own name, else the name of the feature that made it (a body is named by that feature's id).
    options: () => (st().rebuildResult?.bodies ?? []).map((b) => ({ value: b.id, label: st().doc.bodyMeta?.[b.id]?.name ?? st().doc.features[b.featureIds?.[0] ?? ""]?.name ?? b.id })),
    arm: (multiple, take, end) => arm("body", (hit) => each(bodyHit(hit), multiple), take, end, prompt("body")),
    prompt: prompt("body"),
  };
  // The points and segments of the sketch being edited: the sketch selection, or those clicked in the sketch. Several are
  // taken, each click adding to the field.
  const sketchEntities: PickSource = {
    value: () => (st().activeSketch && st().sketchSelection.length ? [...st().sketchSelection] : undefined),
    arm: (_multiple, take, end) =>
      arm("entities", (hit) => ("entities" in hit && hit.entities.length ? hit.entities : undefined), take, end, prompt("sketchEntities")),
    prompt: prompt("sketchEntities"),
  };
  // A point a construction feature goes through: a corner clicked, a point on a face or an edge where it is clicked, or a
  // construction point from the list.
  const point: PickSource = {
    value: () => {
      const id = st().selectedFeature;
      return id && st().doc.features[id]?.type === "datumPoint" ? ({ type: "datum", point: id } satisfies PointRef) : undefined;
    },
    options: () => datumPoints().map((d) => ({ value: { type: "datum", point: d.id } satisfies PointRef, label: d.name })),
    arm: (_multiple, take, end) =>
      st().armPick({
        kind: "edge",
        prompt: prompt("point"),
        take: (hit) => {
          const at = "face" in hit ? hit.point : "edge" in hit ? st().edgeRef(hit.edge)?.signature.point : undefined;
          if (!at) return false;
          take({ type: "at", at } satisfies PointRef);
          return true;
        },
        takeVertex: (hit) => {
          take({ type: "vertex", ref: hit.ref } satisfies PointRef);
          return true;
        },
        end,
      }),
    prompt: prompt("point"),
    describe: (v) => {
      const p = v as PointRef | undefined;
      if (!p) return undefined;
      if (p.type === "datum") return st().doc.features[p.point]?.name ?? p.point;
      const at = p.type === "at" ? p.at : p.ref.signature.point;
      return `(${at.map((c) => Math.round(c * 100) / 100).join(", ")})`;
    },
  };
  // The camera of the focused viewport now; "Use selection" takes it again after the view was turned.
  const view: PickSource = { value: () => store.viewport.get()?.getCameraState(), describe: () => prompt("view") };
  // A tapped hole's thread, from the tables (ISO metric coarse, Unified), by its callout.
  const thread: PickSource = { value: () => undefined, options: () => TAPPED_THREADS.map((t) => ({ value: t, label: tappedThread(t).callout })) };
  return { face, edge, profile, path, sweepPath, curve, sketch, sketchEntities, axis, plane, datum, feature, body, view, point, thread };
}

/** `inspecting`: for the inspector of a feature that exists (PropertiesPanel), not an operation about to run. */
export function usePickContext({ inspecting = false }: { inspecting?: boolean } = {}): PickContext {
  const store = useDocumentStore();
  const t = useTranslations("editors.3d-design.toolbar");
  const picks = useTranslations("editors.3d-design.picks");
  const words = useTranslations("editors.3d-design.selectorEditor");
  return useMemo(() => {
    const names: Record<string, string> = {
      [BASE_PLANE_IDS.XY]: t("fields.planeTop"),
      [BASE_PLANE_IDS.XZ]: t("fields.planeFront"),
      [BASE_PLANE_IDS.YZ]: t("fields.planeRight"),
    };
    return pickContext(store, (id) => names[id] ?? id, (kind) => picks(`${kind}`), inspecting, (value) => targetsInWords(words, value));
  }, [store, t, picks, words, inspecting]);
}

/**
 * Over the viewport while an op panel's field waits for a pick: what to click, and a cancel. Escape cancels too (the
 * form's own key handler, SchemaForm); the panel stays open either way.
 */
export function ArmedPickPrompt() {
  const useStore = useDocumentStore();
  const t = useTranslations("editors.3d-design.picks");
  const kind = useStore((s) => s.armedPick?.kind);
  const says = useStore((s) => s.armedPick?.prompt);
  const corner = useStore((s) => !!s.armedPick?.takeVertex);
  const cancel = useStore((s) => s.cancelArmedPick);
  if (!kind) return null;
  return <ModeBanner title={corner ? t("corner") : (says ?? t(`${kind}`))} icon={<SquareDashedMousePointer size={15} />} onCancel={cancel} />;
}

/**
 * A RIBBON COMMAND THAT ACTS ON THE SELECTION and has no form (Mate flush, Convert): tool first all the same. With what
 * it needs selected (`fits`) it runs at once; else it arms a pick in the view (the same armed pick as a form's field,
 * with the banner's `prompt`), each click is added to the selection, and it runs once the selection fits.
 */
export function usePickThenRun(): (kind: "face" | "body", fits: () => boolean, run: () => void, prompt: string) => void {
  const store = useDocumentStore();
  return useCallback(
    (kind, fits, run, prompt) => {
      if (fits()) return run();
      const arm = () =>
        store.getState().armPick({
          kind,
          prompt,
          take: (hit) => {
            const s = store.getState();
            if ("face" in hit) {
              s.selectBody(hit.face.bodyId);
              s.selectFace(hit.face, true);
            } else if ("body" in hit) s.selectBody(hit.body);
            else return false;
            // After the view has ended this pick: one armed inside its `take` would be ended with it.
            queueMicrotask(() => (fits() ? run() : arm()));
            return true;
          },
          end: () => {},
        });
      arm();
    },
    [store],
  );
}

/**
 * Run an operation at once with what is picked now and its defaults, as a one-click button does (Delete face, Full
 * round, the selection palette's Mirror). When those values do not fit (nothing fitting is picked), its panel opens
 * instead, to say what it needs.
 */
export function useRunOperation(): (op: AnyOperation) => void {
  const store = useDocumentStore();
  const ctx = useOperationContext();
  const pick = usePickContext();
  return useCallback(
    (op) => {
      const { params, issues } = checkParams(op, initialParams(op, ctx, pickedParams(op, pick)));
      if (issues.length) openOperationPanel(store, op.id);
      else op.run(params, ctx);
    },
    [store, ctx, pick],
  );
}

/**
 * THE BODY OF EVERY 3D OPERATION'S PANEL: its form with the picks in turn (the tool first, then each input it lacks,
 * clicked in the view), and its live preview, which ends when the panel closes (Apply or Cancel) or its values do not
 * fit. A preview that fails says why above Apply.
 */
export function ThreeDOperationBody({ op, onDone }: { op: AnyOperation; onDone: () => void }) {
  const base = useOperationContext();
  const pick = usePickContext();
  const options = useContext(ThreeDPanelOptions);
  const store = useDocumentStore();
  // What the place that opened it said (`openOperationPanel`'s preset), taken once as the panel opens.
  const [preset] = useState(() => {
    const p = presets.get(store);
    if (p?.id !== op.id) return undefined;
    presets.delete(store);
    return p;
  });
  // The texts typed in its number fields (an expression, a parameter), kept as bindings of the feature it adds.
  const typed = useRef<Record<string, string | null>>({});
  const ctx = useMemo<ThreeDEditorContext>(
    () =>
      options.expressions
        ? {
            ...base,
            addFeature: (draft) => {
              const id = newId("feat");
              const kept = { ...typed.current };
              store.getState().addAndRebuild({ ...draft, id, name: featureName(draft.type) } as Feature, Object.keys(kept).length ? (doc) => withTypedFields(doc, id, kept) : undefined);
              return id;
            },
          }
        : base,
    [base, options.expressions, store],
  );
  const entry = useMemo<NumberEntry>(
    () => ({
      textOf: (field) => typed.current[field] ?? undefined,
      read: (text) => readTyped(store.getState().doc, text),
      typed: (field, text) => {
        typed.current = { ...typed.current, [field]: text };
      },
    }),
    [store],
  );
  const body = (
    <OperationPanelBody op={op} ctx={ctx} pick={pick} pickInTurn {...(preset?.values ? { values: preset.values } : {})} {...(preset?.ask ? { askAlso: preset.ask } : {})} onDone={onDone} {...(options.cancel ? { onCancel: onDone } : {})} aside={(_params, state) => <PreviewState preview={state.preview} />} />
  );
  return options.expressions ? <NumberEntryContext.Provider value={entry}>{body}</NumberEntryContext.Provider> : body;
}

/**
 * How an editor that imports this one wants its operation panels (VibeCAD's studio): `expressions` makes every number
 * field take a parameter, an expression or `name = value` (`../model/typed-values.ts`); `cancel` ends a panel with
 * Cancel beside Apply. The workbench gives neither.
 */
export const ThreeDPanelOptions = createContext<{ expressions?: boolean; cancel?: boolean }>({});

/** The number entry of a feature that exists (its inspector): a typed expression is kept with it at once. */
export function useFeatureNumberEntry(featureId: string): NumberEntry {
  const store = useDocumentStore();
  return useMemo<NumberEntry>(
    () => ({
      textOf: (field) => fieldText(store.getState().doc, featureId, field),
      read: (text) => readTyped(store.getState().doc, text),
      typed: (field, text) => {
        const doc = store.getState().doc;
        if (text === null && fieldText(doc, featureId, field) === undefined) return;
        store.getState().commitDoc(withTypedFields(doc, featureId, { [field]: text }), `feat:${featureId}:${field}`);
      },
    }),
    [store, featureId],
  );
}

function PreviewState({ preview }: { preview: OperationPanelState["preview"] }) {
  const useStore = useDocumentStore();
  const t = useTranslations("editors.3d-design.operationPreview");
  const end = useStore((s) => s.endFeaturePreview);
  const none = !preview || preview.failed !== undefined;
  useEffect(() => {
    if (none) end();
  }, [none, end]);
  useEffect(() => end, [end]);
  if (preview?.failed !== undefined)
    return (
      <p role="alert" className="text-bad text-[11px]">
        {t("failed", { message: preview.failed })}
      </p>
    );
  // The values fit and the page drew nothing: where it cannot (no kernel in the page; an assembly this page's kernel did
  // not build with its placed files; a draft that places another file), the part is drawn when the feature is applied.
  return preview && !preview.pending && !preview.value ? (
    <p data-preview-after-apply className="text-[11px] opacity-70">
      {t("afterApply")}
    </p>
  ) : null;
}

/**
 * An operation's ribbon button and its panel. `after` runs once the operation has been applied (leave the sketch
 * after Extrude in sketch mode).
 */
export function DeclaredOp({ id, icon, disabled, title, after }: { id: string; icon: ReactNode; disabled?: boolean; title?: string; after?: () => void }) {
  const t = useTranslations("editors.3d-design");
  const op = operationById(id);
  if (!op) throw new Error(`no 3D operation ${id}`);
  return (
    <OpPanel
      id={op.id}
      exclusive={op.exclusive}
      name={t(`operations.${op.id}.label`)}
      label={
        <>
          {icon} {t(`operations.${op.id}.label`)}
        </>
      }
      disabled={disabled}
      title={title ?? t.raw(`operations.${op.id}.description`)}
      render={(close) => (
        <ThreeDOperationBody
          op={op}
          onDone={() => {
            close();
            after?.();
          }}
        />
      )}
    />
  );
}

/**
 * The panel of an operation the palette opened that has no button in the ribbon of this mode (Fillet all edges, Copy
 * body, the sketch's operations from the model): the same panel, placed at the editor's top right.
 */
export function PaletteOperationPanel() {
  const useStore = useDocumentStore();
  const t = useTranslations("editors.3d-design");
  const openId = useStore((s) => s.openOperation);
  const setOpenOperation = useStore((s) => s.setOpenOperation);
  const op = openId ? operationById(openId) : undefined;
  return (
    <>
      <span
        hidden
        ref={(el) => {
          if (el) marks.set(useStore, el);
          else marks.delete(useStore);
        }}
      />
      {op && (
        <OpPanel
          key={op.id}
          id={op.id}
          exclusive={op.exclusive}
          button={false}
          label={t(`operations.${op.id}.label`)}
          open
          onOpenChange={(o) => !o && setOpenOperation(null)}
          render={(close) => <ThreeDOperationBody op={op} onDone={close} />}
        />
      )}
    </>
  );
}

/** The palette's entries for this mode's operations (each opens its panel) and the tools (each becomes active). */
export function useOperationCommands(mode: "model" | "sketch", tools: readonly Tool<any>[], activate: (tool: Tool<any>) => void) {
  const store = useDocumentStore();
  const base = useOperationContext();
  // A command is listed while its operation can run: read again when what `when` reads changes.
  const sketching = store((s) => !!s.activeSketch);
  const bodies = store((s) => s.rebuildResult?.bodies.length ?? 0);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const ctx = useMemo(() => ({ ...base }), [base, sketching, bodies]);
  const operations = useMemo(() => operationsFor(mode), [mode]);
  const open = useCallback((op: AnyOperation) => openOperationPanel(store, op.id), [store]);
  return useDeclaredCommands({ operations, tools, ctx, open, activate });
}

/**
 * A tool's options through the settings model (useToolOptions), handed to the store as they change: the canvas reads
 * the store while it draws, and the options bar writes settings.json.
 */
export function useStoredToolOptions<O extends object>(tool: Tool<O>, apply: (options: O) => void): [O, (option: keyof O & string, value: unknown) => void] {
  const [options, set] = useToolOptions(tool);
  const latest = useRef(apply);
  latest.current = apply;
  useEffect(() => latest.current(options), [options]);
  return [options, set];
}
