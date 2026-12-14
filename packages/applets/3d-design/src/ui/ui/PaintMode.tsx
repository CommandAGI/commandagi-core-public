"use client";

// Paint mode — paint onto a part's surface, in each face's UV (so paint wraps curved faces). It reuses the
// FULL Draw OP-GRAPH engine (see ./paintDraw): a body's paint is a Draw `OpGraph` over the UV atlas, its
// layer nodes built with the SAME app-3d-design builders the Draw (Paint) editor uses and rasterized with
// the SAME pure `evaluateDrawGraph(...).scene` — ONE drawing system, not a lite fork. Each body gets a
// deterministic UV atlas (paintAtlas) + a texture overlay; a raycast gives the hit's interpolated atlas-UV,
// which is where we paint. The paint graph + a baked texture persist per body in `bodyMeta.paint`, so they
// survive in the document and show in Object mode too (the main viewport samples the same baked texture).

import { useEffect, useRef } from "react";
import * as THREE from "three";
import { drawnArrays } from "../model/mesh-instance";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import { Pencil, Minus, Square, Circle, Type, ImagePlus, Eraser, Hand, Trash2 } from "lucide-react";
import type { OpGraph } from "@commandagi/app-draw/graph";
import { type PaintTool } from "../store/document";
import { useDocumentStore } from "../store/context";
import { DEFAULT_MATERIAL } from "@commandagi/3d-core/materials";
import { buildAtlasUVs } from "./paintAtlas";

import { setPaintCommit, setPaintClear, runPaintClear } from "./paintApi";
import { useTranslations } from "../../messages";
import { OptionField, OptionsSeparator } from "@commandagi/appkit-ui/studio/creative";
import { attachTrackpadGestures } from "@commandagi/appkit-ui";
import { ToolOptionsBar } from "@commandagi/appkit-ui/operations";
import { PAINT_TOOL } from "../../operations";
import { useStoredToolOptions } from "./declaredOperations";
import {
  PAINT_SIZE,
  paintGraphFrom,
  blankPaintGraph,
  paintLayerCount,
  primePaintImages,
  rasterizePaintGraph,
  uvToPage,
  appendStroke,
  updateStroke,
  appendShape,
  updateShape,
  appendText,
  appendSticker,
  type PaintPt,
  type PaintRasters,
  type ShapeKind,
} from "./paintDraw";

type Tool = PaintTool;

// The paint tool option's icons (its values are declared with PAINT_TOOL, operations.ts).
const TOOLS: { id: Tool; Icon: typeof Pencil }[] = [
  { id: "move", Icon: Hand },
  { id: "brush", Icon: Pencil },
  { id: "line", Icon: Minus },
  { id: "rect", Icon: Square },
  { id: "ellipse", Icon: Circle },
  { id: "text", Icon: Type },
  { id: "sticker", Icon: ImagePlus },
  { id: "eraser", Icon: Eraser },
];

const TEX = PAINT_SIZE;

interface BodyPaintObj {
  id: string;
  mesh: THREE.Mesh; // base body (raycast target)
  overlay: THREE.Mesh; // paint texture overlay (shares geometry)
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  tex: THREE.CanvasTexture;
  graph: OpGraph; // the body's paint artwork (a Draw op-graph over the UV atlas — the source of truth)
  rasters: PaintRasters; // decoded sticker pixels injected at eval, keyed by image-node id
}

