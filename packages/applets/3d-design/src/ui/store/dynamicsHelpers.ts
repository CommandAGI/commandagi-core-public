// Pure helpers for the Studio dynamics + rig UX — no React, no three.js, no store. Extracted so the
// consumer-facing logic (one-click "physics on", one-click auto-rig, source defaults) is unit-testable in
// isolation (see dynamicsHelpers.test.ts, run via `node --import tsx --test`). Type-only imports are erased
// at runtime, so this file loads with zero app-3d-design resolution.

import type {
  DynamicsSpec,
  DynamicsSolver,
  DynamicsSource,
  DynamicsActivation,
} from "@commandagi/3d-core/types";
import { activationOf, activeSolvers, type DynPhase } from "@commandagi/3d-core/phase";

// The activation ladder (WHEN each solver family runs) moved to `sim/phase` so the HEADLESS compiler in
// the 3d-design-eval service resolves the same phase the editor does — design and simulation are one document
// with a different solver set live, and that rule must not have two copies. Re-exported here so editor
// call sites are unchanged.
export {
  ALL_SOLVERS,
  defaultActivation,
  activationOf,
  familyActiveInPhase,
  activeSolvers,
  anySolverAuthored,
  hasAlwaysOn,
  type DynPhase,
} from "@commandagi/3d-core/phase";

export type Vec3 = [number, number, number];

/** The "physics is ON" predicate the one-click consumer toggle reads: rigid collision running live at
 *  edit-time. Single source of truth for the button's on/off state (and any label that mirrors it). */
export function isPhysicsOn(dyn: DynamicsSpec | undefined | null): boolean {
  return activationOf(dyn, "rigid") === "always";
}

/**
 * The patch that "Turn on physics" applies in ONE click: rigid collision live at edit-time + a ground
 * plane. Preserves every other family's level. Gravity is the environment's, not this patch's.
 */
export function physicsOnPatch(dyn: DynamicsSpec | undefined | null): Partial<DynamicsSpec> {
  return {
    activation: { ...(dyn?.activation ?? {}), rigid: "always" },
    ground: { ...(dyn?.ground ?? {}), enabled: true },
  };
}

/**
 * The dynamics the viewport runs: the file's, with the viewer's physics switch of this session over it (`session`:
 * true on, false off, null as the file says). Turning physics on is viewing: it is never written into the file.
 */
export function sessionDynamics(dyn: DynamicsSpec | undefined | null, session: boolean | null): DynamicsSpec {
  if (session === null) return dyn ?? {};
  return { ...(dyn ?? {}), ...(session ? physicsOnPatch(dyn) : physicsOffPatch(dyn)) };
}

/** The patch that "Turn off physics" applies: drop rigid back to "during simulation" so it no longer runs
 *  live at edit-time (but still kicks in on Play). Leaves every other family's level intact. */
export function physicsOffPatch(dyn: DynamicsSpec | undefined | null): Partial<DynamicsSpec> {
  return { activation: { ...(dyn?.activation ?? {}), rigid: "simulation" } };
}

/** Axis-aligned bounds of a flat 3N position buffer (mm). null when empty/degenerate. */
export function boundsOfPositions(
  positions: ArrayLike<number> | null | undefined,
): { min: Vec3; max: Vec3 } | null {
  if (!positions || positions.length < 3) return null;
  let mnx = Infinity,
    mny = Infinity,
    mnz = Infinity;
  let mxx = -Infinity,
    mxy = -Infinity,
    mxz = -Infinity;
  for (let i = 0; i + 2 < positions.length; i += 3) {
    const x = positions[i]!,
      y = positions[i + 1]!,
      z = positions[i + 2]!;
    if (x < mnx) mnx = x;
    if (y < mny) mny = y;
    if (z < mnz) mnz = z;
    if (x > mxx) mxx = x;
    if (y > mxy) mxy = y;
    if (z > mxz) mxz = z;
  }
  if (!isFinite(mnx)) return null;
  return { min: [mnx, mny, mnz], max: [mxx, mxy, mxz] };
}

