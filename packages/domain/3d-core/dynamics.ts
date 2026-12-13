// Moved here from old commandagi's sim-core (deleted in wave G finish, sim): what a 3D document declares about dynamics (families, bindings, sources, activation).
/**
 * THE DYNAMICS DECLARATION — what a document says about how it MOVES.
 *
 * Lifted verbatim out of `3d-core/types.ts`, where it was the file's last 300 lines and
 * referenced only `Vec3` and `Id` from everything above it. It is here because it describes SIMULATION,
 * not CAD: sixteen kernels, and the stage scheduler name these types, and twelve
 * packages were reaching through a 3D CAD application to get at them.
 *
 * The direction is now the right way round — a document REFERENCES the simulation vocabulary, rather
 * than the simulation engine importing a document type. `model/types.ts` re-exports from here.
 */

import type { Id, Vec3 } from "./sim-geom.js";

export type DynamicsSolver =
  /** Rigid-body dynamics — contacts, joints, actuators. The default; robotics + mechanisms. */
  | "rigid"
  /** Deformable soft-body (FEM / shape-matching) — flesh, rubber, tissue. */
  | "soft"
  /** Thin-shell cloth / membranes. */
  | "cloth"
  /** Rods: wires, leads, strings, hair, cables, flat flex (the document's `<rod>` features; docs/formats.md § rods). */
  | "rod"
  /** Granular / position-based particles — dirt, sand, debris, powder. */
  | "particles"
  /** Fluids (SPH / FLIP) — water, smoke, gas. */
  | "fluid"
  /** Molecular dynamics — a force field integrated over a molecule/graph's atoms. */
  | "molecular"
  /** Deterministic lumped educational physiology. This evolves typed whole-body teaching observables;
   *  it is not spatial anatomy, patient physiology, a medical device, or a validated clinical model. */
  | "physiology"
  /** Heat conduction/diffusion over a continuum — a voxel temperature field. */
  | "thermal"
  /** Passive scalar transport — advection by a uniform wind plus Fickian diffusion. */
  | "scalar-transport"
  /** ELECTROQUASISTATIC steady current, div(sigma grad phi) = 0 — the boundary-value rung of the
   *  electromagnetic ladder, and a sibling of `em` rather than a mode of it. Not magnetoquasistatic:
   *  no eddy currents, no skin effect, no inductance. */
  | "electroquasistatic"
  /**
   * SELF-CONSISTENT ELECTROTHERMAL steady state — `div(sigma(T) grad phi) = 0` and
   * `div(k grad T) + q = 0` on ONE grid, coupled by the Joule density `q = sigma |grad phi|^2` and by
   * `sigma(T)`, iterated to a residual on the pair.
   *
   * IT IS NOT `electroquasistatic` PLUS `thermal`, and that is the whole reason it is a family rather
   * than a stage plan. Two stages of two families build two grids over one domain, rasterize the same
   * geometry twice, and exchange a scalar through the claim ledger — which arbitrates RIVAL ESTIMATES
   * of one quantity and has no residual to drive. A circuit and a field are one system with two
   * halves; putting the coupling in the ledger would be modelling a solve as a disagreement.
   */
  | "electrothermal"
  /**
   * STEADY HEAT CONDUCTION over a solid domain with KNOWN volumetric sources —
   * `div(k grad T) + q = 0`, and nothing else.
   *
   * IT IS NOT `thermal` AND IT IS NOT `electrothermal`, and both halves of that matter.
   * `thermal` is TRANSIENT and NON-CONJUGATE: its own registration says "a solid is a WALL held at
   * the baseline and has no temperature of its own", so a slab cannot be the subject of it.
   * `electrothermal` is conjugate and is exactly the right numerics, but it SOLVES the electrical
   * half too and refuses (correctly) a domain in which nothing conducts.
   *
   * The case this exists for is the one where the electrical half was already answered somewhere
   * else: a PCB, whose R comes from the planar extraction stack (Hammerstad-Jensen and the
   * stripline form, whose precondition a laminated board satisfies exactly) and whose watts come
   * from the circuit solve over that extracted netlist. The board slab is then a conduction problem
   * with KNOWN sources, and posing the electrical half over it again would be posing it over a
   * geometry no grid this machine holds can represent — the sheet BC needs `h >= 0.35 mm` for a
   * 35 um foil while resolving a 0.25 mm trace needs `h <= 0.125 mm`, disjoint by 2.8x, and
   * refining makes it worse.
   * [[2026-09-04-the-sheet-and-the-trace-width-have-disjoint-grid-windows-on-a-board]]
   */
  | "conduction"
  /** Least-effort CONSTRAINT satisfaction — the assembly solver as a live dynamics node. Takes the bound
   *  components' POSITIONS and emits new ORIENTATIONS/placements that satisfy the mates (assembly == the
   *  constraint solver enabled). See {@link import("../sim/constraint").ConstraintSolver}. */
  | "constraint"
  /** Electromagnetics — E/B fields from charges/currents + Lorentz forces on bodies. A specialization of
   *  the continuum field solver with vector output. See {@link import("../sim/em").EMSolver}. */
  | "em"
  /** 1D flow through a network of COMPLIANT TUBES — pressure, flow and calibre on a medial centerline
   *  tree. Distinct from `fluid` (a free-surface particle solver): a vessel has no free surface, and its
   *  radius is a state variable driven by transmural pressure through a wall law. See
   *  {@link import("../sim/vessel-network").VesselNetworkSolver}. */
  | "vessel"
  /** Muscle-tendon actuation — Hill-type contractile dynamics along a line of action, producing a force
   *  that pulls on the bodies the path attaches to. See {@link import("../sim/muscle").MuscleSolver}. */
  | "muscle"
  /** Neural dynamics — spiking neurons at cell scale, Wilson-Cowan populations at tissue and organ.
   *  See {@link import("../sim/neural")}. */
  | "neural"
  /** Chemical reaction. TWO kernels at two rungs: discrete species with positions and an interaction
   *  radius at `molecular` ({@link import("../sim/reaction-kinetics")}), concentration fields on a
   *  voxel grid at `cell`/`tissue` ({@link import("../sim/reaction-diffusion")}). Different state and
   *  different governing equations sharing a word. */
  | "reaction"
  /** Light transport. A COST LADDER, not one kernel: rung 0 is closed-form free-space irradiance with
   *  occlusion (and is EXACT there, not a cheap stand-in), rung 1 adds sequential ray transport through
   *  optical elements, rung 2 participating media, rung 3 scalar diffraction. The rung is DERIVED from
   *  scene content in the factory, never authored. Full-wave (FDTD) is deliberately absent — that is
   *  `em`'s own tier-3 upgrade at a sub-wavelength rung. See
   *  {@link import("../sim/optics").OpticsRung0Solver} and
   *  docs/records/decisions/2026-08-20-optics-in-the-sim-engine.md. */
  | "optics"
  /** PYROTECHNICS — burning particles that are born, radiate and die. Distinct from `particles` (PBD
   *  granular): a grain has no temperature, no composition and no lifetime, and those three are the
   *  whole of what a firework star IS. Colour is DERIVED — a blackbody continuum at the star's live
   *  burn temperature plus its metal salt's emission lines — never authored.
   *  See {@link import("../sim/pyro").PyroSolver}. */
  | "pyro"
  /** FLEET CHOREOGRAPHY — time-parameterized trajectories over a fleet of free bodies, with a hard
   *  separation envelope and a tracking controller. A planning problem rather than a physical one, and
   *  a solver because it steps time and emits forces every tick.
   *  See {@link import("../sim/choreography").ChoreographySolver}. */
  | "choreography";

