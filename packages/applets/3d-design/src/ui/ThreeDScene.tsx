"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { ExternalPartRef, ThreeDDocument } from "@commandagi/3d-core/types";
import type { DerivedAnnotation } from "@commandagi/3d-core/derived-annotations";
import type { BgId } from "./ui/backgrounds";
import {
  Viewport,
  type AtomHoverHit,
  type MoleculePick,
  type MoleculeSelection,
  type PlanarDragSurface,
  type PlanarDragTarget,
  type PlanarFacePick,
} from "./ui/Viewport";
import { useDocumentStore, DocumentStoreProvider } from "./store/context";
import { type ThreeDPartHost } from "./store/hostBridge";
import type { LinkedParts } from "./model/placed-parts";
import { pagePlacedFiles } from "./model/page-placed-files";
import { selectSceneRebuildErrors } from "./store/sceneSelectors";
import { rebuild } from "./model/rebuild";
import {
  documentWithVisibilityQuery,
  type SemanticVisibilityQuery,
} from "@commandagi/3d-core/visibility-groups";
import { useTranslations } from "../messages";
import "./editor.css";

export interface ThreeDSceneProps {
  decodeDocument?: ThreeDPartHost["decodeDocument"];
  /** Authoritative 3D feature document to evaluate and render. */
  document: ThreeDDocument;
  /**
   * Resolve a linked `externalPart` by its complete reference. `fileId` is optional: path/name-only
   * references such as KiCad `${KICAD*_3DMODEL_DIR}/Package.wrl` are intentionally supported.
   */
  resolvePart?: (ref: ExternalPartRef) => Promise<ArrayBuffer | null>;
  /** Resolve a URI referenced from inside a linked model (notably external glTF buffers/textures). */
  resolveCompanion?: (ref: ExternalPartRef, uri: string) => Promise<ArrayBuffer | null>;
  /** Optional Drive-style id reader retained for simple id-backed assemblies. */
  readFileById?: (id: string) => Promise<ArrayBuffer | null>;
  /** Host geometry service for embedded documents containing solids. */
  observe?: ThreeDPartHost["observe"];
  /**
   * A file by its path from the document's folder. Given, the files the document places are read through it and sent
   * with each rebuild (`observe`'s `parts`), so a placed file's bodies are bodies of the scene with their files' data
   * and mass, as in the editor; absent, each placed file is drawn from its own observation.
   */
  readSibling?: (path: string) => Promise<ArrayBuffer | null>;
  /** The address and version of the file a path names (as `readSibling` takes it): a placed STEP file then goes to a cloud place by its address. */
  siblingAddress?: (path: string) => string | null;
  siblingVersion?: (path: string) => Promise<string | null> | string | null;
  className?: string;
  showGrid?: boolean;
  showEdges?: boolean;
  /** Top-right orientation nav cube. Defaults to shown; set false for embeds that render their own
   *  overlay controls in that corner (e.g. the molecular workbench). */
  showViewCube?: boolean;
  /** In-scene RGB origin axis triad. Defaults to shown; set false for object-centric embeds. */
  showAxes?: boolean;
  orthographic?: boolean;
  autoRotate?: boolean;
  /** Non-destructive semantic group filter; useful for embedded anatomy/assembly consumers. */
  visibilityQuery?: SemanticVisibilityQuery;
  background?: BgId;
  /** Report the molecule atom under the cursor (index + world/screen position), or null on leave.
   *  Only fires for `type:"molecule"` features; the atom index maps 1:1 to the feature's arrays. */
  onAtomHover?: (hit: AtomHoverHit | null) => void;
  /** Report a clicked molecule atom/bond (or null on a miss) so the embed can select it. */
  onMoleculeSelect?: (pick: MoleculePick | null) => void;
  /** The app-owned selection to highlight in the viewport (echoed back from `onMoleculeSelect`). */
  selectedMolecule?: MoleculeSelection;
  /** Pick an exact planar BREP face with line and circular boundary edges for a surface atlas. */
  onPlanarFaceSelect?: (pick: PlanarFacePick | null) => void;
  onPlanarFaceRefusal?: (reason: string) => void;
  /**
   * ARM THE IN-PLANE COMPONENT DRAG (W7/W8 clause 3), for an embed whose host owns the document.
   *
   * A PASS-THROUGH, exactly like `onMoleculeSelect` above it, and for the stronger version of the same
   * reason. This component pushes its `document` prop INTO the editor store on every change, so a
   * gesture that wrote the store would be overwritten by the next render of a document the host
   * derives from its own file — EDA's board tab re-derives on every keystroke. The document's owner is
   * the only thing that can persist a placement, so the gesture is reported to it rather than applied
   * here.
   */
  planarDrag?: PlanarDragSurface;
  /** Bumped to re-frame THIS scene's camera (an embed's "reframe" control). Per-instance, not through
   *  the viewport-API registry, so a surface rendering several scenes re-frames the right one. */
  resetNonce?: number;
  onReady?: () => void;
  onError?: (error: Error) => void;
  /**
   * DERIVED annotations for this scene — routing crosshairs (c) and simulation overlays (d).
   *
   * The host holds the {@link import("@commandagi/3d-core/derived-annotations").DerivedAnnotationLayer} and the
   * producer, because a producer needs inputs this component does not have: the ratsnest needs the
   * schematic (`@commandagi/app-eda/model/ratsnest`) and a field overlay needs a solve. So this is a
   * pass-through, and the annotations arrive already dead-or-fresh from `layer.read(doc)`.
   */
  derivedAnnotations?: readonly DerivedAnnotation[];
}

