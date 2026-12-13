/**
 * THE LAYOUT'S OPERATIONS — the agentic layout loop as board operations (docs/eda-layout.md § the loop by an agent).
 *
 * Each is an operation of the circuit editor (`EDA_OPERATIONS`), so an agent gets each as a tool `pcb_<id>` on a board
 * file (the platform's MCP, the local host's, `commandagi`), and the editor's op panel shows its form. An operation
 * that changes the board is one step of the editor's history; on a board in code, the write-back writes the step into
 * the file (a placement as `pcbX`/`pcbY`, copper as `<trace>` and `<via>`, a constraint as its element). So the
 * layout's history is the file's.
 *
 *   pcb_constrain      set or remove one constraint of the model (a net class, a group, a keep-out …)
 *   pcb_place_group     place the parts of one group (or the parts named); their nets' copper is ripped up
 *   pcb_route_nets      route what is open of the nets named (default all) with their classes' rules, from their copper
 *                       (or rip it up first: `ripUp`), on the copper layers given
 *   pcb_rip_up          remove the nets' tracks and vias
 *   pcb_layout_score    every term of the objective, weighted, and each check's verdict
 *   pcb_check_layout    each check's findings: where, on which part or net
 *   pcb_layout         the whole loop: place, route, check, repair, score; again until clean or out of budget
 */
import { defineOperation, rootSchema, type Operation, type SchemaDocument } from "@commandagi/appkit-ui/operations/define";
import type { EdaOperationContext } from "../../operations";
import schemas from "./options.schemas.json";
import { refuseNonPlanar, type DocumentBoard } from "../model/board-view";
import { constraintModel, constraintOf, removeConstraint, setConstraint, type Constraint } from "./constraints";
import { layoutChecks, layoutEdgeClearance, layoutScore, measureLayout, LAYOUT_EDGE_CLEARANCE } from "./checks";
import { layoutParts, outlineOf } from "./geometry";
import { applyPlacements, layoutBoard, type LayoutResult } from "./layout";
import type { CheckLayoutOptions, ConstrainOptions, LayoutOptions, LayoutScoreOptions, PlaceGroupOptions, RipUpOptions, RouteNetsOptions } from "./options";
import { placeParts } from "./place";
import { placeReferences } from "./silk";
import { routeLayout } from "./route";

const OPTIONS = schemas as unknown as SchemaDocument;
const ROOT = "editors.eda";
type LayoutOperation = Operation<Record<string, unknown>, EdaOperationContext, Record<string, unknown>>;
const group = (g: "checks" | "board") => `${ROOT}.pcbEditor.toolbar.groups.${g}`;
function op<P extends object>(o: Omit<Operation<P, EdaOperationContext, Record<string, unknown>>, "label" | "params"> & { options: string }): LayoutOperation {
  const { options, ...rest } = o;
  return defineOperation({ ...rest, params: rootSchema(OPTIONS, options), label: `${ROOT}.operations.${o.id}.label` }) as unknown as LayoutOperation;
}

/** Remove the copper (tracks, arcs, vias) of the nets named; the count removed. */
function ripUp(board: DocumentBoard, nets: readonly string[]): number {
  const names = new Set(nets);
  const ids = new Set<string>();
  for (const t of board.tracks()) if (names.has(board.netName(t.net))) ids.add(t.node);
  for (const a of board.arcs()) if (names.has(board.netName(a.net))) ids.add(a.node);
  for (const v of board.vias()) if (names.has(board.netName(v.net))) ids.add(v.node);
  for (const id of ids) board.removeConductor(id);
  return ids.size;
}

const failing = (checks: ReturnType<typeof layoutChecks>) => checks.filter((c) => !c.pass).map((c) => ({ check: c.check, severity: c.severity, count: c.findings.length, first: c.findings[0]?.message }));

/** What `pcb_layout` answers of a layout, wherever it runs (the editor, the host, the platform's driver of `layoutRun`). */
export const layoutAnswer = (r: LayoutResult): Record<string, unknown> => ({
  complete: r.complete,
  drcErrors: r.drcErrors,
  unrouted: r.unrouted,
  score: r.score.total,
  failing: failing(r.checks),
  ...(r.necks.length ? { necks: r.necks } : {}),
  ...(r.poured ? { poured: r.poured } : {}),
  ...(r.silk ? { silk: r.silk } : {}),
  steps: r.steps,
  best: r.best,
  ...(r.problems.length ? { problems: r.problems } : {}),
});