/**
 * Per-family ACTIVATION level — WHEN a solver family runs, set per type on a 4-stop slider (assembly /
 * collision / elasticity / fluids / …). Monotonic: each higher stop adds a runtime context it runs in.
 *   - "off"        — never runs.
 *   - "animation"  — runs only while the ANIMATION timeline is playing.
 *   - "simulation" — runs while animation OR the Play (simulation) transport is running.
 *   - "always"     — runs continuously, INCLUDING edit-time (the always-on live loop).
 * Assembly constraints default to "always" (mates stay satisfied as you edit); rigid + most other
 * families default to "simulation" (they kick in on Play). Replaces the `enabled`/`live` pair —
 * the runtime derives the active family set per context from this. See {@link DynamicsSpec.activation}.
 */
export type DynamicsActivation = "off" | "animation" | "simulation" | "always";

/**
 * An EMITTER / SOURCE placed in the world — the thing that INJECTS matter or energy that a solver then
 * transports. A "water source" is `kind:"fluid"` (a hose/faucet emitting fluid particles at `rate`); a
 * `heat` source warms the field; an `em` source is a charge/current; a `reactant` seeds a reaction; `wind`
 * drives an ambient flow. Sources are document data (authored + serialized), consumed by the solver whose
 * `kind` matches via the {@link SolverContext}. Additive: a design with no sources simulates unchanged.
 */
export interface DynamicsSource {
  id: Id;
  /** Which solver family this feeds. `"fluid"` = a water/smoke emitter; `"heat"`/`"em"` feed the field
   *  solvers; `"reactant"` seeds reaction-diffusion; `"wind"` is an ambient directional flow; `"light"`
   *  is an optical emitter — a laser, a lamp, a burning pyrotechnic star.
   *
   *  A light's SPECTRUM is authored in `params` as scalars (`spectrumKind` +
   *  `nm`/`temperatureK`/`species`) and constructed by the kernel, because `params` cannot hold a
   *  `Spectrum` and widening it would leak optics types into every other family's source type. Scalars
   *  are also the form a UI number field can edit. See `sim/optics.ts` `spectrumFromSource`. */
  kind: "fluid" | "heat" | "em" | "reactant" | "wind" | "light";
  /** World position of the emitter (mm). */
  at: Vec3;
  /** Emission / flow direction (unit-ish). Omitted → radial / omnidirectional. */
  dir?: Vec3;
  /** Emission rate — solver-interpreted (particles/s, W, A, mol/s…). */
  rate?: number;
  /** Effective radius of the emitter (mm). */
  radius?: number;
  /** Solver-specific extras: fluid `velocity`/`temperature`, em `charge`/`current`, heat `temperature`… */
  params?: Record<string, number | string | boolean>;
  /** Toggle without deleting the authored source (selective enablement, like bindings). Default true. */
  enabled?: boolean;
}

/**
 * Per-feature dynamics opt-in. Binds a solver to a body/mesh/volume/molecule/graph feature — so the SAME
 * geometry the designer authored becomes the thing that simulates (no separate sim scene). `enabled`
 * toggles a solver without discarding its config (selective enablement).
 */
export interface DynamicsBinding {
  /** The feature this governs (a solid body, meshBody, volume, molecule, or graph feature id). */
  feature: Id;
  solver: DynamicsSolver;
  enabled?: boolean;
  /** Immovable (static collider / anchored) vs free. */
  /**
   * Rigid bodies bound to the same group are one rigid body (each member's convex hull a piece of it, their masses
   * summed, about their joint centre): a mechanism drawn as many bodies moves as one, and a track names the group.
   */
  group?: string;
  /** false: the body takes no contacts (a sensor): a mechanism that overlaps its rails by design rides through them. */
  contacts?: boolean;
  fixed?: boolean;
  /** Mass (kg) or density (kg/m³) — density × volume gives mass when mass is omitted. */
  mass?: number;
  density?: number;
  friction?: number;
  /** Bounciness 0..1. */
  restitution?: number;
  /**
   * DEFORMABLE VERTICES HELD FIXED — the corners a banner is strung from, the edge a flag is bolted
   * along, the ring a membrane is clamped in. Indices into the body's own vertex list. A field rather than a
   * `params` key because a pin set is a list, which `params` (number | string | boolean) cannot type.
   */
  pins?: (number | PinnedVertex)[];
  /**
   * A cloth's or a rod's collision group: the bodies it collides with, by feature or body id (resolved through each body's
   * lineage, as joints are). Absent: every rigid body whose bounds come near the cloth's.
   */
  collide?: Id[];
  /** A cloth's fabric: a row id of the materials tables along the search path that states a fabric (`ACRYLIC-RIB-KNIT`).
   *  Absent: the body's engineering material, when its row states a fabric; else plain-woven cotton. */
  material?: string;
  /** A cloth's fabric in numbers (SI), each one over the material's: areal density kg/m², tension N/m along [u, v]
   *  (a number or [[strain, N/m], …] each), shear N/m, bending N·m. */
  fabric?: { density?: number; stretch?: number | [number | [number, number][], number | [number, number][]]; shear?: number; bend?: number };
  /** The fabric's rest length per length of the mesh along u and v: below 1, a garment smaller than the mesh drawn. */
  restScale?: [number, number];
  /** The fabric's u direction (the course of a knit, the weft of a weave), projected onto each triangle, where the mesh
   *  has no uv map: a mesh's uv gives each triangle its u from its own corners, seams included. */
  direction?: Vec3;
  /** Solver-specific params: soft `stiffness`, fluid `viscosity`, molecular `forcefield`,
   *  field `diffusivity`/`reaction`, particle `radius`… Kept open so each solver reads its own keys. */
  params?: Record<string, number | string | boolean>;
}