/** Which axis (0=x,1=y,2=z) a bounding box is longest along. */
export function longestAxis(min: Vec3, max: Vec3): 0 | 1 | 2 {
  const dx = max[0] - min[0],
    dy = max[1] - min[1],
    dz = max[2] - min[2];
  if (dx >= dy && dx >= dz) return 0;
  if (dy >= dz) return 1;
  return 2;
}

/** Generate an auto-rig bone chain spanning the bounding box along its longest axis — the head/tail of a
 *  simple spine a consumer gets from "auto-rig this mesh". Centered on the two non-dominant axes. Each bone
 *  abuts the previous (a chain); the store parents them in order. `segments` bones (default 3). */
export function boneChainFromBounds(
  min: Vec3,
  max: Vec3,
  segments = 3,
): { head: Vec3; tail: Vec3 }[] {
  const n = Math.max(1, Math.floor(segments));
  const axis = longestAxis(min, max);
  const other = [0, 1, 2].filter((a) => a !== axis) as number[];
  const mid: Vec3 = [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2];
  const lo = min[axis];
  const hi = max[axis];
  const span = hi - lo;
  // A degenerate (flat/point) mesh still yields a tiny unit chain so binding + posing have something to grab.
  const effSpan = Math.abs(span) > 1e-6 ? span : 1;
  const bones: { head: Vec3; tail: Vec3 }[] = [];
  for (let i = 0; i < n; i++) {
    const h = lo + (effSpan * i) / n;
    const t = lo + (effSpan * (i + 1)) / n;
    const head: Vec3 = [mid[0], mid[1], mid[2]];
    const tail: Vec3 = [mid[0], mid[1], mid[2]];
    head[axis] = h;
    tail[axis] = t;
    for (const a of other) {
      head[a] = mid[a]!;
      tail[a] = mid[a]!;
    }
    bones.push({ head, tail });
  }
  return bones;
}

// The emitter kinds you can drop into the world, with their default rate/radius — the SAME defaults the
// Sources UI uses, extracted so the picker and any programmatic add stay in lockstep.
export interface SourceKindDefault {
  kind: DynamicsSource["kind"];
  label: string;
  rate: number;
  radius: number;
  /** Solver-specific authored defaults. A light needs these: its SPECTRUM is authored as scalars
   *  (`spectrumKind` + `nm`/`temperatureK`/`species`), because `params` cannot hold a `Spectrum` and
   *  widening it would leak optics types into every family's source type. See `sim/optics.ts`. */
  params?: Record<string, number | string | boolean>;
}

export const SOURCE_KIND_DEFAULTS: SourceKindDefault[] = [
  { kind: "fluid", label: "Water source", rate: 100, radius: 5 },
  { kind: "heat", label: "Heat source", rate: 1, radius: 5 },
  { kind: "em", label: "EM source", rate: 1, radius: 5 },
  { kind: "reactant", label: "Reactant source", rate: 1, radius: 5 },
  { kind: "wind", label: "Wind", rate: 1, radius: 20 },
  // A 1 W green lamp: the isotropic point source, which is the honest default because it is the only
  // profile that needs no beam axis. A laser is this with `profile: "collimated"` and a direction.
  {
    kind: "light",
    label: "Light source",
    rate: 1,
    radius: 5,
    params: { spectrumKind: "line", nm: 550, powerW: 1, profile: "point" },
  },
];

/** Build a fully-defaulted source at a point — used by the "+ source" buttons and any auto-add. */
export function defaultSource(
  kind: DynamicsSource["kind"],
  id: string,
  at: Vec3 = [0, 0, 0],
): DynamicsSource {
  const d = SOURCE_KIND_DEFAULTS.find((k) => k.kind === kind) ?? {
    kind,
    label: kind,
    rate: 1,
    radius: 5,
  };
  return {
    id,
    kind,
    at,
    enabled: true,
    rate: d.rate,
    radius: d.radius,
    ...(d.params ? { params: { ...d.params } } : {}),
  };
}

