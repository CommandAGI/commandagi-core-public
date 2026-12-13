"use client";
/**
 * THE PARTS RAIL — what you asked for, what got placed, and what did not.
 *
 * ## Unplaced is the headline, not a footnote
 *
 * `nest()` goes out of its way to RETURN what it could not fit rather than dropping it, precisely
 * because a part that silently does not arrive is discovered at the machine. A rail that listed parts
 * in document order and put "3 of 4 placed" in grey text at the end of a row would give that back: the
 * one fact you must not miss would be the one hardest to see. So anything unplaced is hoisted to the
 * top of this panel, in `warn`, with the count and the reason — and the reason is real, because there
 * are only two (it is bigger than the usable sheet at every permitted rotation, or the sheets ran out).
 *
 * `warn` and not `bad`: nothing is broken. The layout is valid and the answer is honest; you need more
 * stock, a bigger sheet, or a rotation you have forbidden.
 */
import { Button, Chip, Icons, IconButton } from "@commandagi/ui";
import type { NestDoc, NestDocPart } from "@commandagi/fab/nest/doc";
import { partBounds } from "@commandagi/fab/nest/doc";
import type { NestResult } from "@commandagi/fab/nest/nest";
import { InspectorEmpty } from "@commandagi/appkit-ui/studio/creative";
import { useTranslations } from "./messages.js";

/** The rotation vocabularies a person actually picks between, as ids the catalog spells out. */
export const ROTATION_CHOICES: readonly { id: string; degrees: readonly number[] | null }[] = [
  // `null` = "use the document's default", which is a different claim from any explicit list — see
  // `NestDocPart.rotations`.
  { id: "default", degrees: null },
  { id: "fixed", degrees: [0] },
  { id: "flip", degrees: [0, 180] },
  { id: "quarter", degrees: [0, 90, 180, 270] },
  { id: "eighth", degrees: [0, 45, 90, 135, 180, 225, 270, 315] },
];

function rotationChoiceOf(part: NestDocPart): string {
  if (!part.rotations) return "default";
  const key = [...part.rotations].sort((a, b) => a - b).join(",");
  return ROTATION_CHOICES.find((c) => c.degrees && c.degrees.join(",") === key)?.id ?? "quarter";
}

export interface PartsPanelProps {
  doc: NestDoc;
  result: NestResult | null;
  canEdit: boolean;
  selectedPartId: string | null;
  onSelectPart: (partId: string | null) => void;
  onChangePart: (partId: string, patch: Partial<NestDocPart>) => void;
  onRemovePart: (partId: string) => void;
}

export function PartsPanel({
  doc,
  result,
  canEdit,
  selectedPartId,
  onSelectPart,
  onChangePart,
  onRemovePart,
}: PartsPanelProps) {
  const t = useTranslations("editors.nest.partsPanel");

  const placedCount = new Map<string, number>();
  for (const p of result?.placements ?? [])
    placedCount.set(p.partId, (placedCount.get(p.partId) ?? 0) + 1);
  const unplacedCount = new Map(result?.unplaced.map((u) => [u.partId, u.quantity]) ?? []);
  const unplacedTotal = [...unplacedCount.values()].reduce((a, b) => a + b, 0);

  if (!doc.parts.length) {
    return (
      // The dock's empty state (docs/regions.md § property rows): its words on the inset, not a centred card.
      <InspectorEmpty>
        <span className="text-text block">{t("emptyTitle")}</span>
        {t("emptyDetail")}
      </InspectorEmpty>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      {unplacedTotal > 0 && (
        <div className="border-line bg-warn-soft/40 shrink-0 border-b px-[var(--rdock-inset,14px)] py-3">
          <div className="text-warn flex items-center gap-2 text-[13px] font-medium">
            <Icons.Alert className="h-4 w-4 shrink-0" />
            <span>{t("unplacedTitle", { count: unplacedTotal })}</span>
          </div>
          <p className="text-text-soft mt-1 text-[12px] leading-5">{t("unplacedDetail")}</p>
          <ul className="mt-2 space-y-1">
            {[...unplacedCount.entries()].map(([id, n]) => (
              <li key={id} className="text-text flex items-center justify-between text-[12px]">
                <span className="truncate">{doc.parts.find((p) => p.id === id)?.label ?? id}</span>
                <span className="text-warn ml-2 shrink-0 tabular-nums">
                  {t("unplacedOf", { count: n })}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}

      <ul className="min-h-0 flex-1 overflow-y-auto">
        {doc.parts.map((part) => {
          const b = partBounds(part);
          const placed = placedCount.get(part.id) ?? 0;
          const missing = unplacedCount.get(part.id) ?? 0;
          const selected = selectedPartId === part.id;
          return (
            <li
              key={part.id}
              className={`border-line border-b px-[var(--rdock-inset,14px)] py-3 ${selected ? "bg-selected" : ""}`}
            >
              <button
                type="button"
                onClick={() => onSelectPart(selected ? null : part.id)}
                className="flex min-h-11 w-full items-start gap-2 text-left"
              >
                <span className="min-w-0 flex-1">
                  <span className="text-text block truncate text-[14px] font-medium">
                    {part.label}
                  </span>
                  <span className="text-muted mt-0.5 block text-[12px] tabular-nums">
                    {t("size", {
                      width: b.maxX - b.minX,
                      height: b.maxY - b.minY,
                    })}
                    {part.holes?.length ? ` · ${t("holes", { count: part.holes.length })}` : ""}
                  </span>
                </span>
                <span
                  className={`shrink-0 text-[12px] tabular-nums ${missing > 0 ? "text-warn" : "text-muted"}`}
                >
                  {t("placedOf", { placed, total: part.quantity })}
                </span>
              </button>

              {part.source?.assumedUnit === "px96" && (
                <p className="text-warn mt-1 text-[11px] leading-4">
                  {t("assumedPixels", { file: part.source.file })}
                </p>
              )}

              {selected && canEdit && (
                <div className="mt-3 space-y-3">
                  <div className="flex items-center gap-2">
                    <span className="text-muted w-20 shrink-0 text-[12px]">{t("quantity")}</span>
                    <IconButton
                      variant="outline"
                      aria-label={t("decrease")}
                      onClick={() =>
                        onChangePart(part.id, { quantity: Math.max(1, part.quantity - 1) })
                      }
                    >
                      <Icons.Minus className="h-4 w-4" />
                    </IconButton>
                    <span className="text-text w-8 text-center text-[14px] tabular-nums">
                      {part.quantity}
                    </span>
                    <IconButton
                      variant="outline"
                      aria-label={t("increase")}
                      onClick={() => onChangePart(part.id, { quantity: part.quantity + 1 })}
                    >
                      <Icons.Plus className="h-4 w-4" />
                    </IconButton>
                  </div>

                  <div>
                    <span className="text-muted block text-[12px]">{t("rotations")}</span>
                    <p className="text-muted mt-0.5 text-[11px] leading-4">{t("rotationsHint")}</p>
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      {ROTATION_CHOICES.map((choice) => (
                        <Chip
                          key={choice.id}
                          selected={rotationChoiceOf(part) === choice.id}
                          onClick={() =>
                            onChangePart(part.id, {
                              rotations: choice.degrees ? [...choice.degrees] : undefined,
                            })
                          }
                        >
                          {t(`rotation.${choice.id}`)}
                        </Chip>
                      ))}
                    </div>
                  </div>

                  <Button variant="ghost" size="md" onClick={() => onRemovePart(part.id)}>
                    <Icons.X className="text-bad h-4 w-4" />
                    {t("remove")}
                  </Button>
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
