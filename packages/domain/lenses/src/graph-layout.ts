/**
 * The GRAPH lens's force-directed layout, as a pure function.
 *
 * This looked like state and was not. The seed is a spiral keyed by `hash01(id)` — a content hash, not
 * `Math.random()`; the jitter that separates two coincident nodes is `hash01(a.id + b.id)`; and the
 * integrator is arithmetic over five constants. Nothing in it reads a clock or an entropy source. What
 * made it read as state is that it was SPREAD ACROSS a requestAnimationFrame loop and a mutable ref, so
 * the only way to obtain the coordinates was to be a browser watching them accumulate.
 *
 * Lifted here it is `layoutGraph(graph, { ticks })`, a pure function of the document, and a viewer's
 * drag becomes an explicit PIN rather than an invisible perturbation of a hidden integrator. That is
 * the property the picture was missing: it is now a function of (document, pins), which is what a
 * thumbnail, an SVG export and an eval all need in order to agree with what the user is looking at.
 *
 * The arithmetic is deliberately UNCHANGED from the renderer it came from, down to the iteration order
 * of the pairwise repulsion sum. A different layout is a different picture, and every saved view would
 * move.
 */

/** The structural minimum a layout needs. NOT `GraphView` from `@commandagi/core` — this package sits
 *  below the domain types on purpose, and a layout that demanded a `store` and a `RelationFamily` to
 *  place a dot would be claiming a dependency it does not have. */
export interface LayoutNodeRef {
  id: string;
}
export interface LayoutEdgeRef {
  from: string;
  to: string;
}
export interface LayoutGraph {
  nodes: readonly LayoutNodeRef[];
  edges: readonly LayoutEdgeRef[];
}

export interface LayoutPoint {
  x: number;
  y: number;
}

/** One node under simulation. `deg` is carried because the renderer reads it, not because the forces do. */
export interface LayoutNodeState extends LayoutPoint {
  id: string;
  vx: number;
  vy: number;
  deg: number;
}

/**
 * The whole simulation, as an ARRAY plus an index over it.
 *
 * Both halves are load-bearing. The pairwise repulsion sums in array order, and floating-point addition
 * is not associative, so a `Map` iteration that happened to differ would give a visibly different
 * layout; the index is what the spring pass needs to find an edge's endpoints by id.
 */
export interface LayoutState {
  nodes: LayoutNodeState[];
  index: Map<string, LayoutNodeState>;
}

// ── the force model, verbatim ─────────────────────────────────────────────────────────────────────

/** Inverse-square node separation, in px²·px/tick². */
export const REPULSION = 9000;
/** Hooke constant of an edge, per tick. */
export const SPRING = 0.012;
/** The length an edge relaxes to with nothing else acting on it, in px. */
export const REST = 90;
/** A weak pull toward the origin, so a disconnected component cannot drift away forever. */
export const CENTER = 0.0016;
/** Velocity retained per tick. Under 1, so the system loses energy and settles. */
export const DAMP = 0.86;

/** How many ticks the renderer runs before it calls the layout settled. */
export const DEFAULT_TICKS = 320;

/**
 * Deterministic 0..1 hash of a string — FNV-1a, truncated to five decimal digits.
 *
 * This is the reason the whole layout is reproducible, so it is the one function here that must never
 * be "improved": every seed position and every coincidence jitter is a call to it, and changing its
 * mixing changes where every node in every saved graph sits.
 */
export function hash01(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return ((h >>> 0) % 100000) / 100000;
}

/**
 * The seed: a spiral whose angle and radius are both keyed by the node's OWN id plus its position in
 * the array.
 *
 * Keying on the id rather than the index alone is what makes a re-fetch that returns the same nodes
 * return the same picture. The index term (`i * 0.6`, and the radius ramp) is what stops a hash
 * collision from stacking two nodes exactly on top of each other before the simulation has run.
 */
