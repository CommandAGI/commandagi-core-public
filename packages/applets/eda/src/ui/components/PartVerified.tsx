"use client";
/**
 * The two fields that say how a part's pinout and pads are known (`pinoutVerified`, `footprintVerified`; model/schematic/
 * part-verification.ts), edited where a person selects the part. Enter or the check button writes the field into the
 * circuit; a value off the grammar is refused with a sentence and not written.
 */
import { useEffect, useState } from "react";
import { Check } from "lucide-react";
import { IconAction } from "@commandagi/appkit-ui/studio/creative";
import { useTranslations } from "../../messages";
import type { VerifiedField } from "../../model/schematic/part-verification";

const FIELDS: readonly VerifiedField[] = ["pinoutVerified", "footprintVerified"];

export function PartVerified({ values, onSet }: { values: Record<VerifiedField, string>; onSet(field: VerifiedField, text: string): void }) {
  const t = useTranslations("editors.eda.sheetView");
  const [drafts, setDrafts] = useState(values);
  useEffect(() => setDrafts(values), [values.pinoutVerified, values.footprintVerified]);
  return (
    <>
      {FIELDS.map((field) => (
        <label key={field} data-field={field}>
          {t(`${field}`)}
          <span className="eda-value-act">
            <input
              aria-label={t(`${field}`)}
              placeholder={t("verifiedHint")}
              value={drafts[field]}
              onChange={(e) => setDrafts({ ...drafts, [field]: e.target.value })}
              onKeyDown={(e) => e.key === "Enter" && onSet(field, drafts[field])}
            />
            <IconAction label={`${t("applyVerified")}: ${t(`${field}`)}`} onClick={() => onSet(field, drafts[field])}>
              <Check size={14} />
            </IconAction>
          </span>
        </label>
      ))}
    </>
  );
}
