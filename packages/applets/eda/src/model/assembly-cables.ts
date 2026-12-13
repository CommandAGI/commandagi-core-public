import type { AssemblyElectricalTerminal, ThreeDDocument, Vec3 } from "@commandagi/3d-core/types";
import { documentPlane } from "@commandagi/3d-core/datum-planes";
import { planeBasis, terminalPadsOf } from "@commandagi/3d-core/terminals";
import { placementApply } from "@commandagi/3d-core/placement";
import { projectPcbToThreeD } from "../lib/model/board-3d-bridge";
import type { EdaDocument } from "./package";

/** Display-only connection segments anchored to the same pad geometry as the board renderer. */
export function assemblyCableSegments(
  doc: ThreeDDocument,
  boards: Map<string, EdaDocument>,
): { from: Vec3; to: Vec3 }[] {
  const projections = new Map([...boards].map(([id, board]) => [id, projectPcbToThreeD(board)]));
  const endpoint = (terminal: AssemblyElectricalTerminal): Vec3 => {
    const instance = doc.features[terminal.component];
    const projection = projections.get(terminal.component);
    if (instance?.type !== "externalPart" || !projection)
      throw new Error("Cable board is unavailable.");
    const component = projection.components.find((c) => c.footprintRef === terminal.ref);
    const feature = component?.placementId
      ? projection.document.features[component.placementId]
      : undefined;
    const pad = feature
      ? terminalPadsOf(projection.document, feature)?.find((p) => p.terminal === terminal.pin)
      : undefined;
    if (!pad) throw new Error(`Cable pin ${terminal.ref}.${terminal.pin} has no placed pad.`);
    const plane = documentPlane(projection.document, pad.plane);
    if (!plane) throw new Error(`Cable pin ${terminal.ref}.${terminal.pin} has no layer plane.`);
    const { u, v } = planeBasis(plane);
    const point = plane.origin.map(
      (value, i) => value + u[i]! * pad.at[0] + v[i]! * pad.at[1],
    ) as Vec3;
    return placementApply(instance.placement, point);
  };
  return (doc.assembly?.electrical?.connections ?? []).map((c) => ({
    from: endpoint(c.from),
    to: endpoint(c.to),
  }));
}
