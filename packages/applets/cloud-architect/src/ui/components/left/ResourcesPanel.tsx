"use client";
// LHS · Resources — the system as a tree, grouped provider → category → resource. Selecting a row
// drives BOTH the inspector (RHS) and the diagram highlight (center), so the three surfaces stay in
// lockstep. This is the "assets" leg of the left rail.

import { useMemo } from "react";
import { useTranslations } from "../../intl";
import { Icons, cn } from "@commandagi/ui";
import { useCloud } from "../../lib/store";
import {
  PROVIDER_LABEL,
  categoryOf,
  formatResourceRef,
  providerOf,
  type CloudProvider,
  type Resource,
} from "@commandagi/app-cloud-architect/model";

export function ResourcesPanel() {
  const t = useTranslations("app.cloud.resourcesPanel");
  const system = useCloud((s) => s.system);
  const selection = useCloud((s) => s.selection);
  const select = useCloud((s) => s.select);

  const grouped = useMemo(() => {
    const byProvider = new Map<CloudProvider, Map<string, Resource[]>>();
    for (const r of system.resources) {
      const provider = providerOf(r.ref.kind);
      const category = categoryOf(r.ref.kind, r.origin.source === "uml" ? r.origin.stereotype : undefined);
      const cats = byProvider.get(provider) ?? new Map<string, Resource[]>();
      const list = cats.get(category) ?? [];
      list.push(r);
      cats.set(category, list);
      byProvider.set(provider, cats);
    }
    return byProvider;
  }, [system.resources]);

  if (system.resources.length === 0) {
    return <div className="text-muted px-3 py-4 text-xs">{t("emptyState")}</div>;
  }

  return (
    <div className="h-full overflow-y-auto px-2 py-1.5 text-sm">
      {[...grouped.entries()].map(([provider, cats]) => (
        <div key={provider} className="mb-1.5">
          <div className="text-muted px-2.5 py-1 text-xs font-semibold uppercase tracking-wide">
            {PROVIDER_LABEL[provider]}
          </div>
          {[...cats.entries()].map(([category, resources]) => (
            <div key={category} className="space-y-0.5">
              <div className="text-text-soft px-2.5 py-0.5 text-xs">{category}</div>
              {resources.map((r) => {
                const key = formatResourceRef(r.ref);
                return (
                  <button
                    key={key}
                    type="button"
                    onClick={() => select(selection === key ? null : key)}
                    className={cn(
                      "flex min-h-8 w-full items-center gap-2 rounded-lg py-1 pl-5 pr-2.5 text-left transition-colors",
                      selection === key
                        ? "bg-panel-2 text-text-strong font-medium"
                        : "text-text-soft hover:bg-panel-2/60 hover:text-text-strong",
                    )}
                  >
                    <Icons.Box className="text-muted h-3.5 w-3.5 shrink-0" />
                    <span className="truncate">{r.label}</span>
                  </button>
                );
              })}
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}
