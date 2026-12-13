/**
 * THE STAGES OF AN EDIT ON THE PAGE'S TIMELINE (User Timing): `3d:<stage>`, from `start` to now, with `detail` (the
 * kernel's own time). DevTools' Performance panel shows them, and scripts/workbench/threed-edit-timeline.py reads them
 * (docs/research/3d-performance.md § one extrude edit). The stages: `request` (the document as text), `observe` (the
 * kernel's round trip), `page-rebuild` (the page's rebuild over the observation), `draw` (the viewport's meshes),
 * `check` (the declared checks), `code-run` and `file-write` (the write-back), `preview` and `preview-draw`.
 */
import { spans, type SpanTags } from "@commandagi/world/spans.js";

let kept = 0;
/** Measures kept before the oldest are cleared: a long session's timeline stays small. */
const KEEP = 4000;

export function measured(stage: string, start: number, detail?: unknown): void {
  const p = globalThis.performance;
  if (typeof p?.measure !== "function") return;
  if (++kept > KEEP) {
    p.clearMeasures();
    kept = 0;
  }
  try {
    p.measure(`3d:${stage}`, { start, end: p.now(), ...(detail === undefined ? {} : { detail }) });
  } catch {
    // A runtime whose User Timing takes no options (an old test runner) measures nothing.
  }
  if (spans.on) stageSpan(stage, start, detail);
}

/**
 * THE GESTURE'S SPANS (`@commandagi/world/spans.js`, off unless asked): an edit (`commitDoc`) or an open, from its start
 * to the first changed result the viewport draws (`edit:first-frame`, `open:first-visible`), to the exact build of the
 * document landed (`edit:exact`, `open:complete`), and to its declared checks (`edit:checks`). One gesture at a time: a
 * newer one ends the spans of the one before it unrecorded (it was superseded). Each stage measure above is a span too,
 * tagged with the gesture's tags. docs/research/3d-performance.md § the whole edit path measured.
 */
interface Gesture {
  kind: "edit" | "open";
  t0: number;
  tags: SpanTags;
  shown: boolean;
  exact: boolean;
  checked: boolean;
}
let gesture: Gesture | null = null;

function stageSpan(stage: string, start: number, detail: unknown): void {
  const d = detail && typeof detail === "object" ? (detail as Record<string, unknown>) : {};
  const reused = typeof d.reused === "number" ? d.reused : undefined;
  spans.span(`3d:${stage}`, start, { ...gesture?.tags, ...(typeof d.rebuildMs === "number" ? { kernelMs: d.rebuildMs } : {}), ...(reused !== undefined ? { reused } : {}) });
  if (stage === "check" && gesture && !gesture.checked) {
    gesture.checked = true;
    spans.span(`${gesture.kind}:checks`, gesture.t0, gesture.tags);
  }
}

/**
 * An edit or an open starts now. `tags`: its feature and action (read only when recording); the exact build adds the
 * revision (the document text's digest), the executor and the cache state.
 */
export function gestureBegan(kind: Gesture["kind"], tags: () => SpanTags): void {
  if (!spans.on) return;
  gesture = { kind, t0: now(), tags: tags(), shown: false, exact: false, checked: false };
}

/** An edit's tags: the features it changed (the first, and how many), and its action (the store's tag, else `edit`). */
export function editTags(before: { features: Record<string, unknown> }, after: { features: Record<string, unknown> }, tag?: string): SpanTags {
  const changed = new Set<string>();
  for (const id of Object.keys(after.features)) if (before.features[id] !== after.features[id]) changed.add(id);
  for (const id of Object.keys(before.features)) if (!(id in after.features)) changed.add(id);
  const [feature] = changed;
  return { action: tag ?? "edit", ...(feature ? { feature } : {}), ...(changed.size > 1 ? { features: changed.size } : {}) };
}

/**
 * The gesture's tags gain `more` (the code file's text revision its write made, `text`): its later spans carry them, and
 * the span reader joins the code lanes' spans of that text to this edit.
 */
export function gestureTagged(more: SpanTags): void {
  if (!gesture || !spans.on) return;
  gesture.tags = { ...gesture.tags, ...more };
}

/** The store published a result with changed bodies: the frame after this draws them. */
export function gestureShown(): void {
  if (!gesture || gesture.shown || !spans.on) return;
  gesture.shown = true;
  spans.span(gesture.kind === "edit" ? "edit:first-frame" : "open:first-visible", gesture.t0, gesture.tags);
}

/**
 * The exact build of the gesture's document landed (not a provisional draw, not a share's last build). `more`: the
 * executor and the cache state of the answer. A memory sample follows when the recorder has a probe (a Node script's).
 */
export function gestureExact(more: SpanTags = {}): void {
  if (!gesture || gesture.exact || !spans.on) return;
  gesture.exact = true;
  if (!gesture.shown) gestureShown();
  gesture.tags = { ...gesture.tags, ...more };
  spans.span(gesture.kind === "edit" ? "edit:exact" : "open:complete", gesture.t0, gesture.tags);
  if (spans.probe) spans.memory(`${gesture.kind}:memory`, spans.probe(), gesture.tags);
}

export const now = (): number => globalThis.performance?.now() ?? Date.now();
