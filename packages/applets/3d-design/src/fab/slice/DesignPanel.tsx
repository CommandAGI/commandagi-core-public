"use client";
/**
 * THE SOLID — what is being printed, what it was designed from, and what it comes out of.
 *
 * The left rail is the question the toolpath in the centre answers. Four facts, in the order they stop
 * mattering:
 *
 *   - **the mesh** — an `.stl`. `POST /fab/slice` reads raw STL bytes, so this is literally the file the
 *     engine receives, and saying so is the difference between a picker and a mystery.
 *   - **the design** — the `.3d.tsx` that mesh came from. Not needed to slice; needed to RECORD, because a
 *     print is captured as a run over a design pinned by digest. Absent is a legitimate state
 *     and the consequence is spelled out here rather than discovered in the job's response.
 *   - **the spool** — material and diameter. The only two facts the mass estimate is computed from, so
 *     they belong on screen next to the estimate they feed rather than in a preference.
 *   - **the machine** — remembered from the last run, changed in the run dialog.
 *
 * Nothing in this rail is auto-filled from a name match or a "most recent" heuristic. Three of the four
 * are pins that make a run reproducible, and a pin somebody did not place is not a pin.
 */
import type { ReactNode } from "react";
import { Button, Chip, Icons } from "@commandagi/ui";
import { FILAMENT_DIAMETERS_MM, FILAMENTS, filamentById } from "@commandagi/fab/slice/estimate";
import type { SliceDoc } from "@commandagi/fab/slice/doc";
import type { SlicePrinter } from "@commandagi/fab/slice/slice-params";
import { useTranslations } from "./messages";
import type { PickRole } from "./PickFileSheet";

function Group({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <section className="border-line border-b px-3 py-4 last:border-b-0">
      <h3 className="text-text text-[13px] font-semibold uppercase tracking-wide">{title}</h3>
      {hint && <p className="text-muted mt-1 text-[11px] leading-4">{hint}</p>}
      <div className="mt-3 space-y-2">{children}</div>
    </section>
  );
}

/** A chosen file, or the absence of one, plus the control that changes it. */
function FileRow({
  name,
  emptyLabel,
  chooseLabel,
  changeLabel,
  disabled,
  onChoose,
  onClear,
  clearLabel,
}: {
  name: string | null;
  emptyLabel: string;
  chooseLabel: string;
  changeLabel: string;
  disabled: boolean;
  onChoose: () => void;
  onClear?: () => void;
  clearLabel?: string;
}) {
  return (
    <div className="space-y-2">
      <p
        className={`truncate text-[14px] ${name ? "text-text" : "text-muted"}`}
        title={name ?? undefined}
      >
        {name ?? emptyLabel}
      </p>
      <div className="flex flex-wrap gap-2">
        <Button
          size="md"
          variant={name ? "secondary" : "primary"}
          disabled={disabled}
          onClick={onChoose}
        >
          {name ? changeLabel : chooseLabel}
        </Button>
        {name && onClear && clearLabel && (
          <Button size="md" variant="ghost" disabled={disabled} onClick={onClear}>
            {clearLabel}
          </Button>
        )}
      </div>
    </div>
  );
}

export interface DesignPanelProps {
  doc: SliceDoc;
  canEdit: boolean;
  onPick: (role: PickRole) => void;
  onClearDesign: () => void;
  onChangeSpool: (patch: Partial<SliceDoc["spool"]>) => void;
  /** The printer the setup names (`device`, else its unit's: `unit`), as its definition was read: its printer, or why
   *  it is not one. */
  printer?: { ref: string; unit?: string; printer?: SlicePrinter; error?: string } | null;
  /** Choose the printer's device definition (the shell's file picker). Absent where the host has no picker. */
  onChoosePrinter?: () => void;
  onClearPrinter?: () => void;
}