/** A deformable's vertex held at a point other than where it is drawn (pinned where a force drag let it go). */
export interface PinnedVertex {
  vertex: number;
  /** @unit mm */
  at: Vec3;
}

/**
 * The kinds of joint, by the relative motion each leaves between its two bodies:
 * `fixed` none; `revolute` a turn about the axis; `prismatic` a slide along it; `cylindrical` a turn about it and a
 * slide along it; `planar` a slide in the plane normal to the axis and a turn about the axis; `screw` a turn that
 * advances `pitch` along the axis; `spherical` any turn about the anchor; `universal` two turns about crossed axes.
 */
export type JointKind = "fixed" | "revolute" | "prismatic" | "cylindrical" | "planar" | "screw" | "spherical" | "universal";

/**
 * The geometry of a body that a joint binds: a face, an edge or a vertex, named by where it is in the body's own space
 * (the body as its features draw it, before the placement the assembly gives it).
 */
export interface JointReference {
  kind: "face" | "edge" | "vertex";
  /** The face's centre, the edge's midpoint or the vertex, in the body's own space. @unit mm */
  point: Vec3;
  /** The face's normal or the edge's direction. */
  direction?: Vec3;
  /** What a person calls it ("bore of the housing"). */
  label?: string;
}

/** A joint between two bodies: its kind, its axis, its limits and the two references it binds. `<joint>` in code. */
export interface DynamicsJoint {
  id: Id;
  /** The relative motion the joint leaves between its two bodies. */
  kind: JointKind;
  /**
   * The body that moves: by the id the document gives it (its `<body id>`, else the feature that makes it), its name or
   * its part number, as a check names a body. A swept check moves it, and every body jointed to it, relative to `b`.
   */
  a: Id;
  /** The body `a` moves relative to, named as `a` is. Absent: the first body is jointed to the world. */
  b?: Id;
  /**
   * A point of the joint's axis, in the document's space. A side with no reference binds this point of its body as
   * drawn; when both sides have one, the assembly solver writes it where the two references meet. @unit mm
   */
  anchor: Vec3;
  /** The direction of the joint's axis (the normal of a planar joint's plane). Absent: +Z. */
  axis?: Vec3;
  /** The geometry of the first body the joint binds: the face or edge its anchor and axis were read from. */
  refA?: JointReference;
  /** The geometry of the second body the joint binds. */
  refB?: JointReference;
  /**
   * The limits of the joint's motion, lower then upper: radians for a joint that turns (revolute, cylindrical,
   * screw, universal, spherical), millimetres for a prismatic joint. A screw's limits bound its turn over any number
   * of turns, and so its slide (`pitch` × turn / 2π). Absent: no limit.
   */
  limits?: [number, number];
  /** The limits of the slide of a cylindrical joint, lower then upper. @unit mm */
  travel?: [number, number];
  /** How far a screw joint advances along its axis in one turn. @unit mm @exclusiveMinimum 0 */
  pitch?: number;
  /**
   * A screw joint's back-drive efficiency: the share of an axial load's work on the nut that reaches the screw's turn.
   * A ball screw is near 0.9 and turns under a load; a self-locking (Acme) screw is 0 or less, tan(λ − φ) / tan(λ) for
   * a lead angle λ at or under the friction angle φ, and holds. The simulation turns the screw under a load at this
   * share and holds it at 0 or less. Absent: the screw holds. @maximum 1
   */
  efficiency?: number;
  /**
   * Where the joint's free motion sits when the design is assembled: radians for a joint that turns (revolute,
   * cylindrical, screw, planar), millimetres for a prismatic joint. The assembly solver places `a` at this value; a
   * screw at it also slides `pitch` × home / 2π. Within `limits` when the joint has them. Absent: 0.
   */
  home?: number;
  /** Where a cylindrical joint's slide sits when the design is assembled. Within `travel`. Absent: 0. @unit mm */
  homeTravel?: number;
  /**
   * The poses of other joints this joint moves only in: each joint's id and the value it sits at, or its range
   * `[lower, upper]`, in that joint's own unit (mm, or rad). `requires={{ lid: 100 }}`: a lift that moves only with
   * its lid open. A value lies within that joint's limits. A swept check that moves this joint holds each one there
   * (at its home when the range holds it, else at the range's end nearer it; a sweep's `with` chooses another value in
   * the range), and refuses a sweep that moves one of them too or holds it outside (docs/formats.md § design checks).
   */
  requires?: Record<string, number | [number, number]>;
  /** An actuator driving this joint → the mechanism becomes a robot. */
  actuator?: {
    mode: "position" | "velocity" | "torque";
    target?: number;
    gain?: number;
    maxForce?: number;
    /**
     * The name a POLICY addresses this actuator by — `shoulder`, `wheel_left`, `gripper`.
     *
     * Without it a document cannot state its own ACTION SPACE. A simulation on a thread publishes
     * `commandagi/robot-action@1` as a stable indexed actuator vector with names, modes, units and ranges, and
     * until now those names existed only in `RobotSpec` — synthesised at spawn time by `sim/robots.ts`,
     * from a morphology the document knew nothing about. That gap is the deepest reason a run grew a
     * parallel `additions` vocabulary: the runtime knew something about the robot that the design could
     * not say (docs/records/decisions/2026-08-18-a-run-adds-a-design-not-a-node.md).
     *
     * Unique within a document. Absent means this joint is actuated but not addressable by name — a
     * mechanism rather than a robot, which is a real and common case (a spring-loaded hinge).
     */
    name?: string;
    /**
     * What this actuator IS for, as a hint rather than a taxonomy: `wheel` / `arm` / `finger` / `leg` /
     * `rotor`. Free text on purpose — a closed enum here would be a claim about which robots exist.
     */
    role?: string;
    /**
     * The commandable range, in the joint's own unit (rad for a joint that turns, mm for a prismatic joint).
     *
     * DISTINCT FROM {@link DynamicsJoint.limits}, and conflating them is the mistake this field exists
     * to prevent. `limits` is what the MECHANISM can physically reach; `ctrlrange` is what a policy may
     * ASK for, which is usually narrower and is a safety statement rather than a geometric one. A
     * policy trained against the physical limit will command into the end stop every time.
     */
    ctrlrange?: [number, number];
  };
}

