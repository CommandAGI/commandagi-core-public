"use client";
// LHS · Import — paste a Mermaid `classDiagram` (UML), see the diagram it WOULD create, and review a
// reviewable diff against the current system before applying anything. This is the feature Jacob
// asked for verbatim: "importing uml into the cloud architect and seeing the new diagram that it
// would create and then applying changes by comparing the current state and new state within the
// cloud architect schema." Apply only ever changes THIS SCHEMA — never `.tf`, never live
// infrastructure. A rename is shown with its match method/confidence/evidence because the diff's
// rename detection is a reported heuristic, not a claimed fact (see diff.ts).

import { useTranslations } from "../../intl";
import { Icons, cn, type IconProps } from "@commandagi/ui";
import { useCloud } from "../../lib/store";
import { formatResourceRef, type Diagnostic } from "@commandagi/app-cloud-architect/model";
import type { ResourceChange } from "@commandagi/app-cloud-architect/diff";

const TONE: Record<string, string> = {
  info: "text-text-soft",
  warn: "text-warn",
  error: "text-bad",
};

const CHANGE_ICON: Record<ResourceChange["kind"], (p: IconProps) => React.ReactNode> = {
  added: Icons.Plus,
  removed: Icons.Trash,
  renamed: Icons.Fork,
  modified: Icons.Pencil,
  unchanged: Icons.Check,
};

const CHANGE_TONE: Record<ResourceChange["kind"], string> = {
  added: "text-good",
  removed: "text-bad",
  renamed: "text-warn",
  modified: "text-text-soft",
  unchanged: "text-muted",
};

export function ImportPanel() {
  const t = useTranslations("app.cloud.importPanel");
  const c = useTranslations("app.cloud");
  const importText = useCloud((s) => s.importText);
  const importCandidate = useCloud((s) => s.importCandidate);
  const importDiff = useCloud((s) => s.importDiff);
  const setImportText = useCloud((s) => s.setImportText);
  const previewImport = useCloud((s) => s.previewImport);
  const applyImport = useCloud((s) => s.applyImport);
  const clearImport = useCloud((s) => s.clearImport);

  const fatal = importCandidate?.diagnostics.filter((d) => d.severity === "error") ?? [];
  const degradations = importCandidate?.diagnostics.filter((d) => d.severity !== "error" && d.code !== "parsedUml" && d.code !== "noClasses") ?? [];
  const changed = importDiff
    ? importDiff.resources.filter((r) => r.kind !== "unchanged")
    : [];

  return (
    <div className="flex h-full flex-col">
      <div className="min-h-0 flex-1 overflow-y-auto p-2">
        <p className="text-muted mb-2 px-1 text-xs">{t("hint")}</p>
        <textarea
          value={importText}
          onChange={(e) => setImportText(e.target.value)}
          placeholder={t("placeholder")}
          spellCheck={false}
          className="border-line bg-panel-2/40 text-text-strong focus:border-line-strong h-40 w-full resize-none rounded-2xl border p-2.5 font-mono text-xs leading-relaxed outline-none"
        />
        <div className="mt-2 flex items-center gap-2">
          <button
            type="button"
            onClick={previewImport}
            disabled={!importText.trim()}
            className="bg-accent text-accent-on inline-flex min-h-10 items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium hover:opacity-90 disabled:opacity-40"
          >
            <Icons.Search className="h-3 w-3" /> {t("previewButton")}
          </button>
          {(importCandidate || importText) && (
            <button
              type="button"
              onClick={clearImport}
              className="text-muted hover:text-text-strong text-xs"
            >
              {t("clearButton")}
            </button>
          )}
        </div>

        {fatal.length > 0 && (
          <div className="mt-3 space-y-1">
            {fatal.map((d, i) => (
              <DiagnosticLine key={i} d={d} c={c} />
            ))}
          </div>
        )}

        {importCandidate && fatal.length === 0 && (
          <>
            {degradations.length > 0 && (
              <div className="mt-3">
                <div className="text-muted mb-1 text-xs font-semibold uppercase tracking-wide">
                  {t("degradationsHeading")}
                </div>
                <div className="space-y-1">
                  {degradations.map((d, i) => (
                    <DiagnosticLine key={i} d={d} c={c} />
                  ))}
                </div>
              </div>
            )}

            {importDiff && (
              <div className="mt-3">
                <div className="text-muted mb-1 flex items-center justify-between text-xs font-semibold uppercase tracking-wide">
                  <span>{t("diffHeading")}</span>
                  <span className="normal-case">
                    {t("diffSummary", {
                      added: importDiff.summary.added,
                      removed: importDiff.summary.removed,
                      renamed: importDiff.summary.renamed,
                      modified: importDiff.summary.modified,
                    })}
                  </span>
                </div>
                {changed.length === 0 ? (
                  <p className="text-muted text-xs">{t("noChanges")}</p>
                ) : (
                  <div className="border-line divide-line divide-y rounded-2xl border">
                    {changed.map((change, i) => (
                      <ChangeRow key={i} change={change} t={t} />
                    ))}
                  </div>
                )}
                {changed.length > 0 && (
                  <button
                    type="button"
                    onClick={applyImport}
                    className="bg-accent text-accent-on mt-2 flex min-h-10 w-full items-center justify-center gap-1.5 rounded-2xl px-3 py-2 text-xs font-medium hover:opacity-90"
                  >
                    <Icons.Check className="h-3.5 w-3.5" /> {t("applyButton")}
                  </button>
                )}
                <p className="text-muted mt-2 text-xs">{t("scopeNote")}</p>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}

function DiagnosticLine({ d, c }: { d: Diagnostic; c: ReturnType<typeof useTranslations> }) {
  return (
    <div className={cn("whitespace-pre-wrap text-xs", TONE[d.severity])}>
      {d.line ? `L${d.line}: ` : ""}
      {c(`diagnostic.${d.code}`, d.args)}
    </div>
  );
}

function ChangeRow({
  change,
  t,
}: {
  change: ResourceChange;
  t: ReturnType<typeof useTranslations>;
}) {
  const Icon = CHANGE_ICON[change.kind];
  const label =
    change.kind === "renamed" || change.kind === "modified" ? change.to.label : change.resource.label;
  const identity =
    change.kind === "renamed" || change.kind === "modified"
      ? formatResourceRef(change.from.ref)
      : formatResourceRef(change.resource.ref);

  return (
    <div className="px-2 py-1.5">
      <div className="flex items-center gap-1.5">
        <Icon className={cn("h-3.5 w-3.5 shrink-0", CHANGE_TONE[change.kind])} />
        <span className="text-text-strong truncate text-xs font-medium">{label}</span>
        <span className="text-muted shrink-0 text-xs">{t(`kind.${change.kind}`)}</span>
      </div>
      <div className="text-muted truncate pl-5 font-mono text-xs">{identity}</div>
      {change.kind === "renamed" && (
        <div className="text-muted pl-5 text-xs">
          {t("renameEvidence", {
            method: change.match.method,
            confidence: Math.round(change.match.confidence * 100),
          })}
          {" — "}
          {change.match.evidence.join("; ")}
        </div>
      )}
      {(change.kind === "renamed" || change.kind === "modified") && change.attributeChanges.length > 0 && (
        <div className="pl-5">
          {change.attributeChanges.map((a) => (
            <div key={a.name} className="text-muted truncate font-mono text-xs">
              {a.name}: {a.from ?? "—"} → {a.to ?? "—"}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
