import { useSyncExternalStore } from "react";
import { Section } from "../Section";
import { useTranslations } from "../../../messages";
import { opsReadout, OPS_COLORS, LiveOps } from "../../../sim/live-ops";

const pct = (v: number) => `${Math.round((Number.isFinite(v) ? v : 0) * 100)}%`;
const num = (v: number) => (Number.isFinite(v) ? String(+v.toPrecision(3)) : "–");
const clock = (s: number) => `${Math.floor(s / 86400) + 1}d ${String(Math.floor((s % 86400) / 3600)).padStart(2, "0")}:${String(Math.floor((s % 3600) / 60)).padStart(2, "0")}`;

/**
 * The plants of the live world (sim/live-ops.ts; docs/factories.md § 2): each one's metrics (said to be simulated), its
 * stations with their states as colours and tooltips, its stock and work in process, its orders and its events, with
 * playback over the events seen. Its machines are tinted in the view by the same colours. The simulation editor is where
 * a plant is changed; this panel shows it as it runs.
 */
export function OperationsPanel() {
  const t = useTranslations("editors.3d-design.dynamicsPanel");
  const readout = useSyncExternalStore(opsReadout.subscribe, opsReadout.get, opsReadout.get);
  if (!readout) return null;
  const live = LiveOps.active(), end = live?.events().at(-1)?.t ?? 0;
  return (
    <Section id="dynamics-ops" title={t("ops.section")} defaultOpen={true}>
      {readout.systems.map((y) => (
        <div key={y.id} className="threed-dyn-ops" data-ops-system={y.id} data-ops-bottleneck={y.bottleneck ?? ""}>
          <div className="threed-dyn-simhead">
            {y.id} <span className="threed-dyn-basis" title={t("ops.basisTitle")} data-ops-basis="simulated">{t("ops.simulated")}</span>
          </div>
          <div className="hintline">{t("ops.readout", { takt: num(y.takt), rate: num(y.rate), wip: num(y.wip), completed: num(y.completed), oee: pct(y.oee) })}</div>
          <div className="hintline" title={t(`ops.rule.${y.rule === "active-share" ? "active" : y.rule === "demand-limited" ? "demand" : "none"}`)}>
            {y.bottleneck ? t("ops.bottleneck", { station: y.bottleneck }) : y.rule === "demand-limited" ? t("ops.waiting") : t("ops.early")}
          </div>
          {y.stations.map((s) => (
            <div key={s.id} className="threed-dyn-ops-station" data-ops-station={s.id} data-ops-state={s.state}
              title={t("ops.stationTitle", { state: t(`ops.state.${s.state}`), active: pct(s.utilization), blocked: pct(s.blockedShare), starved: pct(s.starvedShare), down: pct(s.downShare), done: num(s.done), scrap: num(s.scrap) }) + "\n" + s.machines.map((m) => `${m.id}: ${t(`ops.state.${m.state}`)}`).join("\n")}>
              <i className="threed-dyn-ops-dot" style={{ background: OPS_COLORS[s.state] }} />
              <span>{s.label}</span>
              <span className="threed-dyn-ops-n">{t("ops.stationNote", { queue: num(s.queue), oee: pct(s.oee) })}</span>
            </div>
          ))}
          {y.locations.map((l) => (
            <div key={l.id} className="hintline" data-ops-location={l.id}>{t("ops.location", { location: l.label, count: num(l.count), capacity: num(l.capacity) })}</div>
          ))}
          {y.orders.map((o) => (
            <div key={o.id} className={`hintline${o.late ? " threed-dyn-late" : ""}`} data-ops-order={o.id}>{t("ops.order", { order: o.id, done: num(o.done), qty: num(o.qty) })}</div>
          ))}
          <label className="threed-dyn-ops-play">
            <span>{y.played === null ? t("ops.live") : t("ops.playedAt", { time: clock(y.played) })}</span>
            <input type="range" min={0} max={Math.ceil(end)} step={1} value={y.played ?? Math.ceil(end)} aria-label={t("ops.playback")} data-ops-scrub=""
              onChange={(e) => { const v = Number(e.currentTarget.value); live?.playAt(v >= Math.ceil(end) ? null : v); }} />
          </label>
          <ol className="threed-dyn-ops-events" data-ops-events="">
            {y.events.slice(-12).map((e) => <li key={e.seq}>{`${clock(e.t)} · ${e.ev}${e.machine ? ` ${e.machine}` : ""}${e.entity ? ` ${e.entity}` : ""}`}</li>)}
          </ol>
        </div>
      ))}
      <div className="hintline">{t("ops.editThere")}</div>
    </Section>
  );
}
