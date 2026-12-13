/**
 * THE SOLVE CHAIN IS ONE-DIRECTIONAL, AND THE REVERSE IS A CYCLE.
 *
 * ```
 *   assembly mates (3D) ──▶ projection into each sketch plane ──▶ PlaneGCS (2D) ──▶ route ──▶ extrude
 * ```
 *
 * A component moving in 3D moves the projected pad, which moves the 2D solve, which re-routes the
 * trace. That is the whole coupling, and it is why the PIN DISCIPLINE — resolve derived geometry
 * BEFORE the solve — is load-bearing rather than tidy: a pin's target cannot move while the sketch
 * solves, so the term is constant, so PlaneGCS never has to know a b-rep exists.
 *
 * **THE REVERSE IS REFUSED.** A 2D sketch constraint cannot move a 3D component. If a user wants
 * "the trace forces the part to move", that is an ASSEMBLY MATE EXPRESSED IN 3D, not a sketch
 * constraint reaching backwards — and a solver that allowed it would have no defined evaluation
 * order, because the sketch's inputs would depend on the sketch's outputs.
 *
 * What lives here is the form a USER actually hits — {@link constraintReachesBackwards}. Every
 * positional degree of freedom the constraint names is already immovable, and at least one of them is
 * placed by a 3D ancestor, so the only way to satisfy it is to move the model. That is the reverse
 * edge wearing a 2D COSTUME: no graph edge is authored, so a cycle check over the feature graph sees
 * nothing wrong, which is exactly why it needs its own guard. The STRUCTURAL form of the same law is
 * `pinTargetIsLegal` in `ui/model/sketch/external.ts`, on the pin gesture where it belongs.
 */

import type { Id } from "./ids";
import type { Sketch, SketchConstraint } from "./sketch/types";
import type { ThreeDDocument } from "./types";
import { featureAncestors } from "./feature-graph";

/** A refused edge, carrying the loop it would have closed. */
export class SolveChainCycleError extends Error {
  constructor(
    readonly path: Id[],
    message: string,
  ) {
    super(message);
    this.name = "SolveChainCycleError";
  }
}

/*
 * `assertForwardSolveChain(doc, driven, driver)` WAS HERE AND IS DELETED, NOT MOVED.
 *
 * It was the STRUCTURAL form of the law — refuse an edge from a 3D feature to something downstream
 * of it — and the package already had that mechanism: `ui/model/sketch/external.ts`'s
 * `pinTargetIsLegal`, which is `referenceWouldCycle(doc, sketchId, feature) === null` and IS on the
 * production path (the store consults it before every pin, and `bodyIsPinnable` maps it over a
 * body's lineage). So this was a second implementation of one thing, differing only in throwing, and
 * it had no caller outside its own test. One implementation per thing; the surviving one is the one
 * a user's gesture actually reaches.
 *
 * What is NOT duplicated, and is why this file still exists, is `constraintReachesBackwards`: the
 * reverse edge wearing a 2D COSTUME. No edge is authored there at all — every point the constraint
 * names is already immovable — so a cycle check over the feature graph sees nothing wrong.
 */

/** One point whose position a 3D ancestor decided. */
export interface PinDrivenPoint {
  point: Id;
  /** The feature the pin follows. */
  producer: Id;
}

/** The points a constraint's entities actually constrain — a segment contributes its endpoints. */
export function constraintPoints(sketch: Sketch, constraint: SketchConstraint): Id[] {
  const out = new Set<Id>();
  for (const entity of constraint.entities) {
    if (sketch.points[entity]) {
      out.add(entity);
      continue;
    }
    const seg = sketch.segments[entity];
    if (!seg) continue;
    switch (seg.type) {
      case "line":
        out.add(seg.a);
        out.add(seg.b);
        break;
      case "circle":
        out.add(seg.center);
        break;
      case "arc":
        out.add(seg.center);
        out.add(seg.start);
        out.add(seg.end);
        break;
      case "spline":
        for (const p of seg.points) out.add(p);
        break;
      case "ellipse":
        out.add(seg.center);
        out.add(seg.focus);
        break;
      case "ellipseArc":
        out.add(seg.center);
        out.add(seg.focus);
        out.add(seg.start);
        out.add(seg.end);
        break;
    }
  }
  return [...out];
}

