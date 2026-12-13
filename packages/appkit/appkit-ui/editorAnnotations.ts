/**
 * The per-pane EDITOR-ANNOTATIONS channel (same seam pattern as ./editorGraph.ts and ./editorDeixis.ts).
 *
 * Keeps @commandagi/appkit-ui portable (zero reverse deps on workbench or @commandagi/world) while letting
 * every React editor (VSE, 3D CAD, Docs, Sheets, Code, Draw, Paint, EDA, PDF, …) plug into the workbench's
 * unified Annotate toggle, sidecar store, overlay, and annotations rail with editor-native anchor capture,
 * rendering (timeline markers, 3D projected pins, cell triangles, text highlights), and jump-to-anchor.
 */
import { createContext, useContext, useEffect, useRef, useSyncExternalStore } from "react";

export type EditorAnnotationStyle = "vse" | "3d" | "doc" | "sheet" | "canvas" | "universal";

export interface AnnotationPlace {
  x: number;
  y: number;
}
export interface AnnotationRegion {
  x: number;
  y: number;
  w: number;
  h: number;
}
export interface AnnotationStroke {
  points: AnnotationPlace[];
  color?: string;
  width?: number;
}
export type AnnotationVec3 = [number, number, number];

export type AnnotationAnchor =
  | {
      kind: "frame";
      time: number;
      endTime?: number;
      frameIndex?: number;
      fps?: number;
      region?: AnnotationRegion;
      point?: AnnotationPlace;
      strokes?: AnnotationStroke[];
      trackId?: string;
      trackName?: string;
      clipId?: string;
      clipName?: string;
    }
  | { kind: "3d"; position: AnnotationVec3; normal?: AnnotationVec3; bodyId?: string; partName?: string; camera?: { eye: AnnotationVec3; at: AnnotationVec3 } }
  | { kind: "text"; startOffset?: number; endOffset?: number; line?: number; endLine?: number; quote?: string }
  | { kind: "cell"; sheet?: string; row: number; col: number; range?: string; cellRef?: string }
  | { kind: "canvas"; x: number; y: number; w?: number; h?: number; page?: number; elementId?: string; strokes?: AnnotationStroke[] }
  | { kind: "surface"; x: number; y: number; region?: AnnotationRegion; strokes?: AnnotationStroke[]; selector?: string; label?: string };

export interface AnnotationViewItem {
  id: string;
  index: number;
  text: string;
  from: string;
  moment: string;
  state: "open" | "answered" | "withdrawn" | "remark" | "pin";
  resolved: boolean;
  anchor: AnnotationAnchor | null;
  at: AnnotationPlace | null;
  region: AnnotationRegion | null;
  strokes: AnnotationStroke[] | null;
  element: string | null;
}

export interface AnnotationDraft {
  anchor: AnnotationAnchor;
  at?: AnnotationPlace | null;
  region?: AnnotationRegion | null;
  strokes?: AnnotationStroke[] | null;
  element?: string | null;
  label?: string | null;
  /** Client coordinates to position the inline composer popover near the user's click/selection. */
  clientPoint?: { x: number; y: number } | null;
}

export interface EditorAnnotationMediaContext {
  width: number;
  height: number;
  fps: number;
  currentTime: number;
  captureStill?: () => Promise<string | null>;
}

