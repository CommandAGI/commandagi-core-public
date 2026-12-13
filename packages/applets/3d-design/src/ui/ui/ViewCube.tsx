import { useEffect, useRef, useState } from "react";
import { Check, ChevronDown, X } from "lucide-react";
import { useDocumentStore } from "../store/context";
import { ViewBar } from "./ViewBar";
import { type ThreeDViewName } from "./viewportApi";
import { CUBE_FACES as FACES, LABEL_SHOWN, VIEW_ITEMS, labelPlace } from "./standardViews";
import type { NamedView } from "@commandagi/3d-core/types";
import { useTranslations } from "../../messages";

/**
 * The viewport's orientation control — a draggable nav cube (drag to orbit; click a face to snap to
 * that standard view) plus a dropdown of the remaining view actions (Iso / standard views / Fit /
 * Fit selection / save+apply named views / exploded view). The faces and the views are one table each
 * (./standardViews), so the face a view looks at is the one labelled with its name.
 *
 * The cube reflects the LIVE camera: each frame it reads a CSS `matrix3d` from the viewport API
 * (world→view rotation, Y-flipped for CSS) and applies it, so it always shows what the camera sees.
 */

// Half the on-screen cube extent the labels sit at (px).
const LABEL_RADIUS = 30;

export function ViewCube({
  viewportId,
  views,
  onSaveView,
  onApplyView,
  onDeleteView,
}: {
  /**
   * THE PANE THIS CUBE BELONGS TO — and the reason this prop exists rather than the cube asking for
   * "the viewport".
   *
   * One cube is rendered inside EVERY pane of the split. Resolving the API through the FOCUSED pane
   * (which is what `useStore.viewport.get()` with no argument means) pointed all of them at one camera:
   * every cube showed the focused pane's orientation and every drag orbited it, so a 2x2 or 3x3 looked
   * like four or nine gizmos locked together. The focused-pane registry is right for the singleton
   * consumers — the export modal, Sculpt/Paint's camera hand-off, the deixis picker — and wrong for a
   * control that is physically inside one pane.
   */
  viewportId?: string;
  views: readonly NamedView[];
  onSaveView: () => void;
  /** Apply a saved view: its camera, and the ride it keeps (the camera then rides that thing). */
  onApplyView: (view: NamedView) => void;
  onDeleteView: (index: number) => void;
}) {
  const useStore = useDocumentStore();
  const t = useTranslations("editors.3d-design.viewCube");
  const cubeRef = useRef<HTMLDivElement>(null);
  const labelRefs = useRef<(HTMLSpanElement | null)[]>([]);
  const movedRef = useRef(false);
  const lastRef = useRef<{ x: number; y: number } | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);

  const explode = useStore((s) => s.display.explode);
  const setDisplay = useStore((s) => s.setDisplay);
  // Exploded-view animation: ping-pong the explode factor 0→100→0 so the assembly blooms apart and back.
  const [explodePlaying, setExplodePlaying] = useState(false);
  const explodeRaf = useRef(0);
  useEffect(() => {
    if (!explodePlaying) return;
    const PERIOD = 3200; // ms for a full 0→100→0 cycle
    const start = performance.now();
    const loop = () => {
      const phase = ((performance.now() - start) % PERIOD) / PERIOD;
      const tri = phase < 0.5 ? phase * 2 : 2 - phase * 2; // triangle wave 0→1→0
      useStore.getState().setDisplay({ explode: Math.round(tri * 100) });
      explodeRaf.current = requestAnimationFrame(loop);
    };
    explodeRaf.current = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(explodeRaf.current);
  }, [explodePlaying]);
  // The cube uses real CSS perspective in perspective-camera mode, and is orthographic in ortho mode.
  const ortho = useStore((s) => s.display.ortho);

  // Sync the cube + its billboard labels to the live camera, once per frame.
  useEffect(() => {
    let raf = 0;
    const tick = () => {
      const api = useStore.viewport.get(viewportId);
      if (api) {
        if (cubeRef.current) cubeRef.current.style.transform = api.getNavCubeMatrix();
        const columns = api.getNavCubeColumns();
        for (let i = 0; i < FACES.length; i++) {
          const el = labelRefs.current[i];
          const face = FACES[i];
          if (!el || !face) continue;
          const at = labelPlace(face.dir, columns, LABEL_RADIUS);
          // Upright (no rotation), positioned over the face; fade out faces pointing away.
          el.style.transform = `translate(-50%, -50%) translate(${at.x}px, ${at.y}px)`;
          el.style.opacity = at.toViewer > LABEL_SHOWN ? "1" : "0";
        }
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [viewportId]);

  const onPointerDown = (e: React.PointerEvent) => {
    movedRef.current = false;
    lastRef.current = { x: e.clientX, y: e.clientY };
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const last = lastRef.current;
    if (!last) return;
    const dx = e.clientX - last.x;
    const dy = e.clientY - last.y;
    if (movedRef.current || Math.hypot(dx, dy) > 3) {
      // Capturing on press retargets pointer-up to the stage and steals a face button's click.
      // Capture only a drag; a stationary press must reach the face's normal click handler.
      if (!movedRef.current) (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
      movedRef.current = true;
      useStore.viewport.get(viewportId)?.orbitBy(dx, dy);
      lastRef.current = { x: e.clientX, y: e.clientY };
    }
  };
  const onPointerUp = () => {
    lastRef.current = null;
  };
  const clickFace = (view: ThreeDViewName) => {
    if (movedRef.current) return; // a drag, not a click
    useStore.viewport.get(viewportId)?.setView(view);
  };

  const act = (fn: (api: NonNullable<ReturnType<typeof useStore.viewport.get>>) => void) => {
    const api = useStore.viewport.get(viewportId);
    if (api) fn(api);
    setMenuOpen(false);
  };

  return (
    <div className="threed-navcube cagi-stage-safe-right">
      <div
        className="threed-navcube-stage"
        style={{ perspective: ortho ? undefined : "320px" }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        title={t("stageTitle")}
      >
        <div ref={cubeRef} className="threed-navcube-cube">
          {FACES.map((f) => (
            <button
              key={f.view}
              type="button"
              className="threed-navcube-face"
              data-shade={f.shade}
              style={{ transform: f.transform }}
              onClick={() => clickFace(f.view)}
              title={t(`viewNames.${f.view}`)}
              aria-label={t(`viewNames.${f.view}`)}
            />
          ))}
        </div>
        {/* Upright billboard labels — screen-aligned (never rotate with the cube) so they always read. */}
        <div className="threed-navcube-labels" aria-hidden>
          {FACES.map((f, i) => (
            <span
              key={f.view}
              ref={(el) => {
                labelRefs.current[i] = el;
              }}
              className="threed-navcube-label"
            >
              {t(`viewNames.${f.view}`)}
            </span>
          ))}
        </div>
      </div>

      <div className="threed-navcube-menuwrap">
        <button
          type="button"
          className="threed-navcube-trigger"
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          onClick={() => setMenuOpen((v) => !v)}
        >
          {t("viewsButton")} <ChevronDown size={13} />
        </button>
        {menuOpen && (
          <>
            <div className="threed-navcube-scrim" onClick={() => setMenuOpen(false)} />
            <div role="menu" className="threed-view-menu">
              {VIEW_ITEMS.map((v) => (
                <button
                  key={v}
                  role="menuitem"
                  type="button"
                  onClick={() => act((a) => a.setView(v))}
                >
                  {t(`viewNames.${v}`)}
                </button>
              ))}
              <div className="threed-view-menu-sep" />
              <button role="menuitem" type="button" onClick={() => act((a) => a.fit())}>
                {t("fit")}
              </button>
              <button role="menuitem" type="button" onClick={() => act((a) => a.fitSelection())}>
                {t("fitSelection")}
              </button>
              <div className="threed-view-menu-sep" />
              <button
                role="menuitem"
                type="button"
                onClick={() => {
                  setMenuOpen(false);
                  onSaveView();
                }}
              >
                {t("saveView")}
              </button>
              {views.map((v, i) => (
                <div key={i} className="threed-view-menu-named">
                  <button
                    type="button"
                    title={t("applyViewTitle")}
                    onClick={() => {
                      onApplyView(v);
                      setMenuOpen(false);
                    }}
                  >
                    {v.name}
                  </button>
                  <button
                    type="button"
                    className="danger"
                    title={t("deleteViewTitle")}
                    aria-label={t("deleteViewTitle")}
                    onClick={() => onDeleteView(i)}
                  >
                    <X size={14} />
                  </button>
                </div>
              ))}
              <div className="threed-view-menu-sep" />
              {/* The viewport display config (grid / edges / shaded / ortho / section / gizmo) — moved
                  here from the old floating bottom-left bar. ViewBar reads the store directly. */}
              <div className="threed-view-menu-display">
                <ViewBar />
              </div>
              <div className="threed-view-menu-sep" />
              {/* The exploded view: a slider row and a toggle row, the same rows as the display's above. */}
              <label className="threed-view-row" title={t("exploded")}>
                <span className="threed-view-row-label">{t("exploded")}</span>
                <input
                  type="range"
                  min={0}
                  max={100}
                  step={1}
                  value={explode}
                  aria-label={t("exploded")}
                  onChange={(e) => {
                    setExplodePlaying(false);
                    setDisplay({ explode: Number(e.target.value) });
                  }}
                />
              </label>
              <button
                type="button"
                role="menuitemcheckbox"
                className="threed-view-row"
                aria-checked={explodePlaying}
                title={explodePlaying ? t("stopTitle") : t("animateTitle")}
                onClick={() => setExplodePlaying((v) => !v)}
              >
                <span className="threed-view-row-label">{t("animate")}</span>
                {explodePlaying && <Check size={14} className="threed-view-row-check" />}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