export function DesignPanel({
  doc,
  canEdit,
  onPick,
  onClearDesign,
  onChangeSpool,
  printer,
  onChoosePrinter,
  onClearPrinter,
}: DesignPanelProps) {
  const t = useTranslations("editors.slice.designPanel");
  const disabled = !canEdit;
  const spool = filamentById(doc.spool.materialId);

  return (
    <div className="h-full overflow-y-auto">
      <Group title={t("meshTitle")} hint={t("meshHint")}>
        <FileRow
          name={doc.source?.name ?? null}
          emptyLabel={t("noMesh")}
          chooseLabel={t("chooseMesh")}
          changeLabel={t("changeMesh")}
          disabled={disabled}
          onChoose={() => onPick("mesh")}
        />
      </Group>

      <Group title={t("designTitle")} hint={t("designHint")}>
        <FileRow
          name={doc.design?.name ?? null}
          emptyLabel={t("noDesign")}
          chooseLabel={t("chooseDesign")}
          changeLabel={t("changeDesign")}
          clearLabel={t("clearDesign")}
          disabled={disabled}
          onChoose={() => onPick("design")}
          onClear={onClearDesign}
        />
        {!doc.design && (
          // `warn`, not `bad`: nothing here is broken and the print will run. What is lost is the
          // recording, and it is lost silently and permanently, which is exactly the shape of thing
          // that has to be said BEFORE the job rather than in its response.
          <p className="text-warn text-[12px] leading-4">{t("noDesignConsequence")}</p>
        )}
      </Group>

      <Group title={t("printerTitle")} hint={t("printerHint")}>
        <div data-slice-printer={printer?.printer?.name ?? ""}>
          <FileRow
            name={printer ? (printer.printer?.name ?? printer.ref) : null}
            emptyLabel={t("noPrinter")}
            chooseLabel={t("choosePrinter")}
            changeLabel={t("changePrinter")}
            clearLabel={t("clearPrinter")}
            disabled={disabled || !onChoosePrinter}
            onChoose={() => onChoosePrinter?.()}
            onClear={printer?.unit ? undefined : onClearPrinter}
          />
        </div>
        {printer?.unit && (
          <p className="text-muted truncate text-[11px] leading-4" title={printer.unit} data-slice-printer-unit={printer.unit}>
            {t("printerOfUnit", { unit: printer.unit })}
          </p>
        )}
        {printer?.printer && (
          <p className="text-muted truncate text-[11px] leading-4" title={printer.ref}>
            {printer.printer.build_mm ? t("printerVolume", { volume: printer.printer.build_mm.join(" × ") }) : ""} {printer.ref}
          </p>
        )}
        {printer?.error && (
          <p role="alert" className="text-bad text-[12px] leading-4">
            {printer.error}
          </p>
        )}
      </Group>

      <Group title={t("spoolTitle")} hint={t("spoolHint")}>
        <div>
          <span className="text-text-soft block text-[13px]">{t("material")}</span>
          <div className="mt-1.5 flex flex-wrap gap-1.5">
            {FILAMENTS.map((f) => (
              <Chip
                key={f.id}
                selected={doc.spool.materialId === f.id}
                disabled={disabled}
                onClick={() => onChangeSpool({ materialId: f.id })}
                className="h-11 disabled:opacity-50"
              >
                {t(`materialName.${f.id}`)}
              </Chip>
            ))}
          </div>
          {spool && (
            <span className="text-muted mt-1.5 block text-[11px] tabular-nums">
              {t("density", { value: spool.densityGPerCm3 })}
            </span>
          )}
        </div>

        <div>
          <span className="text-text-soft block text-[13px]">{t("diameter")}</span>
          <div className="mt-1.5 flex flex-wrap gap-1.5">
            {FILAMENT_DIAMETERS_MM.map((d) => (
              <Chip
                key={d}
                selected={doc.spool.diameterMm === d}
                disabled={disabled}
                onClick={() => onChangeSpool({ diameterMm: d })}
                className="h-11 tabular-nums disabled:opacity-50"
              >
                {t("diameterValue", { value: d })}
              </Chip>
            ))}
          </div>
        </div>
      </Group>

      <Group title={t("machineTitle")} hint={t("machineHint")}>
        <p
          className={`truncate text-[14px] ${doc.machine ? "text-text" : "text-muted"}`}
          title={doc.machine ? `${doc.machine.unit} · ${doc.machine.channel}` : undefined}
        >
          {doc.machine ? `${doc.machine.name} · ${doc.machine.channel}` : t("noMachine")}
        </p>
      </Group>
    </div>
  );
}