export interface EditorAnnotationHandle {
  /** Stable id for this surface (e.g. `video:<fileId>`, `cad:<fileId>`). */
  id: string;
  /** Which intuitive annotation style this editor uses. */
  style: EditorAnnotationStyle;
  /** Called when the pane's Annotate toggle switches on or off. */
  setAnnotating?: (active: boolean) => void;
  /** Called whenever the pane's annotations change. */
  setAnnotations?: (items: readonly AnnotationViewItem[]) => void;
  /** Jump to an annotation (seek frame, restore 3D camera, scroll to line, select cell). */
  jumpTo?: (item: AnnotationViewItem) => void;
  /** Convert a click on the pane surface into an editor-native anchor draft, or null to fall back. */
  captureAt?: (ctx: { clientX: number; clientY: number; rect: DOMRect; normalized: AnnotationPlace }) => AnnotationDraft | null;
  /** Capture the editor's current selection (selected text, selected cell, current frame) without a click. */
  captureSelection?: () => AnnotationDraft | null;
  /** Project a 3D or virtualized anchor to host-relative pixel coordinates (x, y) for live pin badges. */
  projectAnchor?: (anchor: AnnotationAnchor, hostRect: DOMRect) => { x: number; y: number; visible: boolean } | null;
  /** Subscribe to viewport/camera/playhead/scroll changes so projected pins re-layout smoothly. */
  subscribeView?: (cb: () => void) => () => void;
  /** For VSE/video editors: return live frame settings, playhead time, and still-frame capture. */
  getMediaContext?: () => EditorAnnotationMediaContext | null;
  /** The primary canvas/viewport element to align overlays against (e.g. VSE monitor canvas, 3D WebGL canvas). */
  getTargetElement?: () => HTMLElement | null;
}

export interface EditorAnnotationsSnapshot {
  active: boolean;
  items: readonly AnnotationViewItem[];
  selectedId: string | null;
}

export interface EditorAnnotationsSlot {
  publish(handle: EditorAnnotationHandle): void;
  clear(handle: EditorAnnotationHandle): void;
  getState(): EditorAnnotationsSnapshot;
  subscribeState(cb: () => void): () => void;
  /** Request the host to open the annotation composer for a natively captured draft (cell click, text select, etc.). */
  requestCreate(draft: AnnotationDraft): void;
  /** Select/focus an existing annotation (e.g. clicking a timeline marker or cell comment badge). */
  selectAnnotation(id: string | null): void;
}

const EMPTY_STATE: EditorAnnotationsSnapshot = { active: false, items: [], selectedId: null };
const NO_SUB = () => () => {};

export const EditorAnnotationsScope = createContext<EditorAnnotationsSlot | null>(null);

/** Read the current pane's annotation mode and annotation list (for rendering native markers, cell triangles, highlights). */
export function useEditorAnnotationsState(): EditorAnnotationsSnapshot & {
  requestCreate: (draft: AnnotationDraft) => void;
  selectAnnotation: (id: string | null) => void;
} {
  const slot = useContext(EditorAnnotationsScope);
  const snap = useSyncExternalStore(
    slot ? slot.subscribeState : NO_SUB,
    slot ? slot.getState : () => EMPTY_STATE,
    () => EMPTY_STATE,
  );
  return {
    ...snap,
    requestCreate: (draft) => slot?.requestCreate(draft),
    selectAnnotation: (id) => slot?.selectAnnotation(id),
  };
}

/**
 * Publish an editor's annotation handle for the lifetime of its mount. Callbacks are kept in a ref so the
 * handle stays stable across renders while always reading the latest store/state.
 */
export function usePublishEditorAnnotations(handle: EditorAnnotationHandle | null): void {
  const slot = useContext(EditorAnnotationsScope);
  const latest = useRef(handle);
  latest.current = handle;
  const id = handle?.id ?? null;
  const style = handle?.style ?? null;

  useEffect(() => {
    if (!slot || !id || !style) return;
    const stable: EditorAnnotationHandle = {
      id,
      style,
      setAnnotating: (active) => latest.current?.setAnnotating?.(active),
      setAnnotations: (items) => latest.current?.setAnnotations?.(items),
      jumpTo: (item) => latest.current?.jumpTo?.(item),
      captureAt: (ctx) => latest.current?.captureAt?.(ctx) ?? null,
      captureSelection: () => latest.current?.captureSelection?.() ?? null,
      projectAnchor: (anchor, hostRect) => latest.current?.projectAnchor?.(anchor, hostRect) ?? null,
      subscribeView: (cb) => latest.current?.subscribeView?.(cb) ?? (() => {}),
      getMediaContext: () => latest.current?.getMediaContext?.() ?? null,
      getTargetElement: () => latest.current?.getTargetElement?.() ?? null,
    };
    slot.publish(stable);
    return () => slot.clear(stable);
  }, [slot, id, style]);
}