/**
 * WOULD SATISFYING THIS CONSTRAINT HAVE TO MOVE A 3D ANCESTOR? Returns the refusal, or `null`.
 *
 * The test is in two halves, and it took a measurement to get the first one right:
 *
 *   1. NOTHING THE CONSTRAINT NAMES CAN MOVE. `solveSketch` holds a point still when
 *      `!!p.fixed || !!p.pin` — one predicate, two ways in — so IMMOVABLE is what this has to ask
 *      about, not "pinned". It asked only about pins, and MEASURED against the real FreeCAD PlaneGCS:
 *      a `distance = 15` between a pad-pinned point and an author-`fixed` point returned `null`, the
 *      solve reported `status: "ok"`, and the distance stayed 21 mm. That is verbatim the failure the
 *      docstring below says this guard exists to prevent, and the old test asserted the accepting
 *      behaviour, locking the hole in as a negative control.
 *   2. AT LEAST ONE OF THEM IS PIN-DRIVEN, and its producer is already an ancestor. That is what
 *      makes it a REVERSE EDGE rather than a 2D redundancy: satisfying the constraint would have to
 *      move a 3D feature the sketch descends from. An all-`fixed` constraint is over-constrained in
 *      two dimensions and belongs to the sketch solver's own diagnostics, not to clause 6 — it is
 *      returned `null` here deliberately, and stays a stated boundary rather than a silent one.
 *
 * One pinned point and one FREE point is ordinary and useful — "keep this trace 0.5 mm from that
 * pad" — and the free point moves. That is the forward chain and it passes.
 *
 * Without this the constraint does not error: it silently becomes decoration, satisfied or not by
 * accident, in a sketch that still reports `ok`. Same shape as a snap that looks connected and is
 * not, refused for the same reason.
 */
export interface ImmovableConstraint {
  /** The points a 3D ancestor places. Non-empty, or this is not a reverse edge. */
  driven: PinDrivenPoint[];
  /** The points the AUTHOR froze. They carry no 3D ancestor but cannot move either. */
  frozen: Id[];
}

/**
 * THE PREDICATE, over a sketch alone — no document, so it can stand at the door where a constraint is
 * actually written (`ui/model/sketch/edit.ts`, which holds a draft `Sketch` and nothing else).
 *
 * `null` when some point the constraint names can still move, or when nothing it names is pin-driven
 * (an all-`fixed` constraint is 2D over-constraint, not a reverse edge).
 *
 * A pin's producer is an ancestor of its sketch BY CONSTRUCTION — `sketchPinDependencies` reads the
 * pin and `featureDependencies` returns it, which is the whole of L2 — so this predicate and the
 * document-level {@link constraintReachesBackwards} agree on every document the editor can author.
 * The document version exists to NAME the features in the refusal, not to reach a different verdict.
 */
export function immovableConstraint(
  sketch: Sketch,
  constraint: SketchConstraint,
): ImmovableConstraint | null {
  const points = constraintPoints(sketch, constraint);
  if (points.length === 0) return null;
  const driven: PinDrivenPoint[] = [];
  const frozen: Id[] = [];
  for (const id of points) {
    const p = sketch.points[id];
    if (!p) continue;
    if (p.pin) {
      const target = p.pin.target;
      const producer =
        target.kind === "body"
          ? target.feature
          : target.kind === "pad"
            ? target.producer
            : target.ref.feature;
      if (!producer) return null;
      driven.push({ point: id, producer });
      continue;
    }
    // A `fixed` point cannot move either. It carries no 3D ancestor of its own, so it never MAKES a
    // constraint a reverse edge — but it can no longer rescue one, because the solver will not move it.
    if (p.fixed) {
      frozen.push(id);
      continue;
    }
    return null;
  }
  if (driven.length + frozen.length !== points.length) return null;
  if (driven.length === 0) return null;
  return { driven, frozen };
}

