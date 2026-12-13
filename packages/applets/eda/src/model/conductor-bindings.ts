import { arcThroughThreePoints } from "@commandagi/2d-core/geometry";
/** Preserve the terminal the routing consumer actually selected; coordinates alone are not identity. */
import { type GraphNode } from "@commandagi/document/graph";
import type { OpGraph } from "@commandagi/document/graph";
import { importKicad } from "./kicad-import";
import { exportKicadPcb } from "./kicad-export";
import { fmtNum } from "../lib/core/sexpr";
import { dist, type Pt } from "../lib/core/geometry";
import { projectBoard, type BoardView, type RouteContact } from "../lib/model/board-view";
import { inPad } from "../lib/model/drawn-contacts";
import {
  readParts,
  readConductors,
  readNets,
  conductorNets,
  netCodes,
  COPPER_PORT,
  type EdaConductor,
  type EdaConductorTerminal,
} from "./circuit";

import { wiresInto, literals, setVariadicBindings } from "@commandagi/document/graph";
/** Copper faces explicitly named by a pad or the inclusive plated span of a via. */
export function contactCopperLayers(
  board: BoardView,
  kind: "pad" | "via",
  layers: readonly string[],
): string[] {
  const copper = board.copperLayers();
  if (kind === "pad")
    return layers.includes("*.Cu") ? [...copper] : layers.filter((layer) => copper.includes(layer));
  const span = layers.map((name) => copper.indexOf(name));
  return span.length >= 2 && span.every((index) => index >= 0)
    ? copper.slice(Math.min(...span), Math.max(...span) + 1)
    : [];
}

/**
 * How far a run's end may be from the point it names and still land there: KiCad's coincidence tolerance, 10 µm. A
 * centre is a sum of a placement and a pad offset (7.03 + 1 = 8.030000000000001), so an engineer who writes 8.03 must
 * not need our arithmetic. ONE tolerance: a KiCad board's contacts are admitted with it (`admitBoardContacts`), and a
 * declared contact is checked with it. Until 2026-10-15 the check took 1 µm while admission took 10 µm, so a board
 * routed by Freerouting and written as code (an 8 µm stub) declared contacts its own DRC then refused (Cam-001).
 */
export const CONTACT_TOLERANCE_MM = 0.01;
const lands = (a: Pt, b: Pt) => dist(a, b) <= CONTACT_TOLERANCE_MM;

/**
 * Each conductor by id, and each conductor's net, of one graph. A board projection checks every run's contacts, so read
 * per contact these were quadratic: Cam-001's base board (1003 copper objects) took 5 minutes to project. A graph is
 * not changed in place (an edit makes a new one), so the graph object is the key.
 */
const graphFacts = new WeakMap<OpGraph, { conductors: Map<string, EdaConductor>; nets: Map<string, string> | null }>();
function factsOf(graph: OpGraph) {
  let facts = graphFacts.get(graph);
  if (!facts) graphFacts.set(graph, (facts = { conductors: new Map(readConductors(graph).map((c) => [c.node.id, c.params])), nets: null }));
  return facts;
}

