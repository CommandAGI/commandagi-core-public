"use client";
import { useEffect, useState } from "react";
import { hasMessage } from "@commandagi/appkit-ui/i18n";
import type { DeckExportFormat, DeckFile } from "../deck-operations";
import { DECK_NAMESPACE, useTranslations } from "../messages";

type State = { format: DeckExportFormat; losses: string[] } | { format: DeckExportFormat; error: string };

/**
 * What the chosen format cannot carry, shown in Export's panel before Apply. It is the export itself: the file is
 * made for the format shown (`file` keeps it, so Apply hands over the same one) and its report is listed here, one
 * line per kind of loss with how many times it happened.
 */
export function ExportLosses({ format, file }: { format: DeckExportFormat; file: (format: DeckExportFormat) => Promise<DeckFile> }) {
  const t = useTranslations("editors.decks.export");
  const [state, setState] = useState<State | null>(null);
  useEffect(() => {
    let live = true;
    file(format).then(
      (f) => live && setState({ format, losses: f.degradations }),
      (e) => live && setState({ format, error: e instanceof Error ? e.message : String(e) }),
    );
    return () => {
      live = false;
    };
  }, [format, file]);
  const now = state?.format === format ? state : null;
  const counts = new Map<string, number>();
  if (now && "losses" in now) for (const code of now.losses) counts.set(code, (counts.get(code) ?? 0) + 1);
  return (
    <div data-export-losses={now ? ("error" in now ? "error" : String(counts.size)) : "checking"} data-format={format} aria-live="polite" className="border-line mt-1 max-w-[300px] border-t pt-1.5 text-[11px]">
      {!now ? (
        <p className="text-muted">{t("checking")}</p>
      ) : "error" in now ? (
        <p role="alert" className="text-bad">
          {t("failed", { message: now.error })}
        </p>
      ) : counts.size === 0 ? (
        <p className="text-muted">{t("nothingLost")}</p>
      ) : (
        <>
          <p className="text-text font-medium">{t("lost")}</p>
          <ul className="text-muted m-0 flex list-none flex-col gap-0.5 p-0">
            {[...counts].map(([code, count]) => (
              <li key={code} data-loss={code} className="flex justify-between gap-2">
                <span>{hasMessage(`${DECK_NAMESPACE}.export.losses.${code}`) ? t(`losses.${code}`) : t("otherLoss", { code })}</span>
                {count > 1 && <span className="tabular-nums">×{count}</span>}
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
