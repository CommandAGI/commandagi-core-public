"use client";
import { BomTable } from "@commandagi/appkit-ui/bom/BomTable";
import { Section } from "./Section";
import { useDocumentStore } from "../store/context";
import { useTranslations } from "../../messages";
import { declaresChecks } from "./useDesignChecks";
import { linkedName, sayLinked } from "./useLinkedSelection";

/**
 * THE BILL OF MATERIALS TAB (docs/formats.md § logistics, the BOM tab): the document's roll-up as the kit's BOM table
 * (`@commandagi/appkit-ui/bom/BomTable`, which the schematic and board editors draw too). It reads the report the Checks tab reads (`checks.report.logistics`, the
 * roll-up `commandagi check` and `scripts/hardware/bom.mjs` give): nothing is priced here. A line takes part in the
 * tab's linked selection (docs/regions.md § linked selection): pointing at it or choosing it lights its bodies, and a
 * body picked elsewhere marks and scrolls to its line (a hover marks it, never scrolls). Where the parts ship from is a
 * logistics plan's, not the BOM's (`<name>.logistics.tsx`, the shell's editors/logistics.js).
 */
export function BomPanel() {
  const useStore = useDocumentStore();
  const t = useTranslations("editors.3d-design.bomPanel");
  const doc = useStore((s) => s.doc);
  const checks = useStore((s) => s.checks);
  const linked = useStore((s) => s.linked);
  const report = checks.doc === doc ? checks.report : null;
  const rollup = report?.logistics ?? null;
  const me = `${linkedName(useStore)}#bom`;

  if (!declaresChecks(doc) || !(doc.checks ?? []).some((c) => c.kind === "cost"))
    return (
      <Section id="bom" title={t("title")}>
        <div className="hintline">{t("noCost")}</div>
      </Section>
    );
  return (
    <Section id="bom" title={t("title")}>
      {checks.running && <div className="hintline">{t("running")}</div>}
      {checks.error && checks.doc === doc && (
        <div className="hintline" role="alert">
          {t("notRun", { reason: checks.error })}
        </div>
      )}
      {rollup && (
        <BomTable
          rollup={rollup}
          linked={linked}
          me={me}
          onSelect={(keys) => sayLinked(useStore, "select", "bom", keys)}
          onHover={(keys) => sayLinked(useStore, "hover", "bom", keys)}
        />
      )}
    </Section>
  );
}