export function routeContactTerminals(
  graph: OpGraph,
  board: BoardView,
  points: readonly Pt[],
  layer: string,
  net: number,
  contacts: readonly RouteContact[],
): EdaConductorTerminal[] {
  const out: EdaConductorTerminal[] = [];
  const used = new Set<number>();
  for (const { point, contact } of contacts) {
    if (!Number.isSafeInteger(point) || !points[point] || used.has(point))
      throw new Error("A route contact must name one unique point of the authored run.");
    used.add(point);
    if (contact.kind === "run") {
      const node = graph.nodes[contact.id];
      const facts = factsOf(graph);
      const target = facts.conductors.get(contact.id);
      if (target?.kind === "arc") {
        const arc = arcThroughThreePoints(target.points);
        if ("kind" in arc) throw new Error(`${arc.code}: ${arc.detail}`);
      }
      const matches =
        target?.kind === "run" || target?.kind === "arc"
          ? target.points.filter((p) => p.id === contact.point)
          : [];
      const at = matches.length === 1 ? matches[0] : undefined;
      if (
        !node ||
        (target?.kind !== "run" && target?.kind !== "arc") ||
        !at ||
        target.layer !== layer ||
        !board.copperLayers().includes(layer) ||
        ((facts.nets ??= conductorNets(graph)).get(contact.id) ?? "") !== board.netName(net) ||
        !lands(points[point]!, at)
      )
        throw new Error(
          `Route contact "${contact.id}" no longer matches the selected run point, net or layer.`,
        );
      out.push({ point, run: contact.id, runPoint: contact.point });
      continue;
    }
    const pads =
      contact.kind === "pad"
        ? board
            .footprints()
            .flatMap((fp) => fp.pads)
            .filter((pad) => pad.id === contact.id)
        : [];
    const candidates =
      contact.kind === "pad" ? pads : board.vias().filter((via) => via.id === contact.id);
    if (candidates.length !== 1)
      throw new Error(`Route contact "${contact.id}" is missing or ambiguous.`);
    const target = candidates[0]!;
    const pad = pads[0];
    const layers = contactCopperLayers(board, contact.kind, target.layers);
    // A pad's contact lands anywhere in its copper, as KiCad joins drawn copper (`drawnJoins`); a via's
    // on its centre. Before 2026-10-24 a pad's was its centre too, so a track the router ended at a grid
    // cell inside an off-grid pad was refused and grew a stub to the centre — a bend on most of the
    // bends a layout had left (docs/eda-layout.md § routing).
    if (
      target.net !== net ||
      !layers.includes(layer) ||
      !(pad ? inPad(pad, points[point]!) : lands(points[point]!, target.at))
    )
      throw new Error(
        `Route contact "${contact.id}" no longer matches the selected net, layer or endpoint.`,
      );
    if (contact.kind === "via") {
      const node = graph.nodes[contact.id];
      if (node?.type !== "eda.conductor" || literals(node).kind !== "via")
        throw new Error(`Route contact "${contact.id}" is not a native via.`);
      out.push({ point, via: contact.id });
      continue;
    }
    const matches = readParts(graph).flatMap((part) =>
      part.params.pins
        .filter((pin) => `${part.node.id}/${pin.id}` === contact.id)
        .map((pin) => ({ part, pin })),
    );
    if (
      matches.length !== 1 ||
      readParts(graph).filter((part) => part.params.ref === matches[0]!.part.params.ref).length !==
        1
    )
      throw new Error(`Route contact "${contact.id}" has no unique native package terminal.`);
    const { part, pin } = matches[0]!;
    out.push({ point, ref: part.params.ref, pin: pin.id });
  }
  return out;
}

const IMPORT_COINCIDENT_MM = CONTACT_TOLERANCE_MM;

/** The conversion `routeContactTerminals` performs for one contact it has already validated. */
function terminalFor(
  graph: OpGraph,
  point: number,
  pointId: string | undefined,
  contact: RouteContact["contact"],
): EdaConductorTerminal | undefined {
  if (contact.kind === "run") return { point, pointId, run: contact.id, runPoint: contact.point };
  if (contact.kind === "via") return { point, pointId, via: contact.id };
  const matches = readParts(graph).flatMap((part) =>
    part.params.pins
      .filter((pin) => `${part.node.id}/${pin.id}` === contact.id)
      .map((pin) => ({ part, pin })),
  );
  if (matches.length !== 1) return undefined;
  return { point, pointId, ref: matches[0]!.part.params.ref, pin: matches[0]!.pin.id };
}

/**
 * ADMIT DECLARED CONTACTS ON A FRESH KICAD IMPORT.
 *
 * A `.kicad_pcb` states a net NUMBER per segment/via/zone and a drawn position, never a binding: its
 * only account of "this trace touches that pad" is the coincidence test every KiCad-compatible tool
 * runs. That test is ADMISSION, made once, here, at the boundary. `importKicad` stays PURE (its own
 * docstring: "text in, graph + report out") and builds every fresh conductor with
 * EMPTY `terminals`, so this is a SEPARATE, EXPLICIT step: the same coincidence test — pad, via and
 * conductor endpoints within {@link IMPORT_COINCIDENT_MM}, on a shared copper face — run exactly
 * once, and written as {@link EdaConductorTerminal}s through {@link terminalFor}, the same conversion
 * a validated `routeContactTerminals` call performs.
 *
 * CALLED FROM `importLooseEdaBytes` (`package.ts`) — a person opening a KiCad file — and nowhere
 * inside `importKicad` itself.
 *
 * NET-MATCHED, NOT NET-DERIVED: the file's own per-conductor net NUMBER is read here as a
 * PRECONDITION a candidate must already agree with, never as the source of a binding by itself — that
 * would be exactly the "an import may never mint a binding from geometry, with the geometry replaced
 * by a label" trap this arc has refused twice already
 * (`docs/records/decisions/2026-09-03-the-second-ratsnest-is-deferred-to-the-representation-that-owns-it.md`).
 * The touching geometry is the evidence; the net number only screens which candidates are eligible.
 *
 * A point with more than one same-net, same-layer PAD OR VIA candidate is left undeclared — there is
 * no honest way to prefer one live identity over another. A cluster of otherwise-bare conductor
 * endpoints with no pad or via among them (a T-junction with no via) has one canonical choice instead
 * of an ambiguity: the lexicographically lowest (conductor id, point index) is the AUTHORITY, and
 * every other member of the cluster declares a terminal pointing at it — `conductorNets`'s `resolve`
 * walk (`model/circuit.ts`) reaches the same net through either end, so which one is authority never
 * changes the answer, only which conductor's node carries the declaration.
 *
 * A POUR is deliberately NOT admitted — see the note beside its (absent) admission loop below. Its
 * net rides on `conductorNets`'s fan-in fallback, which was never ambiguous for a zone in the first
 * place: the file states `(net N)` on the form directly, with no ratsnest airwire and no coincidence
 * test involved in reading it.
 *
 * `conductorNets`'s LENIENT mode (used for every non-sheet document) is what makes a conductor
 * admission could not resolve a reported gap rather than a document the import refuses outright.
 */