/** What a run records of a contact pair at each frame: how many points touch, the normal force on `a` (N), how fast `a`
 *  slides over `b` there (m/s; 0 while it sticks), and where it is touched (the force-weighted centre of the points). */
export type ContactReport = "count" | "normal" | "slip" | "point";

/**
 * A CONTACT PAIR: how two sets of bodies touch in a simulation, and what a run records of it. `<contact>` in code
 * (docs/formats.md § contacts). A pad on a part, a gripper's jaw on what it holds, a wheel on the floor: the pair's
 * friction and restitution are the pair's own, not a mix of the two bodies' (a rubber pad on steel grips, the same
 * pad on ice does not). Without `report` the run records every quantity of {@link ContactReport}.
 */
export interface DynamicsContact {
  /** @pattern ^[A-Za-z0-9_.-]+$ */
  id: Id;
  /** The bodies of one side: by the id the document gives a body, its name or its part number (`*` matches any text), as a check names a body. @pattern \S */
  a: string;
  /** The bodies of the other side, named as `a` is. Absent: the ground the simulation stands every body on. @pattern \S */
  b?: string;
  /** false: the two sides never touch (they pass through each other, and nothing is recorded but zeros). Absent: true. */
  collide?: boolean;
  /** The pair's Coulomb friction coefficient, in place of the one the two bodies' own make. Absent: theirs. @minimum 0 */
  friction?: number;
  /** The pair's restitution, 0 (no bounce) to 1, in place of the two bodies' own. Absent: theirs. @minimum 0 @maximum 1 */
  restitution?: number;
  /** What a run records of the pair at each frame. Absent: all four; `[]`: nothing (a pair only for its coefficients). */
  report?: ContactReport[];
}

/**
 * A named FRAME on a body — an end-effector tip, a sensor mount, a camera pose, an IK target.
 *
 * A 3D document had no way to name a point on a thing. Geometry could describe where a gripper's tip IS, and
 * nothing could say "this is the tip", so every consumer that needed one — IK, a camera mount, a tool
 * offset — had to be told out of band. `RobotSite` carried this inside `RobotSpec`, which is to say
 * inside the runtime, which is why a document could not describe its own robot.
 *
 * A site is deliberately NOT a feature. It has no geometry, produces nothing on rebuild, and costs
 * nothing to evaluate — making it a feature would put it in the rebuild graph, where a downstream
 * feature could depend on it and the kernel would have to produce a shape for a thing that is a label
 * on a location.
 */
export interface DynamicsSite {
  id: Id;
  /** The name a consumer addresses it by — `ee`, `camera`, `tool0`. Unique within a document. */
  name: string;
  /** The body feature this frame is fixed to. It moves with that body. */
  body: Id;
  /** Offset from the body's own origin, in the BODY's frame (mm) — not the world's. */
  offset: Vec3;
  /**
   * Orientation of the frame relative to the body, as a quaternion [x,y,z,w]. Absent = aligned with
   * the body. Carried because a camera mount and a tool tip differ in where they POINT, not only in
   * where they sit, and an IK solve that ignores it aims a gripper at the right place facing the wrong
   * way.
   */
  orientation?: [number, number, number, number];
  /** What this frame is for, as a hint: `end-effector` / `camera` / `sensor` / `tool`. */
  role?: string;
}

/**
 * Document-level dynamics. Present + `running`/enabled ⇒ the document is a SIMULATION. The runtime compiles
 * the enabled solvers over the bound features and steps them, streaming results back to the same viewport
 * the designer edits in. `backend` is the SERVERLESS_OS process placement: light dynamics run in-browser
 * (WASM); heavy dynamics (big fluids, soft bodies, molecular dynamics, robots) go to a server place
 * (docs/formats.md § where a session runs), which runs the same engine: Rapier for bodies, the
 * typed-array kernels for the rest (runtime/adapters/sim-engine.js).
 *
 * THE UNIFIED MODEL. Dynamics is not a separate scene bolted onto 3D — it is a SET OF SOLVER NODES laid
 * over the design's op graph. `enabled` names which solver families are live; each derives a node in the
 * dynamics op graph (see {@link import("./dynamics-graph.js").dynamicsNodes}) whose inputs/outputs are the
 * document's own features. Assembly is just ONE of those nodes: enable the `"constraint"` solver and the
 * mate-satisfaction step becomes a live dynamics node (positions in → orientations out), no different in
 * kind from the fluid or rigid node. With `live:true` the whole graph runs CONTINUOUSLY while the designer
 * edits (not only on Play), so nudging a bolt re-solves the assembly, opening a tap fills the basin, and
 * heating a face diffuses through the field — all in the same authoring viewport.
 */
/**
 * A target trajectory of a feature (the simulation engine's `track`): its rigid body is pulled toward a target that
 * moves along `path`, by the force drag's bounded spring, so it is one force among the others (gravity, contacts, a
 * person's drag). Each waypoint is `at` seconds after the state begins, and puts the body's rest centre at `to` (mm,
 * the document's frame) or `by` its rest place (mm), turned to `q` (x y z w, from its rest orientation) when given.
 * The path starts where the body is when the state begins and runs smoothly through the waypoints without stopping at
 * one (never overshooting one), and holds at the last (`loop`: round from the first again). The spring's fields are the engine's (N/m, N s/m, N; the turning
 * twins N m/rad, N m s/rad, N m); absent, the force drag's defaults from the body's mass.
 *
 * A track of a robot names it (`robot`: a robot of the scene, or a `<unit>` of the document, which the simulation then
 * places as the robot of its definition) instead of a feature, and each waypoint gives joint targets (`targets`:
 * { <joint>: radians }, the chain's angles): its servos follow the same curve (the planned motion of
 * domain/world/trajectories.js). Such a state is also the arm's program: `export_robot_program` with the document, the
 * state and the unit writes it as KRL or RAPID (docs/formats.md § planned motion).
 */
export interface DynamicsTrack {
  feature?: string;
  robot?: string;
  path: { at: number; to?: [number, number, number]; by?: [number, number, number]; q?: [number, number, number, number]; targets?: Record<string, number> }[];
  loop?: boolean;
  stiffness?: number;
  damping?: number;
  maxForce?: number;
  maxSpeed?: number;
  turnStiffness?: number;
  turnDamping?: number;
  maxTorque?: number;
  /** The track also carries the body's weight (a motor holding its load), so its spring does not sag under gravity. */
  holdWeight?: boolean;
}
/** A named state of a document's motion: the tracks that pull while it is the state (an embed or an agent moves it). */
export interface DynamicsState {
  tracks: DynamicsTrack[];
}

