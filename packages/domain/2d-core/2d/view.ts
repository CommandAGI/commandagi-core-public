/**
 * VIEW2D — typed coordinate spaces, and the viewport arithmetic every canvas in this repo re-derived.
 *
 * The bug this type system exists to prevent is not hypothetical: a `{ x, y }` from a mouse event, a
 * `{ x, y }` in document units and a `{ x, y }` in image pixels are structurally identical and mean
 * three different things, and every editor here has at some point passed one where another was wanted.
 * A `Point<"client">` is NOT assignable to a `Point<"document">`, so that mistake becomes a type error.
 *
 * The spaces, and what one unit means in each:
 *
 *   client     CSS pixels in the browser window (a mouse event)
 *   device     physical device pixels (client x devicePixelRatio) — what a canvas backing store is in
 *   viewport   the visible panel, origin at its top-left, before pan/zoom
 *   document   the document's own units (Draw px, deck slide units, EDA mm, video frame px)
 *   artboard   one page / artboard / slide, origin at ITS top-left
 *   layer      a layer's local space, after its own transform
 *   image      an image asset's own pixels
 *   physical   millimetres (what a print or a PCB fab cares about)
 *   uv         0..1 texture space
 */

import {
  applyPoint,
  invert,
  multiply,
  rotation,
  scaling,
  translation,
  type Mat2D,
  type Rect,
  type Vec2,
} from "./geometry.js";

export type Space =
  | "client"
  | "device"
  | "viewport"
  | "document"
  | "artboard"
  | "layer"
  | "image"
  | "physical"
  | "uv";

/** A point that KNOWS which space it is in. The brand exists only at compile time. */
export type Point<S extends Space> = { readonly x: number; readonly y: number; readonly __space: S };

/** A rect in a named space. */
export type SpaceRect<S extends Space> = {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly __space: S;
};

/** Construct a point in a space. The one place a cast is legitimate. */
export function point<S extends Space>(_space: S, x: number, y: number): Point<S> {
  return { x, y, __space: _space } as Point<S>;
}

export function spaceRect<S extends Space>(
  _space: S,
  x: number,
  y: number,
  width: number,
  height: number,
): SpaceRect<S> {
  return { x, y, width, height, __space: _space } as SpaceRect<S>;
}

/** Drop the brand — for handing coordinates to a geometry function that is space-agnostic. */
export const bare = <S extends Space>(p: Point<S>): Vec2 => ({ x: p.x, y: p.y });
export const bareRect = <S extends Space>(r: SpaceRect<S>): Rect => ({
  x: r.x,
  y: r.y,
  width: r.width,
  height: r.height,
});

/** A matrix that knows what it maps between. Composing `A->B` with `B->C` gives `A->C`, checked. */
export interface Transform2D<From extends Space, To extends Space> {
  readonly matrix: Mat2D;
  readonly from: From;
  readonly to: To;
}

export function transform<From extends Space, To extends Space>(
  from: From,
  to: To,
  matrix: Mat2D,
): Transform2D<From, To> {
  return { from, to, matrix };
}

export function apply<From extends Space, To extends Space>(
  t: Transform2D<From, To>,
  p: Point<From>,
): Point<To> {
  const q = applyPoint(t.matrix, { x: p.x, y: p.y });
  return point(t.to, q.x, q.y);
}

export function applyToRect<From extends Space, To extends Space>(
  t: Transform2D<From, To>,
  r: SpaceRect<From>,
): SpaceRect<To> {
  const pts = [
    applyPoint(t.matrix, { x: r.x, y: r.y }),
    applyPoint(t.matrix, { x: r.x + r.width, y: r.y }),
    applyPoint(t.matrix, { x: r.x, y: r.y + r.height }),
    applyPoint(t.matrix, { x: r.x + r.width, y: r.y + r.height }),
  ];
  const xs = pts.map((p) => p.x);
  const ys = pts.map((p) => p.y);
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return spaceRect(t.to, x, y, Math.max(...xs) - x, Math.max(...ys) - y);
}

