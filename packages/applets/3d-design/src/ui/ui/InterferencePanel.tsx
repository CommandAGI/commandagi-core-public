/**
 * THE INTERFERENCE REPORT, IN THE CHECKS TAB (docs/formats.md § a 3D document as it is built: interference and
 * clearance).
 *
 * The same report as the tool `threed_interference` and the command `commandagi threed interference`, asked of the
 * 3D service's `interference` op after each rebuild (`../model/interference.ts`): every pair of bodies that shares volume (a clash, or an
 * engagement in a declared thread), and with a clearance the pairs nearer than it. It runs again after each rebuild
 * while it is shown, so moving a body shows the clash go. Choosing a pair draws its two bodies and where they meet in
 * the viewport (the store's `interferenceMarks`).
 */
import { useEffect, useState } from "react";
import type { InterferenceReport } from "@commandagi/3d-core/interference";
import type { Vec3 } from "@commandagi/3d-core/types";
import { IconButton, Icons } from "@commandagi/ui";
import { Section } from "./Section";
import { useDocumentStore } from "../store/context";
import { useTranslations } from "../../messages";
import { buildRequest } from "../store/hostBridge";
import type { FindingMark } from "../model/finding-marks";

const mm = (n: number) => String(Number(n.toFixed(4)));
const mid = (a: Vec3, b: Vec3): Vec3 => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2];

type Chosen = { list: "clashes" | "engagements" | "close"; index: number } | null;

export function InterferencePanel() {
  const useStore = useDocumentStore();
  const t = useTranslations("editors.3d-design.interferencePanel");
  const doc = useStore((s) => s.doc);
  const result = useStore((s) => s.rebuildResult);
  const rebuilding = useStore((s) => s.rebuilding);
  const setMarks = useStore((s) => s.setInterferenceMarks);
  const { shown, clearance } = useStore((s) => s.interferenceAsk);
  const ask = useStore((s) => s.setInterferenceAsk);
  const setShown = (v: boolean) => ask({ shown: v });
  const setClearance = (v: string) => ask({ clearance: v });
  const [chosen, setChosen] = useState<Chosen>(null);
  const [answer, setAnswer] = useState<{ report: InterferenceReport } | { error: string } | null>(null);
  const gap = clearance.trim() === "" ? undefined : Number(clearance);
  const badGap = gap !== undefined && !(Number.isFinite(gap) && gap >= 0);
  // Asked of the 3D service when a rebuild settles, as the declared checks are (`useDesignChecks`); an edit before the
  // answer cancels it.
  useEffect(() => {
    if (!shown || rebuilding || !result) return;
    if (badGap) return setAnswer({ error: t("badClearance") });
    const host = useStore.hostBridge.get();
    const op = host?.op;
    if (!op) return setAnswer({ error: t("noService") });
    const controller = new AbortController();
    const timer = setTimeout(() => {
      buildRequest(host, doc)
        .then((request) => op("interference", { ...request, ...(gap === undefined ? {} : { clearance: gap }) }, controller.signal) as Promise<InterferenceReport>)
        .then(
          (report) => {
            if (!controller.signal.aborted) setAnswer({ report });
          },
          (e) => {
            if (!controller.signal.aborted) setAnswer({ error: e instanceof Error ? e.message : String(e) });
          },
        );
    }, 300);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shown, doc, result, rebuilding, gap, badGap]);
  const report = shown && answer && "report" in answer ? answer.report : null;

  // The chosen pair, drawn: both bodies' faces, and where they meet. A pair that is gone after a rebuild draws nothing.
  useEffect(() => {
    const pair = chosen && report ? report[chosen.list][chosen.index] : undefined;
    if (!pair || !result) return setMarks([]);
    const faces = [pair.a.id, pair.b.id].flatMap((id) => {
      const body = result.bodies.find((b) => b.id === id);
      return body ? result.occ.getFaces(body.shape).map((_, index) => ({ body: id, index })) : [];
    });
    const points: Vec3[] = "bounds" in pair ? [mid(pair.bounds.min, pair.bounds.max)] : "points" in pair ? [pair.points.a, pair.points.b] : [];
    const mark: FindingMark = { index: -1, severity: chosen!.list === "clashes" ? "error" : "warning", strength: "focus", faces, points };
    setMarks([mark]);
  }, [chosen, report, result, setMarks]);
  useEffect(() => () => setMarks([]), [setMarks]);

  const row = (list: "clashes" | "engagements" | "close", index: number, text: string) => (
    <li key={`${list}-${index}`} className={`checks-finding is-${list === "clashes" ? "error" : list === "close" ? "warning" : "covered"}${chosen?.list === list && chosen.index === index ? " is-selected" : ""}`} data-interference={list}>
      <div>{text}</div>
      <IconButton
        size="xs"
        aria-pressed={chosen?.list === list && chosen.index === index}
        aria-label={chosen?.list === list && chosen.index === index ? t("hide") : t("show")}
        title={chosen?.list === list && chosen.index === index ? t("hide") : t("show")}
        onClick={() => setChosen(chosen?.list === list && chosen.index === index ? null : { list, index })}
      >
        {chosen?.list === list && chosen.index === index ? <Icons.EyeOff className="h-4 w-4" /> : <Icons.Eye className="h-4 w-4" />}
      </IconButton>
    </li>
  );

  return (
    <Section
      id="interference"
      title={t("title")}
      actions={
        <button type="button" data-interference-run="" aria-pressed={shown} aria-label={shown ? t("stop") : t("run")} title={shown ? t("stop") : t("run")} disabled={!result} onClick={() => setShown(!shown)}>
          {shown ? <Icons.EyeOff className="h-4 w-4" /> : <Icons.Eye className="h-4 w-4" />}
        </button>
      }
    >
      <label className="field">
        <span>{t("clearance")}</span>
        <input aria-label={t("clearance")} inputMode="decimal" value={clearance} placeholder={t("noClearance")} onChange={(e) => setClearance(e.target.value)} />
      </label>
      {shown && !result && <div className="hintline">{t("noBuild")}</div>}
      {shown && answer && "error" in answer && (
        <div className="hintline" role="alert">
          {t("failed", { reason: answer.error })}
        </div>
      )}
      {report && (
        <>
          <div className="hintline" role="status" data-interference-summary="">
            {t("summary", { pairs: report.pairs, clashes: report.clashes.length, engagements: report.engagements.length, close: report.close.length })}
          </div>
          <ul className="checks-findings">
            {report.clashes.map((c, i) => row("clashes", i, t("clash", { a: c.a.name, b: c.b.name, volume: mm(c.volume), outside: mm(c.outsideThreads) })))}
            {report.engagements.map((e, i) => row("engagements", i, t("engagement", { a: e.a.name, b: e.b.name, volume: mm(e.volume), threads: e.threads.join(", ") })))}
            {report.close.map((c, i) => row("close", i, t("close", { a: c.a.name, b: c.b.name, distance: mm(c.distance) })))}
            {report.unmeasured.map((u, i) => (
              <li key={`u-${i}`} className="checks-finding is-warning">
                {t("unmeasured", { a: u.a.name, b: u.b.name, reason: u.reason })}
              </li>
            ))}
          </ul>
          {!report.clashes.length && !report.engagements.length && !report.close.length && <div className="hintline">{t("clear")}</div>}
        </>
      )}
    </Section>
  );
}
