"use client";
// BOTTOM · Plan — execution & diagnostics. The structural preview orders resources by dependency,
// distinguishes reads/modules/creates, and calls out concrete source-derived risks. It applies nothing
// and touches no cloud, and says so. Below it, live parse diagnostics.

import { useTranslations } from "../../intl";
import { Icons, cn } from "@commandagi/ui";
import { useCloud } from "../../lib/store";
import type { PlanCode } from "@commandagi/app-cloud-architect/plan";

/**
 * The plan-line codes, as a value so the renderer can tell them from a forwarded parse diagnostic.
 * `Record<PlanCode, true>` rather than a Set: adding a member to the union is then a typecheck error
 * here, which is the only place that has to change.
 */
const PLAN_CODES: Record<PlanCode, true> = {
  publiclyReachable: true,
  noBackup: true,
  noEncryption: true,
  header: true,
  read: true,
  expand: true,
  create: true,
  isolated: true,
  summary: true,
};

const TONE: Record<string, string> = {
  info: "text-text-soft",
  warn: "text-warn",
  error: "text-bad",
};

export function PlanPanel() {
  const t = useTranslations("app.cloud.planPanel");
  // The diagnostic/plan wordings sit under `app.cloud`, not under this panel: the codes are emitted by
  // `lib/hcl.ts` and `lib/plan.ts`, so the messages belong to the applet rather than to one view of it.
  const c = useTranslations("app.cloud");
  const planLog = useCloud((s) => s.planLog);
  const runPlan = useCloud((s) => s.runPlan);
  const diagnostics = useCloud((s) => s.system.diagnostics);

  return (
    <div className="flex h-full flex-col">
      <div className="border-line flex items-center justify-between border-b px-3 py-1.5">
        <span className="text-text-strong text-xs font-semibold">{t("title")}</span>
        <button
          type="button"
          onClick={runPlan}
          className="bg-accent text-accent-on inline-flex min-h-10 items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium hover:opacity-90"
        >
          <Icons.Play className="h-3 w-3" /> {t("runButton")}
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-2 font-mono text-xs leading-relaxed">
        {planLog.length === 0 ? (
          <>
            {diagnostics.map((d, i) => (
              <div key={i} className={cn("whitespace-pre-wrap", TONE[d.severity])}>
                {d.file ? `${d.file}: ` : ""}
                {c(`diagnostic.${d.code}`, d.args)}
              </div>
            ))}
            <div className="text-muted mt-1">{t("emptyState")}</div>
          </>
        ) : (
          planLog.map((l, i) => (
            <div key={i} className={cn("whitespace-pre-wrap", TONE[l.severity])}>
              {/* A plan line carries a PlanCode or a forwarded DiagnosticCode, so both namespaces are
                  tried in the order the union declares them. */}
              {l.code in PLAN_CODES
                ? c(`plan.${l.code}`, l.args)
                : c(`diagnostic.${l.code}`, l.args)}
            </div>
          ))
        )}
      </div>
    </div>
  );
}
