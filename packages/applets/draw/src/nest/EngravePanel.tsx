"use client";
/**
 * THE ENGRAVE RAIL — images burned on every sheet (`<engrave>` in the nest's code; `@commandagi/fab/nest/doc`).
 *
 * Each engrave shows the numbers that reach the machine and what they will do before anything is exported: the dots
 * (the image brought to the scan resolution), the line interval, the time, every warning of the raster engine and of
 * the document, and the head of its G-code. An engrave whose image cannot be read, or whose stock is refused, shows
 * why in place of the plan: the export refuses it too.
 *
 * An image is added from the files beside the nest (`listFolder(".")`): the engrave names it by that name, a ref
 * from the nest's folder, and the file holds no pixels.
 */
import { useState } from "react";
import { AddIcon, Icons } from "@commandagi/ui";
import { DITHERS, formatDuration, type Dither } from "@commandagi/fab/nest/raster";
import type { NestDoc, NestDocEngrave, EngravePlan } from "@commandagi/fab/nest/doc";
import { FieldRow, IconAction, Inspector, InspectorEmpty, InspectorSection, SelectField } from "@commandagi/appkit-ui/studio/creative";
import { Num } from "./SetupPanel.js";
import { useTranslations } from "./messages.js";

/** What the editor knows of one engrave: its plan, or why there is none, and the head of its G-code. */
export type EngraveState =
  | { phase: "reading" }
  | { phase: "failed"; message: string }
  | { phase: "planned"; plan: EngravePlan; gcode: string[]; sourceSize: [number, number] };

export interface EngravePanelProps {
  doc: NestDoc;
  canEdit: boolean;
  states: Record<string, EngraveState>;
  /** The image files beside the nest, or null when the host cannot list its folder. */
  images: string[] | null;
  selectedId: string | null;
  onSelect: (id: string | null) => void;
  onAdd: (src: string) => void;
  onChange: (id: string, patch: Partial<NestDocEngrave>) => void;
  onRemove: (id: string) => void;
}

const GCODE_HEAD = 24;