export function compose<A extends Space, B extends Space, C extends Space>(
  ab: Transform2D<A, B>,
  bc: Transform2D<B, C>,
): Transform2D<A, C> {
  return transform(ab.from, bc.to, multiply(bc.matrix, ab.matrix));
}

/** The inverse, or null when the transform is singular (a zero scale). */
export function inverse<From extends Space, To extends Space>(
  t: Transform2D<From, To>,
): Transform2D<To, From> | null {
  const m = invert(t.matrix);
  return m ? transform(t.to, t.from, m) : null;
}

// ── the viewport ──────────────────────────────────────────────────────────────────────────────────

export interface ViewportState {
  /** Panel size in CLIENT px. */
  width: number;
  height: number;
  /** Document-space point at the panel's centre. */
  center: { x: number; y: number };
  /** Client px per document unit. */
  zoom: number;
  /** Radians, clockwise. */
  rotation: number;
  /** Physical device pixels per client px. */
  devicePixelRatio: number;
}

export function defaultViewport(width: number, height: number): ViewportState {
  return {
    width,
    height,
    center: { x: width / 2, y: height / 2 },
    zoom: 1,
    rotation: 0,
    devicePixelRatio: 1,
  };
}

/**
 * THE viewport. Every editor here had a private copy of pan/zoom/fit/hit-test arithmetic — Draw's, EDA's
 * mutable PCB view state, Paint's `ui/viewport.ts`, the node graph's, the 3D viewport's. They are the
 * same six functions with different sign conventions, which is exactly how a "why is my zoom inverted"
 * bug becomes a permanent local workaround.
 */
export class View2D {
  constructor(public state: ViewportState) {}

  static of(width: number, height: number): View2D {
    return new View2D(defaultViewport(width, height));
  }

  /** document -> client. */
  get documentToClient(): Transform2D<"document", "client"> {
    const { center, zoom, width, height, rotation: r } = this.state;
    const m = multiply(
      multiply(translation(width / 2, height / 2), multiply(rotation(r), scaling(zoom))),
      translation(-center.x, -center.y),
    );
    return transform("document", "client", m);
  }

  get clientToDocument(): Transform2D<"client", "document"> {
    const inv = inverse(this.documentToClient);
    if (!inv) throw new Error("viewport transform is singular (zoom must be non-zero)");
    return inv;
  }

  /** client -> device: the only place `devicePixelRatio` is ever applied. */
  get clientToDevice(): Transform2D<"client", "device"> {
    return transform("client", "device", scaling(this.state.devicePixelRatio));
  }

  get documentToDevice(): Transform2D<"document", "device"> {
    return compose(this.documentToClient, this.clientToDevice);
  }

  toDocument(p: Point<"client">): Point<"document"> {
    return apply(this.clientToDocument, p);
  }

  toClient(p: Point<"document">): Point<"client"> {
    return apply(this.documentToClient, p);
  }

  /** The document-space rect currently visible — what a region-based renderer asks for. */
  visibleDocumentRect(): SpaceRect<"document"> {
    return applyToRect(
      this.clientToDocument,
      spaceRect("client", 0, 0, this.state.width, this.state.height),
    );
  }

  /** Zoom about a client point, keeping the document point under the cursor fixed. */
  zoomAt(client: Point<"client">, factor: number, limits = { min: 0.01, max: 256 }): View2D {
    const before = this.toDocument(client);
    const zoom = Math.max(limits.min, Math.min(limits.max, this.state.zoom * factor));
    const next = new View2D({ ...this.state, zoom });
    const after = next.toDocument(client);
    return new View2D({
      ...next.state,
      center: {
        x: next.state.center.x + (before.x - after.x),
        y: next.state.center.y + (before.y - after.y),
      },
    });
  }

