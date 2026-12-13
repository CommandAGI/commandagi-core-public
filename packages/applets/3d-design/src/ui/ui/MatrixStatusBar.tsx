/**
 * The status bar on the foot of a georeferenced view (the Matrix, in a pane and in an embed): the reality badge, a
 * scale bar, the camera's height, the place under the pointer (else the view's centre), the ground's height there, the
 * date of the photo drawn there, and each drawn layer's credit. Its values are ./matrixStatus's, from what the view
 * already holds; it fetches nothing. docs/worlds-and-runs.md § the status bar.
 *
 * No layout shift: the bar lies over the canvas, its height is fixed, and every value has a cell of fixed width in
 * tabular figures, so a value that changes never moves another. On a narrow view (a phone) it shows the scale and the
 * credit alone; a tap opens the rest above it. A click on the credit opens each layer's source, licence and date.
 * The bar writes its values as `data-status` (JSON), which a journey and a test read.
 */
import { useEffect, useRef, useState, type CSSProperties } from "react";
import { useFormatContext } from "@commandagi/appkit-ui/intl";
import { useTranslations } from "../../messages";
import { heightLabel, latLonLabel, lengthLabel, type MatrixStatus } from "./matrixStatus";

/** How often the bar reads the view (ms): four times a second follows a pointer without costing a frame. */
const READ_EVERY_MS = 250;
/** A view narrower than this (CSS px) shows the compact bar. */
const COMPACT_BELOW_PX = 560;
const BAR_PX = 24;
const SCALE_MAX_PX = 96;

const cell = (ch: number): CSSProperties => ({ flex: `0 0 ${ch}ch`, width: `${ch}ch`, overflow: "hidden", whiteSpace: "nowrap", textOverflow: "ellipsis" });
const REALITY_COLOUR: Record<MatrixStatus["reality"], string> = { live: "#2fbf71", recorded: "#e0a030", simulated: "#5b9cff" };