export function seedPositions(nodes: readonly LayoutNodeRef[]): Map<string, LayoutPoint> {
  const out = new Map<string, LayoutPoint>();
  // An empty graph would divide by zero; the loop below never runs in that case, but the floor is
  // stated rather than implied because it is the same `|| 1` the renderer carried.
  const n = nodes.length || 1;
  nodes.forEach((node, i) => {
    const a = hash01(node.id) * Math.PI * 2 + i * 0.6;
    const r = 60 + (i / n) * 320 + hash01(node.id + "r") * 40;
    out.set(node.id, { x: Math.cos(a) * r, y: Math.sin(a) * r });
  });
  return out;
}

/** Every node's edge count, including the self-loops and dangling references the edge list may carry —
 *  it is a display statistic, not a graph-theoretic degree, and the renderer treats it as one. */
function degrees(graph: LayoutGraph): Map<string, number> {
  const deg = new Map<string, number>();
  for (const e of graph.edges) {
    deg.set(e.from, (deg.get(e.from) ?? 0) + 1);
    deg.set(e.to, (deg.get(e.to) ?? 0) + 1);
  }
  return deg;
}

export interface SeedOptions {
  /**
   * Coordinates that OVERRIDE the seed for the nodes they name — a viewer's drags, or the positions a
   * document chose to remember. A pinned node starts there and, if the caller also pins it during
   * stepping, stays there.
   */
  pinned?: ReadonlyMap<string, LayoutPoint>;
  /**
   * Positions carried over from a previous state, so re-fetching a neighbourhood does not reshuffle the
   * nodes that survived. Lower precedence than `pinned`, higher than the seed.
   */
  previous?: ReadonlyMap<string, LayoutPoint>;
}

/** A fresh simulation for `graph`, seeded and at rest. */
export function seedLayout(graph: LayoutGraph, opts: SeedOptions = {}): LayoutState {
  // Lazy, because the live canvas calls this every frame with EVERY node pinned — it is handing over the
  // coordinates its animation reached — and computing a spiral nobody reads is the one avoidable cost on
  // that path.
  let seeded: Map<string, LayoutPoint> | null = null;
  const seedFor = (id: string): LayoutPoint => (seeded ??= seedPositions(graph.nodes)).get(id)!;
  const deg = degrees(graph);
  const nodes: LayoutNodeState[] = [];
  const index = new Map<string, LayoutNodeState>();
  for (const node of graph.nodes) {
    // A duplicate id is one node with one position; the renderer's Map collapsed them the same way.
    if (index.has(node.id)) continue;
    const at = opts.pinned?.get(node.id) ?? opts.previous?.get(node.id) ?? seedFor(node.id);
    const state: LayoutNodeState = {
      id: node.id,
      x: at.x,
      y: at.y,
      vx: 0,
      vy: 0,
      deg: deg.get(node.id) ?? 0,
    };
    nodes.push(state);
    index.set(node.id, state);
  }
  return { nodes, index };
}

export interface StepOptions {
  /**
   * Ids held fixed for this tick.
   *
   * A pinned node is both skipped by the integrator AND returned to rest, which is a deliberate
   * departure from the renderer this came from: there, a dragged node kept ACCUMULATING velocity from
   * the repulsion and spring passes while the integrator skipped it, so it launched itself across the
   * canvas the instant the pointer was released. The drag handler hid that by zeroing the velocity on
   * every pointer move — which is to say the intended semantics were always "a pinned node is at rest",
   * and only the frames between two pointer events disagreed.
   */
  pinned?: ReadonlySet<string>;
}

/**
 * ONE tick, in place.
 *
 * The three passes and their order are the model: all-pairs repulsion, then springs along the edges,
 * then centring, damping and a unit-time Euler integration. Mutating rather than returning a new state
 * is what the animation loop needs (a 300-node tick allocating 300 objects sixty times a second is a
 * garbage-collection problem), and `layoutGraph` is the pure wrapper for everyone else.
 */
