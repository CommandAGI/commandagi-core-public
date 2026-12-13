"use client";
/**
 * THE STUDY'S ANSWERS — the right rail of the study mode: what a study lacks before it runs (`studyProblems`), each
 * level's solve as it lands, then the newest sweep beside the study: its verdict, every check and criterion with the
 * runner's own sentence, and each criterion's value per mesh level (does it settle as the mesh gets finer?).
 *
 * The verdict and the checks are read from the sweep's `evidence/checks.json`, never from memory: reopening a study
 * shows the same answers as the run that wrote them.
 */
import { Icons } from "@commandagi/ui";
import type { CheckRecord } from "@commandagi/world/studies.js";
import type { CriterionResult as StudyCriterionResult } from "@commandagi/world/studies.js";
import { useTranslations } from "./messages";

type T = ReturnType<typeof useTranslations>;

/** What a sweep wrote (`runs/<sweep>/evidence/checks.json`). */
export interface SweepEvidence {
  study: string;
  status: "pass" | "fail" | "unknown";
  checks: CheckRecord[];
  criteria: StudyCriterionResult[];
  levels: string[];
}
export interface LevelProgress {
  level: number;
  size: number;
  loadCase: string;
  nodes?: number;
  seconds?: number;
  refusal?: string;
}

const STATUS_CLASS = { pass: "text-good", fail: "text-bad", unknown: "text-warn" } as const;
const statusClass = (s: string) => STATUS_CLASS[s as keyof typeof STATUS_CLASS] ?? "text-muted";

function StatusWord({ t, status }: { t: T; status: string }) {
  return <span className={`${statusClass(status)} font-semibold`}>{status === "pass" ? t("pass") : status === "fail" ? t("fail") : t("unknown")}</span>;
}

function CheckRow({ t, id, status, detail }: { t: T; id: string; status: string; detail: string }) {
  return (
    <li className="border-line flex flex-col gap-0.5 border-b py-1.5 text-[12px] last:border-b-0" data-check={id} data-status={status}>
      <div className="flex items-center gap-2">
        {status === "pass" ? <Icons.Check className="text-good h-3.5 w-3.5 shrink-0" /> : <Icons.Alert className={`${statusClass(status)} h-3.5 w-3.5 shrink-0`} />}
        <span className="min-w-0 flex-1 truncate font-medium">{id}</span>
        <StatusWord t={t} status={status} />
      </div>
      <p className="text-text-soft pl-5 leading-4">{detail}</p>
    </li>
  );
}

/** One criterion's value per level, coarse to fine, against its limit (a small chart each: their units differ). */
function ConvergenceChart({ t, criteria }: { t: T; criteria: StudyCriterionResult[] }) {
  const shown = criteria.filter((c) => (c.values ?? []).some((v) => typeof v === "number"));
  if (!shown.length) return null;
  const W = 220, H = 92, pad = { l: 44, r: 8, t: 8, b: 18 };
  return (
    <div className="flex flex-col gap-3" data-convergence="">
      {shown.map((c) => {
        const vals = (c.values ?? []).map((v) => (typeof v === "number" ? Math.abs(v) : null));
        const nums = vals.filter((v): v is number => v !== null);
        const lim = typeof c.limit === "number" ? c.limit : null;
        let lo = Math.min(...nums), hi = Math.max(...nums);
        if (lim !== null && lim <= hi * 1.6) hi = Math.max(hi, lim);
        const span = hi - lo || Math.abs(hi) * 0.1 || 1;
        lo -= span * 0.15;
        hi += span * 0.15;
        // Enough digits that the two ends of the axis read differently (a value that changes by 0.1 % has five).
        const digits = Math.min(8, Math.max(3, Math.ceil(Math.log10(Math.max(Math.abs(hi), Math.abs(lo)) / (hi - lo))) + 2));
        const x = (i: number) => pad.l + (vals.length < 2 ? 0 : (i / (vals.length - 1)) * (W - pad.l - pad.r));
        const y = (v: number) => pad.t + (1 - (v - lo) / (hi - lo)) * (H - pad.t - pad.b);
        const points = vals.map((v, i) => (v === null ? null : `${x(i).toFixed(1)},${y(v).toFixed(1)}`)).filter(Boolean).join(" ");
        const unit = c.quantity === "pressureDrop" ? "m²/s²" : c.quantity.startsWith("vonMises") ? "MPa" : "mm";
        return (
          <figure key={`${c.id}:${c.loadCase}`} className="m-0" data-criterion-chart={c.id}>
            <figcaption className="text-muted mb-0.5 text-[11px]">
              {t("chartCaption", { id: c.id, quantity: c.quantity, loadCase: c.loadCase ?? "", unit })}
            </figcaption>
            <svg viewBox={`0 0 ${W} ${H}`} width="100%" role="img" aria-label={t("chartLabel", { id: c.id })} className="text-text">
              <line x1={pad.l} x2={W - pad.r} y1={H - pad.b} y2={H - pad.b} stroke="currentColor" strokeOpacity={0.25} />
              <line x1={pad.l} x2={pad.l} y1={pad.t} y2={H - pad.b} stroke="currentColor" strokeOpacity={0.25} />
              <text x={pad.l - 4} y={pad.t + 8} textAnchor="end" fontSize="9" fill="currentColor" fillOpacity={0.7}>{hi.toPrecision(digits)}</text>
              <text x={pad.l - 4} y={H - pad.b} textAnchor="end" fontSize="9" fill="currentColor" fillOpacity={0.7}>{lo.toPrecision(digits)}</text>
              {lim !== null && lim >= lo && lim <= hi && (
                <g>
                  <line x1={pad.l} x2={W - pad.r} y1={y(lim)} y2={y(lim)} stroke="#d64545" strokeDasharray="4 3" />
                  <text x={W - pad.r} y={y(lim) - 3} textAnchor="end" fontSize="9" fill="#d64545">{t("limitMark", { limit: lim.toPrecision(4) })}</text>
                </g>
              )}
              <polyline points={points} fill="none" stroke="#2f6fdf" strokeWidth={1.6} />
              {vals.map((v, i) =>
                v === null ? null : (
                  <g key={i}>
                    <circle cx={x(i)} cy={y(v)} r={2.6} fill="#2f6fdf" />
                    <text x={x(i)} y={H - 5} textAnchor="middle" fontSize="9" fill="currentColor" fillOpacity={0.7}>{t("levelTick", { level: i + 1 })}</text>
                  </g>
                ),
              )}
            </svg>
          </figure>
        );
      })}
    </div>
  );
}

