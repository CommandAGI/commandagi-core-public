/**
 * The ACTIVE-EDITOR-DEIXIS channel — the editor's answer to *"what did the human just circle?"*
 * (docs/architecture/platform/SERVERLESS_OS.md §2g). Same module-level singleton pattern as {@link ./editorGraph}, and
 * for the same reason: editor packages can't import `deployments/platform/cloudflare/web-app-worker` (a reverse dependency), so the host's
 * interaction capture can't reach into an editor's scene to hit-test it.
 *
 * The split of labour is the whole point:
 *   • The HOST captures the gesture in normalized 0..1 frame space (a tap, or a lasso polygon) — it knows
 *     about pointers, not about geometry.
 *   • The EDITOR resolves that region into MODEL targets — op-graph node ids, cell ranges, part refs. It
 *     is the only thing that knows where its objects actually are on screen, through its own camera /
 *     scroll / zoom.
 *
 * So an editor implements exactly one function — "what of mine is in this box?" — which every canvas
 * editor already knows how to answer (it's the same test their marquee-select uses). The host attaches the
 * result to the emitted `select`/`mark`, and the agent receives *"you circled node `sphere-3`"* instead of
 * *"you circled the region (0.3,0.2)-(0.6,0.7)"*.
 */

import { useEffect, useRef } from "react";

/**
 * One thing in the editor's own domain that a gesture resolved to. Declared STRUCTURALLY here rather than
 * imported: editor packages carry no `@commandagi/core` dependency (they stay portable enough to live in
 * their own repo), and this is assignable to core's `InteractionTarget`, which is what the host emits.
 */
export interface InteractionTarget {
  /** The op-graph node id (`@commandagi/document` graph truth) — the primary handle an agent acts on. */
  node?: string;
  /** A domain address when there's no node id — a sheet range (`Sheet1!B4:D9`), a layer, a part ref. */
  path?: string;
  /** Human label for the thing ("Sphere", "Header card", "B4:D9"). */
  label?: string;
  /** The domain type/concept of the target (a node type, "cell-range", "shape", …). */
  kind?: string;
}

/** A region the human gestured over, in BOTH coordinate spaces. */
export interface DeixisRegion {
  /** Bounding box [x, y, w, h], normalized 0..1 to the editor surface. Always present. */
  bbox: [number, number, number, number];
  /** The drawn lasso polygon (normalized), when the gesture was a circle rather than a box/tap. */
  path?: [number, number][];
  /** The gesture point (normalized) when it was a tap rather than a region. */
  point?: { x: number; y: number };
  /**
   * The SAME region in CLIENT (viewport) pixels — the space `getBoundingClientRect()` speaks. This is
   * what makes a real hit-test practical: an editor compares it against its own canvas/element rects
   * without having to know anything about the capture surface it happens to be nested in.
   */
  clientBBox: [number, number, number, number];
  clientPath?: [number, number][];
  clientPoint?: { x: number; y: number };
}

// ─── Geometry (kept local — the kit carries no @commandagi/core dependency) ───────────────────────────

/** Fraction of `el` covered by `region` (0..1), both [x,y,w,h] in the same space. */
function coverage(
  el: [number, number, number, number],
  region: [number, number, number, number],
): number {
  const ix = Math.max(
    0,
    Math.min(el[0] + el[2], region[0] + region[2]) - Math.max(el[0], region[0]),
  );
  const iy = Math.max(
    0,
    Math.min(el[1] + el[3], region[1] + region[3]) - Math.max(el[1], region[1]),
  );
  const a = Math.max(0, el[2]) * Math.max(0, el[3]);
  return a > 0 ? (ix * iy) / a : 0;
}

/** Ray-casting point-in-polygon. */
function inPolygon(path: [number, number][], x: number, y: number): boolean {
  let inside = false;
  for (let i = 0, j = path.length - 1; i < path.length; j = i++) {
    const [xi, yi] = path[i]!;
    const [xj, yj] = path[j]!;
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi + Number.EPSILON) + xi)
      inside = !inside;
  }
  return inside;
}

/** How much of an object must fall inside a lasso before we call it "circled" (matches core's resolver). */
export const DEIXIS_COVERAGE = 0.6;

/**
 * Does a CLIENT-space rect fall inside the gesture? A tap tests containment of the point; a lasso needs
 * {@link DEIXIS_COVERAGE} of the rect inside the gesture's box **and** (when a polygon was drawn) the
 * rect's center inside the polygon — so an L-shaped stroke doesn't grab everything in its bounding box.
 */
