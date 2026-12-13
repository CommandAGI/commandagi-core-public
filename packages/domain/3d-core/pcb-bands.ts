/**
 * THE FOUR BANDS OF A PCB — a PRESENTATION preference over a graph that is genuinely unordered.
 *
 * ```
 *   ① base objects  ──▶  ② terminal producers  ──▶  ③ trace sketches  ──▶  ④ conductors
 * ```
 *
 * This is only expressible because W1 deleted `ThreeDDocument.order`. While a total sequence was the
 * model, "the four bands" would have been a rule the rebuild obeyed — i.e. the timeline again, with
 * PCB vocabulary. Now it is a {@link FeatureGroup} list on `doc.presentation`, which
 * `presentationOrder` uses to steer a topological linearisation and `evaluationOrder` may not read
 * at all. A band is a PREFERENCE: members are kept adjacent where the graph allows, and a band whose
 * members are separated by a real dependency is shown SPLIT, because the dependency is the truth.
 *
 * ── A VIA IS A CONDUCTOR *AND* A TERMINAL PRODUCER, AND IT IS SHOWN WITH THE PRODUCERS ───────────
 *
 * `TERMINAL_PRODUCER_TYPES` and `CONDUCTOR_TYPES` (model/terminals.ts) overlap on `generateVia` and
 * `platedHole`: a barrel is copper AND it has a pad on every layer it passes through. A feature can
 * only be in one band, so the overlap is resolved by the DEPENDENCY DIRECTION rather than by taste —
 * a trace endpoint pins to a via's pad, so the trace sketch descends from the via, so the via must
 * precede band ③. Putting it in band ④ would make every via-terminated run a band that is shown
 * split, and the split would be reporting the banding's mistake rather than the document's.
 *
 * So band ④ is "conductors that are not also terminal producers" — in practice the traces — and that
 * is a named fact with a test, not an accident of which `if` came first.
 *
 * ── WHY BAND ③ IS ONLY THE ROUTED SKETCHES ───────────────────────────────────────────────────────
 *
 * A via and a plated hole each carry a PLACEMENT sketch (`at.sketch`) which their own pads are read
 * off. That sketch is upstream of band ②, not downstream of it, so it is a base object. Band ③ is
 * exactly the sketches a `pcbTrace` routes through. A document that uses ONE sketch for both is
 * legal, lands in band ③, and is correctly shown split — see the test of that name.
 */

import type { Id } from "./ids";
import type { Feature, FeatureGroup, ThreeDDocument } from "./types";
import { CONDUCTOR_TYPES, TERMINAL_PRODUCER_TYPES } from "./terminals";
import { withPresentationGroups } from "./feature-graph";

/** The band ids. Stable strings, because they are stored on the document's presentation. */
export const PCB_BAND_IDS = [
  "pcb_base",
  "pcb_terminals",
  "pcb_trace_sketches",
  "pcb_conductors",
] as const;
export type PcbBandId = (typeof PCB_BAND_IDS)[number];

export const PCB_BAND_NAMES: Record<PcbBandId, string> = {
  pcb_base: "Base objects",
  pcb_terminals: "Terminal producers",
  pcb_trace_sketches: "Trace sketches",
  pcb_conductors: "Conductors",
};

/** The sketches a conductor ROUTES THROUGH — band ③, and nothing else. */
export function routedSketches(doc: ThreeDDocument): Set<Id> {
  const out = new Set<Id>();
  for (const feature of Object.values(doc.features)) {
    if (feature?.type === "pcbTrace") out.add(feature.path.sketch);
  }
  return out;
}

/**
 * Which band a feature is in. Total over every feature in the document — a fillet, a datum, a board
 * body and a mounting hole are all band ①, which is the honest answer rather than "unclassified".
 */
export function pcbBandOf(
  doc: ThreeDDocument,
  feature: Feature,
  routed = routedSketches(doc),
): PcbBandId {
  // BAND ② IS A DECLARATION, NOT A TYPE. `ExternalPartRef.footprint`'s own docblock states the law —
  // "absent on every mechanical part, which is what makes a component placement a terminal producer
  // (band ②) by DECLARATION rather than by type" — and this read `TERMINAL_PRODUCER_TYPES` alone, so
  // every `externalPart` landed in band ② whether or not it produced a single pad. On the real board
  // that is 23 linked MODEL bodies and 24 placements filed together under "Terminal producers", which
  // is the banding reporting the type system rather than the document. `terminalPadsOf` already
  // returns `null` for exactly these; this is the same question asked in the same way.
  if (feature.type === "externalPart") return feature.footprint ? "pcb_terminals" : "pcb_base";
  if (feature.type !== "pcbTrace" && TERMINAL_PRODUCER_TYPES.has(feature.type))
    return "pcb_terminals";
  if (CONDUCTOR_TYPES.has(feature.type)) return "pcb_conductors";
  if (feature.type === "sketch" && routed.has(feature.id)) return "pcb_trace_sketches";
  return "pcb_base";
}

/**
 * The four bands as presentation groups, in cross-section order, members in id order.
 *
 * An EMPTY band is dropped rather than shown: a document with no vias should not display an empty
 * "Terminal producers" header, and `presentationPreference` treats an empty member list as nothing
 * anyway. The band ORDER is the array order, which is what `presentationPreference` walks.
 */
export function pcbBands(doc: ThreeDDocument): FeatureGroup[] {
  const routed = routedSketches(doc);
  const members: Record<PcbBandId, Id[]> = {
    pcb_base: [],
    pcb_terminals: [],
    pcb_trace_sketches: [],
    pcb_conductors: [],
  };
  for (const id of Object.keys(doc.features).sort()) {
    const feature = doc.features[id];
    if (!feature) continue;
    members[pcbBandOf(doc, feature, routed)].push(id);
  }
  return PCB_BAND_IDS.filter((band) => members[band].length > 0).map((band) => ({
    id: band,
    name: PCB_BAND_NAMES[band],
    members: members[band],
  }));
}

/**
 * Record the bands on the document's presentation, AND seed the arrangement with them.
 *
 * Both halves are needed and they do different things: `groups` keeps a band's members adjacent,
 * `order` decides which band comes first among features the graph leaves free. Writing groups alone
 * leaves the band ORDER to whatever the saved arrangement happened to be, which on a fresh document
 * is nothing at all — and then "the four bands render as bands" is true of the members and false of
 * the sequence.
 *
 * Nothing here touches `doc.features`, so {@link import("./feature-graph").evaluationOrder} is
 * bit-identical before and after. That is L1, and it is asserted rather than asserted-in-prose.
 */
export function withPcbBands(doc: ThreeDDocument): ThreeDDocument {
  const groups = pcbBands(doc);
  const order = groups.flatMap((g) => g.members);
  return {
    ...withPresentationGroups(doc, groups),
    presentation: { ...(doc.presentation ?? {}), groups, order },
  };
}