export function PaintMode() {
  const useStore = useDocumentStore();
  const mountRef = useRef<HTMLDivElement | null>(null);
  // Tool state lives in the store (the tool row's options bar, PaintOptions); this canvas reads it.
  const tool = useStore((s) => s.paintTool);
  const color = useStore((s) => s.paintColor);
  const width = useStore((s) => s.paintWidth);
  const fill = useStore((s) => s.paintFill);
  const textValue = useStore((s) => s.paintText);
  const draftImage = useStore((s) => s.paintImage);
  const live = useRef({ tool, color, width, fill, textValue, draftImage });
  live.current = { tool, color, width, fill, textValue, draftImage };

  const refs = useRef<{
    renderer: THREE.WebGLRenderer;
    scene: THREE.Scene;
    camera: THREE.PerspectiveCamera;
    raycaster: THREE.Raycaster;
    bodies: BodyPaintObj[];
    orbit: { az: number; el: number; dist: number; target: THREE.Vector3 };
  } | null>(null);

  // The bodies painted on, by id: the scene is made again when they arrive or change. Made once, on entering Paint while
  // a rebuild was still running (just after a sculpt), it held no body, stayed black, and a stroke painted nothing.
  const bodyIds = useStore((s) => [...(s.rebuildResult?.meshes ?? []).map((m) => m.id), ...(s.rebuildResult?.meshBodies ?? []).map((m) => m.id)].join("|"));

  useEffect(() => {
    const mount = mountRef.current;
    if (!mount) return;
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    renderer.setPixelRatio(Math.min(2, window.devicePixelRatio));
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    mount.appendChild(renderer.domElement);
    renderer.domElement.style.cssText = "width:100%;height:100%;display:block;touch-action:none";

    const scene = new THREE.Scene();
    const pmrem = new THREE.PMREMGenerator(renderer);
    scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    scene.add(new THREE.AmbientLight(0xffffff, 0.6));
    const dl = new THREE.DirectionalLight(0xffffff, 1.0);
    dl.position.set(80, 60, 160);
    scene.add(dl);

    const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 100000);
    camera.up.set(0, 0, 1);

    const st = useStore.getState();
    // Paint every visible surface — OCC B-rep bodies (`meshes`, per-face atlas via buildAtlasUVs) AND
    // kernel-free mesh bodies (`meshBodies`), which arrive from rebuild carrying a REAL unwrapped atlas
    // (`mb.uv`, split geometry) so their paint maps exactly the same way and shows in object mode too.
    const targets: {
      id: string;
      positions: Float32Array;
      normals: Float32Array;
      indices: Uint32Array;
      uv: Float32Array;
      /** A placed model drawn as an instance: its file's arrays are placed by this (column-major). */
      matrix?: readonly number[];
    }[] = [
      ...(st.rebuildResult?.meshes ?? []).map((m) => ({
        id: m.id,
        positions: m.mesh.positions,
        normals: m.mesh.normals,
        indices: m.mesh.indices,
        uv: buildAtlasUVs(m.mesh),
      })),
      ...(st.rebuildResult?.meshBodies ?? []).map((mb) => {
        const drawn = drawnArrays(mb);
        return { id: mb.id, positions: drawn.positions, normals: drawn.normals, indices: mb.indices, uv: mb.uv, ...(drawn.matrix ? { matrix: drawn.matrix } : {}) };
      }),
    ];
    const bodies: BodyPaintObj[] = [];
    const box = new THREE.Box3();

    for (const m of targets) {
      const meta = st.doc.bodyMeta?.[m.id];
      if (meta?.visible === false) continue;
      const mat = meta?.material ?? DEFAULT_MATERIAL;
      const geo = new THREE.BufferGeometry();
      geo.setAttribute("position", new THREE.BufferAttribute(m.positions, 3));
      geo.setAttribute("normal", new THREE.BufferAttribute(m.normals, 3));
      geo.setAttribute("uv", new THREE.BufferAttribute(m.uv, 2));
      geo.setIndex(new THREE.BufferAttribute(m.indices, 1));
      const base = new THREE.Mesh(
        geo,
        new THREE.MeshStandardMaterial({
          color: new THREE.Color(mat.color),
          metalness: mat.metalness,
          roughness: mat.roughness,
          envMapIntensity: mat.envIntensity,
          side: THREE.DoubleSide,
        }),
      );
      base.userData.bodyId = m.id;
      if (m.matrix) {
        new THREE.Matrix4().fromArray(m.matrix as number[]).decompose(base.position, base.quaternion, base.scale);
        base.updateMatrixWorld();
      }
      scene.add(base);

      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = TEX;
      const ctx = canvas.getContext("2d")!;
      // Reuse the paint op-graph stored on the body (a blank graph for an unpainted / fresh body).
      const graph = paintGraphFrom(meta?.paint);
      const rasters: PaintRasters = {};
      const tex = new THREE.CanvasTexture(canvas);
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.anisotropy = 4;
      const overlay = new THREE.Mesh(
        geo,
        new THREE.MeshBasicMaterial({
          map: tex,
          transparent: true,
          depthWrite: false,
          polygonOffset: true,
          polygonOffsetFactor: -1,
          side: THREE.DoubleSide,
        }),
      );
      overlay.position.copy(base.position);
      overlay.quaternion.copy(base.quaternion);
      overlay.scale.copy(base.scale);
      scene.add(overlay);

      const obj: BodyPaintObj = { id: m.id, mesh: base, overlay, canvas, ctx, tex, graph, rasters };
      primePaintImages(graph, rasters, () => reraster(obj));
      reraster(obj);
      bodies.push(obj);

      geo.computeBoundingBox();
      if (geo.boundingBox) box.union(m.matrix ? geo.boundingBox.clone().applyMatrix4(base.matrixWorld) : geo.boundingBox);
    }

    const span = box.isEmpty() ? 80 : Math.max(box.getSize(new THREE.Vector3()).length(), 20);
    const orbit = { az: 0.7, el: 0.5, dist: span * 2.2, target: new THREE.Vector3() };
    if (!box.isEmpty()) box.getCenter(orbit.target);
    // Inherit the object-mode camera so entering Paint keeps the exact orientation the user was looking at
    // (Viewport spherical {θ,φ} ↔ orbit {az,el}: az=θ, el=π/2−φ).
    {
      const cam = useStore.viewport.get()?.getCameraState();
      if (cam) {
        orbit.az = cam.theta;
        orbit.el = Math.max(-1.5, Math.min(1.5, Math.PI / 2 - cam.phi));
        orbit.dist = cam.radius;
        orbit.target.set(cam.target[0], cam.target[1], cam.target[2]);
      }
    }
    const place = () => {
      const ce = Math.cos(orbit.el);
      camera.position.set(
        orbit.target.x + orbit.dist * ce * Math.cos(orbit.az),
        orbit.target.y + orbit.dist * ce * Math.sin(orbit.az),
        orbit.target.z + orbit.dist * Math.sin(orbit.el),
      );
      camera.lookAt(orbit.target);
    };
    place();

    const raycaster = new THREE.Raycaster();
    refs.current = { renderer, scene, camera, raycaster, bodies, orbit };

    function reraster(obj: BodyPaintObj) {
      rasterizePaintGraph(obj.ctx, obj.graph, obj.rasters);
      obj.tex.needsUpdate = true;
    }
    // Commit ALL bodies' paint into the document in one write (a single rebuild) — wired to the banner ✓.
    // (We don't write per stroke: setDoc triggers a full OCC rebuild.)
    setPaintCommit(() => {
      const r = refs.current;
      if (!r) return;
      useStore.getState().setDoc((d) => {
        const bodyMeta = { ...d.bodyMeta };
        for (const b of r.bodies) {
          const prev = bodyMeta[b.id] ?? {};
          if (paintLayerCount(b.graph) === 0) {
            const { paint: _drop, ...rest } = prev as Record<string, unknown>;
            bodyMeta[b.id] = rest as typeof prev;
          } else {
            bodyMeta[b.id] = {
              ...prev,
              paint: { tex: b.canvas.toDataURL("image/png"), graph: b.graph },
            };
          }
        }
        return { ...d, bodyMeta };
      });
    });
    // "Clear paint" lives on the main toolbar now; it reaches back into this canvas's paint graph.
    setPaintClear(() => {
      const r = refs.current;
      if (!r) return;
      for (const b of r.bodies) {
        b.graph = blankPaintGraph();
        b.rasters = {};
        reraster(b);
      }
    });

    // ── Interaction ────────────────────────────────────────────────────────────────────
    // Every tool appends a LAYER node (via ./paintDraw) to the target body's paint op-graph, in page-pixel
    // space (UV·PAINT_SIZE). The live/preview node is the last layer appended; a drag PATCHES that node's
    // params each move (setParams) until pointer-up ends the gesture. The graph is immutable, so each edit
    // reassigns `target.graph` to the new graph.
    let mode: "none" | "orbit" | "paint" = "none";
    let lx = 0,
      ly = 0;
    let target: BodyPaintObj | null = null;
    let strokePts: PaintPt[] | null = null;
    let shapeFrom: PaintPt | null = null;
    let liveId: string | null = null;

    const hit = (e: PointerEvent) => {
      const rect = renderer.domElement.getBoundingClientRect();
      const ndc = new THREE.Vector2(
        ((e.clientX - rect.left) / rect.width) * 2 - 1,
        -((e.clientY - rect.top) / rect.height) * 2 + 1,
      );
      raycaster.setFromCamera(ndc, camera);
      return (
        raycaster.intersectObjects(
          refs.current!.bodies.map((b) => b.mesh),
          false,
        )[0] ?? null
      );
    };
    const objFor = (h: THREE.Intersection) =>
      refs.current!.bodies.find((b) => b.mesh === h.object) ?? null;
    const uvOf = (h: THREE.Intersection): [number, number] | null =>
      h.uv ? [h.uv.x, 1 - h.uv.y] : null;

    const onDown = (e: PointerEvent) => {
      renderer.domElement.setPointerCapture(e.pointerId);
      lx = e.clientX;
      ly = e.clientY;
      const T = live.current.tool;
      if (e.button === 2 || e.shiftKey || T === "move") {
        mode = "orbit";
        return;
      }
      const h = hit(e);
      const uv = h ? uvOf(h) : null;
      if (!h || !uv) {
        mode = "orbit";
        return;
      }
      target = objFor(h);
      if (!target) {
        mode = "orbit";
        return;
      }
      mode = "paint";
      liveId = null;
      const pt = uvToPage(uv);
      const c = live.current.color,
        w = live.current.width;
      if (T === "brush" || T === "eraser") {
        strokePts = [pt];
        const erase = T === "eraser";
        const { graph, id } = appendStroke(
          target.graph,
          strokePts,
          c,
          erase ? Math.max(w, 0.02) : w,
          erase,
        );
        target.graph = graph;
        liveId = id;
        reraster(target);
      } else if (T === "line" || T === "rect" || T === "ellipse") {
        shapeFrom = pt;
        const { graph, id } = appendShape(
          target.graph,
          T as ShapeKind,
          pt,
          pt,
          c,
          w,
          live.current.fill,
        );
        target.graph = graph;
        liveId = id;
        reraster(target);
      } else if (T === "text") {
        const t = live.current.textValue.trim();
        if (t) {
          target.graph = appendText(target.graph, pt, t, c, w);
          reraster(target);
        }
        mode = "none";
      } else if (T === "sticker") {
        const img = live.current.draftImage;
        if (img) {
          const half = 0.1 * TEX;
          const { graph } = appendSticker(
            target.graph,
            target.rasters,
            img,
            { x: pt.x - half, y: pt.y - half },
            0.2 * TEX,
            0.2 * TEX,
            () => reraster(target!),
          );
          target.graph = graph;
          reraster(target);
        }
        mode = "none";
      }
    };
    const onMove = (e: PointerEvent) => {
      if (mode === "orbit") {
        orbit.az -= (e.clientX - lx) * 0.01;
        orbit.el = Math.max(-1.5, Math.min(1.5, orbit.el + (e.clientY - ly) * 0.01));
        lx = e.clientX;
        ly = e.clientY;
        place();
        return;
      }
      if (mode !== "paint" || !target || !liveId) return;
      const h = hit(e);
      const uv = h && objFor(h) === target ? uvOf(h) : null;
      if (!uv) return;
      const pt = uvToPage(uv);
      const T = live.current.tool;
      const c = live.current.color,
        w = live.current.width;
      if ((T === "brush" || T === "eraser") && strokePts) {
        strokePts.push(pt);
        const erase = T === "eraser";
        target.graph = updateStroke(
          target.graph,
          liveId,
          strokePts,
          c,
          erase ? Math.max(w, 0.02) : w,
          erase,
        );
        reraster(target);
      } else if ((T === "line" || T === "rect" || T === "ellipse") && shapeFrom) {
        target.graph = updateShape(
          target.graph,
          liveId,
          T as ShapeKind,
          shapeFrom,
          pt,
          c,
          w,
          live.current.fill,
        );
        reraster(target);
      }
    };
    const onUp = () => {
      mode = "none";
      strokePts = null;
      shapeFrom = null;
      liveId = null;
      target = null;
    };

    renderer.domElement.addEventListener("contextmenu", (ev) => ev.preventDefault());
    renderer.domElement.addEventListener("pointerdown", onDown);
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    const detachGestures = attachTrackpadGestures(renderer.domElement, {
      onZoom(factor) {
        orbit.dist = Math.max(span * 0.3, Math.min(span * 20, orbit.dist / factor));
        place();
      },
      onPan(dx, dy) {
        orbit.az -= dx * 0.006;
        orbit.el = Math.max(-1.45, Math.min(1.45, orbit.el + dy * 0.006));
        place();
      },
    });

    const resize = () => {
      const w = mount.clientWidth || 1,
        h = mount.clientHeight || 1;
      renderer.setSize(w, h, false);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(mount);

    let raf = 0;
    const loop = () => {
      renderer.render(scene, camera);
      raf = requestAnimationFrame(loop);
    };
    loop();

    return () => {
      // Hand the (possibly re-orbited) view back to the object-mode camera so leaving Paint is seamless too.
      useStore.viewport.get()?.applyCameraState({
        target: [orbit.target.x, orbit.target.y, orbit.target.z],
        radius: orbit.dist,
        theta: orbit.az,
        phi: Math.PI / 2 - orbit.el,
      });
      setPaintCommit(null);
      setPaintClear(null);
      cancelAnimationFrame(raf);
      ro.disconnect();
      renderer.domElement.removeEventListener("pointerdown", onDown);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      detachGestures();
      for (const b of bodies) {
        b.tex.dispose();
        (b.mesh.material as THREE.Material).dispose();
        (b.overlay.material as THREE.Material).dispose();
        b.mesh.geometry.dispose();
      }
      renderer.dispose();
      pmrem.dispose();
      if (renderer.domElement.parentElement === mount) mount.removeChild(renderer.domElement);
      refs.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bodyIds]);

  // The tool and its options are the tool row's options bar (PaintOptions) — this surface is just the paint canvas.
  return (
    <div className="threed-assembly">
      <div
        className="threed-assembly-canvas"
        ref={mountRef}
        data-paint-bodies={bodyIds ? bodyIds.split("|").length : 0}
        style={{ cursor: tool === "move" ? "grab" : "crosshair" }}
      />
    </div>
  );
}

/**
 * The paint tool and its options: the tool row's options bar while Paint is the mode, drawn from the paint tool's
 * declaration and kept in settings.json (`3d.tools.paint.<option>`). Each change applies to the next stroke. The
 * sticker's image is a file for this session, not a setting; "Clear" reaches the paint canvas via the paintApi bridge.
 */
export function PaintOptions() {
  const useStore = useDocumentStore();
  const t = useTranslations("editors.3d-design.paintMode");
  const setPaint = useStore((s) => s.setPaint);
  const [value, set] = useStoredToolOptions(PAINT_TOOL, (o) =>
    setPaint({ tool: o.tool as Tool, color: o.color as string, width: o.width as number, fill: o.fill as boolean, text: o.text as string }),
  );
  const onPickImage = (file: File | undefined) => {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () =>
      setPaint({ image: typeof reader.result === "string" ? reader.result : null });
    reader.readAsDataURL(file);
  };
  const icons = Object.fromEntries(TOOLS.map((item) => [item.id, <item.Icon size={13} />]));
  return (
    <ToolOptionsBar tool={PAINT_TOOL} value={value} onChange={set} icons={{ tool: icons }} className="threed-tool-options">
      {value.tool === "sticker" && (
        <OptionField label={t("stickerImage")}>
          <input
            type="file"
            accept="image/*"
            aria-label={t("stickerImage")}
            onChange={(e) => {
              onPickImage(e.target.files?.[0]);
              e.target.value = "";
            }}
            className="text-[11px]"
          />
        </OptionField>
      )}
      <OptionsSeparator />
      <button
        type="button"
        title={t("clearAllPaint")}
        aria-label={t("clear")}
        onClick={() => runPaintClear()}
        className="text-text-soft hover:bg-panel-3 grid h-6 w-6 place-items-center rounded-sm"
      >
        <Trash2 size={13} />
      </button>
    </ToolOptionsBar>
  );
}
