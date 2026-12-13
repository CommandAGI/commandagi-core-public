import type { OpGraph } from "@commandagi/document/graph";
import { InspectorEmpty, InspectorSection } from "@commandagi/appkit-ui/studio/creative";
import { useTranslations } from "../../messages";
import type { PinMap } from "../../model/pin-map";

/** What the Pins operation answered, and the circuit it ran on: a table is stale once the circuit changed. */
export interface SheetPinsReport {
  graph: OpGraph;
  result: PinMap;
}

/** The pin table of the last Pins run: each pin of the part with its net and its GPIO (operations.ts `pins`). */
export function SheetPinsPanel({ graph, report }: { graph: OpGraph; report: SheetPinsReport | null }) {
  const t = useTranslations("editors.eda.sheetPins");
  return (
    <section className="eda-sheet-pins" aria-label={t("title")}>
      <InspectorSection title={t("title")} id="pins">
        {!report && <InspectorEmpty>{t("hint")}</InspectorEmpty>}
        {report && report.graph !== graph && <p role="status">{t("stale")}</p>}
        {report && report.graph === graph && (
          <table aria-label={t("table", { ref: report.result.ref })}>
            <thead>
              <tr>
                <th>{t("number")}</th>
                <th>{t("name")}</th>
                <th>{t("net")}</th>
                <th>{t("gpio")}</th>
              </tr>
            </thead>
            <tbody>
              {report.result.pins.map((pin) => (
                <tr key={pin.number} data-pin={pin.number}>
                  <td>{pin.number}</td>
                  <td>{pin.name}</td>
                  <td>{pin.net ?? t("open")}</td>
                  <td>{pin.gpio ?? ""}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </InspectorSection>
    </section>
  );
}