  panBy(dxClient: number, dyClient: number): View2D {
    const inv = this.clientToDocument.matrix;
    const dx = inv[0] * dxClient + inv[2] * dyClient;
    const dy = inv[1] * dxClient + inv[3] * dyClient;
    return new View2D({
      ...this.state,
      center: { x: this.state.center.x - dx, y: this.state.center.y - dy },
    });
  }

  /** Fit a document rect to the panel with `padding` client px of margin. */
  fit(rect: Rect, padding = 16, maxZoom = 8): View2D {
    const w = Math.max(1e-6, rect.width);
    const h = Math.max(1e-6, rect.height);
    const zoom = Math.min(
      maxZoom,
      Math.max(
        1e-6,
        Math.min((this.state.width - padding * 2) / w, (this.state.height - padding * 2) / h),
      ),
    );
    return new View2D({
      ...this.state,
      zoom,
      rotation: 0,
      center: { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 },
    });
  }

  resize(width: number, height: number, devicePixelRatio = this.state.devicePixelRatio): View2D {
    return new View2D({ ...this.state, width, height, devicePixelRatio });
  }

  /** A tolerance expressed in client px, converted to document units — how every hit test should be
   *  specified, so a 6px grab handle stays 6px at every zoom. */
  clientTolerance(px: number): number {
    return px / Math.max(1e-6, this.state.zoom);
  }
}

// ── snapping and guides ───────────────────────────────────────────────────────────────────────────

export interface Guide {
  axis: "x" | "y";
  /** Position in document units. */
  at: number;
  /** What produced it — a ruler guide, an object edge, the artboard centre. Reported to the UI. */
  origin?: string;
}

export interface SnapResult {
  point: { x: number; y: number };
  /** The guides that actually caught, so the UI can draw exactly the lines that are in force. */
  snapped: Guide[];
}

export interface SnapOptions {
  /** Tolerance in DOCUMENT units — use `View2D.clientTolerance` to get one from a client-px budget. */
  tolerance: number;
  /** Grid pitch in document units; 0 or absent disables grid snapping. */
  grid?: number;
  guides?: Guide[];
  /** Object edges and centres to snap to. */
  edges?: Guide[];
}

/**
 * Snap a point. Guides win over the grid, and the NEAREST guide wins over a further one — a snap that
 * silently prefers the grid is what makes alignment feel like it is fighting you.
 */
export function snapPoint(p: { x: number; y: number }, options: SnapOptions): SnapResult {
  const candidates = [...(options.guides ?? []), ...(options.edges ?? [])];
  const snapped: Guide[] = [];
  const out = { x: p.x, y: p.y };

  for (const axis of ["x", "y"] as const) {
    let best: { guide: Guide; distance: number } | null = null;
    for (const g of candidates) {
      if (g.axis !== axis) continue;
      const d = Math.abs(p[axis] - g.at);
      if (d <= options.tolerance && (!best || d < best.distance)) best = { guide: g, distance: d };
    }
    if (best) {
      out[axis] = best.guide.at;
      snapped.push(best.guide);
      continue;
    }
    if (options.grid && options.grid > 0) {
      const nearest = Math.round(p[axis] / options.grid) * options.grid;
      if (Math.abs(p[axis] - nearest) <= options.tolerance) {
        out[axis] = nearest;
        snapped.push({ axis, at: nearest, origin: "grid" });
      }
    }
  }
  return { point: out, snapped };
}

/** The guides an object's box contributes: both edges and its centre, on both axes. */
export function guidesForRect(rect: Rect, origin?: string): Guide[] {
  return [
    { axis: "x", at: rect.x, origin },
    { axis: "x", at: rect.x + rect.width / 2, origin },
    { axis: "x", at: rect.x + rect.width, origin },
    { axis: "y", at: rect.y, origin },
    { axis: "y", at: rect.y + rect.height / 2, origin },
    { axis: "y", at: rect.y + rect.height, origin },
  ];
}

