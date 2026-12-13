"use client";
// RHS · Docs — contextual documentation. With a Terraform-sourced resource selected it deep-links to
// that exact type's Terraform registry page and names its provider; with nothing selected (or a
// UML-sourced resource, which has no Terraform registry entry) it shows the general Terraform primer +
// the provider catalog's doc links. Context tracks the current selection.

import { useMemo } from "react";
import { useTranslations } from "../../intl";
import { Icons } from "@commandagi/ui";
import { Inspector, InspectorEmpty, InspectorSection } from "@commandagi/appkit-ui/studio/creative";
import { useCloud } from "../../lib/store";
import {
  PROVIDER_LABEL,
  categoryOf,
  parseResourceRef,
  providerOf,
  resourceByRef,
} from "@commandagi/app-cloud-architect/model";
import { PROVIDER_CATALOG } from "@commandagi/app-cloud-architect/providers";

/** A link out: a list row on the section's inset (no box), its arrow saying it leaves the editor. */
function DocLink({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className="text-text-soft hover:text-text-strong flex h-7 min-w-0 items-center gap-1.5 text-[11.5px]"
    >
      <Icons.ArrowUpRight className="text-muted h-3.5 w-3.5 shrink-0" />
      <span className="truncate">{children}</span>
    </a>
  );
}

export function DocsPanel() {
  const t = useTranslations("app.cloud.docsPanel");
  // Provider labels/blurbs are keyed by id under `app.cloud`, not under this panel — the catalog is
  // the registry's display half and two panels read it.
  const c = useTranslations("app.cloud");
  const system = useCloud((s) => s.system);
  const selection = useCloud((s) => s.selection);
  const resource = useMemo(() => {
    const ref = parseResourceRef(selection);
    return ref ? (resourceByRef(system, ref) ?? null) : null;
  }, [system, selection]);

  if (resource && resource.origin.source === "terraform") {
    const provider = providerOf(resource.ref.kind);
    const category = categoryOf(resource.ref.kind);
    const entry = PROVIDER_CATALOG.find((p) => p.id === provider);
    const resourceDoc = entry
      ? `${entry.docs}/resources/${resource.ref.kind.replace(/^[a-z]+_/, "")}`
      : undefined;
    return (
      <Inspector label={t("title")} className="h-full">
        <InspectorSection title={resource.ref.kind} id="resource-docs">
          <p className="text-muted mb-1 text-[11px]">
            {t.rich("resourceOn", {
              category,
              cat: (chunks) => <span className="text-text-soft">{chunks}</span>,
              provider: PROVIDER_LABEL[provider],
            })}
          </p>
          {resourceDoc && (
            <DocLink href={resourceDoc}>{t("typeReference", { type: resource.ref.kind })}</DocLink>
          )}
          {entry && (
            <DocLink href={entry.docs}>
              {t("providerDocs", { label: c(`provider.${entry.id}.label`) })}
            </DocLink>
          )}
          <DocLink href="https://developer.hashicorp.com/terraform/language/resources">
            {t("resourcesGuide")}
          </DocLink>
        </InspectorSection>
      </Inspector>
    );
  }

  return (
    <Inspector label={t("title")} className="h-full">
      <InspectorEmpty>{t("selectPrompt")}</InspectorEmpty>
      <InspectorSection title={t("title")} id="docs">
        <DocLink href="https://developer.hashicorp.com/terraform/intro">{t("gettingStarted")}</DocLink>
        <DocLink href="https://developer.hashicorp.com/terraform/language">{t("hclReference")}</DocLink>
        <DocLink href="https://developer.hashicorp.com/terraform/cli/commands/plan">{t("terraformPlan")}</DocLink>
        <DocLink href="https://mermaid.js.org/syntax/classDiagram.html">{t("mermaidReference")}</DocLink>
      </InspectorSection>
      <InspectorSection title={t("providersHeading")} id="providers">
        {PROVIDER_CATALOG.map((p) => (
          <DocLink key={p.id} href={p.docs}>
            {c(`provider.${p.id}.label`)}
          </DocLink>
        ))}
      </InspectorSection>
    </Inspector>
  );
}