export function constraintReachesBackwards(
  doc: ThreeDDocument,
  sketchFeature: Id,
  constraint: SketchConstraint,
): SolveChainCycleError | null {
  const feature = doc.features[sketchFeature];
  if (!feature || feature.type !== "sketch") return null;
  const immovable = immovableConstraint(feature.sketch, constraint);
  if (!immovable) return null;
  const { driven, frozen } = immovable;

  const ancestors = featureAncestors(doc, sketchFeature);
  const name = (id: Id): string => doc.features[id]?.name ?? id;
  const producers = [...new Set(driven.map((d) => d.producer))];
  const upstream = producers.filter((p) => ancestors.has(p));
  if (upstream.length === 0) return null;

  const path = [sketchFeature, ...upstream];
  const alsoFrozen = frozen.length
    ? ` The remaining point(s) (${frozen.join(", ")}) are \`fixed\`, which the solver holds exactly as ` +
      `rigidly as a pin, so there is no degree of freedom left in the sketch either.`
    : "";
  return new SolveChainCycleError(
    path,
    `constraint "${constraint.id}" (${constraint.kind}) names no point the 2D solve may move ` +
      `(${[...driven.map((d) => d.point), ...frozen].join(", ")}); ${driven
        .map((d) => d.point)
        .join(", ")} ${driven.length === 1 ? "is" : "are"} placed by ${upstream
        .map(name)
        .join(", ")} — features this sketch already descends from.${alsoFrozen} Satisfying it would have ` +
      `to move a 3D component from a 2D solve, and the solve chain runs the other way: 3D → projection → ` +
      `2D → route → extrude. Express it as an ASSEMBLY MATE in 3D instead.`,
  );
}

/**
 * THE SKETCH-LEVEL DOOR — throws, or returns. Called by `insertConstraint`, which is the ONE writer
 * of `sketch.constraints` in this package, so every path a user can take passes through here.
 *
 * It did not. For its first day this file's `addSketchConstraint` below carried the docstring "the one
 * door — there is no variant that skips the check, because a check with a bypass is a check nobody
 * ran", and it had FOUR bypasses: the store's identically-named action, two call sites in
 * `Viewport.tsx`, and the auto-constrainer, all of which wrote `s.constraints[id] = …` directly
 * through `insertConstraint`. Selecting two pad-pinned points and clicking `distance` inserted the
 * constraint, the solve reported `ok`, and the constraint was decoration. The check existed and was
 * on no path a product could reach — a green tick meaning "not examined", asserted in prose to be the
 * opposite.
 *
 * The message here names PRODUCERS by id rather than by name because a `Sketch` cannot see the
 * document. {@link constraintReachesBackwards} is the same verdict with names attached.
 */
export function assertConstraintIsForward(sketch: Sketch, constraint: SketchConstraint): void {
  const immovable = immovableConstraint(sketch, constraint);
  if (!immovable) return;
  const { driven, frozen } = immovable;
  const producers = [...new Set(driven.map((d) => d.producer))];
  const alsoFrozen = frozen.length
    ? ` The remaining point(s) (${frozen.join(", ")}) are \`fixed\`, which the solver holds exactly as ` +
      `rigidly as a pin.`
    : "";
  throw new SolveChainCycleError(
    producers,
    `constraint "${constraint.id}" (${constraint.kind}) names no point the 2D solve may move ` +
      `(${[...driven.map((d) => d.point), ...frozen].join(", ")}); ${driven
        .map((d) => d.point)
        .join(", ")} ${driven.length === 1 ? "is" : "are"} placed by ${producers.join(", ")}.${alsoFrozen} ` +
      `Satisfying it would have to move a 3D component from a 2D solve, and the solve chain runs the ` +
      `other way: 3D → projection → 2D → route → extrude. Express it as an ASSEMBLY MATE in 3D instead.`,
  );
}

