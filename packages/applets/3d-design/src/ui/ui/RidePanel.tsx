import { useCallback, useEffect, useState } from "react";
import { Icons } from "@commandagi/ui";
import { useDocumentStore } from "../store/context";
import { useTranslations } from "../../messages";
import { VIEWER_CAMERA_EVENT } from "./rideCameraLayer";
import type { Rideable } from "./viewportApi";

type RideView = "chase" | "cockpit" | "orbit";
const VIEWS: readonly { view: RideView; icon: keyof typeof Icons }[] = [
  { view: "chase", icon: "Camera" },
  { view: "cockpit", icon: "Eye" },
  { view: "orbit", icon: "Rotate" },
];
const KINDS: readonly Rideable["kind"][] = ["aircraft", "vessel", "satellite", "vehicle", "body"];
const REFRESH_MS = 2000;

/**
 * RIDE A THING over a georeferenced document (docs/worlds-and-runs.md § the Matrix's cameras): what the view draws now
 * (aircraft, vessels, satellites and ground vehicles, live or replayed, a run's aircraft, the document's bodies and
 * units) is listed by kind, each with whether it is live, recorded or simulated; the person picks one and a view (chase,
 * cockpit, orbit) and the camera rides it. The command is the one an agent's `ride` tool sends (the window's
 * `commandagi:viewer-camera` event), so a person and an agent ride the same way.
 */
export function RidePanel() {
  const t = useTranslations("editors.3d-design.rightPanel.rideSection");
  const useStore = useDocumentStore();
  const geo = useStore((s) => s.doc.environment?.georeference ?? null);
  const [rows, setRows] = useState<Rideable[]>([]);
  const [target, setTarget] = useState("");
  const [view, setView] = useState<RideView>("chase");
  const [riding, setRiding] = useState<{ target: string; view: RideView } | null>(null);

  const refresh = useCallback(() => {
    const vp = useStore.viewport.get();
    setRows(vp?.rideables() ?? []);
    setRiding(vp?.riding() ?? null);
  }, [useStore]);
  useEffect(() => {
    if (!geo) return;
    refresh();
    const id = setInterval(refresh, REFRESH_MS);
    return () => clearInterval(id);
  }, [geo, refresh]);

  const send = useCallback(
    (detail: unknown) => {
      window.dispatchEvent(new CustomEvent(VIEWER_CAMERA_EVENT, { detail }));
      refresh();
    },
    [refresh],
  );
  const ride = (id: string, v: RideView) => {
    setTarget(id);
    setView(v);
    if (id) send({ mode: "ride", target: id, view: v });
  };

  if (!geo) return null;
  const chosen = target || riding?.target || "";
  return (
    <div className="section">
      <div className="section-title">{t("title")}</div>
      <div className="section-body">
        <div className="row">
          <select aria-label={t("subjectLabel")} data-testid="ride-subject" value={chosen} onChange={(e) => ride(e.target.value, view)}>
            <option value="">{rows.length === 0 ? t("noSubjects") : t("pickSubject")}</option>
            {KINDS.map((kind) => {
              const of = rows.filter((r) => r.kind === kind);
              if (!of.length) return null;
              return (
                <optgroup key={kind} label={t(`kinds.${kind}`)}>
                  {of.map((r) => (
                    <option key={r.id} value={r.id}>
                      {t("row", { name: r.label && r.label !== r.id ? `${r.label} (${r.id})` : r.id, timing: t(`timings.${r.timing ?? "document"}`) })}
                    </option>
                  ))}
                </optgroup>
              );
            })}
          </select>
          <button type="button" className="icon-button" data-testid="ride-refresh" title={t("refresh")} aria-label={t("refresh")} onClick={refresh}>
            <Icons.Refresh className="h-3.5 w-3.5" />
          </button>
        </div>
        <div className="row" role="radiogroup" aria-label={t("viewLabel")}>
          {VIEWS.map(({ view: v, icon }) => {
            const Icon = Icons[icon];
            return (
              <button
                key={v}
                type="button"
                role="radio"
                aria-checked={view === v}
                data-view={v}
                className={`icon-button${view === v ? " active" : ""}`}
                title={t(`views.${v}`)}
                aria-label={t(`views.${v}`)}
                onClick={() => ride(chosen, v)}
              >
                <Icon className="h-3.5 w-3.5" />
              </button>
            );
          })}
          <button type="button" className="icon-button" data-testid="ride-go" title={t("ride")} aria-label={t("ride")} disabled={!chosen} onClick={() => ride(chosen, view)}>
            <Icons.Play className="h-3.5 w-3.5" />
          </button>
          <button type="button" className="icon-button" data-testid="ride-stop" title={t("stop")} aria-label={t("stop")} disabled={!riding} onClick={() => (setTarget(""), send({ mode: "free" }))}>
            <Icons.Stop className="h-3.5 w-3.5" />
          </button>
        </div>
        {riding && <div className="muted" data-testid="ride-now">{t("now", { target: riding.target, view: t(`views.${riding.view}`) })}</div>}
      </div>
    </div>
  );
}
