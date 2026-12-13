/**
 * THE GEOMETRY CATALOG AND ITS BUILT-IN IMPLEMENTATIONS.
 *
 * The mirror of `operators/builtin.ts`'s `builtinOperators()`, and deliberately the same shape: the
 * registry chooses no implementations of its own, this function composes the default set, and an empty
 * registry is not a thing a caller can end up holding by accident.
 *
 * Only ops a known caller demands (SHIP) or that already existed above the substrate (MOVE), and no
 * speculative catalog. Trim/extend, medial axis, curve fitting, 2D patterns and hatch are the obvious
 * next candidates, and that is exactly why they are not written here: `docs/platform/GEOMETRY_2D_OPS.md`
 * names them so they land in the right family when a case arrives.
 *
 *   Family 1  polyline         0D→1D   class A   the unconstrained chain (Draw's `path`)
 *             spline           0D→1D   class A   Catmull-Rom through points, flattened to a PROVEN bound
 *             nurbs            0D→1D   class A   rational B-spline, flattened to a PROVEN bound
 *             route            0D→1D   class A   an angle rule, as a PROPERTY of the op
 *             arcThrough…      0D→1D   class A   three points → an exact arc
 *   Family 2  cornerTreatment  1D→1D   class A   fillet or chamfer at a vertex, in the plane
 *   Family 3  offset           1D→2D   class A   a width — an extrusion within the plane (+ class C
 *                                                 for a self-crossing centreline, when a kernel is injected)
 *             inset / outset   2D→2D   class C   DECLARED here, SOLVED by an injected kernel
 *   Family 4  boolean          2D→2D   class C   DECLARED here, SOLVED by an injected kernel
 *   Family 7  length           1D→sc   class A   exact over arcs
 *             area             2D→sc   class A   exact, nonzero-winding holes
 *             centroid         2D→0D   class A   exact, nonzero-winding holes
 *             bbox             2D→2D   class A   the enclosing rectangle, as a region
 *
 * The class-C ops are defined with NO implementation on purpose. Evaluating one in a build with no
 * kernel refuses and names what is missing (each def's `kernel`), which is the honest state of any
 * build that did not inject one: the polygon kernel is `clipper-lib`, `packages/domain/2d-core` does not
 * take that dependency, and `@commandagi/polygon-core`'s `registerClipperKernel(registry)` is how a
 * build that can afford it opts in.
 */

import { GeometryOperatorRegistry } from "./index.js";
import { arcThroughThreePointsImplementation, arcThroughThreePointsOperator } from "./arc.js";
import { routeImplementation, routeOperator } from "./route.js";
import { offsetImplementation, offsetOperator } from "./offset.js";
import { cornerTreatmentImplementation, cornerTreatmentOperator } from "./corner.js";
import {
  areaImplementation,
  areaOperator,
  bboxImplementation,
  bboxOperator,
  centroidImplementation,
  centroidOperator,
  lengthImplementation,
  lengthOperator,
} from "./measure.js";
import {
  nurbsImplementation,
  nurbsOperator,
  polylineImplementation,
  polylineOperator,
  splineImplementation,
  splineOperator,
} from "./construct.js";
import { booleanOperator } from "./boolean.js";
import { insetOperator, outsetOperator } from "./inset.js";

/** The geometry operators every 2D domain shares. A domain may define more; it may not redefine these. */
export function defineCoreGeometryOperators(
  registry: GeometryOperatorRegistry,
): GeometryOperatorRegistry {
  for (const def of [
    polylineOperator,
    splineOperator,
    nurbsOperator,
    arcThroughThreePointsOperator,
    routeOperator,
    cornerTreatmentOperator,
    offsetOperator,
    insetOperator,
    outsetOperator,
    booleanOperator,
    lengthOperator,
    areaOperator,
    centroidOperator,
    bboxOperator,
  ]) {
    registry.defineOperator(def);
  }
  return registry;
}

/** The catalog with its portable, local, deterministic implementations. */
export function builtinGeometryOperators(): GeometryOperatorRegistry {
  const registry = defineCoreGeometryOperators(new GeometryOperatorRegistry());
  for (const impl of [
    polylineImplementation,
    splineImplementation,
    nurbsImplementation,
    arcThroughThreePointsImplementation,
    routeImplementation,
    cornerTreatmentImplementation,
    offsetImplementation,
    lengthImplementation,
    areaImplementation,
    centroidImplementation,
    bboxImplementation,
  ]) {
    registry.register(impl);
  }
  return registry;
}

/** A policy that admits only the portable class-A/B path. The default a browser build wants. */
export const PORTABLE_ONLY: import("./index.js").GeometryPolicy = {
  allowNonPortable: false,
  allowRemote: false,
  determinism: "required",
};
