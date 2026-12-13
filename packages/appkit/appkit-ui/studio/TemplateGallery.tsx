"use client";

/**
 * The empty-experiment gallery — what a studio shows instead of a blank grid.
 *
 * A blank grid asks the user to invent the protocol AND the comparison before they have seen either.
 * Each card here is a whole cohort whose trials differ in one declared variable, so the first thing
 * anyone sees is the shape the two laws exist to make expressible.
 *
 * Cards state their **question** and their **varied variable**, not a feature list. "Heat stress ladder
 * · varies air temperature · 4 trials" is a thing you can decide about; "a Human Body starter" is not.
 */
import { useTranslations } from "../messages";
import { Icons, cn } from "@commandagi/ui";
import type { StudioTemplate } from "@commandagi/primitives";
import type { StudioDefinition } from "./types";

export function TemplateGallery({
  templates,
  trialNoun,
  busyId,
  onPick,
}: {
  templates: StudioTemplate[];
  trialNoun: StudioDefinition["trialNoun"];
  /** The template currently being applied (a geo template writes files, which takes a moment). */
  busyId?: string | null;
  onPick: (template: StudioTemplate) => void;
}) {
  const t = useTranslations("editors.kit.studio.templateGallery");
  // The card copy, keyed by template id. It used to be `template.label` / `.question` / `.varies`
  // read straight off the registry in `@commandagi/core` — a locale-free package evaluated at module
  // load, so a Spanish viewer read "Heat stress ladder". A template with no copy renders its raw id
  // rather than an empty card, which is visible to whoever opens the gallery.
  const copy = useTranslations("editors.kit.studio.template");
  if (!templates.length) return null;

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-3">
      <div className="flex flex-col gap-1 text-center">
        <p className="text-text-strong text-sm font-medium">{t("startFromAnExperiment")}</p>
        <p className="text-muted text-xs leading-relaxed">
          {t("eachOneIsACohort", { noun: trialNoun.plural })}
        </p>
      </div>

      <div className="grid gap-2 sm:grid-cols-2">
        {templates.map((template) => {
          const busy = busyId === template.id;
          return (
            <button
              key={template.id}
              type="button"
              disabled={Boolean(busyId)}
              onClick={() => onPick(template)}
              className={cn(
                "border-line bg-surface group flex flex-col gap-1.5 rounded-xl border p-3 text-left transition",
                busyId ? "opacity-60" : "hover:border-text-strong",
              )}
            >
              <div className="flex items-center gap-2">
                <span className="text-text-strong min-w-0 flex-1 truncate text-[13px] font-semibold">
                  {copy(`${template.id}.label`)}
                </span>
                {busy ? (
                  <Icons.Spinner className="text-muted h-3.5 w-3.5 shrink-0 animate-spin" />
                ) : (
                  <Icons.ArrowRight className="text-muted group-hover:text-text-strong h-3.5 w-3.5 shrink-0 transition" />
                )}
              </div>

              <p className="text-text-soft text-[12px] leading-snug">
                {copy(`${template.id}.question`)}
              </p>

              <div className="mt-0.5 flex flex-wrap items-center gap-1.5">
                <span className="rounded-pill border-line text-muted border px-1.5 py-0.5 text-[10px]">
                  {t("variesVariable", {
                    variable: copy(`${template.id}.varies`).toLocaleLowerCase(),
                  })}
                </span>
                {template.trials.length > 0 && (
                  <span className="rounded-pill border-line text-muted border px-1.5 py-0.5 text-[10px] tabular-nums">
                    {template.trials.length === 1
                      ? t("countNoun", { count: 1, noun: trialNoun.singular })
                      : t("countNoun", { count: template.trials.length, noun: trialNoun.plural })}
                  </span>
                )}
                {template.seed === "geo-project" && (
                  // Say it writes files BEFORE it writes them: this one creates real documents in the
                  // project folder, which is a different kind of act from filling in a grid.
                  <span className="rounded-pill border-line text-muted border px-1.5 py-0.5 text-[10px]">
                    {t("writesProjectFiles")}
                  </span>
                )}
              </div>
            </button>
          );
        })}
      </div>
    </div>
  );
}
