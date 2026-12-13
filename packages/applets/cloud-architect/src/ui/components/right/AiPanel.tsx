"use client";
// RHS · AI — contextual assistant for the architecture. It reads the CloudSystem and surfaces
// concrete, honest insights (isolated resources, missing tags, single points of failure, provider
// spread) rather than a chatbox that fakes analysis. Each insight is derived from real system state, so
// it updates the moment the source changes. A prompt box hands the current project to a new agent
// thread for anything deeper.

import { useMemo } from "react";
import { useTranslations } from "../../intl";
import { Icons } from "@commandagi/ui";
import { Inspector, InspectorSection } from "@commandagi/appkit-ui/studio/creative";
import { useCloud } from "../../lib/store";
import { architectureReviewHref } from "../../lib/navigation";
import { categoryOf, formatResourceRef, providerOf } from "@commandagi/app-cloud-architect/model";

interface Insight {
  severity: "info" | "warn";
  text: string;
}

export function AiPanel() {
  const t = useTranslations("app.cloud.aiPanel");
  const system = useCloud((s) => s.system);
  const select = useCloud((s) => s.select);

  const insights = useMemo<Insight[]>(() => {
    const out: Insight[] = [];
    const referenced = new Set(system.relations.map((r) => formatResourceRef(r.to)));
    const referencing = new Set(system.relations.map((r) => formatResourceRef(r.from)));

    const isTerraformResource = (r: (typeof system.resources)[number]) =>
      r.origin.source !== "terraform" || r.origin.blockKind === "resource";

    const isolated = system.resources.filter((r) => {
      const key = formatResourceRef(r.ref);
      return isTerraformResource(r) && !referenced.has(key) && !referencing.has(key);
    });
    for (const r of isolated) out.push({ severity: "warn", text: t("isolatedResource", { name: r.label }) });

    const untagged = system.resources.filter(
      (r) =>
        providerOf(r.ref.kind) === "aws" &&
        isTerraformResource(r) &&
        !r.attributes.some((a) => a.name === "tags"),
    );
    if (untagged.length > 2) out.push({ severity: "info", text: t("untaggedResources", { count: untagged.length }) });

    const dbs = system.resources.filter(
      (r) => categoryOf(r.ref.kind, r.origin.source === "uml" ? r.origin.stereotype : undefined) === "Database",
    );
    for (const db of dbs) out.push({ severity: "info", text: t("databaseCheck", { name: db.label }) });

    const providers = new Set(system.resources.map((r) => providerOf(r.ref.kind)));
    if (providers.size > 1) out.push({ severity: "info", text: t("multiCloud", { count: providers.size }) });

    if (out.length === 0) out.push({ severity: "info", text: t("noIssues") });
    return out;
  }, [system, t]);

  const askAgent = () => {
    const href = architectureReviewHref(
      system.resources.map((r) => `${r.label} (${providerOf(r.ref.kind)})`),
      {
        intent: (resources) => t("reviewIntent", { resources }),
        noResources: t("noResourcesDefined"),
      },
    );
    window.open(href, "_blank", "noopener,noreferrer");
  };

  return (
    <Inspector label={t("heading")} className="h-full">
      <InspectorSection title={t("heading")} id="insights">
        {insights.map((it, i) => (
          <div key={i} className="flex items-start gap-2 py-1">
            <span className="mt-0.5 shrink-0">
              {it.severity === "warn" ? (
                <Icons.Info className="text-warn h-3.5 w-3.5" />
              ) : (
                <Icons.CheckCircle className="text-muted h-3.5 w-3.5" />
              )}
            </span>
            <span className="text-text-soft text-[11.5px]">{it.text}</span>
          </div>
        ))}
        <button
          type="button"
          onClick={askAgent}
          className="bg-accent text-accent-on mt-2 flex h-7 w-full items-center justify-center gap-1.5 rounded-sm px-3 text-[11.5px] font-medium hover:opacity-90"
        >
          <Icons.Sparkles className="h-3.5 w-3.5" /> {t("askAgent")}
        </button>
      </InspectorSection>
    </Inspector>
  );
}