/** Resolve the editor's one runtime phase. A running simulation takes precedence over timeline playback,
 *  since animation-only solvers must not leak into an authoritative simulation run. */
export function runtimePhase(simRunning: boolean, animPlaying: boolean): DynPhase {
  if (simRunning) return "simulation";
  if (animPlaying) return "animation";
  return "edit";
}

/**
 * Decide whether the viewport needs a live dynamics loop.
 *
 * This is the consumer seam between the animation transport and the solver engine: pressing Play on the
 * timeline must wake animation-phase families, while a plain part must not eagerly load physics merely
 * because assembly constraints default to always-on. Constraint work therefore counts only when mates
 * actually exist.
 */
export function shouldRunLiveDynamics(
  dyn: DynamicsSpec | undefined | null,
  opts: { hasGeometry: boolean; hasMates: boolean; animPlaying: boolean; partsPending?: boolean; partsMissing?: readonly string[] },
): boolean {
  // A placed file still loading is a body the world would not have: a cloth started before the shell it rests on
  // arrives falls through where the shell will be. A file that could not be read is such a body for good.
  if (!opts.hasGeometry || opts.partsPending || opts.partsMissing?.length) return false;
  const authored = dyn ?? {};
  const editWork = activeSolvers(authored, "edit").some(
    (family) => family !== "constraint" || opts.hasMates,
  );
  const animationWork = opts.animPlaying && activeSolvers(authored, "animation").length > 0;
  return editWork || animationWork;
}

/**
 * Whether a placed file the live world needs is still on its way: a component with a file that is neither drawn (in
 * the part cache) nor refused (an issue says why it was not read). `named`: the ids the document's dynamics names (each
 * binding's body and what it collides with, `<placement>/<body>` names its placement). When it names placements, only
 * those are waited for: bunker's top sheet meets the bed and the mannequin, and it starts when they are drawn, not after
 * the container and the equipment build.
 */
export function partsPending(
  components: readonly { id: string; fileId?: string; fileName?: string; path?: string; footprint?: unknown }[],
  cached: (component: never) => boolean,
  issues: Record<string, unknown>,
  named: readonly string[] = [],
): boolean {
  const withFile = components.filter((c) => c.fileId || c.fileName || c.path);
  const placements = new Set(named.map((id) => id.replace(/^mesh[_-]/, "").split("/")[0]!));
  const needed = withFile.some((c) => placements.has(c.id)) ? withFile.filter((c) => placements.has(c.id)) : withFile;
  return needed.some((c) => !cached(c as never) && !issues[c.id]);
}

/**
 * The placed files the live world needs (as `partsPending` chooses them) that could not be read: an error issue, and
 * nothing in the part cache. The world does not start without them: its run would have no bodies where they stand (a
 * stool a person sits on, the table a laptop rests on), and nothing stands in for them.
 */
export function partsMissing(
  components: readonly { id: string; fileId?: string; fileName?: string; path?: string; footprint?: unknown }[],
  cached: (component: never) => boolean,
  issues: Record<string, { severity?: string } | undefined>,
  named: readonly string[] = [],
): string[] {
  const withFile = components.filter((c) => c.fileId || c.fileName || c.path);
  const placements = new Set(named.map((id) => id.replace(/^mesh[_-]/, "").split("/")[0]!));
  const needed = withFile.some((c) => placements.has(c.id)) ? withFile.filter((c) => placements.has(c.id)) : withFile;
  return needed.filter((c) => !cached(c as never) && issues[c.id]?.severity === "error").map((c) => c.id);
}

/** The ids a document's dynamics names: each binding's body and what it collides with. */
export function dynamicsNames(dyn: DynamicsSpec | undefined | null): string[] {
  return (dyn?.bindings ?? []).flatMap((b) => [b.feature, ...(b.collide ?? [])].filter((id): id is NonNullable<typeof id> => !!id).map(String));
}
