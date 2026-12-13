"use client";
// LHS · Providers — the cloud platforms this project can target. Each shows a "Connect" affordance:
// providers we broker go through the platform's Connections flow; the rest link straight to the
// console page where the user creates credentials (hyperlinked directions they follow). A small "in
// use" dot marks providers that already appear in the parsed graph.

import { useMemo } from "react";
import { useTranslations } from "../../intl";
import { Icons } from "@commandagi/ui";
import { useCloud } from "../../lib/store";
import { PROVIDER_CATALOG } from "@commandagi/app-cloud-architect/providers";
import { providerOf } from "@commandagi/app-cloud-architect/model";
import { cloudProviderConnectionHref } from "../../lib/navigation";

export function ProvidersPanel() {
  const t = useTranslations("app.cloud.providersPanel");
  // Provider labels/blurbs are keyed by id under `app.cloud`, not under this panel — the catalog is
  // the registry's display half and two panels read it.
  const c = useTranslations("app.cloud");
  const system = useCloud((s) => s.system);
  const inUse = useMemo(
    () => new Set(system.resources.map((r) => providerOf(r.ref.kind))),
    [system.resources],
  );

  return (
    <div className="h-full overflow-y-auto p-2">
      <p className="text-muted px-1 py-1 text-xs">{t("intro")}</p>
      <div className="flex flex-col gap-1.5">
        {PROVIDER_CATALOG.map((p) => (
          <div key={p.id} className="border-line bg-panel rounded-2xl border p-2.5">
            <div className="flex items-center gap-2">
              <span className="bg-panel-2 text-text-soft grid h-6 w-6 place-items-center rounded-md text-xs font-semibold uppercase">
                {c(`provider.${p.id}.label`).slice(0, 2)}
              </span>
              <span className="text-text-strong flex-1 truncate text-sm font-semibold">
                {c(`provider.${p.id}.label`)}
              </span>
              {inUse.has(p.id) && (
                <span title={t("inUseTitle")} className="bg-good h-1.5 w-1.5 rounded-full" />
              )}
            </div>
            <p className="text-muted mt-1 line-clamp-2 text-xs">{c(`provider.${p.id}.blurb`)}</p>
            <div className="mt-2 flex items-center gap-2">
              {p.connect.kind === "connection" ? (
                <a
                  href={cloudProviderConnectionHref(p.connect.providerId)}
                  className="bg-accent text-accent-on inline-flex min-h-10 items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium hover:opacity-90"
                >
                  <Icons.Usb className="h-3 w-3" /> {t("connect")}
                </a>
              ) : (
                <a
                  href={p.connect.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="border-line text-text-soft hover:border-line-strong hover:text-text-strong inline-flex min-h-10 items-center gap-1 rounded-md border px-2.5 py-1 text-xs font-medium"
                >
                  <Icons.ArrowUpRight className="h-3 w-3" /> {t("getCredentials")}
                </a>
              )}
              <a
                href={p.docs}
                target="_blank"
                rel="noopener noreferrer"
                className="text-muted hover:text-text-strong text-xs"
              >
                {t("docs")}
              </a>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
