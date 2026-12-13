/**
 * The store's side of the result contract (`@commandagi/3d-core/result-contract`): what a build drawn on the page
 * answers for each body, and the gates of the previews that draw an edit before its build.
 */
import type { BuildAnswer, ResultStates } from "@commandagi/3d-core/result-contract";
import { bodiesReached, draftResults, staleResults } from "@commandagi/3d-core/result-contract";
import type { ThreeDDocument } from "@commandagi/3d-core/types";
import type { RebuildResult } from "../model/rebuild";
import type { FastenerStack } from "@commandagi/3d-core/check-elements";
import { bearingBodies } from "../model/provisional-fasteners";

/**
 * The settings that turn the previews off (apps.json); the editor hands them to the store (`ThreeDPartHost.previewGates`).
 * Both are on by default: docs/research/3d-performance.md § wider previews measured each against the exact build.
 */
export const PREDICTED_PREVIEW_KEY = "3d.predictedPreview";
export const MESH_BOOLEAN_PREVIEW_KEY = "3d.meshBooleanPreview";


/**
 * What `result`, the build of `doc`, answers: each body exact (a mesh body's triangles are its shape), and the bodies a
 * failed feature reaches failed with its error. A feature that waits for a placed file makes the bodies it reaches
 * pending, not failed.
 */
export function answerOf(doc: ThreeDDocument, result: RebuildResult): BuildAnswer {
  const waits = new Set<string>(result.pending ?? []);
  // A fastener's piece says what its stack bears on (`bearsOn`): an edit that reaches none of those, nor the stack, keeps it.
  let bearing: ((stack: FastenerStack) => string[]) | undefined;
  const piecesBear = (b: { id: string; bearsOn?: readonly string[] }): { bearsOn?: string[] } => {
    if (b.bearsOn) return { bearsOn: [...b.bearsOn] };
    const stack = doc.fasteners?.find((s) => b.id === s.id || b.id === `${s.id}.washer` || b.id === `${s.id}.nut`);
    if (!stack) return {};
    bearing ??= bearingBodies(doc, result.bodies.filter((x) => x.featureIds.length > 0));
    return { bearsOn: bearing(stack) };
  };
  const failedErrors = Object.fromEntries(Object.entries(result.errors).filter(([id]) => !waits.has(id))) as Record<string, string>;
  const bodies = [
    ...result.bodies.map((b) => ({ id: b.id, featureIds: [...b.featureIds], brep: true, ...(b.featureIds.length ? {} : piecesBear(b)) })),
    ...result.meshBodies.map((m) => ({ id: m.id, featureIds: m.featureId ? [m.featureId] : [], brep: false })),
  ];
  const brep = bodies.filter((b) => b.brep);
  const failed = bodiesReached(doc, failedErrors, brep);
  // A placement that waits for its file reaches only its own bodies (`<placement>`, `<placement>/<id>`).
  const waitsFor = (lineage: readonly string[]) => lineage.some((f) => waits.has(f) || [...waits].some((w) => f.startsWith(`${w}/`)));
  const pending = brep.filter((b) => failed[b.id] === undefined && waitsFor(b.featureIds)).map((b) => b.id);
  const first = Object.values(failedErrors)[0];
  return {
    bodies,
    failed,
    pending,
    status: first !== undefined ? "failed" : waits.size ? "pending" : "built",
    ...(first !== undefined ? { error: first } : {}),
  };
}

/** The bodies a result draws, by id and lineage: its B-rep bodies and its mesh bodies. */
const drawnBodies = (result: Pick<RebuildResult, "bodies" | "meshBodies">) => [
  ...result.bodies.map((b) => ({ id: b.id, featureIds: b.featureIds })),
  ...result.meshBodies.map((m) => ({ id: m.id, featureIds: m.featureId ? [m.featureId] : [] })),
];

/** The page's draft drawn before a document's first answer (`rebuildBeforeServer`): each body it draws provisional, `how: "draft"`. */
export const draftOf = (states: ResultStates, draft: Pick<RebuildResult, "bodies" | "meshBodies">): ResultStates => draftResults(states, states.revision, drawnBodies(draft));

/**
 * A share's last build drawn (`stale`): each body it draws the last good result of the revision before the one on screen
 * (or of the revision it echoes, when that is older). Nothing is marked before the document's first revision.
 */
export function staleOf(states: ResultStates, result: Pick<RebuildResult, "bodies" | "meshBodies">, echoed?: number): ResultStates {
  if (states.revision < 1) return states;
  return staleResults(states, Math.min(echoed ?? states.revision - 1, states.revision - 1), drawnBodies(result));
}