export function StudyResults({
  problems,
  progress,
  running,
  sweep,
  sweepId,
}: {
  problems: CheckRecord[];
  progress: LevelProgress[];
  running: boolean;
  sweep: SweepEvidence | null;
  sweepId: string | null;
}) {
  const t = useTranslations("editors.study.results");
  const failing = problems.filter((p) => p.status !== "pass");
  return (
    <div className="text-text flex h-full min-h-0 flex-col gap-0 overflow-y-auto" data-study-results="">
      <section className="border-line border-b px-3 py-2.5" aria-label={t("beforeRun")}>
        <h3 className="text-muted mb-1.5 text-[11px] font-semibold tracking-wide uppercase">{t("beforeRun")}</h3>
        {failing.length ? (
          <ul className="m-0 list-none p-0" data-problems={failing.length}>
            {failing.map((p, i) => (
              <CheckRow key={`${p.id}:${i}`} t={t} id={p.id} status={p.status} detail={p.detail} />
            ))}
          </ul>
        ) : (
          <p className="text-good text-[12px]" data-problems="0">{t("readyToRun")}</p>
        )}
      </section>

      {(running || progress.length > 0) && (
        <section className="border-line border-b px-3 py-2.5" aria-label={t("progress")}>
          <h3 className="text-muted mb-1.5 text-[11px] font-semibold tracking-wide uppercase">{t("progress")}</h3>
          <ol className="m-0 flex list-none flex-col gap-1 p-0 text-[12px]" data-progress={progress.length}>
            {progress.map((p) => (
              <li key={`${p.level}:${p.loadCase}`} className={p.refusal ? "text-bad" : "text-text-soft"}>
                {p.refusal
                  ? t("levelRefused", { level: p.level, size: p.size, loadCase: p.loadCase, reason: p.refusal })
                  : t("levelSolved", { level: p.level, size: p.size, loadCase: p.loadCase, nodes: p.nodes ?? "?", seconds: p.seconds ?? "?" })}
              </li>
            ))}
            {running && <li className="text-muted">{t("solving")}</li>}
          </ol>
        </section>
      )}

      {sweep ? (
        <>
          <section className="border-line border-b px-3 py-2.5" aria-label={t("verdict")} data-verdict={sweep.status}>
            <h3 className="text-muted mb-1 text-[11px] font-semibold tracking-wide uppercase">{t("verdict")}</h3>
            <p className="m-0 text-[14px]">
              <StatusWord t={t} status={sweep.status} />
            </p>
            <p className="text-muted m-0 mt-1 text-[11.5px]">{t("sweepAt", { sweep: `runs/${sweepId ?? ""}` })}</p>
          </section>
          <section className="border-line border-b px-3 py-2.5" aria-label={t("criteria")}>
            <h3 className="text-muted mb-1.5 text-[11px] font-semibold tracking-wide uppercase">{t("criteria")}</h3>
            {sweep.criteria.length ? (
              <ul className="m-0 list-none p-0">
                {sweep.criteria.map((c, i) => (
                  <CheckRow key={`${c.id}:${c.loadCase ?? c.step}:${i}`} t={t} id={`${c.id} · ${c.loadCase ?? c.step ?? ""}`} status={c.status} detail={c.detail ?? ""} />
                ))}
              </ul>
            ) : (
              <p className="text-warn text-[12px]">{t("noCriteria")}</p>
            )}
          </section>
          {/* A step-response sweep has no levels: nothing converges with a mesh. */}
          {sweep.criteria.some((c) => (c.values ?? []).length > 0) && (
            <section className="border-line border-b px-3 py-2.5" aria-label={t("convergence")}>
              <h3 className="text-muted mb-1.5 text-[11px] font-semibold tracking-wide uppercase">{t("convergence")}</h3>
              <ConvergenceChart t={t} criteria={sweep.criteria} />
            </section>
          )}
          <section className="px-3 py-2.5" aria-label={t("checks")}>
            <h3 className="text-muted mb-1.5 text-[11px] font-semibold tracking-wide uppercase">{t("checks")}</h3>
            <ul className="m-0 list-none p-0" data-checks={sweep.checks.length}>
              {sweep.checks.map((c, i) => (
                <CheckRow key={`${c.id}:${i}`} t={t} id={c.id} status={c.status} detail={c.detail} />
              ))}
            </ul>
          </section>
        </>
      ) : (
        !running && <p className="text-muted px-3 py-2.5 text-[12px]">{t("notRunYet")}</p>
      )}
    </div>
  );
}
