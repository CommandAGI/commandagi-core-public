import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { FileOutput, Maximize2, X, ZoomIn, ZoomOut } from "lucide-react";
import { IconButton } from "@commandagi/ui";
import { track } from "@commandagi/appkit-ui";
import { parseCssColor } from "@commandagi/2d-core/color";
import {
  domImageSource,
  renderSceneToCanvas,
  type Canvas2DContext,
} from "@commandagi/2d-core/2d/backends/canvas2d";
import { DRAFT_POLICY } from "@commandagi/2d-core/2d/runtime";
import { rectOfSize } from "@commandagi/2d-core/image";
import { useDocumentStore } from "../store/context";
import { useTranslations } from "../../messages";
import type { Sketch } from "@commandagi/3d-core/sketch/types";
import {
  buildSketchViewScene,
  fitSketchView,
  panBy,
  pickSketchEntity,
  sketchViewStyle,
  zoomAbout,
  type Size,
  type SketchView,
  type SketchViewScene,
} from "./sketchView2dMath";

const DOM_IMAGES = domImageSource();

/**
 * The sketch that a 2D view would show right now: the one being edited, else the sketch feature
 * selected in the tree, else none. One rule, read by the pane and by the tool-row toggle alike.
 */
export function useViewableSketchId(): string | null {
  const useStore = useDocumentStore();
  return useStore((s) => {
    if (s.mode === "sketch" && s.activeSketch) return s.activeSketch;
    const sel = s.selectedFeature;
    return sel && s.doc.features[sel]?.type === "sketch" ? sel : null;
  });
}

/**
 * THE 2D SKETCH VIEW — the sketch flat, drawn by graphics' `sketchToScene2D` through the Canvas2D
 * backend, beside (desktop) or over (phone) the 3D viewport.
 *
 * It is a second VIEW of one sketch, not a second editor: selection is the store's `sketchSelection`,
 * the same ids the 3D viewport selects, so a click here highlights the entity there and the sketch
 * ribbon's constraint buttons act on it. Clicking an entity of a sketch that is merely SELECTED in the
 * tree opens that sketch for editing and selects the entity — the one thing a click on a sketch entity
 * can mean. Drag pans, the wheel and a pinch zoom about the pointer, and Fit frames the drawing.
 */