export function stepLayout(state: LayoutState, edges: readonly LayoutEdgeRef[], opts: StepOptions = {}): LayoutState {
  const list = state.nodes;
  const pinned = opts.pinned;

  // Repulsion — O(n²), which is what the few-hundred-node, server-compacted views this draws can afford.
  for (let i = 0; i < list.length; i++) {
    const a = list[i]!;
    for (let j = i + 1; j < list.length; j++) {
      const b = list[j]!;
      let dx = a.x - b.x;
      let dy = a.y - b.y;
      let d2 = dx * dx + dy * dy;
      if (d2 < 1) {
        // Two nodes on the same point have no direction to separate along, so the pair's own ids supply
        // one. Asymmetric on purpose — `a.id + b.id` and `b.id + a.id` are different strings — so the
        // offset is a real vector rather than a diagonal.
        dx = (hash01(a.id + b.id) - 0.5) * 2;
        dy = (hash01(b.id + a.id) - 0.5) * 2;
        d2 = dx * dx + dy * dy + 0.01;
      }
      const f = REPULSION / d2;
      const d = Math.sqrt(d2);
      const fx = (dx / d) * f;
      const fy = (dy / d) * f;
      a.vx += fx;
      a.vy += fy;
      b.vx -= fx;
      b.vy -= fy;
    }
  }

  // Springs. An edge naming a node that is not in the view is not an error — a neighbourhood slice is
  // cut somewhere — it simply exerts no force.
  for (const e of edges) {
    const a = state.index.get(e.from);
    const b = state.index.get(e.to);
    if (!a || !b) continue;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const d = Math.sqrt(dx * dx + dy * dy) || 1;
    const f = (d - REST) * SPRING;
    const fx = (dx / d) * f;
    const fy = (dy / d) * f;
    a.vx += fx;
    a.vy += fy;
    b.vx -= fx;
    b.vy -= fy;
  }

  // Centring, damping, integration.
  for (const a of list) {
    if (pinned?.has(a.id)) {
      a.vx = 0;
      a.vy = 0;
      continue;
    }
    a.vx += -a.x * CENTER;
    a.vy += -a.y * CENTER;
    a.vx *= DAMP;
    a.vy *= DAMP;
    a.x += a.vx;
    a.y += a.vy;
  }
  return state;
}

export interface LayoutOptions {
  /** How many ticks to run. A different count is a different — but equally reproducible — picture. */
  ticks?: number;
  /** Coordinates held fixed for the whole run: a viewer's drags, or a document's remembered positions. */
  pinned?: ReadonlyMap<string, LayoutPoint>;
}

/**
 * Seed, then step — the whole layout as one call, and the function the headless path uses.
 *
 * Pinning EVERY node makes this the identity on those coordinates, which is not a special case in the
 * code and is the reason the same door serves two callers: a saved view that remembers where its nodes
 * are and a live canvas handing over the state its animation reached both arrive as a full pin map.
 */
export function layoutGraph(graph: LayoutGraph, opts: LayoutOptions = {}): LayoutState {
  const state = seedLayout(graph, { pinned: opts.pinned });
  const ticks = opts.ticks ?? DEFAULT_TICKS;
  const pinned = opts.pinned ? new Set(opts.pinned.keys()) : undefined;
  // Nothing can move, so there is nothing to compute. A fully pinned 300-node graph would otherwise pay
  // 320 × 45,000 pair evaluations to arrive back at the coordinates it was handed.
  if (pinned && pinned.size >= state.nodes.length) return state;
  for (let t = 0; t < ticks; t++) stepLayout(state, graph.edges, { pinned });
  return state;
}

/** The positions out of a state, in the shape `layoutGraph`'s `pinned` takes — so a run's result can be
 *  fed straight back in as pins, which is exactly what the live canvas does every frame. */
export function positionsOf(state: LayoutState): Map<string, LayoutPoint> {
  const out = new Map<string, LayoutPoint>();
  for (const n of state.nodes) out.set(n.id, { x: n.x, y: n.y });
  return out;
}