export function MatrixStatusBar({ read }: { read: () => MatrixStatus | null }) {
  const t = useTranslations("editors.3d-design.matrixStatus");
  const fmt = useFormatContext();
  const [status, setStatus] = useState<MatrixStatus | null>(() => read());
  const [compact, setCompact] = useState(false);
  const [open, setOpen] = useState(false);
  const bar = useRef<HTMLDivElement>(null);
  const readRef = useRef(read);
  readRef.current = read;

  useEffect(() => {
    let last = "";
    const tick = () => {
      const s = readRef.current();
      const json = s ? JSON.stringify(s) : "";
      // A view that did not change is not drawn again.
      if (json !== last) {
        last = json;
        setStatus(s);
      }
      const width = bar.current?.parentElement?.clientWidth;
      if (width) setCompact(width < COMPACT_BELOW_PX);
    };
    tick();
    const id = setInterval(tick, READ_EVERY_MS);
    return () => clearInterval(id);
  }, []);

  if (!status) return null;
  const s = status;
  const place = s.point ? latLonLabel(s.point.latDeg, s.point.lonDeg) : t("noGround");
  const ground = s.point ? t("elevation", { height: heightLabel(s.point.groundM, fmt) }) : "";
  const imagery = !s.imagery
    ? ""
    : s.imagery.date
      ? t("imagery", { date: s.imagery.date })
      : s.imagery.published
        ? t("imageryPublished", { date: s.imagery.published })
        : t("imageryUndated");
  const credit = [...new Set(s.credits.map((c) => c.attribution))].join(" · ");
  const badge = (
    <span
      className="viewport-status-reality"
      data-reality={s.reality}
      title={t(`realityTitle.${s.reality}`)}
      style={{ ...cell(10), display: "inline-flex", alignItems: "center", gap: 5, fontWeight: 600 }}
    >
      <span aria-hidden style={{ width: 7, height: 7, borderRadius: 999, background: REALITY_COLOUR[s.reality], flex: "0 0 7px" }} />
      {t(`reality.${s.reality}`)}
    </span>
  );
  const scale = (
    <span className="viewport-status-scale" title={t("scale")} style={{ flex: `0 0 ${SCALE_MAX_PX + 56}px`, display: "inline-flex", alignItems: "center", gap: 6 }}>
      <span aria-hidden style={{ display: "inline-block", width: s.scale.px, height: 5, borderLeft: "1px solid currentColor", borderRight: "1px solid currentColor", borderBottom: "1px solid currentColor" }} />
      <span>{lengthLabel(s.scale.metres)}</span>
    </span>
  );
  const creditButton = (
    <button
      type="button"
      className="viewport-status-credit"
      title={t("credits")}
      aria-expanded={open}
      onClick={(e) => {
        e.stopPropagation();
        setOpen((o) => !o);
      }}
      style={{ flex: "1 1 0", minWidth: 0, display: "inline-flex", alignItems: "center", justifyContent: "flex-end", gap: 6, background: "none", border: 0, padding: 0, color: "inherit", font: "inherit", cursor: "pointer", textAlign: "right" }}
    >
      {/* A source's own logo where its terms ask for it on the map face (the Lands Department's), before the words. */}
      {s.logos.map((src) => (
        <img key={src} src={src} alt="" height={14} style={{ background: "#fff", padding: "1px 3px", borderRadius: 2 }} />
      ))}
      <span style={{ overflow: "hidden", whiteSpace: "nowrap", textOverflow: "ellipsis" }}>{credit}</span>
    </button>
  );
  const rows: [string, string][] = [
    [t("realityLabel"), t(`reality.${s.reality}`)],
    [t(s.at === "pointer" ? "pointer" : "centre"), place],
    [t("elevationLabel"), s.point ? heightLabel(s.point.groundM, fmt) : "—"],
    [t("cameraLabel"), heightLabel(s.cameraM, fmt)],
    [t("imageryLabel"), `${s.imagery?.date ?? (s.imagery?.published ? t("imageryPublished", { date: s.imagery.published }) : s.imagery ? t("imageryUndated") : "—")}${s.imageryMixed ? ` (${t("imageryMixed")})` : ""}`],
  ];
  return (
    <div
      ref={bar}
      className="viewport-status-bar"
      role="status"
      aria-label={t("bar")}
      data-status={JSON.stringify(s)}
      data-compact={compact ? "true" : "false"}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={() => compact && setOpen((o) => !o)}
      style={{
        position: "absolute", left: 0, right: 0, bottom: 0, height: BAR_PX, boxSizing: "border-box", padding: "0 8px",
        display: "flex", alignItems: "center", gap: 14, fontSize: 11, lineHeight: `${BAR_PX}px`, fontVariantNumeric: "tabular-nums",
        color: "var(--text, #e8e8e8)", background: "color-mix(in srgb, var(--surface, #1b1b1b) 78%, transparent)",
                // Open, its details stand over the view's other overlays (the bodies button is z 40).
        borderTop: "1px solid color-mix(in srgb, var(--border, #555) 60%, transparent)", zIndex: open ? 45 : 3, userSelect: "none",
      }}
    >
      {!compact && badge}
      {scale}
      {!compact && (
        <>
          <span className="viewport-status-camera" style={cell(17)}>{t("camera", { height: heightLabel(s.cameraM, fmt) })}</span>
          <span className="viewport-status-place" title={t(s.at === "pointer" ? "pointer" : "centre")} style={cell(27)}>{place}</span>
          <span className="viewport-status-ground" style={cell(15)}>{ground}</span>
          <span className="viewport-status-imagery" style={cell(20)}>{imagery}</span>
        </>
      )}
      {creditButton}
      {open && (
        <div
          className="viewport-status-details"
          onClick={(e) => e.stopPropagation()}
          style={{
            position: "absolute", right: 0, bottom: BAR_PX, left: compact ? 0 : "auto", width: compact ? "auto" : 460, maxHeight: "50vh",
            overflowY: "auto", boxSizing: "border-box", padding: "8px 10px", fontSize: 11, lineHeight: 1.45,
            background: "var(--surface, #1b1b1b)", color: "var(--text, #e8e8e8)", border: "1px solid var(--border, #555)",
            borderRadius: "6px 6px 0 0", boxShadow: "0 -8px 24px rgba(0,0,0,0.25)", userSelect: "text", cursor: "auto",
          }}
        >
          {compact && (
            <dl style={{ display: "grid", gridTemplateColumns: "auto 1fr", gap: "2px 10px", margin: "0 0 8px" }}>
              {rows.map(([k, v]) => (
                <div key={k} style={{ display: "contents" }}>
                  <dt style={{ color: "var(--text-muted, #999)" }}>{k}</dt>
                  <dd style={{ margin: 0 }}>{v}</dd>
                </div>
              ))}
            </dl>
          )}
          <div style={{ fontWeight: 600, marginBottom: 4 }}>{t("credits")}</div>
          <ul style={{ listStyle: "none", margin: 0, padding: 0 }}>
            {s.credits.map((c, i) => (
              <li key={`${c.layer}:${c.source}:${c.date ?? ""}:${i}`} style={{ padding: "3px 0", borderTop: i ? "1px solid color-mix(in srgb, var(--border, #555) 50%, transparent)" : undefined }}>
                <div>
                  <b>{t(`layer.${c.layer}`)}</b> · {c.source}
                  {c.date ? ` · ${c.date}` : ""}
                </div>
                <div style={{ color: "var(--text-muted, #999)" }}>
                  {c.licence ? `${t("licence", { licence: c.licence })} · ` : ""}
                  {c.attribution}
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
