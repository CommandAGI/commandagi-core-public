import { Fragment, useRef, type ReactNode } from "react";
import { Check } from "lucide-react";
import { type SectionPlane, type GizmoMode } from "../store/document";
import { useDocumentStore } from "../store/context";
import { SHADE_MODES, FIELD_KINDS, type ShadeMode, type FieldKind } from "./shading";
import { BACKDROPS, type BackdropId } from "@commandagi/3d-core";
import { chooseBackdrop, shownBackdrop } from "./BackdropPanel";
import { useThreeDHostIfAny } from "./host";
import { useTranslations } from "../../messages";

/**
 * Viewport display controls: grid / edges / shaded / orthographic toggles, the
 * transform-gizmo mode (when a body is selected), and a section-view cutter that
 * can clip against XYZ planes OR the currently selected face (ephemeral plane).
 */
export function ViewBar() {
  const useStore = useDocumentStore();
  const t = useTranslations("editors.3d-design.viewBar");
  const display = useStore((s) => s.display);
  const docBackdrop = useStore((s) => s.doc.backdrop);
  const setDisplay = useStore((s) => s.setDisplay);
  const section = display.section;
  const selectedBody = useStore((s) => s.selectedBody);
  const gizmoMode = useStore((s) => s.gizmoMode);
  const setGizmoMode = useStore((s) => s.setGizmoMode);
  const selFaces = useStore((s) => s.selFaces);
  const sectionFromSelectedFace = useStore((s) => s.sectionFromSelectedFace);
  const fieldSourceFromSelectedFace = useStore((s) => s.fieldSourceFromSelectedFace);
  const snap = useStore((s) => s.snap);
  const setSnap = useStore((s) => s.setSnap);
  const gizmoSnap = snap.enabled && snap.grid;
  // A selected curve's handles (Viewport `CurveHandles`) snap to the same grid as the gizmo.
  const curveHandles = useStore((s) => {
    const f = s.mode === "model" && s.selectedFeature ? s.doc.features[s.selectedFeature] : undefined;
    return f?.type === "curve" && f.kind !== "helix" && Array.isArray(f.points);
  });
  // The view menu is drawn in an embedded scene too, which has no host: the backdrop then only shows.
  const host = useThreeDHostIfAny();
  const bgFileRef = useRef<HTMLInputElement>(null);

  // Upload a custom backdrop: show it immediately (data URL) AND persist the bytes to the Drive (the
  // serverless filesystem), so the image lives on the FS as the user asked.
  const onBgFile = async (file: File | undefined) => {
    if (!file) return;
    const dataUrl = await new Promise<string>((res, rej) => {
      const r = new FileReader();
      r.onload = () => res(r.result as string);
      r.onerror = rej;
      r.readAsDataURL(file);
    });
    setDisplay({ background: "custom", backgroundImage: dataUrl });
    try {
      if (host?.canEdit && host.onExportFile) {
        const buf = await file.arrayBuffer();
        await host.onExportFile(new Uint8Array(buf), file.name, file.type || "image/png");
      }
    } catch {
      /* image still shows from the data URL even if the Drive save fails */
    }
  };

  const GIZMOS: GizmoMode[] = [
    "translate",
    "rotate",
    "scale",
  ];

  // Every entry of the view menu is one row of one height, one type and one hover (owner, 2026-11-21): a toggle is
  // its name and a check while it is on; a choice is its name and the choice; a slider its name and the slider. No
  // row is an icon, so every name starts at one edge.
  const toggle = (on: boolean, label: string, title: string, onClick: () => void, extra?: Record<string, string>) => (
    <button
      type="button"
      role="menuitemcheckbox"
      className="threed-view-row"
      aria-checked={on}
      aria-pressed={on}
      aria-label={label}
      title={title}
      onClick={onClick}
      {...extra}
    >
      <span className="threed-view-row-label">{label}</span>
      {on && <Check size={14} className="threed-view-row-check" />}
    </button>
  );
  const action = (label: string, title: string, onClick: () => void, disabled?: boolean) => (
    <button type="button" role="menuitem" className="threed-view-row" aria-label={label} title={title} disabled={disabled} onClick={onClick}>
      <span className="threed-view-row-label">{label}</span>
    </button>
  );
  const row = (label: string, title: string, control: ReactNode) => (
    <label className="threed-view-row" title={title}>
      <span className="threed-view-row-label">{label}</span>
      {control}
    </label>
  );

  return (
    <div className="view-bar">
      {toggle(display.showGrid, t("grid"), t("grid"), () => setDisplay({ showGrid: !display.showGrid }))}
      {toggle(display.showEdges, t("edges"), t("edges"), () => setDisplay({ showEdges: !display.showEdges }))}
      {/* Sketches drawn over the model in object mode. On by default — a history modeller's user
          expects to see what a body was made from without opening the sketch. */}
      {toggle(display.showSketches !== false, t("sketches"), t("sketchesTitle"), () =>
        setDisplay({ showSketches: display.showSketches === false }),
      )}
      {toggle(display.ortho, t("orthographic"), t("orthoTitle"), () => setDisplay({ ortho: !display.ortho }))}
      {row(
        t("shading"),
        t("shadeModeTitle"),
        <select
          value={display.shadeMode}
          aria-label={t("shadeModeTitle")}
          onChange={(e) => setDisplay({ shadeMode: e.target.value as ShadeMode })}
        >
          {SHADE_MODES.map((m) => (
            <option key={m.id} value={m.id} title={t(`shadeModes.${m.id}.hint`)}>
              {t(`shadeModes.${m.id}.label`)}
            </option>
          ))}
        </select>,
      )}
      {display.shadeMode === "field" && (
        <>
          {row(
            t("field"),
            t("fieldTitle"),
            <select
              value={display.field.kind}
              aria-label={t("fieldTitle")}
              onChange={(e) => setDisplay({ field: { kind: e.target.value as FieldKind } })}
            >
              {FIELD_KINDS.map((f) => (
                <option key={f.id} value={f.id}>
                  {t(`fieldKinds.${f.id}`)}
                </option>
              ))}
            </select>,
          )}
          {row(
            t("falloff"),
            t("falloffTitle", { value: display.field.falloff }),
            <input
              type="range"
              min={5}
              max={200}
              step={1}
              value={display.field.falloff}
              aria-label={t("falloff")}
              onChange={(e) => setDisplay({ field: { falloff: Number(e.target.value) } })}
            />,
          )}
          {row(t("legend"), t("legendTitle"), <span className="field-legend" aria-hidden />)}
          {action(t("sourceFromFace"), t("sourceFromFaceTitle"), fieldSourceFromSelectedFace, selFaces.length === 0)}
          {display.field.source &&
            action(t("centerReset"), t("centerResetTitle"), () => setDisplay({ field: { source: null } }))}
        </>
      )}

      {/* Scene backdrop — studio / environment presets + "upload your own" (stored on the Drive). */}
      {row(
        t("background"),
        t("backgroundTitle"),
        <select
          value={shownBackdrop({ backdrop: docBackdrop }, display)}
          aria-label={t("backgroundTitle")}
          onChange={(e) => {
            const v = e.target.value as BackdropId | "custom" | "upload";
            if (v === "upload") bgFileRef.current?.click();
            else if (v !== "custom") chooseBackdrop(useStore, v);
          }}
        >
          {BACKDROPS.map((id) => (
            <option key={id} value={id}>
              {t(`bgPresets.${id}`)}
            </option>
          ))}
          {display.background === "custom" && <option value="custom">{t("customImage")}</option>}
          <option value="upload">{t("uploadImage")}</option>
        </select>,
      )}
      <input
        ref={bgFileRef}
        type="file"
        accept="image/*"
        style={{ display: "none" }}
        onChange={(e) => {
          void onBgFile(e.target.files?.[0]);
          e.target.value = "";
        }}
      />

      {selectedBody && (
        <>
          <span className="sep" />
          {GIZMOS.map((m) => (
            <Fragment key={m}>
              {toggle(gizmoMode === m, t(`gizmos.${m}`), t("gizmoTitle", { label: t(`gizmos.${m}`) }), () => setGizmoMode(m))}
            </Fragment>
          ))}
        </>
      )}
      {!selectedBody && curveHandles && <span className="sep" />}
      {(selectedBody || curveHandles) &&
        toggle(
          gizmoSnap,
          t("snap"),
          selectedBody ? t("snapTitle", { size: snap.gridSize }) : t("curveSnapTitle", { size: snap.gridSize }),
          () => setSnap({ enabled: true, grid: !gizmoSnap }),
          { "data-snap": "grid" },
        )}

      <span className="sep" />

      {toggle(section.enabled, t("section"), t("sectionTitle"), () =>
        setDisplay({ section: { enabled: !section.enabled } }),
      )}
      {section.enabled && (
        <>
          {section.from
            ? action(t("facePlaneClear"), t("facePlaneClearTitle"), () => setDisplay({ section: { from: null } }))
            : row(
                t("sectionPlane"),
                t("sectionTitle"),
                <select
                  value={section.plane}
                  aria-label={t("sectionPlane")}
                  onChange={(e) => setDisplay({ section: { plane: e.target.value as SectionPlane } })}
                >
                  <option value="XY">XY</option>
                  <option value="XZ">XZ</option>
                  <option value="YZ">YZ</option>
                </select>,
              )}
          {action(t("fromFace"), t("fromFaceTitle"), () => sectionFromSelectedFace(), selFaces.length === 0)}
          {row(
            t("sectionPosition", { value: section.position.toFixed(1) }),
            t("sectionTitle"),
            <input
              type="range"
              min={-200}
              max={200}
              step={0.5}
              value={section.position}
              aria-label={t("sectionPosition", { value: section.position.toFixed(1) })}
              onChange={(e) => setDisplay({ section: { position: Number(e.target.value) } })}
            />,
          )}
          {toggle(section.flip, t("flip"), t("flipTitle"), () => setDisplay({ section: { flip: !section.flip } }))}
        </>
      )}
    </div>
  );
}