/**
 * Where a hand's grasp point goes in one step of a robot's program: a point in a body's frame (`body`, `at_mm`), an
 * offset from the hand's last goal (`by_mm`), a point of the world (`at_mm`), or where the stance puts it (`home`).
 * `put` names a held part: the hand moves by what takes that part's centre (where it is when the step starts) to
 * `at_mm` in the world (a null coordinate keeps the part's own), then `by_mm`; every hand on the part names the same
 * place, so the part lands there whatever it shifted in the hands. `on_part` keeps the hand where it is on that part.
 * `axes` turns the hand: two of its link's axes as world directions; `"free"` drops the turn a goal would carry from the
 * last (an arm of four joints cannot hold a place and a full turn at once). `point_mm` moves the grasp point on the hand's
 * link from this step on, `open` and `close` its fingers' shape. `press` makes the step's motion a press on a part: the
 * hand goes on along that motion until the force it senses on the part is `n` (N), and keeps that press through the
 * steps that name it again (a slip raises it, up to `max_n`). A `shared` press is on a part that more than one robot
 * holds: once the pinch closes, each hand follows the path of its point on the part, not its own, so the robots read
 * one error of one body and do not pull against each other.
 */
export interface DynamicsHandGoal {
  to: { body?: string; at_mm?: [number | null, number | null, number | null]; by_mm?: [number, number, number]; home?: boolean; put?: string; on_part?: string };
  axes?: Partial<Record<"x" | "y" | "z", [number, number, number]>> | "free";
  point_mm?: [number, number, number];
  open?: Record<string, number>;
  close?: Record<string, number>;
  press?: { body: string; n: number; max_n?: number; shared?: boolean };
  /** The goal rides with the root's planar motion from this step on (a part carried through a walk); `"tilt"` rides
   * its roll, pitch and height too (a robot with no ankle roll rolls its body over each stance foot). */
  with_root?: boolean | "tilt";
}

/**
 * A walk (a step's `walk`): from where the feet stand, the feet's midpoint moves `to_mm` (in the heading at the step's
 * start) and turns `turn_deg`, in pairs of steps at most `stride_mm` long and `turn_step_deg` turned (scripts/hardware/
 * walk.py). Each step's single support lasts `step_s` (the first `first_step_s`), each double support `ds_s` (the first
 * `start_s`); a swing foot lifts `lift_mm`. Balance is the divergent component of motion's: its reference integrated
 * backward from the plan's ZMP, held by `dcm_gain`. Each foot lands where the DCM needs it (deadbeat): across the step
 * always, along it within `adjust_mm` of the plan (or by the error alone with `deadbeat_along: false`); `capture_mm` is
 * the last step's margin outside the DCM. `upright` is the root's and torso's roll and pitch weight while walking (a leg
 * with no ankle roll moves the body sideways only by its roll). `zmp_mm` moves the pressure reference along the sole from
 * its centre (toward a weak ankle: the H1's). `torso_heading` holds the torso to the plan's heading with that weight (a
 * waist joint against the pelvis's yaw on each step, so a carried part stays square to the shoulders). The step lasts
 * the plan's length, not its `dur`.
 */
export interface DynamicsWalk {
  to_mm?: [number, number];
  turn_deg?: number;
  stride_mm?: number;
  turn_step_deg?: number;
  step_s?: number;
  first_step_s?: number;
  ds_s?: number;
  start_s?: number;
  lift_mm?: number;
  dcm_gain?: number;
  adjust_mm?: number;
  deadbeat_along?: boolean;
  capture_mm?: number;
  upright?: number;
  zmp_mm?: number;
  torso_heading?: number;
}

/**
 * A robot's program: a scripted controller that runs inside the physics loop (scripts/hardware/physics_run.py and
 * wbc.py, docs/engineering.md § a design stepped by MuJoCo). The robot is free: nothing holds its root. At `hz` a
 * whole-body controller (a QP over its joints' accelerations and its feet's contact forces, with its joints' torque
 * limits and the feet's friction cones) sends its motors torques: its centre of mass over its `feet` (`balance.com_mm`
 * ahead of the ankles), its root and torso upright, each hand along its step's goal on a minimum-jerk path, every other
 * joint toward the `stance`. A hand's fingers close (`grip`, 0 open to 1 closed) toward `close` until they touch a part,
 * then press it with the hand's `grip_n`. A step's `holds` records whether a part stays in a hand; its `check` asks,
 * before a lift, whether the contacts the hands met hold the part (force closure), and plans the grasp again from them
 * when they do not. Nothing here holds a part: the contacts do, or the part falls.
 */
export interface DynamicsProgram {
  /** The `<unit>` it drives. */
  robot: string;
  /** The controller's rate (Hz). */
  hz: number;
  /** The links the robot stands on. */
  feet: string[];
  /** Where the centre of mass is held (mm ahead of and left of the ankles' middle), its gain, the feet's friction. */
  balance?: { com_mm?: [number, number]; kp?: number; mu?: number };
  /** The posture's weights: the legs', a reaching arm's (and the waist it moves), every other joint's. */
  posture?: { legs?: number; reaching?: number; others?: number };
  /** The weight of the torso's upright. */
  torso?: { weight?: number };
  stance: Record<string, number>;
  /** Each hand: its link and grasp point, its fingers' open and closed angles and force, its tasks' weights, and its
   *  compliance (`guard_n`: past this force from anything it was not asked to press, the arm stops pushing into it). */
  hands?: Record<string, { link: string; point_mm: [number, number, number]; open: Record<string, number>; close: Record<string, number>; grip_n?: number; grip_max_n?: number; weight?: number; turn_weight?: number; guard_n?: number }>;
  /** A part that leaves the hands during a hold: the step that reaches for it again, and how many times at most. */
  regrasp?: Record<string, string>;
  regrasp_max?: number;
  steps: ({
    id: string;
    dur: number;
    grip?: Record<string, number>;
    grip_s?: number;
    joints?: Record<string, number>;
    holds?: { hand: string; body: string }[];
    /** Force closure of the hands' contacts on `body` (`safety` × its weight, friction `mu`); without it, the grasp
     *  again, the contacts' centre moved to `at_mm` (the part's frame) along every axis but `axis`.
     *  The check waits (at most `wait_s`, 1 s) until the hands' pinch on the part has closed and its force has ramped up. */
    check?: { body: string; hands: string[]; at_mm: [number, number, number]; axis?: [number, number, number]; mu?: number; safety?: number; tolerance_mm?: number; wait_s?: number };
    /** The robot walks in this step (its duration is the walk's). */
    walk?: DynamicsWalk;
    /** The root's heading from where it stood (degrees, left positive), reached on the step's path: a standing robot
     *  turns on its planted feet (its hips' yaw). */
    heading_deg?: number;
    /** The root lowered from its standing height (mm), reached on the step's path: the legs bend to bring the hands
     *  to a low part. */
    crouch_mm?: number;
  } & Record<string, unknown>)[];
}