export function SketchView2D() {
  const useStore = useDocumentStore();
  const t = useTranslations("editors.3d-design.sketchView2D");
  const open = useStore((s) => s.sketchView2D);
  const sketchId = useViewableSketchId();
  const feature = useStore((s) => (sketchId ? s.doc.features[sketchId] : undefined));
  const sketch: Sketch | null = feature && feature.type === "sketch" ? feature.sketch : null;
  const editing = useStore((s) => s.mode === "sketch" && s.activeSketch === sketchId);
  const selection = useStore((s) => s.sketchSelection);

  const hostRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [size, setSize] = useState<Size>({ width: 0, height: 0 });
  const [view, setView] = useState<SketchView | null>(null);
  const builtRef = useRef<SketchViewScene | null>(null);
  const [dropped, setDropped] = useState(0);

  // Track the pane's size; the canvas backing store follows it at device resolution.
  useLayoutEffect(() => {
    const el = hostRef.current;
    if (!el) return;
    const measure = () => setSize({ width: el.clientWidth, height: el.clientHeight });
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [open, sketchId]);

  // Frame the sketch when the view opens or switches to another sketch — not on every edit, which would
  // yank the camera out from under a user who zoomed in to work on a corner.
  const framedFor = useRef<string | null>(null);
  useEffect(() => {
    if (!open || !sketch || size.width === 0 || size.height === 0) return;
    if (framedFor.current === sketchId) return;
    framedFor.current = sketchId;
    setView(fitSketchView(sketch, size));
  }, [open, sketch, sketchId, size]);
  useEffect(() => {
    if (!open) framedFor.current = null;
  }, [open]);

  useEffect(() => {
    if (open && sketchId)
      track("sketch_view_2d_opened", { editing, segments: sketch?.segmentOrder.length ?? 0 });
    // Once per open/switch; `editing` and the count are context, not triggers.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, sketchId]);

  // Theme tokens for the labels and the selection, re-read when the theme flips.
  const [themeTick, setThemeTick] = useState(0);
  useEffect(() => {
    const mo = new MutationObserver(() => setThemeTick((n) => n + 1));
    mo.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme", "style", "class"],
    });
    const mq = window.matchMedia?.("(prefers-color-scheme: dark)");
    const onMq = () => setThemeTick((n) => n + 1);
    mq?.addEventListener?.("change", onMq);
    return () => {
      mo.disconnect();
      mq?.removeEventListener?.("change", onMq);
    };
  }, []);
  const style = useMemo(() => {
    const el = hostRef.current;
    const token = (name: string) => {
      if (!el) return undefined;
      const v = getComputedStyle(el).getPropertyValue(name).trim();
      return v ? (parseCssColor(v) ?? undefined) : undefined;
    };
    return sketchViewStyle({
      text: token("--text"),
      muted: token("--muted"),
      accent: token("--accent"),
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [themeTick, open]);

  const selected = useMemo(() => new Set(selection), [selection]);

  // Draw. Every frame is a fresh scene from the builder — a sketch is small, and rebuilding keeps stroke
  // widths and label sizes in screen terms at every zoom.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!open || !canvas || !sketch || !view || size.width === 0) return;
    const dpr = window.devicePixelRatio || 1;
    const w = Math.round(size.width * dpr);
    const h = Math.round(size.height * dpr);
    if (canvas.width !== w) canvas.width = w;
    if (canvas.height !== h) canvas.height = h;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const built = buildSketchViewScene(sketch, view, size, editing ? selected : new Set(), style);
    builtRef.current = built;
    setDropped(built.degradations.filter((d) => d.severity === "dropped").length);
    renderSceneToCanvas(
      built.scene,
      {
        region: rectOfSize(size.width, size.height),
        scale: dpr,
        target: {
          sampleFormat: "rgba8",
          colorSpace: "srgb",
          alphaMode: "premultiplied",
          storage: "cpu",
          extent: { width: 0, height: 0 },
        },
        policy: DRAFT_POLICY,
      },
      { image: () => null },
      { ctx: ctx as unknown as Canvas2DContext, images: DOM_IMAGES, readback: false },
    );
  }, [open, sketch, view, size, selected, editing, style]);

  // ── gestures ────────────────────────────────────────────────────────────────────────────────────
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const gesture = useRef<{ moved: boolean; startX: number; startY: number; pinch: number | null }>({
    moved: false,
    startX: 0,
    startY: 0,
    pinch: null,
  });
  const local = (e: { clientX: number; clientY: number }) => {
    const r = canvasRef.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };

  const select = useCallback(
    (sx: number, sy: number, additive: boolean, pointer: "mouse" | "touch") => {
      if (!sketch || !view || !sketchId || !builtRef.current) return;
      const hit = pickSketchEntity(sketch, builtRef.current, view, size, sx, sy, pointer);
      const store = useStore.getState();
      if (!hit) {
        if (editing && !additive) store.clearSketchSelection();
        return;
      }
      // An armed pick of a sketch's entities takes the click: nothing is selected.
      if (store.armedPick?.kind === "entities") return store.takeArmedPick({ entities: [hit.id] });
      track("sketch_view_2d_selected", { kind: hit.kind, editing });
      if (!editing) {
        store.editSketch(sketchId);
        store.setSketchSelection([hit.id]);
        return;
      }
      store.toggleSketchSelection(hit.id, additive);
    },
    [sketch, view, sketchId, size, editing],
  );

  const onPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    const p = local(e);
    pointers.current.set(e.pointerId, p);
    if (pointers.current.size === 1)
      gesture.current = { moved: false, startX: p.x, startY: p.y, pinch: null };
    else if (pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()];
      gesture.current.pinch = Math.hypot(a!.x - b!.x, a!.y - b!.y);
      gesture.current.moved = true;
    }
  };
  const onPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const prev = pointers.current.get(e.pointerId);
    if (!prev || !view) return;
    const p = local(e);
    pointers.current.set(e.pointerId, p);
    if (pointers.current.size === 2 && gesture.current.pinch) {
      const [a, b] = [...pointers.current.values()];
      const d = Math.hypot(a!.x - b!.x, a!.y - b!.y);
      const factor = d / gesture.current.pinch;
      gesture.current.pinch = d;
      setView((v) => (v ? zoomAbout(v, size, factor, (a!.x + b!.x) / 2, (a!.y + b!.y) / 2) : v));
      return;
    }
    if (
      !gesture.current.moved &&
      Math.hypot(p.x - gesture.current.startX, p.y - gesture.current.startY) < 4
    )
      return;
    gesture.current.moved = true;
    setView((v) => (v ? panBy(v, p.x - prev.x, p.y - prev.y) : v));
  };
  const onPointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const had = pointers.current.delete(e.pointerId);
    if (!had || pointers.current.size > 0) return;
    if (!gesture.current.moved) {
      const p = local(e);
      select(
        p.x,
        p.y,
        e.shiftKey || e.metaKey || e.ctrlKey,
        e.pointerType === "touch" ? "touch" : "mouse",
      );
    }
  };

  // The wheel needs a NON-passive listener to keep the page from scrolling under the zoom.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !open) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const p = local(e);
      setView((v) => (v ? zoomAbout(v, size, Math.exp(-e.deltaY * 0.0015), p.x, p.y) : v));
    };
    canvas.addEventListener("wheel", onWheel, { passive: false });
    return () => canvas.removeEventListener("wheel", onWheel);
  }, [open, size, sketchId]);

  const zoomStep = (factor: number) =>
    setView((v) => (v ? zoomAbout(v, size, factor, size.width / 2, size.height / 2) : v));
  const fit = () => {
    if (!sketch) return;
    track("sketch_view_2d_fit", {});
    setView(fitSketchView(sketch, size));
  };

  if (!open || !sketchId || !sketch) return null;
  const empty = sketch.segmentOrder.length === 0;

  return (
    <section className="threed-sketch2d" aria-label={t("title", { name: feature?.name ?? "" })}>
      <header className="threed-sketch2d-bar">
        <span className="text-text-strong min-w-0 flex-1 truncate text-sm font-medium">
          {t("title", { name: feature?.name ?? "" })}
        </span>
        {dropped > 0 && (
          <span className="text-warn shrink-0 text-xs">{t("dropped", { count: dropped })}</span>
        )}
        <IconButton aria-label={t("fit")} title={t("fit")} onClick={fit} disabled={empty}>
          <Maximize2 size={18} />
        </IconButton>
        <IconButton
          aria-label={t("zoomOut")}
          title={t("zoomOut")}
          onClick={() => zoomStep(1 / 1.4)}
        >
          <ZoomOut size={18} />
        </IconButton>
        <IconButton aria-label={t("zoomIn")} title={t("zoomIn")} onClick={() => zoomStep(1.4)}>
          <ZoomIn size={18} />
        </IconButton>
        <IconButton
          aria-label={t("export")}
          title={t("export")}
          disabled={empty}
          onClick={() => useStore.getState().openSketchExportModal(sketchId)}
        >
          <FileOutput size={18} />
        </IconButton>
        <IconButton
          aria-label={t("close")}
          title={t("close")}
          onClick={() => {
            track("sketch_view_2d_closed", {});
            useStore.getState().setSketchView2D(false);
          }}
        >
          <X size={18} />
        </IconButton>
      </header>
      <div ref={hostRef} className="threed-sketch2d-stage">
        <canvas
          ref={canvasRef}
          className="threed-sketch2d-canvas"
          role="img"
          aria-label={t("canvasLabel", { segments: sketch.segmentOrder.length })}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerUp}
        />
        {empty && <p className="threed-sketch2d-empty text-muted text-sm">{t("empty")}</p>}
      </div>
    </section>
  );
}
