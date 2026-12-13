"use client";
import { fmtNumber } from "@commandagi/appkit-ui";
import { fmtCell, type ColumnProfile } from "./engine";
import { useTranslations } from "./messages";

/**
 * Column profiler (right panel): per-column type, null %, distinct count, numeric min/max/mean, and
 * top values — all computed by DuckDB aggregates (cheap, pushed down). Renders a compact card per
 * column with a monochrome null-fill bar.
 */
export function ProfilePanel({
  relation,
  profiles,
  loading,
  error,
}: {
  relation: string | null;
  profiles: ColumnProfile[];
  loading: boolean;
  error: string | null;
}) {
  const t = useTranslations("editors.data.profile");
  if (!relation) {
    return <Empty>{t("pick")}</Empty>;
  }
  if (loading) {
    return <Empty>{t("profiling", { relation })}</Empty>;
  }
  if (error) {
    return <Empty>{error}</Empty>;
  }
  if (profiles.length === 0) {
    return <Empty>{t("noColumns")}</Empty>;
  }

  return (
    <div className="flex h-full flex-col">
      <div className="border-line text-muted border-b px-3 py-2 text-xs font-semibold uppercase tracking-wide">
        {t("heading")} · <span className="text-text">{relation}</span>
      </div>
      <div className="min-h-0 flex-1 overflow-auto p-2">
        {profiles.map((p) => (
          <div key={p.name} className="border-line bg-panel mb-2 rounded-xl border p-2.5">
            <div className="flex items-baseline justify-between gap-2">
              <span className="text-text-strong truncate text-[13px] font-semibold" title={p.name}>
                {p.name}
              </span>
              <span className="text-muted shrink-0 text-[11px]">{p.type.toLowerCase()}</span>
            </div>

            {/* Null fill bar */}
            <div className="mt-2 flex items-center gap-2">
              <div className="rounded-pill bg-panel-2 h-1.5 flex-1 overflow-hidden">
                <div
                  className={p.nullPct > 0.5 ? "bg-warn h-full" : "bg-accent h-full"}
                  style={{ width: `${Math.round((1 - p.nullPct) * 100)}%` }}
                />
              </div>
              <span className="text-muted text-[11px]">{pct(1 - p.nullPct)} filled</span>
            </div>

            <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 text-[11px]">
              <Stat k={t("distinct")} v={fmtNum(p.distinct)} />
              <Stat
                k={t("nulls")}
                v={t("nullsWithPct", { count: fmtNum(p.nulls), pct: pct(p.nullPct) })}
              />
              {p.numeric ? (
                <>
                  <Stat k={t("min")} v={fmtCell(p.min)} />
                  <Stat k={t("max")} v={fmtCell(p.max)} />
                  {p.mean != null && <Stat k={t("mean")} v={fmtCell(p.mean)} />}
                </>
              ) : (
                <>
                  <Stat k={t("min")} v={fmtCell(p.min)} />
                  <Stat k={t("max")} v={fmtCell(p.max)} />
                </>
              )}
            </dl>

            {p.top.length > 0 && (
              <div className="mt-2">
                <div className="text-muted mb-1 text-[10px] font-semibold uppercase tracking-wide">
                  {t("topValues")}
                </div>
                <ul className="space-y-0.5">
                  {p.top.map((top, i) => (
                    <li key={i} className="flex items-center justify-between gap-2 text-[11px]">
                      <span className="text-text truncate" title={top.value || t("emptyValue")}>
                        {top.value === "" ? t("emptyValue") : top.value}
                      </span>
                      <span className="text-muted shrink-0">{fmtNum(top.count)}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

function Stat({ k, v }: { k: string; v: string }) {
  return (
    <div className="flex items-baseline justify-between gap-1">
      <dt className="text-muted">{k}</dt>
      <dd className="text-text truncate" title={v}>
        {v || "—"}
      </dd>
    </div>
  );
}

function Empty({ children }: { children: React.ReactNode }) {
  return (
    <div className="text-muted grid h-full place-items-center p-4 text-center text-xs">
      {children}
    </div>
  );
}

function pct(x: number): string {
  return `${(x * 100).toFixed(x > 0 && x < 0.01 ? 1 : 0)}%`;
}
// Profile stats are exact COUNTS (distinct values, nulls, min/max) — grouped in the viewer's locale, so
// `1,234,567` / `1.234.567` follows the reader rather than whoever's machine rendered it. The viewer
// arrives through the UI kit's injected host registry; app-data has no request of its own.
function fmtNum(n: number): string {
  return fmtNumber(n, "integer");
}