export interface DynamicsSpec {
  /**
   * THE RUN'S SEED — the one every stochastic kernel falls back to.
   *
   * A run pins exactly one `seed` and its doc says "every stochastic solver seeds from this, so a
   * restore reproduces the same continuation". That was NOT TRUE: the field round-tripped through the
   * file and out again, the cloud's simulation host read it back on restore and wrote it out on capture, and it
   * reached no solver. Each kernel took its own seed from its own stage params, defaulting to 1 — so
   * two runs recorded with different seeds continued IDENTICALLY, and the format's central
   * reproducibility promise was decoration.
   *
   * A kernel's own stage param still wins where one is authored; this is the default beneath it, which
   * is what makes the promise true without taking away per-stage control.
   */
  seed?: number;
  /** Integration timestep (s). Default 1/120. This is a PHYSICAL accuracy knob (substep size), not a
   *  playback-speed knob — do not overload it; use {@link speed} to slow/speed the run. */
  timestep?: number;
  /** Playback SPEED multiplier for the live sim (0 = paused, 0.5 = half, 1 = real, 2 = double). Default 1.
   *  Scales wall-clock time only, so it slows/pauses/fast-forwards motion WITHOUT changing any physical
   *  parameter (e.g. pause atomic vibration while the temperature setpoint is untouched). Read live each
   *  frame — a change applies instantly with no world rebuild. Governs every solver family + the ragdoll. */
  speed?: number;
  /** Per-family ACTIVATION level (the 4-stop slider — off / during animation / during simulation / always).
   *  The source of truth for WHEN each family runs; the runtime derives the phase-specific active set from
   *  this. Absent families fall back to their type default (constraint → "always", everything else →
   *  "simulation"). See {@link DynamicsActivation}. */
  activation?: Partial<Record<DynamicsSolver, DynamicsActivation>>;
  /**
   * The COMPILED solver set — written by `sim/compile.ts`, read by `SimWorld`. Never authored.
   *
   * It carried a deprecation tag and the sentence "this is no longer read from the doc", which was true of
   * exactly half of it and misleading about the other half. No authoring path writes this field — the
   * authored form is {@link activation}, and that part was right. But `compileSimSpec` WRITES it
   * (`enabled: activeSolvers(dynamics, phase)`) and `SimWorld` READS it as the phase collapse that
   * decides which solver families run at all. It is the live mechanism, and a deprecation marker
   * struck it through everywhere including the two places that depend on it.
   *
   * That is worse than a stale name. A fossil misleads about history; this misled about what to use
   * TODAY, and the natural response to a struck-through field is to stop using it.
   *
   * The confusion is structural rather than careless: `DynamicsSpec` describes BOTH the dynamics a
   * document authors and the dynamics a compiled spec carries, and those differ in exactly this one
   * field. Splitting the type would be the fuller fix and is not obviously worth it — every other
   * field means the same thing in both roles — so the field says which role it belongs to instead.
   *
   * ABSENT means no phase collapse was applied, which is "run every family" and not "run none". See
   * `SimWorld`'s registry loop, where those two readings of the same absence once disagreed.
   *
   * Every entry is a family of the vocabulary; {@link assertKnownFamilies} refuses any other name.
   */
  enabled?: DynamicsSolver[];
  /** Per-feature solver bindings. */
  bindings?: DynamicsBinding[];
  /** The document's states of motion, by name: each its target trajectories ({@link DynamicsState}). */
  states?: Record<string, DynamicsState>;
  /** The state the simulation starts in (a name of `states`); absent, no track pulls until a state is set. */
  state?: string;
  /** The robots' programs: scripted controllers a MuJoCo run steps (scripts/hardware/physics-run.mjs). */
  programs?: DynamicsProgram[];
  /** MuJoCo's options for a run of this document (physics-run.mjs): its integrator, friction cone, solver, impratio
   *  and solver iterations; the step is `timestep`. */
  mujoco?: { integrator?: "discrete" | "euler" | "implicit" | "implicitfast" | "rk4"; cone?: "elliptic" | "pyramidal"; solver?: "newton" | "cg" | "pgs"; impratio?: number; iterations?: number };
  /** Articulation constraints (mechanisms / robots). */
  joints?: DynamicsJoint[];
  /**
   * Named frames on bodies — end-effectors, tool tips, camera and sensor mounts, IK targets.
   *
   * On the dynamics spec rather than on a feature because a site is a fact about the SIMULATED body,
   * and because this is where the things that consume it already live: IK reads them as targets, the
   * robot-action contract publishes them as the sites a policy may command toward, and a camera
   * attached to a link is a site with a `camera` role.
   */
  sites?: DynamicsSite[];
  /** Contact pairs: their own friction and restitution, whether they touch at all, and what a run records of them. */
  contacts?: DynamicsContact[];
  /** An infinite ground plane. */
  ground?: { enabled: boolean; z?: number; friction?: number; restitution?: number };
  /** Where the sim runs: 'client' (WASM, light + instant), 'runtime' (a container, heavy), or 'auto'
   *  (the scheduler picks by the enabled solvers' cost — the §3 WASI-vs-VM decision). */
  backend?: "client" | "runtime" | "auto";
  /** Run the enabled solvers CONTINUOUSLY while editing (the "always-on" live-simulation mode), not only
   *  on an explicit Play. The live-edit loop steps the dynamics graph every frame against the current
   *  geometry, so edits and dynamics interleave. Default false (dynamics only run under Play transport). */
  live?: boolean;
  /** Emitters / sources placed in the world (a water tap, a heat source, a charge…). Consumed by the
   *  solver whose `kind` matches, via the solver seam's {@link import("../sim/solver").SolverContext}. */
  sources?: DynamicsSource[];
  /**
   * How hard to work at solving the CLAIM system each step — the fixed-point loop over proposers
   * ({@link import("../sim/world").SimWorld.solveReport}).
   *
   * Proposers claim in parallel and each sees the same consensus, so the fused answer does not depend
   * on who went first. The price of that order-independence is convergence speed on stiffly coupled
   * systems, and the payment is sweeps. The default (8) settles ordinary coupling and costs one
   * redundant pass where there is nothing to solve; a document that knows its system is stiff raises
   * it. The bound is never silently absorbed — a solve that hits it reports `converged: false`.
   */
  fixedPoint?: { maxSweeps?: number; tolerance?: number };
}