export function regionHitsRect(
  region: DeixisRegion,
  rect: { left: number; top: number; width: number; height: number },
): boolean {
  const r: [number, number, number, number] = [rect.left, rect.top, rect.width, rect.height];
  const p = region.clientPoint;
  if (p) return p.x >= r[0] && p.x <= r[0] + r[2] && p.y >= r[1] && p.y <= r[1] + r[3];
  if (coverage(r, region.clientBBox) < DEIXIS_COVERAGE) return false;
  if (!region.clientPath?.length) return true;
  return inPolygon(region.clientPath, r[0] + r[2] / 2, r[1] + r[3] / 2);
}

/**
 * THE GENERIC DOM PICKER — most editors render their objects as real elements, so "what did they circle?"
 * is "which tagged elements does the gesture cover?". Tag objects with a data attribute (or reuse one the
 * editor already has) and map each hit element to a target. Results are ordered LARGEST-first, matching
 * the resolver's region semantics (you mean the thing you drew around, not its smallest child).
 *
 * Returns `[]` when nothing is hit, so a caller can fall back to reporting its selection.
 */
export function pickDomTargets(
  region: DeixisRegion,
  opts: {
    selector: string;
    root?: ParentNode | null;
    toTarget: (el: Element) => InteractionTarget | null;
    limit?: number;
  },
): InteractionTarget[] {
  const root = opts.root ?? (typeof document !== "undefined" ? document : null);
  if (!root) return [];
  const hits: { target: InteractionTarget; area: number }[] = [];
  for (const el of Array.from(root.querySelectorAll(opts.selector))) {
    const rect = el.getBoundingClientRect();
    if (!rect.width || !rect.height) continue;
    if (!regionHitsRect(region, rect)) continue;
    const target = opts.toTarget(el);
    if (target) hits.push({ target, area: rect.width * rect.height });
  }
  return hits
    .sort((a, b) => b.area - a.area)
    .slice(0, opts.limit ?? 32)
    .map((h) => h.target);
}

export interface EditorDeixisHandle {
  /** Stable id for the surface this picker belongs to (e.g. `3d:<fileId>`) — mirrors EditorGraphHandle.id. */
  id: string;
  /**
   * Resolve a gestured region into the editor's own objects, best/most-relevant first. Return `[]` when
   * nothing was hit. Keep it CHEAP and synchronous — it runs once per completed gesture, not per frame.
   */
  pick(region: DeixisRegion): InteractionTarget[];
}

let active: EditorDeixisHandle | null = null;
const subs = new Set<() => void>();

/** Publish (or clear, with `null`) the active editor's deixis picker. */
export function setActiveDeixisPicker(handle: EditorDeixisHandle | null): void {
  active = handle;
  for (const cb of subs) cb();
}

/** The current active picker, or null when no picker-capable editor is mounted. */
export function getActiveDeixisPicker(): EditorDeixisHandle | null {
  return active;
}

/** Subscribe to active-picker changes (mount/unmount). Returns an unsubscribe. */
export function subscribeActiveDeixisPicker(cb: () => void): () => void {
  subs.add(cb);
  return () => {
    subs.delete(cb);
  };
}

/**
 * Resolve a region through the active picker — the host's one call site. Never throws: a picker that
 * blows up (a mid-edit scene, a disposed camera) degrades to "no targets", so the gesture still streams
 * its frame-space region and the agent falls back to structure hit-testing.
 */
export function pickDeixisTargets(region: DeixisRegion): InteractionTarget[] {
  try {
    return active?.pick(region) ?? [];
  } catch {
    return [];
  }
}

/**
 * Publish a hit-test for the lifetime of an editor. `pick` is held in a ref, so you may pass a fresh
 * closure over live scene state every render without re-publishing the handle.
 *
 * ```ts
 * usePublishDeixisPicker("3d:" + fileId, (region) =>
 *   objectsIntersecting(region).map((o) => ({ node: o.nodeId, label: o.name, kind: o.type })));
 * ```
 */
export function usePublishDeixisPicker(
  id: string,
  pick: (region: DeixisRegion) => InteractionTarget[],
): void {
  const pickRef = useRef(pick);
  pickRef.current = pick;
  useEffect(() => {
    const handle: EditorDeixisHandle = { id, pick: (region) => pickRef.current(region) };
    setActiveDeixisPicker(handle);
    return () => {
      // Only clear if we're still active (a fast editor swap may have replaced us already).
      if (getActiveDeixisPicker()?.id === handle.id) setActiveDeixisPicker(null);
    };
  }, [id]);
}