export const LAYOUT_OPERATIONS: readonly LayoutOperation[] = [
  op<LayoutScoreOptions>({
    id: "layoutScore",
    icon: "Gauge",
    group: group("checks"),
    readOnly: true,
    options: "LayoutScoreOptions",
    run: (p, ctx) =>
      ctx.read((board) => {
        const model = constraintModel(board.graph);
        const m = measureLayout(board.graph, board, model);
        const score = layoutScore(m, model);
        return {
          ...score,
          ...(p.checks === false ? {} : { checks: layoutChecks(m).map((c) => ({ check: c.check, severity: c.severity, pass: c.pass, count: c.findings.length })) }),
          ...(model.problems.length ? { problems: model.problems } : {}),
        };
      }),
  }),
  op<CheckLayoutOptions>({
    id: "checkLayout",
    icon: "ListChecks",
    group: group("checks"),
    readOnly: true,
    options: "CheckLayoutOptions",
    run: (p, ctx) =>
      ctx.read((board) => {
        const model = constraintModel(board.graph);
        const verdicts = layoutChecks(measureLayout(board.graph, board, model)).filter((c) => !p.only?.length || p.only.includes(c.check));
        const limit = p.limit ?? 20;
        return {
          pass: verdicts.every((c) => c.pass || c.severity !== "error"),
          checks: verdicts.map((c) => ({ ...c, count: c.findings.length, findings: c.findings.slice(0, limit) })),
          ...(model.problems.length ? { problems: model.problems } : {}),
        };
      }),
  }),
  op<ConstrainOptions>({
    id: "constrain",
    icon: "Ruler",
    group: group("board"),
    options: "ConstrainOptions",
    run: (p, ctx) =>
      ctx.edit(`${p.remove ? "Remove" : "Set"} ${p.constraint}${p.name ? ` ${p.name}` : ""}`, (board) => {
        if (p.remove) board.setGraph(removeConstraint(board.graph, p.constraint, p.name));
        else board.setGraph(setConstraint(board.graph, constraintOf(p.constraint, p.name, p.attributes) as Constraint));
        const model = constraintModel(board.graph);
        return { constraints: model.constraints.length, ...(model.problems.length ? { problems: model.problems } : {}) };
      }),
  }),
  op<PlaceGroupOptions>({
    id: "placeGroup",
    icon: "LayoutGrid",
    group: group("board"),
    options: "PlaceGroupOptions",
    run: (p, ctx) =>
      ctx.edit(`Place ${p.group ?? (p.parts ?? []).join(", ")}`, (board) => {
        refuseNonPlanar(board, "the placer");
        const model = constraintModel(board.graph);
        const refs = p.parts?.length ? p.parts : model.groups.find((g) => g.name === p.group)?.parts;
        if (!refs?.length) throw new Error(p.group ? `the board has no <group ${p.group}>` : "name a group or the parts to place");
        const outline = outlineOf(board.graph);
        if (!outline) throw new Error("the board has no outline");
        const parts = layoutParts(board.graph);
        for (const r of refs) if (!parts.some((x) => x.ref === r)) throw new Error(`${r} is not a part with a footprint on this board`);
        const fixed = refs.filter((r) => (model.conviction.get(r) ?? 0) >= 1);
        if (fixed.length) throw new Error(`${fixed.join(", ")} ${fixed.length > 1 ? "are" : "is"} fixed (conviction 1); change the group that fixes ${fixed.length > 1 ? "them" : "it"} first`);
        const placed = placeParts(parts, outline, model, { parts: refs, seed: p.seed ?? 1, channel: p.channel ?? 0.6, edgeGap: LAYOUT_EDGE_CLEARANCE });
        // Moved parts take their copper's ends away: the nets on them are ripped up, to be routed again.
        const nets = [...new Set(parts.filter((x) => refs.includes(x.ref)).flatMap((x) => x.pads.map((q) => q.net).filter((n): n is string => !!n)))];
        const removed = ripUp(board, nets);
        board.setGraph(placeReferences(applyPlacements(board.graph, parts, placed), { parts: placed.placements.map((x) => x.ref) }).graph);
        return { placed: placed.placements, illegal: placed.illegal, rippedUp: { nets, conductors: removed } };
      }),
  }),
  op<RouteNetsOptions>({
    id: "routeNets",
    icon: "Route",
    group: group("board"),
    options: "RouteNetsOptions",
    run: (p, ctx) =>
      ctx.edit(`Route ${p.nets?.length ? p.nets.join(", ") : "all nets"}`, (board) => {
        const model = constraintModel(board.graph);
        const r = routeLayout(board, model, {
          ...(p.nets?.length ? { nets: p.nets } : {}),
          ...(p.ripUp ? { ripUp: true } : {}),
          ...(p.layers?.length ? { layers: p.layers } : {}),
          ...(p.grid ? { grid: p.grid } : {}),
          ...(p.rounds !== undefined ? { rounds: p.rounds } : {}),
          edgeClearance: layoutEdgeClearance(model),
        });
        // `complete` is false while a connection is left: `unrouted` names each one (its net, its two ends, the reason).
        return {
          complete: r.complete,
          routed: r.routed,
          unrouted: r.unrouted,
          connections: r.connections,
          vias: r.vias,
          ...(r.planeVias ? { planeVias: r.planeVias } : {}),
          layers: r.layers,
          length: r.length,
          rounds: r.rounds,
          ...(r.fieldExposure !== undefined ? { fieldExposure: r.fieldExposure } : {}),
          ms: r.ms,
        };
      }),
  }),
  op<RipUpOptions>({
    id: "ripUp",
    icon: "Scissors",
    group: group("board"),
    options: "RipUpOptions",
    run: (p, ctx) => ctx.edit(`Rip up ${p.nets.join(", ")}`, (board) => ({ removed: ripUp(board, p.nets) })),
  }),
  op<LayoutOptions>({
    id: "layout",
    icon: "Cpu",
    group: group("board"),
    options: "LayoutOptions",
    run: (p, ctx) =>
      ctx.edit("Lay out the board", (board) => {
        refuseNonPlanar(board, "the layout");
        const r = layoutBoard(board.graph, p);
        board.setGraph(r.graph);
        return layoutAnswer(r);
      }),
  }),
];