export function admitBoardContacts(graph: OpGraph): OpGraph {
  // Read the file's own literal per-conductor net-number statement ONCE, as a bootstrap value —
  // `conductorNets` is never called here. By the time this function runs, no conductor has declared
  // terminals yet, so the public function's lenient mode would (correctly) answer close to nothing;
  // this reads the fan-in directly, before the loop at the bottom deletes it.
  const netNameOf = new Map<string, string>();
  for (const net of readNets(graph)) {
    if (!net.name) continue;
    for (const binding of wiresInto(net.node, COPPER_PORT)) netNameOf.set(binding.node, net.name);
  }
  const codeOfNet = netCodes(graph);
  const netCodeOf = (id: string): number => {
    const name = netNameOf.get(id);
    return name ? (codeOfNet.get(name) ?? 0) : 0;
  };

  // Pad geometry and the layer table only — `.footprints()` and `.copperLayers()` never read
  // `conductorNets`, so this is safe to call before any terminal exists.
  const board = projectBoard(graph);
  const conductors = readConductors(graph);
  const near = (a: Pt, b: Pt) => dist(a, b) <= IMPORT_COINCIDENT_MM;

  interface Candidate {
    contact: RouteContact["contact"];
    at: Pt;
    layers: string[];
  }
  const byNet = new Map<number, Candidate[]>();
  const bucket = (code: number): Candidate[] => {
    let arr = byNet.get(code);
    if (!arr) byNet.set(code, (arr = []));
    return arr;
  };
  for (const fp of board.footprints())
    for (const pad of fp.pads) {
      if (pad.net <= 0) continue;
      bucket(pad.net).push({
        contact: { kind: "pad", id: pad.id },
        at: pad.at,
        layers: contactCopperLayers(board, "pad", pad.layers),
      });
    }
  for (const conductor of conductors) {
    if (conductor.params.kind !== "via") continue;
    const code = netCodeOf(conductor.node.id);
    if (code <= 0) continue;
    bucket(code).push({
      contact: { kind: "via", id: conductor.node.id },
      at: conductor.params.points[0],
      layers: contactCopperLayers(board, "via", conductor.params.layers),
    });
  }

  interface Admission {
    point: number;
    pointId?: string;
    contact: RouteContact["contact"];
  }
  interface RunPoint {
    conductor: string;
    index: number;
    pointId?: string;
    at: Pt;
    layer: string;
    code: number;
  }
  const runPoints: RunPoint[] = [];
  const runPointsByNet = new Map<number, RunPoint[]>();
  for (const conductor of conductors) {
    const p = conductor.params;
    if (p.kind !== "run" && p.kind !== "arc") continue;
    if ((p.terminals ?? []).length > 0) continue; // never overwrite an existing declaration.
    const code = netCodeOf(conductor.node.id);
    if (code <= 0) continue;
    const indices = p.kind === "arc" ? [0, 2] : p.points.map((_, i) => i);
    for (const i of indices) {
      const pt = p.points[i]!;
      const rp: RunPoint = {
        conductor: conductor.node.id,
        index: i,
        pointId: pt.id,
        at: pt,
        layer: p.layer,
        code,
      };
      runPoints.push(rp);
      const arr = runPointsByNet.get(code);
      if (arr) arr.push(rp);
      else runPointsByNet.set(code, [rp]);
    }
  }

  const pending = new Map<string, Admission[]>();
  for (const rp of runPoints) {
    const padViaMatches = (byNet.get(rp.code) ?? []).filter(
      (c) => c.layers.includes(rp.layer) && near(c.at, rp.at),
    );
    let contact: RouteContact["contact"] | undefined;
    if (padViaMatches.length === 1) {
      contact = padViaMatches[0]!.contact;
    } else if (padViaMatches.length === 0) {
      const cluster = (runPointsByNet.get(rp.code) ?? []).filter(
        (o) => o.layer === rp.layer && near(o.at, rp.at),
      );
      if (cluster.length > 1) {
        const authority = cluster.reduce((best, o) =>
          o.conductor < best.conductor || (o.conductor === best.conductor && o.index < best.index)
            ? o
            : best,
        );
        if (authority.conductor !== rp.conductor || authority.index !== rp.index)
          contact = {
            kind: "run",
            id: authority.conductor,
            point: authority.pointId ?? `unidentified:${authority.index}`,
          };
      }
    }
    // More than one live pad/via identity at one point is refused rather than guessed at.
    if (!contact) continue;
    const list = pending.get(rp.conductor) ?? [];
    list.push({ point: rp.index, pointId: rp.pointId, contact });
    pending.set(rp.conductor, list);
  }

  // POURS ARE DELIBERATELY NOT ADMITTED HERE. A zone's net is not the ambiguous fact a run's is — the
  // file states it directly and unconditionally (`(net N)` on the zone form, no coincidence involved
  // in reading it). `conductorNets`'s fan-in fallback is what a pour's net rides on, and it
  // round-trips a rebuild (`conductorSpecs`).

  let nodes: Record<string, GraphNode> = { ...graph.nodes };
  const admitted = new Set<string>();
  for (const [id, admissions] of pending) {
    const node = nodes[id];
    if (!node) continue;
    const terminals = admissions
      .map((a) => terminalFor(graph, a.point, a.pointId, a.contact))
      .filter((t): t is EdaConductorTerminal => t !== undefined);
    if (!terminals.length) continue;
    nodes[id] = { ...node, inputs: { ...node?.inputs, terminals } };
    admitted.add(id);
  }

  // A VIA IN A PAD: a barrel plated into same-net pads it shares a copper layer with. The via keeps its
  // net on the fan-in (a via has no terminals); the pads say which metal it is plated into.
  for (const conductor of conductors) {
    const p = conductor.params;
    if (p.kind !== "via" || (p.pads ?? []).length) continue;
    const code = netCodeOf(conductor.node.id);
    if (code <= 0) continue;
    const layers = contactCopperLayers(board, "via", p.layers);
    const pads = (byNet.get(code) ?? [])
      .filter((c) => c.contact.kind === "pad" && near(c.at, p.points[0]))
      .filter((c) => c.layers.some((layer) => layers.includes(layer)))
      .map((c) => terminalFor(graph, 0, undefined, c.contact))
      .flatMap((t) => (t && "ref" in t ? [{ ref: t.ref, pin: t.pin }] : []));
    if (pads.length)
      nodes[conductor.node.id] = {
        ...nodes[conductor.node.id]!,
        inputs: { ...nodes[conductor.node.id]!.inputs, pads },
      };
  }

  // The fan-in is now a REDUNDANT second spelling for every conductor admission actually resolved —
  // `conductorNets` tries terminals first, so a stale fan-in entry left beside them can never be
  // READ, but leaving it in the document is the exact "two accounts, one drifts silently" state this
  // migration exists to end. It is deleted here, ONLY for the conductors this pass admitted. A
  // conductor admission could not resolve keeps its fan-in entry — the honest fallback
  // `conductorNets` still reads for it, and the ONE remaining spelling of a fact this function could
  // not turn into the other one.
  for (const [key, node] of Object.entries(nodes)) {
    if (node.type !== "eda.net") continue;
    const all = wiresInto(node, COPPER_PORT);
    const kept = all.filter((b) => !admitted.has(b.node));
    if (kept.length === all.length) continue;
    nodes[key] = setVariadicBindings(
      { id: "", nodes: { [key]: node } },
      key,
      COPPER_PORT,
      kept,
    ).nodes[key]!;
  }

  return { ...graph, nodes };
}