export function EngravePanel({ doc, canEdit, states, images, selectedId, onSelect, onAdd, onChange, onRemove }: EngravePanelProps) {
  const t = useTranslations("editors.nest.engravePanel");
  const [picking, setPicking] = useState(false);
  const mm = t("unitMm");
  const disabled = !canEdit;
  const engraves = doc.engraves ?? [];

  return (
    <Inspector label={t("label")}>
      <div className="flex flex-col gap-2 px-[var(--rdock-inset,14px)] py-2">
        <div className="flex items-start gap-2">
          <p className="text-muted min-w-0 flex-1 text-[11.5px] leading-4">{t("intro")}</p>
          {canEdit && (
            <IconAction label={t("add")} pressed={picking} onClick={() => setPicking((p) => !p)}>
              <AddIcon glyph={Icons.Image} size={14} />
            </IconAction>
          )}
        </div>
        {picking && (
          <div role="group" aria-label={t("pickTitle")} className="border-line rounded-sm border">
            {images === null && <p className="text-muted px-2 py-2 text-[11.5px]">{t("noFolder")}</p>}
            {images?.length === 0 && <p className="text-muted px-2 py-2 text-[11.5px]">{t("noImages")}</p>}
            {images?.map((name) => (
              <button
                key={name}
                type="button"
                onClick={() => {
                  onAdd(name);
                  setPicking(false);
                }}
                className="hover:bg-panel-2 flex min-h-9 w-full items-center gap-2 px-2 text-left text-[12px]"
              >
                <Icons.Image className="text-muted h-4 w-4 shrink-0" />
                <span className="text-text min-w-0 flex-1 truncate">{name}</span>
              </button>
            ))}
          </div>
        )}
        {engraves.length === 0 && !picking && <InspectorEmpty className="px-0 py-1">{t("none")}</InspectorEmpty>}
      </div>

      {engraves.map((e) => {
        const state = states[e.id] ?? { phase: "reading" as const };
        const set = (patch: Partial<NestDocEngrave>) => onChange(e.id, patch);
        const aspect = state.phase === "planned" ? state.sourceSize[1] / state.sourceSize[0] : null;
        return (
          <InspectorSection key={e.id} title={t("title", { id: e.id })} id={`engrave-${e.id}`}>
            <div data-engrave={e.id} className={selectedId === e.id ? "bg-accent-soft/40 -mx-[var(--rdock-inset,14px)] px-[var(--rdock-inset,14px)]" : undefined} onClick={() => onSelect(e.id)}>
              <FieldRow label={t("image")}>
                <span className="text-text min-w-0 flex-1 truncate font-mono text-[11px]" title={e.src}>{e.src}</span>
                {canEdit && (
                  <IconAction label={t("remove", { id: e.id })} tone="danger" onClick={() => onRemove(e.id)}>
                    <Icons.Trash className="h-3.5 w-3.5" />
                  </IconAction>
                )}
              </FieldRow>
              <Num label={t("x")} unit={mm} value={e.xMm} min={0} step={1} precision={1} disabled={disabled} onChange={(n) => set({ xMm: n })} />
              <Num label={t("y")} unit={mm} value={e.yMm} min={0} step={1} precision={1} disabled={disabled} onChange={(n) => set({ yMm: n })} />
              <Num
                label={t("width")}
                hint={t("widthHint")}
                unit={mm}
                value={e.widthMm}
                min={1}
                step={1}
                precision={1}
                disabled={disabled}
                // The height follows the image's own proportions, so a width is all a person types to size it.
                onChange={(n) => set({ widthMm: n, ...(aspect ? { heightMm: Math.round(n * aspect * 10) / 10 } : {}) })}
              />
              <Num label={t("height")} unit={mm} value={e.heightMm} min={1} step={1} precision={1} disabled={disabled} onChange={(n) => set({ heightMm: n })} />
              <Num label={t("dpi")} hint={t("dpiHint")} unit="dpi" value={e.dpi} min={25} step={25} disabled={disabled} onChange={(n) => set({ dpi: Math.round(n) })} />
              <FieldRow label={<span title={t("ditherHint")}>{t("dither")}</span>}>
                <SelectField
                  label={t("dither")}
                  value={e.dither}
                  options={DITHERS.map((d) => ({ value: d, label: t(`ditherName.${d}`) }))}
                  onChange={(d: Dither) => !disabled && set({ dither: d })}
                  className="min-w-0 flex-1 [&>select]:truncate"
                />
              </FieldRow>
              <Num
                label={t("power")}
                hint={t("powerHint")}
                unit="%"
                value={e.powerPct ?? (state.phase === "planned" ? state.plan.params.maxPowerPct : 0)}
                min={1}
                step={1}
                disabled={disabled}
                onChange={(n) => set({ powerPct: Math.min(100, n) })}
              />
              <Num
                label={t("feed")}
                hint={t("feedHint")}
                unit={t("unitFeed")}
                value={e.feedMmMin ?? (state.phase === "planned" ? state.plan.params.engraveFeedMmMin : 0)}
                min={1}
                step={100}
                disabled={disabled}
                onChange={(n) => set({ feedMmMin: n })}
              />

              {state.phase === "reading" && <p className="text-muted py-1 text-[11.5px]">{t("reading", { src: e.src })}</p>}
              {state.phase === "failed" && (
                <p role="alert" className="text-bad py-1 text-[11.5px]">
                  {state.message}
                </p>
              )}
              {state.phase === "planned" && (
                <div className="flex flex-col gap-1 py-1" data-engrave-plan={e.id}>
                  <p className="text-text font-mono text-[11px] tabular-nums">
                    {t("plan", {
                      dotsX: state.plan.image.widthPx,
                      dotsY: state.plan.image.heightPx,
                      interval: state.plan.plan.lineIntervalMm.toFixed(3),
                      time: formatDuration(state.plan.plan.estimate.seconds),
                    })}
                  </p>
                  {state.plan.warnings.map((w) => (
                    <p key={w} className="text-warn text-[11px]" data-engrave-warning>
                      {w}
                    </p>
                  ))}
                  <details>
                    <summary className="text-text-soft cursor-pointer text-[11.5px]">{t("gcode", { lines: state.gcode.length })}</summary>
                    <pre className="bg-panel-2 text-text-soft mt-1 max-h-48 overflow-auto rounded p-2 font-mono text-[10.5px] leading-4" data-engrave-gcode={e.id}>
                      {state.gcode.slice(0, GCODE_HEAD).join("\n")}
                      {state.gcode.length > GCODE_HEAD ? `\n${t("gcodeMore", { lines: state.gcode.length - GCODE_HEAD })}` : ""}
                    </pre>
                  </details>
                </div>
              )}
            </div>
          </InspectorSection>
        );
      })}
    </Inspector>
  );
}
