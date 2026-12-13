"use client";
// RHS · Properties — the inspector for the selected resource: identity, provider/category, source
// location, its attributes, and its relations (both directions). Nothing selected → a project
// summary. This is the "detail" end of the holistic→detailed flow.

import { useMemo } from "react";
import { useTranslations } from "../../intl";
import { Icons } from "@commandagi/ui";
import { FieldRow, Inspector, InspectorEmpty, InspectorSection } from "@commandagi/appkit-ui/studio/creative";
import { useCloud } from "../../lib/store";
import {
  PROVIDER_LABEL,
  categoryOf,
  formatResourceRef,
  parseResourceRef,
  providerOf,
  resourceByRef,
  type ResourceRef,
} from "@commandagi/app-cloud-architect/model";

/** A read-only property: the label column, the value at the value column's right edge (docs/regions.md § property rows). */
function Row({ label, value, mono }: { label: string; value: React.ReactNode; mono?: boolean }) {
  return (
    <FieldRow label={label}>
      <span className={`text-text min-w-0 truncate text-right text-[11.5px]${mono ? " font-mono" : ""}`}>{value}</span>
    </FieldRow>
  );
}

export function InspectorPanel() {
  const t = useTranslations("app.cloud.inspectorPanel");
  const system = useCloud((s) => s.system);
  const selection = useCloud((s) => s.selection);
  const select = useCloud((s) => s.select);

  const resource = useMemo(() => {
    const ref = parseResourceRef(selection);
    return ref ? (resourceByRef(system, ref) ?? null) : null;
  }, [system, selection]);
  const dependsOn = useMemo(
    () =>
      resource
        ? system.relations
            .filter((r) => formatResourceRef(r.from) === formatResourceRef(resource.ref))
            .map((r) => r.to)
        : [],
    [system.relations, resource],
  );
  const dependents = useMemo(
    () =>
      resource
        ? system.relations
            .filter((r) => formatResourceRef(r.to) === formatResourceRef(resource.ref))
            .map((r) => r.from)
        : [],
    [system.relations, resource],
  );

  if (!resource) {
    const providers = new Set(system.resources.map((r) => providerOf(r.ref.kind)));
    return (
      <Inspector label={t("projectTitle")} className="h-full">
        <InspectorSection title={t("projectTitle")} id="project">
          <Row label={t("resources")} value={system.resources.length} />
          <Row label={t("dependencies")} value={system.relations.length} />
          <Row label={t("providers")} value={[...providers].map((p) => PROVIDER_LABEL[p]).join(", ") || "—"} />
        </InspectorSection>
        <InspectorEmpty>{t("emptyHint")}</InspectorEmpty>
      </Inspector>
    );
  }

  const category = categoryOf(
    resource.ref.kind,
    resource.origin.source === "uml" ? resource.origin.stereotype : undefined,
  );
  const provider = providerOf(resource.ref.kind);
  const source =
    resource.origin.source === "terraform"
      ? `${resource.origin.file}:${resource.origin.line}`
      : resource.origin.source === "uml"
        ? t("sourceUml", { line: resource.origin.line })
        : t("sourceManual");

  return (
    <Inspector label={resource.label} className="h-full">
      <InspectorSection title={resource.label} id="resource">
        <p className="text-muted -mt-0.5 mb-1 truncate font-mono text-[10.5px]" title={formatResourceRef(resource.ref)}>
          {formatResourceRef(resource.ref)}
        </p>
        <Row label={t("type")} value={resource.ref.kind} mono />
        <Row label={t("provider")} value={PROVIDER_LABEL[provider]} />
        <Row label={t("category")} value={category} />
        <Row label={t("source")} value={source} mono />
      </InspectorSection>

      {resource.attributes.length > 0 && (
        <InspectorSection title={t("attributes")} id="attributes">
          {resource.attributes.map((a) => (
            <Row key={a.name} label={a.type ? `${a.name} : ${a.type}` : a.name} value={a.value ?? "—"} mono />
          ))}
        </InspectorSection>
      )}

      {resource.notes && (
        <InspectorSection title={t("notes")} id="notes">
          <p className="text-text-soft whitespace-pre-wrap text-[11.5px]">{resource.notes}</p>
        </InspectorSection>
      )}

      {dependsOn.length > 0 && <RefList title={t("dependsOn")} refs={dependsOn} onPick={select} />}
      {dependents.length > 0 && <RefList title={t("usedBy")} refs={dependents} onPick={select} />}
    </Inspector>
  );
}

/** Related resources: list rows on the section's inset, each selects its resource. */
function RefList({
  title,
  refs,
  onPick,
}: {
  title: string;
  refs: ResourceRef[];
  onPick: (key: string) => void;
}) {
  return (
    <InspectorSection title={title} id={title}>
      {refs.map((ref) => {
        const key = formatResourceRef(ref);
        return (
          <button
            key={key}
            type="button"
            onClick={() => onPick(key)}
            title={key}
            className="text-text-soft hover:text-text-strong flex h-7 w-full min-w-0 items-center gap-1.5 text-left font-mono text-[11px]"
          >
            <Icons.ArrowRight className="text-muted h-3 w-3 shrink-0" />
            <span className="truncate">{ref.id}</span>
          </button>
        );
      })}
    </InspectorSection>
  );
}