// ── selection handles ─────────────────────────────────────────────────────────────────────────────

export type HandleId =
  | "nw" | "n" | "ne" | "e" | "se" | "s" | "sw" | "w" | "rotate" | "move";

export interface Handle {
  id: HandleId;
  /** Centre, in document units. */
  at: { x: number; y: number };
}

/** The eight resize handles plus a rotate handle for a selection box. */
export function handlesForRect(rect: Rect, rotateOffset = 24): Handle[] {
  const { x, y, width: w, height: h } = rect;
  const cx = x + w / 2;
  const cy = y + h / 2;
  return [
    { id: "nw", at: { x, y } },
    { id: "n", at: { x: cx, y } },
    { id: "ne", at: { x: x + w, y } },
    { id: "e", at: { x: x + w, y: cy } },
    { id: "se", at: { x: x + w, y: y + h } },
    { id: "s", at: { x: cx, y: y + h } },
    { id: "sw", at: { x, y: y + h } },
    { id: "w", at: { x, y: cy } },
    { id: "rotate", at: { x: cx, y: y - rotateOffset } },
  ];
}

/** The handle under a point, or null. `tolerance` is in document units. */
export function handleAt(handles: readonly Handle[], p: Vec2, tolerance: number): Handle | null {
  let best: { handle: Handle; d: number } | null = null;
  for (const h of handles) {
    const d = Math.hypot(h.at.x - p.x, h.at.y - p.y);
    if (d <= tolerance && (!best || d < best.d)) best = { handle: h, d };
  }
  return best?.handle ?? null;
}

/** Resize a rect by dragging one handle to `to`, optionally keeping the aspect ratio. */
export function resizeRect(
  rect: Rect,
  handle: HandleId,
  to: Vec2,
  options: { aspect?: boolean; fromCenter?: boolean } = {},
): Rect {
  let { x, y, width, height } = rect;
  const right = x + width;
  const bottom = y + height;
  if (handle.includes("w")) {
    width = right - to.x;
    x = to.x;
  }
  if (handle.includes("e")) width = to.x - x;
  if (handle.includes("n")) {
    height = bottom - to.y;
    y = to.y;
  }
  if (handle.includes("s")) height = to.y - y;

  if (options.aspect && rect.width > 0 && rect.height > 0) {
    const ratio = rect.width / rect.height;
    if (Math.abs(width / ratio) > Math.abs(height)) height = width / ratio;
    else width = height * ratio;
    if (handle.includes("n")) y = bottom - height;
    if (handle.includes("w")) x = right - width;
  }
  if (options.fromCenter) {
    const cx = rect.x + rect.width / 2;
    const cy = rect.y + rect.height / 2;
    x = cx - width / 2;
    y = cy - height / 2;
  }
  // Normalize a dragged-through-itself rect rather than returning a negative extent, which every
  // downstream consumer would then have to defend against.
  if (width < 0) {
    x += width;
    width = -width;
  }
  if (height < 0) {
    y += height;
    height = -height;
  }
  return { x, y, width, height };
}

// ── edit intents ──────────────────────────────────────────────────────────────────────────────────

/**
 * What shared interaction code PRODUCES. It never mutates a document: a domain adapter turns an intent
 * into whatever its own history model wants. That is the line between "shared viewport arithmetic" and
 * "a generic editor that owns everybody's undo stack" — the second one is not a thing we are building.
 */
export type EditIntent =
  | { kind: "translate"; ids: string[]; dx: number; dy: number }
  | { kind: "resize"; id: string; rect: Rect; handle: HandleId }
  | { kind: "rotate"; ids: string[]; radians: number; about: Vec2 }
  | { kind: "select"; ids: string[]; mode: "replace" | "add" | "toggle" }
  | { kind: "marquee"; rect: Rect; mode: "replace" | "add" | "toggle" };
