/**
 * WHAT A 3D DOCUMENT SAYS IT MUST PASS (docs/formats.md § design checks): the checks it declares, the findings it
 * accepts on purpose, the findings a process permits, and the fasteners it places. Each is an element of the code:
 *
 *   <check id="clash" kind="interference" />
 *   <check id="gap" kind="clearance" min={1} />
 *   <accept id="key" check="clash" body="Lock" region={{ min: [-2, -2, 0], max: [2, 2, 6] }} reason="the key sits in its lock" />
 *   <permitted id="cut" check="edges" body="Panel*" process="laser-cutting" reason="a laser cut leaves a square edge" />
 *   <fastener id="f1" part="iso-4762-m6" length={20} at={[0, 0, 10]} clamped={["Lid"]} receiver="Base" />
 *   <check id="bore" kind="fit" hole="housingBore" shaft="bearingOD" intent="transition" />
 *   <check id="float" kind="stackup" chain={["+pocket", "-bearingWidth"]} limit={{ min: 0.05, max: 0.5 }} method="rss" />
 *
 * The checks read these, and nothing else says what a design must pass (`./design-checks.ts`). Plain data: no
 * kernel, no DOM.
 */
import type { Vec3 } from "./kernel/geom";

/** A box in a body's own frame: what an `<accept>` or a `<permitted>` covers. */
export interface CheckRegion {
  /** @unit mm */
  min: Vec3;
  /** @unit mm */
  max: Vec3;
}

/**
 * A CHECK THE DOCUMENT MUST PASS: `<check kind … />`. The kinds built in are `interference`, `clearance`, `holes`,
 * `fasteners`, `edges`, `symmetry`, and the tolerance kinds `tolerances`, `fit` and `stackup` (`./tolerances.ts`); another kind is a check that a registered function runs (a manufacturability
 * check), and where none is registered the check is skipped with that reason, never passed.
 */
export interface DesignCheck {
  /** The name a finding, an `<accept>` and a `<permitted>` give the check by. @pattern ^[A-Za-z0-9_.-]+$ */
  id: string;
  /** What is checked: interference, clearance, holes, fasteners, edges, symmetry, tolerances, fit, stackup, or a registered kind. @pattern \S */
  kind: string;
  /**
   * The bodies checked, by the id the document gives them (a `<body id>`, the feature that made it: `<box id="b1">`),
   * the rebuild's id, the name or the part number (`*` matches any text). Absent: every body. An entry that names no
   * body is a finding (`unknown-body`): a check of nothing never passes.
   */
  bodies?: string[];
  /**
   * interference, clearance: the bodies the ones of `bodies` are compared against, named as `bodies` are. With it, only
   * a pair of one of `bodies` (every body when `bodies` is absent) and one of `against` is compared: "the robot against
   * the shelves", not the robot's own parts against each other.
   */
  against?: string[];
  /** An error of this check is reported as this severity: `warning` for a design still being built. @default "error" */
  severity?: "error" | "warning";
  /** clearance: the smallest gap two bodies may have when they do not touch. @unit mm @minimum 0 */
  min?: number;
  /**
   * interference: a shared volume (in mm³) below this is not reported; fasteners: a screw's shank or head in less
   * material than this is not in material (two faces that coincide). @minimum 0 @default 0.01
   */
  minVolume?: number;
  /** edges: an edge between faces whose normals differ by less than this is tangent, not sharp (degrees). @exclusiveMinimum 0 @maximum 90 @default 20 */
  angle?: number;
  /** edges: a face narrower than this (2·area/perimeter) breaks the edges beside it (a chamfer, a fillet). @unit mm @exclusiveMinimum 0 @default 2.5 */
  breakWidth?: number;
  /** holes: a round hole of a radius above this is an opening, not a hole. @unit mm @exclusiveMinimum 0 @default 15 */
  maxRadius?: number;
  /** symmetry: the plane of the body's own frame the body is symmetric about, through its box's centre. @default "yz" */
  plane?: "yz" | "xz" | "xy";
  /** symmetry: the mean depth of the difference between the body and its mirror image it may have. @unit mm @exclusiveMinimum 0 @default 0.05 */
  tolerance?: number;
  /** fit: the hole's diameter, by a dimension's id, a parameter's name or a hole feature's id. @pattern \S */
  hole?: string;
  /** fit: the shaft's diameter (a bearing's bore is a hole; its outside a shaft), named as `hole` is. @pattern \S */
  shaft?: string;
  /** fit: the fit the design intends. The check fails when the two tolerances give another. */
  intent?: "clearance" | "transition" | "interference";
  /**
   * fit: the two bodies the fit joins, named as `bodies` are (`["Ball", "Plate"]`). When the fit holds as an
   * interference or a transition fit, the interference check's clash of these two is the fit, and is covered by this
   * check's id. @minItems 2 @maxItems 2
   */
  pair?: string[];
  /**
   * stackup: the chain of sizes whose sum is the closing dimension, each a term `+name`, `-name` or `-0.5*name` (a
   * sensitivity times a dimension's id, a parameter's name or a hole's id). The check refuses a term of another form
   * (`bad-term`); the schema holds no pattern for it, since the Rust SDK reads only its two. @minItems 1
   */
  chain?: string[];
  /** stackup: the closing dimension's limits; the check fails when the judged ends lie outside them. @unit mm */
  limit?: { min?: number; max?: number };
  /** stackup: the method judged: worst case (every size at its worst end), RSS (bands as ±3σ) or Monte Carlo (sampled). @default "worst-case" */
  method?: "worst-case" | "rss" | "monte-carlo";
  /** stackup, monte-carlo: how many assemblies are sampled. @integer @minimum 100 @maximum 1000000 @default 20000 */
  samples?: number;
  /** stackup, monte-carlo: the generator's seed, so a run gives the same answer each time. @integer @default 1 */
  seed?: number;
  /**
   * interference, clearance: judge the pairs the motion of one or more joints changes, over a grid of their values
   * within their limits, not only as drawn. A joint moves its `a` and every body a joint carries on it; a loop that
   * a swept joint moves (a joint whose `a` another chain already carries) is solved closed at each pose. A finding
   * names the pose it is worst at, the first pose it holds at, and the values it holds over along each joint.
   */
  sweep?: JointSweep;
  /** The fields of a registered kind's own check (a printer's nozzle, a tool's radius), as that check reads them. */
  options?: Record<string, unknown>;
}