export type {
  AtomHoverHit,
  MoleculePick,
  MoleculeSelection,
  PlanarDragSurface,
  PlanarDragTarget,
  PlanarFacePick,
};

/**
 * Embeddable, read-only 3D stage. It evaluates the normal feature/rebuild pipeline, resolves linked
 * STEP/WRL/glTF/etc. models through the same runtime as the full editor, and mounts only the interactive
 * orbit/pan/zoom viewport—no FocusFrame, editor toolbar, or document mutations.
 */
export function ThreeDScene(props: ThreeDSceneProps) {
  return (
    <DocumentStoreProvider>
      <ThreeDSceneContent {...props} />
    </DocumentStoreProvider>
  );
}

function ThreeDSceneContent({
  document,
  resolvePart,
  resolveCompanion,
  decodeDocument,
  readFileById,
  className,
  observe,
  readSibling,
  siblingAddress,
  siblingVersion,
  showGrid = true,
  showEdges = false,
  showViewCube = true,
  showAxes = true,
  orthographic = false,
  autoRotate = false,
  visibilityQuery,
  background = "studio",
  onAtomHover,
  onMoleculeSelect,
  onPlanarFaceSelect,
  onPlanarFaceRefusal,
  selectedMolecule = null,
  planarDrag,
  resetNonce = 0,
  onReady,
  onError,
  derivedAnnotations,
}: ThreeDSceneProps) {
  const useStore = useDocumentStore();
  const t = useTranslations("editors.3d-design.threeDScene");
  const [loading, setLoading] = useState(true);
  const [fatal, setFatal] = useState<string | null>(null);
  const sceneDocument = useMemo(
    () => documentWithVisibilityQuery(document, visibilityQuery),
    [document, visibilityQuery],
  );
  // useSyncExternalStore requires an unchanged snapshot when the store itself did not change. Returning
  // a new `{}` while the kernel is booting causes React's subscription check to re-render forever
  // (production error #185 / maximum update depth) before the first rebuild result exists.
  const rebuildErrors = useStore(selectSceneRebuildErrors);
  const partLoadIssues = useStore((state) => state.partLoadIssues);
  const unresolved = useMemo(
    () =>
      Object.entries({
        ...rebuildErrors,
        ...Object.fromEntries(
          Object.entries(partLoadIssues)
            .filter(([, issue]) => issue.severity === "error")
            .map(([id, issue]) => [id, issue.message]),
        ),
      }).filter(
        ([featureId, error]) =>
          !!error && sceneDocument.features[featureId]?.type === "externalPart",
      ),
    [partLoadIssues, rebuildErrors, sceneDocument.features],
  );
  const observeRef = useRef(observe);
  observeRef.current = observe;
  const readSiblingRef = useRef(readSibling);
  readSiblingRef.current = readSibling;
  const decoderRef = useRef(decodeDocument);
  decoderRef.current = decodeDocument;
  const resolvePartRef = useRef(resolvePart);
  const resolveCompanionRef = useRef(resolveCompanion);
  const readFileByIdRef = useRef(readFileById);
  const onReadyRef = useRef(onReady);
  const onErrorRef = useRef(onError);
  resolvePartRef.current = resolvePart;
  resolveCompanionRef.current = resolveCompanion;
  readFileByIdRef.current = readFileById;
  onReadyRef.current = onReady;
  onErrorRef.current = onError;

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setFatal(null);
    const releaseHost = useStore.hostBridge.set({
      decodeDocument: (bytes, ref, reader) =>
        decoderRef.current?.(bytes, ref, reader) ?? Promise.resolve(null),
      ...(observeRef.current
        ? {
            observe: (text: string, digest: string, signal?: AbortSignal, parts?: LinkedParts) =>
              observeRef.current!(text, digest, signal, parts),
          }
        : {}),
      ...(readSiblingRef.current ? { placedFiles: pagePlacedFiles((path) => readSiblingRef.current!(path), siblingAddress, siblingVersion) } : {}),
      resolvePart: async (ref) => {
        if (resolvePartRef.current) return resolvePartRef.current(ref);
        if (ref.fileId && readFileByIdRef.current) return readFileByIdRef.current(ref.fileId);
        return null;
      },
      resolveCompanion: async (ref, uri) => resolveCompanionRef.current?.(ref, uri) ?? null,
    });

    (async () => {
      try {
        useStore.getState().resetForOpen();
        const warmKernel = useStore.getState().kernelStatus === "ready";
        useStore.setState((state) => ({
          doc: sceneDocument,
          past: [],
          future: [],
          lastTag: null,
          partGeomCache: new Map(),
          partLoadIssues: {},
          rebuildResult: null,
          selectedBody: null,
          selectedFeature: null,
          selFaces: [],
          selEdges: [],
          mode: "model",
          display: {
            ...state.display,
            showGrid,
            showEdges,
            showViewCube,
            showAxes,
            ortho: orthographic,
            background,
          },
        }));
        // Pure generated mesh documents do not need OpenCascade at all. Rebuilding them immediately
        // avoids making lightweight 3D consumers (Human Body, asset previews, cohort cards) wait for
        // the multi-megabyte B-rep kernel before a triangle can appear.
        const kernelFreeTypes = new Set([
          "makeHuman",
          "meshBody",
          "pointCloud",
          "gaussianSplat",
          "skeleton",
          "volume",
          "molecule",
          "graph",
        ]);
        const kernelFree = Object.values(sceneDocument.features).every(
          (f) => !!f && kernelFreeTypes.has(f.type),
        );
        if (kernelFree) {
          const result = rebuild(sceneDocument, null, new Map());
          useStore.setState({ rebuildResult: result, rebuilding: false });
          if (cancelled) return;
          setLoading(false);
          onReadyRef.current?.();
          return;
        }
        // The placed files load while the document builds, each drawn as it lands (`loadParts`).
        const parts = useStore.getState().loadParts();
        parts.catch(() => undefined);
        await useStore.getState().init();
        if (cancelled) return;
        if (warmKernel) await useStore.getState().rebuildNow();
        const state = useStore.getState();
        // A read-only embed has no banner and no Retry, so a server failure is still ITS failure: it
        // goes to the host's onError rather than rendering a scene quietly missing its solids.
        if (state.kernelStatus === "error" || state.rebuildFailure) {
          throw new Error(
            state.kernelError ??
              state.rebuildFailure?.message ??
              "The 3D geometry kernel failed to load",
          );
        }
        await parts;
        if (cancelled) return;
        setLoading(false);
        onReadyRef.current?.();
      } catch (cause) {
        if (cancelled) return;
        const error = cause instanceof Error ? cause : new Error(String(cause));
        setFatal(error.message);
        setLoading(false);
        onErrorRef.current?.(error);
      }
    })();

    return () => {
      cancelled = true;
      releaseHost();
    };
  }, [background, orthographic, sceneDocument, showAxes, showEdges, showGrid, showViewCube]);

  return (
    <div
      className={`threed-root threed-host${className ? ` ${className}` : ""}`}
      style={{ position: "relative", minWidth: 0, minHeight: 0 }}
    >
      <Viewport
        readOnly
        autoRotate={autoRotate}
        onAtomHover={onAtomHover}
        onMoleculeSelect={onMoleculeSelect}
        onPlanarFaceSelect={onPlanarFaceSelect}
        onPlanarFaceRefusal={onPlanarFaceRefusal}
        selectedMolecule={selectedMolecule}
        planarDrag={planarDrag}
        fitNonce={resetNonce}
        derivedAnnotations={derivedAnnotations}
      />
      {loading && (
        <div className="threed-scene-status" role="status">
          {t("loading")}
        </div>
      )}
      {fatal && (
        <div className="threed-scene-status threed-scene-error" role="alert">
          {fatal}
        </div>
      )}
      {!loading && !fatal && unresolved.length > 0 && (
        <div className="threed-scene-status threed-scene-warning" role="status">
          {t("unresolvedLinkedModels", { count: unresolved.length })}
        </div>
      )}
    </div>
  );
}

export default ThreeDScene;