// ── THE VOCABULARY'S OWN HISTORY, AND ITS ONE CROSS-RELATION ────────────────────────────────────────
//
// Everything below is a fact about the two vocabularies declared ABOVE — {@link DynamicsSolver} and
// {@link DynamicsSource.kind} — rather than about any kernel. That is why it is here and not in the
// kernels: a fact about the vocabulary must hold for a caller who imported no kernel at all, and it must
// be readable by the editor's model layer, by the lowering and by the registry without any of them
// pulling a 2,000-line solver in to ask.

/**
 * THE FAMILIES THE SHARED VOXEL-GRID CONTINUUM KERNEL SERVES (`./field.ts`), in the order it registers
 * them.
 *
 * FROZEN, and not decoratively: this array's ORDER is a published contract — `app-3d-design`'s stage
 * ORDER is built from it — and a caller that sorts it in place makes that contract false for the rest
 * of the process. A test did exactly that (`CONTINUUM_FAMILIES.sort()`), which is the reason the freeze
 * is here rather than a sentence asking people not to.
 *
 * It lives beside the vocabulary rather than in `field.ts` because {@link SOURCE_CONSUMERS} below is
 * keyed by it and must not import a kernel — and because "these four share ONE grid over ONE domain" is
 * the premise of that table's central invariant.
 */
export const CONTINUUM_FAMILIES: readonly DynamicsSolver[] = Object.freeze([
  "thermal",
  "reaction",
  "scalar-transport",
  "electroquasistatic",
  // THE FIFTH, and it is a continuum family for exactly the reason the other four are: it builds a
  // voxel grid over the whole domain. It differs in running TWO equations on that ONE grid, which is
  // what makes it a family and not a pair of stages — see `DynamicsSolver`.
  "electrothermal",
  // THE SIXTH, appended 2026-09-04. A continuum family for the same reason the other five are — it
  // builds a voxel grid over the whole domain — and it runs the THERMAL half of `electrothermal`
  // alone, over sources a caller declares rather than over a Joule density this grid computed.
  // APPENDED rather than inserted: the ORDER is a published contract (`app-3d-design`'s stage chain
  // is built from it), so a new member goes on the end.
  "conduction",
] as const);

/** One family that reads a given {@link DynamicsSource} kind, and whether that kind ALONE asks for it. */
export interface SourceConsumer {
  /** The solver family whose kernel reads sources of this kind. */
  readonly family: DynamicsSolver;
  /**
   * Whether a source of this kind, WITH NO BINDING NAMING THE FAMILY, is enough to ask for it.
   *
   * `false` means the family reads the emitter when it is running, but a bare source of that kind is
   * not a request to run it. See {@link SOURCE_CONSUMERS} for why exactly one continuum family may
   * say `true` for any one kind.
   */
  readonly wakes: boolean;
}

/**
 * WHICH FAMILIES READ WHICH EMITTER — the ONE place the source vocabulary and the family vocabulary are
 * related, and the only one there has ever been room for.
 *
 * ── Why it is one table ─────────────────────────────────────────────────────────────────────────────
 *
 * On 2026-09-03 this relation was written THREE times: `FAMILY_SOURCE_KINDS` in `field.ts` (private),
 * `EMITTER_CONSUMERS` in `lower.ts` (the same relation inverted, a hand-written literal), and
 * `sourceKindsFor` in `3d-core/stage-graph.ts` (a third copy, four rows of `if`). The
 * comment above the second one asserted *"the family list is the kernel's OWN registration list, so
 * splitting it again cannot leave this behind"* — which was a written-down claim of a mechanism that did
 * not exist, standing in for a guard. A copy that drifts silently feeds a family an emitter it does not
 * read, or withholds one it does; both answers stay smooth and plausible.
 *
 * ── The `wakes` column, and the invariant it carries ────────────────────────────────────────────────
 *
 * AT MOST ONE CONTINUUM FAMILY MAY BE WOKEN BY ANY ONE EMITTER KIND. The four continuum families share
 * one implementation and each builds its own voxel grid over the WHOLE domain, so two of them woken by
 * one heat source is two grids, two published channels and two volumes drawn in the viewport for a
 * document that named neither. Before the split, `resolveFieldMode` picked exactly one physics from a
 * bare source (`reactant` → Gray-Scott, `heat` → conduction, otherwise passive scalar); the split
 * briefly replaced that with "wake everything that can read it", which is a guess made on the author's
 * behalf wearing the costume of neutrality — and it doubled the cell cost of every heat-only document.
 * A family that merely READS a kind still gets the emitter wired to it; it just has to be ASKED for, by
 * a binding.
 *
 * `em` is the one kind with two wakers, and they are not both continuum: `em` itself is the
 * superposition kernel at a different rung of the same ladder, and `electroquasistatic` additionally
 * requires the source to carry a `potential` — that is what makes it an ELECTRODE rather than a charge.
 * That predicate is a fact about the electrode, not about the vocabulary, so it stays in `field.ts`.
 *
 * `fluid` sources are deliberately absent: their kind and their family are the SAME WORD, so there is no
 * relation to state, and every consumer already resolves that case by name identity.
 */