/**
 * HOW A CHECK MOVES ITS JOINTS: `sweep={{ joints: ["X", "Z"], step: 5 }}`. Each joint's values are spread evenly over
 * its `limits` (a cylindrical joint's slide over its `travel`, as the axis `<id>:slide`), both ends included, and
 * every combination is a pose. Where a pair starts or stops clashing (or being too near) between two values, the value
 * is found to 0.1 mm or 0.1°; between poses, the kernel proves the pair apart or splits the cell (docs/formats.md §
 * design checks, over the joints' ranges). A value is the joint's own: millimetres along a prismatic joint's axis,
 * radians about a revolute, screw or cylindrical joint's axis through its anchor.
 */
export interface JointSweep {
  /**
   * The joints (their ids; a placed file's joint is `<placement id>/<its id>`, `dock_a/palletLift`, at any depth):
   * prismatic, revolute, screw or cylindrical joints with `limits` (and a cylindrical joint's `travel`). @minItems 1
   */
  joints: string[];
  /** How many values are judged along each joint, both limits included. @integer @minimum 2 @maximum 1000 @default 11 */
  samples?: number;
  /** The largest distance between two values judged along each joint, in its unit (mm, or rad), in place of `samples`. @exclusiveMinimum 0 */
  step?: number;
  /**
   * Other joints held at a value for the whole sweep, in each one's own unit: `with: { lid: 100 }` sweeps a lift with
   * its lid open. Each is a prismatic, revolute or screw joint the sweep does not move, and the value lies within its
   * limits and within what a swept joint `requires` of it. The joints a held joint `requires` are held too.
   */
  with?: Record<string, number>;
}

/**
 * A FINDING ACCEPTED ON PURPOSE: `<accept check body region reason />`. It suppresses the findings of that check on
 * that body whose location, in the body's own frame, lies in `region`. A region within 5 % of the body's box and
 * 100 000 mm³ covers every finding in it; a larger one covers only a finding whose own extent (a clash's box, else its
 * point), grown by 5 mm, holds the whole region, and one that covers none is refused: it is itself an error. With
 * `other` and no region it covers the findings between two bodies (a part modelled as its envelope inside another:
 * `<accept check="clash" body="Spindle" other="Clamp ring" reason="…" />`); `maxVolume` bounds what it covers, so a
 * body that moves deeper in is a finding again. With neither, it covers only findings
 * with no place (a logistics finding: `<accept check="sourcing" body="Label" rule="no-supplier" reason="…" />`). A
 * suppressed finding stays in the report with the accept that suppressed it and severity `suppressed`.
 */
export interface AcceptedFinding {
  /** @pattern ^[A-Za-z0-9_.-]+$ */
  id: string;
  /** The check (its id) whose findings this accepts; one that is no check of the document is an error. @pattern \S */
  check: string;
  /** The body, by id, name or part number (`*` matches any text); or an `<item>` by its id. @pattern \S */
  body: string;
  /** Only the findings of this rule. */
  rule?: string;
  /** Where, in the body's own frame. Absent: the findings that have no place, or, with `other`, those between two bodies. */
  region?: CheckRegion;
  /** The other body of a pair, named as `body` is: the findings between the two, anywhere (no region). @pattern \S */
  other?: string;
  /**
   * The largest shared volume it covers (mm³): a clash that shares more (outside threads) is not covered, so a body that
   * moves deeper into its neighbour than the design draws (a pose, a swept joint) is a finding again. @minimum 0
   */
  maxVolume?: number;
  /** Why this finding is right on purpose. @pattern \S */
  reason: string;
}