/**
 * Add a constraint to a DOCUMENT's sketch, or refuse — the model-level door, for a headless caller
 * that has the whole document (the agent tools, a test, an importer). It refuses with feature NAMES,
 * which is the only thing it can do that {@link assertConstraintIsForward} cannot.
 */
export function addSketchConstraint(
  doc: ThreeDDocument,
  sketchFeature: Id,
  constraint: SketchConstraint,
): ThreeDDocument {
  const feature = doc.features[sketchFeature];
  if (!feature || feature.type !== "sketch") {
    throw new Error(`"${sketchFeature}" is not a sketch feature in this document.`);
  }
  const backwards = constraintReachesBackwards(doc, sketchFeature, constraint);
  if (backwards) throw backwards;
  return {
    ...doc,
    features: {
      ...doc.features,
      [sketchFeature]: {
        ...feature,
        sketch: {
          ...feature.sketch,
          constraints: { ...feature.sketch.constraints, [constraint.id]: constraint },
          constraintOrder: feature.sketch.constraintOrder.includes(constraint.id)
            ? feature.sketch.constraintOrder
            : [...feature.sketch.constraintOrder, constraint.id],
        },
      },
    },
  };
}

/**
 * THE ASSEMBLY'S JOINT CHAIN: the order the assembly solver places jointed bodies in, or the refusal of an
 * over-constrained one.
 *
 * Every joint, at its `home` value, holds the whole pose of its moving body (`a`) relative to its reference (`b`), so
 * a body takes its pose from one joint only. Three shapes ask for more, and each is refused by the joint that asks:
 *   - a second joint that moves a body another joint already moves;
 *   - a mate that moves a body a joint moves (the mate's dependent, its `b`);
 *   - joints that close a loop (a body that, through its references, moves relative to itself).
 * Otherwise each joint comes after the joint that places its reference, so one pass in this order places the chain.
 * The bodies are the solver's component keys, so two names of one body are one body here.
 */
export function jointChain<J extends { id: Id; a: Id; b?: Id }>(
  joints: readonly J[],
  mates: readonly { id: Id; b: Id }[] = [],
): J[] {
  const placedBy = new Map<Id, J>();
  for (const j of joints) {
    if (j.b === j.a) {
      throw new SolveChainCycleError([j.id], `joint "${j.id}" moves ${j.a} relative to itself; name another body, or none for the world.`);
    }
    const first = placedBy.get(j.a);
    if (first) {
      throw new SolveChainCycleError(
        [j.id, first.id],
        `joint "${j.id}" over-constrains ${j.a}: joint "${first.id}" already places it. A body moves relative to one ` +
          `body; turn "${j.id}" round (its other body moves) or remove one of the two.`,
      );
    }
    placedBy.set(j.a, j);
  }
  for (const m of mates) {
    const j = placedBy.get(m.b);
    if (j) {
      throw new SolveChainCycleError(
        [j.id, m.id],
        `joint "${j.id}" over-constrains ${m.b}: mate "${m.id}" also moves it, and the joint already holds its whole ` +
          `pose. Remove the mate, or mate the body the joint moves relative to.`,
      );
    }
  }
  const order: J[] = [];
  const state = new Map<Id, "visiting" | "done">();
  const visit = (j: J, path: J[]): void => {
    const s = state.get(j.id);
    if (s === "done") return;
    if (s === "visiting") {
      const loop = [...path.slice(path.indexOf(j)), j].map((x) => x.id);
      throw new SolveChainCycleError(
        loop,
        `joint "${j.id}" over-constrains a closed loop: ${loop.map((x) => `"${x}"`).join(" → ")}; each moves relative ` +
          `to the body the next one moves. Leave one joint of the loop out (remove it, or make it a mate).`,
      );
    }
    state.set(j.id, "visiting");
    const parent = j.b === undefined ? undefined : placedBy.get(j.b);
    if (parent) visit(parent, [...path, j]);
    state.set(j.id, "done");
    order.push(j);
  };
  for (const j of joints) visit(j, []);
  return order;
}
