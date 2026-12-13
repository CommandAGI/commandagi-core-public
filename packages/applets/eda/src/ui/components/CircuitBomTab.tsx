"use client";
import { InspectorEmpty, InspectorSection } from "@commandagi/appkit-ui/studio/creative";
import { BomTable } from "@commandagi/appkit-ui/bom/BomTable";
import { useMemo } from "react";
import type { OpGraph } from "@commandagi/document/graph";
import { circuitChecks } from "../../model/declared-checks";
import { circuitLogistics } from "../../model/logistics";
import type { CircuitLinked } from "../lib/circuit-linked";
import { useTranslations } from "../../messages";

/**
 * THE BOM TAB of a schematic or a board (docs/formats.md § logistics, the BOM tab): the circuit's roll-up, made in the
 * page by the function `commandagi check` runs (`sch_logistics`: `model/logistics.ts` circuitLogistics), drawn by the
 * kit's BOM table, so its numbers are the check's. A line takes part in the tab's linked selection: choosing it lights
 * its parts on the sheet and the board; a part picked there marks and scrolls to its line.
 */
export function CircuitBomTab({ graph, linked }: { graph: OpGraph; linked: CircuitLinked }) {
  const t = useTranslations("editors.eda.bomTab");
  const made = useMemo(() => {
    try {
      return { cost: circuitChecks(graph).checks.some((c) => c.kind === "cost"), rollup: circuitLogistics(graph).logistics, error: null };
    } catch (e) {
      return { cost: true, rollup: null, error: e instanceof Error ? e.message : String(e) };
    }
  }, [graph]);
  const { state } = linked;
  const me = `${linked.from}#bom`;
  return (
    <div className="side-panel cagi-inspector eda-inspector" data-circuit-bom="">
      <InspectorSection title={t("title")} id="bom">
        {!made.cost ? (
          <InspectorEmpty>{t("noCost")}</InspectorEmpty>
        ) : made.error ? (
          <InspectorEmpty>{t("notRun", { reason: made.error })}</InspectorEmpty>
        ) : (
          <BomTable
            rollup={made.rollup}
            linked={{
              selected: state.selected.keys,
              selectedFrom: state.selected.from,
              hovered: state.hovered?.keys ?? [],
              hoveredFrom: state.hovered?.from ?? null,
            }}
            me={me}
            onSelect={(keys) => linked.channel.select(me, keys)}
            onHover={(keys) => linked.channel.hover(me, keys)}
          />
        )}
      </InspectorSection>
    </div>
  );
}