/**
 * A FINDING A PROCESS OR A PURPOSE PERMITS: `<permitted check body process edgeDir region diameter reason />`. A square edge
 * of a laser-cut sheet, a hole that is there for a cable. It permits the findings of that check on the bodies it
 * names, made by that process, along that direction and in that region (each given test must hold). A permitted
 * finding stays in the report with the entry that permitted it.
 */
export interface PermittedFinding {
  /** @pattern ^[A-Za-z0-9_.-]+$ */
  id: string;
  /** The check (its id) whose findings this permits; one that is no check of the document is an error. @pattern \S */
  check: string;
  /** The bodies, by id, name or part number (`*` matches any text); one that names no body is an error. @pattern \S */
  body: string;
  /** Only bodies made by this process (`engineering.process`). */
  process?: string;
  /** Only edges along this direction (within 5°), in the body's own frame. */
  edgeDir?: Vec3;
  /** Only findings in this box of the body's own frame. */
  region?: CheckRegion;
  /** Only findings of a hole of this diameter (within 0.01 mm): a grid of Ø5 tapped holes left empty. @unit mm @exclusiveMinimum 0 */
  diameter?: number;
  /** Why the finding is right here. @pattern \S */
  reason: string;
}

/** How a clearance hole fits its screw (ISO 273: close is fine, normal is medium, loose is coarse). */
export type FastenerFit = "close" | "normal" | "loose";

/**
 * A FASTENER STACK: `<fastener part length at axis clamped receiver washer nut grip />`. It places a screw of the
 * fastener library (by its part id, `iso-4762-m6`: the library's `mechanical-fasteners` parts, built from the same
 * tables), its washer and its nut, and it records what the screw does: it clamps these parts into this receiver.
 * The fasteners check reads the record.
 */
export interface FastenerStack {
  /** The screw's body id (its washer is `<id>.washer`, its nut `<id>.nut`). @pattern ^[A-Za-z0-9_.-]+$ */
  id: string;
  /**
   * The screw, by its library part id: iso-4762 (socket head cap), iso-4017 and iso-4014 (hexagon head),
   * iso-7380-1 (button head), iso-10642 (countersunk), then the thread (`iso-4762-m6`; a decimal one `iso-7380-1-m2.5` or `iso-7380-1-m2-5`). @pattern \S
   */
  part: string;
  /** The nominal length: under the head, or overall for a countersunk screw. @unit mm @exclusiveMinimum 0 */
  length: number;
  /**
   * A point on the screw's axis, on or above the first part it clamps: the top face over a counterbore does. The
   * rebuild seats the stack: it moves it along `axis` from `at` to the first face of that part its washer (else its
   * head) bears on, a counterbore's floor or the face round a clearance hole, and builds every piece there. A
   * countersunk head rests where its cone meets the countersink (proud of the face when the countersink is narrower
   * than the head); `at` is then its top. A stack that finds no such face stays at `at`, and the fasteners check's
   * `head-not-seated` says why. @unit mm
   */
  at: Vec3;
  /** The way the shank runs from the head. @default [0, 0, -1] */
  axis?: Vec3;
  /**
   * The direction from the axis to a corner of each hexagon of the stack (a hexagon head, a nut), made square to
   * `axis`. Absent: the model's X ([1, 0, 0]), or its Y when the axis is within 26° of X. An assembly that places this
   * file turns it with the placement.
   */
  corner?: Vec3;
  /** The parts the screw clamps, from the head down, by id, name or part number. @minItems 1 */
  clamped: string[];
  /** The part the screw is screwed into (a tapped hole), by id, name or part number. Absent: the nut is the receiver. */
  receiver?: string;
  /** A washer under the head, by its library part id (`iso-7089-m6`). */
  washer?: string;
  /** A nut on the far side, by its library part id (`iso-4032-m6`, `iso-4035-m6`). */
  nut?: string;
  /** With a nut: how far along the axis from the seat the nut bears (the thickness of the clamped parts under it). @unit mm @exclusiveMinimum 0 */
  grip?: number;
  /** The clearance hole each clamped part should have. @default "normal" */
  fit?: FastenerFit;
  /** The thread a tapped receiver must engage, in diameters of the screw. @exclusiveMinimum 0 @default 1 */
  minEngagement?: number;
  /** The tightening torque. @unit N·m @exclusiveMinimum 0 */
  torque?: number;
  /**
   * The grade of every piece of the stack ("A2-70", "8.8 zinc plated"): each piece's engineering material, and part of
   * its part number ("ISO 7380-1 M5×12 A2-70"), so one standard in two grades is two parts.
   */
  material?: string;
  /** The screw's part number in the owner's numbering, in place of its designation. */
  partNumber?: string;
}