const SOURCE_CONSUMERS: ReadonlyMap<DynamicsSource["kind"], readonly SourceConsumer[]> = new Map([
  // A heat emitter is a Dirichlet CLAMP for `thermal` and an additive INJECTION for
  // `scalar-transport`. Two different things to do with one emitter — and `thermal` is what a bare
  // heat source means, which is what the pre-split kernel resolved it to.
  [
    "heat" as const,
    [
      { family: "thermal", wakes: true },
      { family: "scalar-transport", wakes: false },
      // A heat emitter is a Dirichlet clamp for the electrothermal family's thermal half too — a heat
      // sink held at a temperature is how a board is bolted to a chassis. It does NOT wake it: a bare
      // heat source is a thermal document, and `thermal` is what it means. Asking for the coupled
      // family is a statement about the physics and only a binding can make it.
      { family: "electrothermal", wakes: false },
      // And for `conduction`'s single equation, which IS that thermal half: a `heat` source is the
      // Dirichlet sink — a chassis bolt, a cold plate — and it is the only emitter this family reads.
      // It does NOT wake it, for the same reason: a bare heat source is a thermal document, and only
      // a binding can say the domain is a steady conduction problem with declared sources.
      { family: "conduction", wakes: false },
    ] as readonly SourceConsumer[],
  ],
  // A reactant seeds V for the scene Gray-Scott kernel, and is an injected scalar for transport.
  [
    "reactant" as const,
    [
      { family: "reaction", wakes: true },
      { family: "scalar-transport", wakes: false },
    ] as readonly SourceConsumer[],
  ],
  // A wind is the advection velocity and drives nothing else. It is also the ONLY emitter that asks
  // for `scalar-transport` by itself, which is what the pre-split default resolved to.
  ["wind" as const, [{ family: "scalar-transport", wakes: true }] as readonly SourceConsumer[]],
  [
    "em" as const,
    [
      { family: "em", wakes: true },
      { family: "electroquasistatic", wakes: true },
      // The electrothermal family reads the same electrode an EQS solve does, and for the same reason:
      // its electrical half IS that equation. It does not wake — two continuum families woken by one
      // emitter is the invariant `assertTableSound` refuses, and the EQS family is what a bare
      // electrode means.
      { family: "electrothermal", wakes: false },
    ] as readonly SourceConsumer[],
  ],
  // `light` is read by the optics ladder alone. It was missing from `lower.ts`'s copy of this table
  // entirely, so every optics plan reported its own lamps as `source-not-consumed` — an `info` note
  // saying a driven emitter drives nothing, which is the same wrong answer in the quiet direction.
  ["light" as const, [{ family: "optics", wakes: true }] as readonly SourceConsumer[]],
]);

// ── THE TABLE'S INVARIANTS, ENFORCED ON FIRST USE RATHER THAN ASSERTED IN PROSE ────────────────────
//
// A malformed row here is not a test failure waiting to happen; it is a document silently running the
// wrong number of physics. So the four accessors below refuse rather than answer, which gives a caller
// who imported no test the same guarantee a suite gets.
//
// ON FIRST USE, not at module load, and the reason is EVIDENCE. A throw at import makes every test in
// every file that touches this module fail to LOAD, which `scripts/testing/mutate.mjs` reports as VACUOUS —
// "the executed count could not be proven > 0" — rather than as the kill it is. A guard whose failure
// cannot be observed by the harness the repo's evidence depends on is a guard nobody can prove. First
// use loses nothing that matters: a table no consumer queries is a table no consumer depends on, and
// every real consumer (`familyIsAsked`, the lowering's unconsumed-source check, the editor's stage
// wiring) goes through one of these four.
let tableChecked = false;

function assertTableSound(): void {
  if (tableChecked) return;
  for (const [kind, consumers] of SOURCE_CONSUMERS) {
    const wakers = consumers.filter((c) => c.wakes).map((c) => c.family);
    if (wakers.length === 0)
      throw new Error(
        `sim-core/dynamics.ts: no family is woken by a bare "${kind}" source, so authoring one alone ` +
          `drives nothing and reports nothing. Every emitter kind must ask for exactly one family.`,
      );
    const continuumWakers = wakers.filter((f) =>
      (CONTINUUM_FAMILIES as readonly string[]).includes(f),
    );
    if (continuumWakers.length > 1)
      throw new Error(
        `sim-core/dynamics.ts: a bare "${kind}" source wakes ${continuumWakers.join(" and ")}. The ` +
          `continuum families share one implementation and each builds its own voxel grid over the ` +
          `WHOLE domain, so two of them woken by one emitter is two grids, two published channels and ` +
          `two volumes drawn for a document that named neither — chosen by nothing the author said.`,
      );
  }
  // A WAKER IS A READER BY CONSTRUCTION — `wakes` is a column on a reader's row, not a second list — so
  // there is nothing to check for that and that is the point: the shape carries the invariant. It was
  // two lists in the version this replaced (`FAMILY_SOURCE_KINDS` beside the mode resolution), which is
  // how a family came to be woken by an emitter it does not read.
  tableChecked = true;
}


/** The emitter kinds a family's kernel READS — what a stage wires into its `sources` port. */
export function sourceKindsRead(family: string): readonly string[] {
  assertTableSound();
  const out: string[] = [];
  for (const [kind, consumers] of SOURCE_CONSUMERS)
    if (consumers.some((c) => c.family === family)) out.push(kind);
  return out;
}

/** The emitter kinds that, ALONE, ask for this family — a strict subset of {@link sourceKindsRead}. */
export function sourceKindsWaking(family: string): readonly string[] {
  assertTableSound();
  const out: string[] = [];
  for (const [kind, consumers] of SOURCE_CONSUMERS)
    if (consumers.some((c) => c.family === family && c.wakes)) out.push(kind);
  return out;
}


/** The solver families a document may name: {@link DynamicsSolver} as data. */
export const DYNAMICS_SOLVERS: readonly DynamicsSolver[] = Object.freeze([
  "rigid",
  "soft",
  "cloth",
  "rod",
  "particles",
  "fluid",
  "molecular",
  "physiology",
  "thermal",
  "scalar-transport",
  "electroquasistatic",
  "electrothermal",
  "conduction",
  "constraint",
  "em",
  "vessel",
  "muscle",
  "neural",
  "reaction",
  "optics",
  "pyro",
  "choreography",
] as const satisfies readonly DynamicsSolver[]);

/**
 * THROW IF THIS DOCUMENT NAMES A SOLVER FAMILY THAT IS NOT IN THE VOCABULARY, at any of the three places
 * a document can name one (an `activation` key, a binding's `solver`, the compiled `enabled` set).
 *
 * One rule for every unknown name. A reader that skipped an unknown family would run the document with
 * an empty lane where the physics was meant to be, and an `activation` key it ignored would leave the
 * family at its default level: a run that reports itself as having run. The document is re-authored.
 */
export function assertKnownFamilies(dyn: DynamicsSpec | undefined | null): void {
  if (!dyn) return;
  const known = new Set<string>(DYNAMICS_SOLVERS);
  const found: string[] = [];
  for (const key of Object.keys(dyn.activation ?? {}))
    if (!known.has(key)) found.push(`\`activation.${key}\``);
  for (const b of dyn.bindings ?? [])
    if (!known.has(b.solver))
      found.push(`the binding for feature "${b.feature}" (\`solver: "${b.solver}"\`)`);
  for (const kind of dyn.enabled ?? [])
    if (!known.has(kind)) found.push(`the compiled \`enabled\` set (\`"${kind}"\`)`);
  if (found.length === 0) return;
  throw new Error(
    `this document names a solver family that does not exist on ${found.join(" and ")}. ` +
      `Re-author it as one of: ${DYNAMICS_SOLVERS.join(", ")}.`,
  );
}
