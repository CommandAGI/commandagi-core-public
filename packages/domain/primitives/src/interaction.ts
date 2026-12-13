/**
 * The **interaction stream** — a human's *deixis* over a surface, modeled as a tailable structured
 * channel. It is the INPUT DUAL of `display` (docs/architecture/platform/SERVERLESS_OS.md §2g): where `display.jsonl`
 * is the agent drawing onto a human's screen (`out`), an interaction stream is the human *pointing onto
 * the agent's attention* (`in`).
 *
 * Whenever a human opens ANY surface in the UI — a document, a computer screen, a camera feed, a running
 * code preview — the client emits an `interaction` channel: a JSONL log of pointer / selection / viewport
 * / **mark** events over that surface. An agent tails it to gain the SAME "this / that / here" awareness
 * the human has, grounded in coordinates it can *join against the surface's own content*.
 *
 * Two anchor spaces, ONE event schema (the load-bearing design choice):
 *   • `frame`  — normalized 0..1 of the media frame. The SAME space as the co-temporal `structure`
 *                secondary (docs/architecture/platform/SERVERLESS_OS.md §2a), so a timestamp join
 *                (`interaction.jsonl` ⋈ `screen.structure.jsonl`) resolves "the element under the cursor."
 *   • `model`  — a doc-space anchor (op-graph node id / cell / text offset / bbox). The editor is the
 *                projection; anchors live in the MODEL (`@commandagi/document` graph = source of truth), so they
 *                survive re-layout, scroll, and zoom.
 *
 * Voice couples by timestamp, not by a new pipe: the human's speech already streams as `audio` + derived
 * `transcript`; interaction is the pointing track alongside it, and a `mark` is the explicit "look here"
 * beacon a spoken command anchors to. "Comment with my voice while pointing with my mouse" is
 * `transcript ⋈ interaction` over the surface — the deixis resolver §2g describes.
 *
 * ── Every `ts` here is a TICK ON A NAMED CLOCK ────────────────────────────────────────────────────
 *
 * An event's `ts` is microseconds on the clock of whoever emitted it — a browser's, a host's — and it is
 * meaningless without that clock. It becomes joinable only after the AgentThread DO maps the batch onto
 * the thread clock at ingest, charging the measured correspondence's uncertainty as it does
 * (`./clock.ts`). The resolver below therefore takes {@link DeixisTrack} envelopes rather than bare
 * arrays, and REFUSES rather than answering when the doubt it was handed is wider than the window it was
 * asked to join within.
 *
 * That refusal is the point. This resolver previously took three bare arrays of numbers, assumed they
 * shared a clock, and joined them inside a ±1500 ms default window. They did not share a clock: the
 * interaction `ts` came from the viewer's `Date.now()`, the structure and transcript times from
 * producers with unstated origins. A viewer whose wall clock was three seconds off resolved
 * "make it more like THIS" to whatever had been under the cursor three seconds earlier — with no error,
 * no warning, and a fully-populated result. A wrong answer presented as a right one is the worst
 * failure this system can produce, and it is the failure the clock plane exists to convert into a loud one.
 *
 * Co-presence is symmetric: one interaction channel per surface, each frame tagged `actor` — a
 * multi-cursor log. The agent is just another actor; it may WRITE a `mark` back to point something out,
 * which compiles onto the surface's `display` overlay. `interaction` (in) + `display` (out) are the two
 * directions of ONE shared-cursor space between human and agent.
 */
import { z } from "zod";
import { lazySchema } from "./lazy-schema.js";
import {
  TB_MICROS,
  assertSameClock,
  clockKey,
  formatTimebase,
  timebaseEquals,
  type ClockRef,
  type Timebase,
} from "@commandagi/time";

/** The channel id a viewed surface exposes for the human's pointing track — the `in` dual of `display`. */
export const INTERACTION_CHANNEL = "interaction";

/**
 * The ring/secondary channel id a base media channel's interaction stream lives under — `screen` →
 * `screen.interaction`. The client publishes to it, the DO accumulates it under that key, and cagi-fs
 * lists/resolves it as the `<base>.interaction.jsonl / .latest.json` secondary (docs/architecture/platform/SERVERLESS_OS.md
 * §2a/§2g). One helper so the web, the DO, and the VFS never disagree on the suffix.
 */
export const INTERACTION_SUFFIX = ".interaction";
export function interactionChannel(baseChannel: string): string {
  return `${baseChannel}${INTERACTION_SUFFIX}`;
}
/** The base channel of an interaction ring id (`screen.interaction` → `screen`); null if not one. */
export function interactionBaseChannel(channelId: string): string | null {
  return channelId.endsWith(INTERACTION_SUFFIX)
    ? channelId.slice(0, -INTERACTION_SUFFIX.length)
    : null;
}

/** Max events a single surface's interaction log retains before the oldest are dropped (bounded ring). */
export const INTERACTION_MAX_EVENTS = 5_000;

/**
 * Where a pointer/selection sits, in the surface's OWN coordinate frame.
 *   • `frame` — {x,y[,w,h]} normalized 0..1 of the media frame (screen/camera/tab/window/preview). Joins
 *     against the co-temporal `structure` frame to name what's there.
 *   • `model` — a doc-space anchor into an editor's op-graph projection: a `node` id, a `path` (e.g. a
 *     sheet cell `Sheet1!B4` or a JSON pointer), a text `offset`/`range`, and/or a `bbox`. Survives
 *     re-layout because it addresses the MODEL, not pixels.
 */
export const InteractionAnchor = lazySchema(() => z.discriminatedUnion("space", [
  z.object({
    space: z.literal("frame"),
    x: z.number(), // normalized 0..1 of the frame width
    y: z.number(), // normalized 0..1 of the frame height
    w: z.number().optional(), // normalized width  (for a region: select / viewport)
    h: z.number().optional(), // normalized height (for a region: select / viewport)
    /**
     * A LASSO — the normalized polygon the human drew around what they mean ("I don't like THIS
     * [circling a component]"). When present, `x,y,w,h` carry its bounding box, so a consumer that only
     * understands boxes still works; the resolver prefers the polygon for an exact hit-test.
     */
    path: z.array(z.tuple([z.number(), z.number()])).optional(),
  }),
  z.object({
    space: z.literal("model"),
    node: z.string().optional(), // op-graph node id the anchor is over (`@commandagi/document` graph truth)
    path: z.string().optional(), // a domain address — sheet cell, JSON pointer, DOM selector, …
    offset: z.number().optional(), // a text caret offset within `node`/`path`
    range: z.tuple([z.number(), z.number()]).optional(), // a text selection [start,end]
    bbox: z.tuple([z.number(), z.number(), z.number(), z.number()]).optional(), // [x,y,w,h] in doc units
  }),
]));
export type InteractionAnchor = z.infer<typeof InteractionAnchor>;

/**
 * A **model target** — a thing in the surface's own domain that a gesture resolved to, reported by the
 * surface itself. When a human lassos a region of an EDITOR, the editor knows far better than any pixel
 * hit-test what was enclosed (this op-graph node, that cell range), so it attaches the answer to the
 * gesture. An agent prefers these over structure hit-testing: they name things it can actually act on.
 */
export const InteractionTarget = lazySchema(() => z.object({
  /** The op-graph node id (`@commandagi/document` graph truth) — the primary handle an agent acts on. */
  node: z.string().optional(),
  /** A domain address when there's no node id — a sheet range (`Sheet1!B4:D9`), a layer, a part ref. */
  path: z.string().optional(),
  /** Human label for the thing ("Sphere", "Header card", "B4:D9"). */
  label: z.string().optional(),
  /** The domain type/concept of the target (a node type, "cell-range", "shape", …). */
  kind: z.string().optional(),
}));
export type InteractionTarget = z.infer<typeof InteractionTarget>;

/**
 * The event vocabulary of a pointing track — a discriminated union on `t`, one shape for every surface.
 *
 * **`ts` is MICROSECONDS ON THE EMITTER'S CLOCK**, not a wall-clock millisecond and not a server time.
 * A viewer stamps its batch off its own monotonic source and declares that clock alongside the batch
 * (`ClientMessage.interaction`); the DO maps the whole batch onto the thread clock at ingest, preserving
 * the RELATIVE spacing inside it. That last part is load-bearing: overwriting each event's `ts` with the
 * batch's arrival time — which is what the server used to do — collapses every pointer move in a 250 ms
 * decimation batch onto a single instant, destroying exactly the sub-gesture timing a deixis join reads.
 */
export const InteractionEvent = lazySchema(() => z.discriminatedUnion("t", [
  /** Pointer moved to `at` (the high-frequency track; the DO decimates before persisting). */
  z.object({
    t: z.literal("move"),
    ts: z.number(),
    actor: z.string().optional(),
    at: InteractionAnchor,
  }),
  /** Pointer is dwelling over `at` (a settled hover the human is likely referring to). */
  z.object({
    t: z.literal("hover"),
    ts: z.number(),
    actor: z.string().optional(),
    at: InteractionAnchor,
  }),
  /** A press / release / click at `at`. `button` 0=primary. */
  z.object({
    t: z.enum(["down", "up", "click", "dblclick"]),
    ts: z.number(),
    actor: z.string().optional(),
    at: InteractionAnchor,
    button: z.number().optional(),
  }),
  /** A text/region selection or a LASSO — `at` carries the `range`/`bbox`/`path`. `targets` is the
   *  surface's own answer for what got enclosed (an editor resolves its nodes; a raw frame won't). */
  z.object({
    t: z.literal("select"),
    ts: z.number(),
    actor: z.string().optional(),
    at: InteractionAnchor,
    targets: z.array(InteractionTarget).max(64).optional(),
  }),
  /** What's currently VISIBLE on the surface — scroll/zoom/pan. `at` is the visible region (w/h set). */
  z.object({
    t: z.literal("viewport"),
    ts: z.number(),
    actor: z.string().optional(),
    at: InteractionAnchor,
  }),
  /**
   * An EXPLICIT "look here" beacon — the deixis anchor a spoken command binds to. `label` is optional
   * human text; `voiceRef` correlates to a `transcript` segment (so `mark ⋈ transcript` fuses point+speech).
   */
  z.object({
    t: z.literal("mark"),
    ts: z.number(),
    actor: z.string().optional(),
    at: InteractionAnchor,
    label: z.string().optional(),
    voiceRef: z.string().optional(), // a transcript segment id / timestamp this mark is spoken alongside
    /** What the surface itself says is under this point (an editor resolves its own node). */
    targets: z.array(InteractionTarget).max(64).optional(),
  }),
  /** The actor started / stopped co-viewing this surface (focus in/out) — brackets a session's frames. */
  z.object({ t: z.enum(["enter", "leave"]), ts: z.number(), actor: z.string().optional() }),
]));
export type InteractionEvent = z.infer<typeof InteractionEvent>;

/**
 * The reduced UNIT state (`interaction.latest.json`) — the latest pointer + selection + viewport per
 * actor. "Where is everyone looking right now" without replaying the log; the dual of `DisplayState`.
 */
export interface InteractionState {
  /** Per-actor latest cursor position (last `move`/`hover`/`down`). */
  cursors: Record<string, { at: InteractionAnchor; ts: number }>;
  /** Per-actor latest selection, if any. */
  selections: Record<string, { at: InteractionAnchor; ts: number }>;
  /** Per-actor latest visible viewport, if reported. */
  viewports: Record<string, { at: InteractionAnchor; ts: number }>;
  /** The most-recent explicit marks (bounded), newest last. */
  marks: { at: InteractionAnchor; ts: number; actor?: string; label?: string; voiceRef?: string }[];
}

// ─── The deixis resolver — interaction ⋈ structure ⋈ transcript ────────────────

/**
 * ONE input track to the resolver, with the clock it is on and the doubt already charged against it.
 *
 * The envelope is not ceremony. A join is an assertion that three numbers taken by three different
 * machines refer to the same moment, and the only thing that makes that assertion checkable is carrying
 * the clock each number is on and how far it might be out. Passing bare arrays is what let the previous
 * version compare a browser's wall clock against a host's and report a confident answer.
 */
export interface DeixisTrack<T> {
  /** The clock every `ts`/`at` in `items` is on. All tracks in one query must agree. */
  clock: ClockRef;
  /** The unit those ticks are counted in. All tracks in one query must agree — see {@link resolveDeixis}. */
  timebase: Timebase;
  /**
   * Half-width, in `timebase` ticks, of the doubt already accumulated placing this track on `clock`.
   *
   * `0` for a track produced on the query clock itself (a viewer's own events resolved locally, a host's
   * own structure log). Non-zero for anything the hub mapped across a measured correspondence. It is
   * summed across tracks and checked against the join window before any hit-test runs.
   */
  uncertainty: number;
  /** The track's contents, in time order. */
  items: T[];
}

/** Build a {@link DeixisTrack} on a given clock with no mapping doubt — the same-clock case. */
export function localTrack<T>(
  clock: ClockRef,
  items: T[],
  timebase: Timebase = TB_MICROS,
): DeixisTrack<T> {
  return { clock, timebase, uncertainty: 0, items };
}

/**
 * Raised when the tracks handed to the resolver cannot support the join that was asked for.
 *
 * Two causes, both of which used to produce a confident wrong answer instead:
 *  • the tracks are on different clocks (or different units), so their numbers were never comparable;
 *  • the accumulated clock uncertainty is as wide as, or wider than, the join window — meaning the
 *    resolver cannot tell which side of the query any event actually falls on, so every candidate it
 *    could return is equally (un)supported by the evidence.
 */
export class DeixisUnresolvableError extends Error {
  constructor(
    message: string,
    readonly detail: { uncertainty?: number; window?: number; clocks?: string[] } = {},
  ) {
    super(message);
    this.name = "DeixisUnresolvableError";
  }
}

/** A structure element to hit-test against (a subset of `SceneGraphElement` — normalized 0..1 bbox). */
export interface DeixisElement {
  id?: string;
  concept?: string;
  label?: string;
  bbox: [number, number, number, number]; // [x, y, w, h] normalized 0..1, frame space
}
/** One structure snapshot at a time — the `<ch>.structure.jsonl` frame shape, minimized. */
export interface DeixisStructureFrame {
  at: number;
  elements: DeixisElement[];
}
/** One transcript segment at a time — the `transcript` channel's frame shape, minimized. */
export interface DeixisTranscriptSeg {
  at: number;
  text: string;
}
/** What the human was pointing at, at a moment — the resolved referent. */
export interface DeixisReferent {
  /** The query time this referent is for (ms). */
  at: number;
  /** The cursor position (frame space) at that time; null for a model-anchored or absent pointer. */
  point: { x: number; y: number } | null;
  /**
   * How the referent was picked. `point` — hit-test under the cursor (a tap/mark); the most specific
   * (SMALLEST) element wins. `region` — the human LASSOED an area (circled it); the thing they drew
   * around wins (the LARGEST substantially-enclosed element).
   */
  mode: "point" | "region";
  /** The lasso that selected these candidates (bbox + the drawn polygon), when `mode` is `region`. */
  region?: { bbox: [number, number, number, number]; path?: [number, number][] };
  /**
   * The surface's OWN answer for what the gesture hit — op-graph nodes / domain addresses reported by an
   * editor (see {@link InteractionTarget}). **Prefer these over `element`/`candidates`**: they name things
   * the agent can act on directly, rather than a pixel region. Empty on a surface that can't self-resolve
   * (a raw screen/camera frame), where the structure hit-test below is the answer.
   */
  targets: InteractionTarget[];
  /** The single best referent from the STRUCTURE hit-test. Null if nothing matched. */
  element: DeixisElement | null;
  /** Every matching element — `point`: smallest → largest; `region`: largest → smallest. */
  candidates: DeixisElement[];
  /** The transcript text spoken around `at` (± the window), if a transcript was supplied. */
  spoken?: string;
  /**
   * The clock `at` is on, and the half-width of the doubt attached to it, in that clock's ticks.
   *
   * Reported on EVERY referent, including the exact ones, because "how sure are we that this is the
   * element they meant" is a question every consumer of a deixis result has and none of them could
   * previously ask. A referent resolved from a viewer's own local events carries `0`; one resolved
   * across a measured cross-embodiment correspondence carries what that correspondence was worth.
   */
  clock: ClockRef;
  /** Half-width of the doubt on `at`, in the query timebase's ticks. */
  uncertainty: number;
}

const AREA = (b: [number, number, number, number]) => Math.max(0, b[2]) * Math.max(0, b[3]);
const CONTAINS = (b: [number, number, number, number], x: number, y: number) =>
  x >= b[0] && x <= b[0] + b[2] && y >= b[1] && y <= b[1] + b[3];

/** Fraction of `el` covered by `region` (0..1) — how enclosed the element is by the lasso's box. */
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
  const a = AREA(el);
  return a > 0 ? (ix * iy) / a : 0;
}

/** Ray-casting point-in-polygon over a normalized lasso path. */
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

/** The bounding box of a lasso path. */
function pathBBox(path: [number, number][]): [number, number, number, number] {
  const xs = path.map((p) => p[0]);
  const ys = path.map((p) => p[1]);
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return [x, y, Math.max(...xs) - x, Math.max(...ys) - y];
}

/** How much of an element must fall inside a lasso before we call it "circled". */
const REGION_COVERAGE = 0.6;

/** The frame-space (x,y) of an event, or null when it carries a model anchor / no anchor. */
function framePoint(e: InteractionEvent): { x: number; y: number } | null {
  if ("at" in e && e.at && e.at.space === "frame") return { x: e.at.x, y: e.at.y };
  return null;
}

/**
 * The default join window: 1.5 seconds, in MICROSECONDS.
 *
 * Chosen for what it is measuring — how far a spoken referring phrase can sit from the gesture it
 * refers to. It is a bound on human behaviour, not on machine timing, which is precisely why the clock
 * uncertainty must be checked against it rather than quietly consuming it: a correspondence worth
 * ±2 seconds does not make the human slower, it makes the join meaningless.
 */
export const DEIXIS_WINDOW_US = 1_500_000;

/** The three tracks a deixis query joins. `transcript` is optional; the other two are the query. */
export interface DeixisInputs {
  /** The pointing track — where the cursor was, and where the explicit marks are. */
  interaction: DeixisTrack<InteractionEvent>;
  /** The scene track — what was on the surface, so a point can be named. */
  structure: DeixisTrack<DeixisStructureFrame>;
  /** The speech track — what was being said around the gesture. */
  transcript?: DeixisTrack<DeixisTranscriptSeg>;
}

/**
 * Check that these tracks can be joined at all, and return the total doubt the join carries.
 *
 * Runs BEFORE any hit-testing, because a hit-test over incomparable inputs produces a result that looks
 * exactly like a correct one. Two rules, both loud:
 *   1. every track is on the same clock and the same unit — otherwise their numbers were never
 *      comparable and no window can make them so;
 *   2. the summed uncertainty is strictly less than the window — otherwise the resolver cannot place any
 *      event on one side of the query or the other, and every candidate it could return is equally
 *      unsupported.
 */
function checkJoinable(inputs: DeixisInputs, windowTicks: number): number {
  const tracks: [string, DeixisTrack<unknown>][] = [
    ["interaction", inputs.interaction],
    ["structure", inputs.structure],
    ...(inputs.transcript
      ? ([["transcript", inputs.transcript]] as [string, DeixisTrack<unknown>][])
      : []),
  ];
  const base = tracks[0]![1];
  for (const [name, track] of tracks.slice(1)) {
    assertSameClock(base.clock, track.clock, `resolveDeixis (interaction vs ${name})`);
    if (!timebaseEquals(base.timebase, track.timebase)) {
      throw new DeixisUnresolvableError(
        `deixis: the interaction track counts in ${formatTimebase(base.timebase)} and the ${name} track in ` +
          `${formatTimebase(track.timebase)}. Rescale them to one unit before joining — doing it inside the ` +
          `join would round silently at the exact place the answer is decided.`,
        {
          clocks: tracks.map(([n, t]) => `${n}:${formatTimebase(t.timebase)}@${clockKey(t.clock)}`),
        },
      );
    }
  }
  const uncertainty = tracks.reduce((sum, [, t]) => sum + Math.max(0, t.uncertainty), 0);
  if (uncertainty >= windowTicks) {
    throw new DeixisUnresolvableError(
      `deixis: the clock correspondences behind these tracks are uncertain to ±${uncertainty} ticks, which is ` +
        `not narrower than the ${windowTicks}-tick join window. Inside that window every candidate is equally ` +
        `supported, so there is no referent to report. Re-sync the peers, or ask over a wider window and ` +
        `accept a coarser answer.`,
      {
        uncertainty,
        window: windowTicks,
        clocks: tracks.map(([n, t]) => `${n}:±${t.uncertainty}`),
      },
    );
  }
  return uncertainty;
}

/**
 * **The deixis resolver** — "what was the human pointing at, at time `at`?" (docs/architecture/platform/SERVERLESS_OS.md
 * §2g). Joins the three co-temporal streams by timestamp: the interaction log gives the cursor position,
 * the structure log gives what's on the surface there, and the transcript gives what was being said. The
 * union of "point + scene + speech" is the referent an agent resolves "this / that / here" against.
 *
 * Every track arrives as a {@link DeixisTrack} carrying its clock and its accumulated doubt, and the join
 * is REFUSED ({@link DeixisUnresolvableError}) rather than approximated when those tracks were never
 * comparable or when the doubt is wider than the window. See {@link checkJoinable}.
 *
 * `at` defaults to the most recent attention event (`mark`/`select`), else the latest pointer event. The
 * reference anchor is the latest frame-anchored event at/before `at`; the scene is the latest structure
 * frame at/before `at`; `spoken` is the transcript within ±`window` ticks of `at`. Two resolution modes,
 * chosen by the anchor the human actually produced:
 *
 *   • **point** (a tap / `mark`) — the referent is the SMALLEST element containing the cursor: the most
 *     specific thing under the finger.
 *   • **region** (a LASSO — "I don't like THIS *[circling a component]*") — the referent is the LARGEST
 *     element substantially enclosed by the drawn polygon: the thing they drew *around*, not the stray
 *     child their stroke happened to cross. Enclosure is {@link REGION_COVERAGE} of the element's area
 *     inside the lasso's box, and (when a polygon is present) its center inside the polygon itself.
 */
export function resolveDeixis(
  inputs: DeixisInputs,
  opts: {
    at?: number;
    /** Join half-width, in the tracks' timebase ticks. Defaults to {@link DEIXIS_WINDOW_US}. */
    window?: number;
    /** Pin the reference anchor instead of searching for it — used when resolving a SPECIFIC event, so a
     *  `move` sharing the same tick can't out-rank that event's own lasso/point anchor. */
    anchor?: Extract<InteractionAnchor, { space: "frame" }>;
    /** Pin the gesture's self-reported model targets (same reason as `anchor`). */
    targets?: InteractionTarget[];
  } = {},
): DeixisReferent {
  const window = opts.window ?? DEIXIS_WINDOW_US;
  const uncertainty = checkJoinable(inputs, window);
  const clock = inputs.interaction.clock;
  const events = inputs.interaction.items;
  const structure = inputs.structure.items;
  const transcript = inputs.transcript?.items;
  const isAttention = (e: InteractionEvent) => e.t === "mark" || e.t === "select";
  // Default query time: the last attention event (mark/select), else the last pointer-bearing event.
  let at = opts.at;
  if (at == null) {
    for (let i = events.length - 1; i >= 0; i--) {
      if (isAttention(events[i]!)) {
        at = events[i]!.ts;
        break;
      }
    }
    if (at == null)
      for (let i = events.length - 1; i >= 0; i--) {
        if (framePoint(events[i]!)) {
          at = events[i]!.ts;
          break;
        }
      }
    at ??= 0;
  }
  // The reference ANCHOR: the latest frame-space anchor at/before `at`. It decides the mode — an anchor
  // carrying a lasso path (or a w/h region) means the human circled an area rather than pointing at a spot.
  let anchor: Extract<InteractionAnchor, { space: "frame" }> | null = opts.anchor ?? null;
  let targets: InteractionTarget[] = opts.targets ?? [];
  if (!anchor) {
    for (let i = events.length - 1; i >= 0; i--) {
      const e = events[i]!;
      if (e.ts > at) continue;
      if ("at" in e && e.at && e.at.space === "frame") {
        anchor = e.at;
        if (!opts.targets && "targets" in e && e.targets?.length) targets = e.targets;
        break;
      }
    }
  }
  const point = anchor ? { x: anchor.x, y: anchor.y } : null;
  const hasRegion = !!anchor && (!!anchor.path?.length || (!!anchor.w && !!anchor.h));
  const mode: "point" | "region" = hasRegion ? "region" : "point";
  const region =
    !anchor || !hasRegion
      ? undefined
      : {
          bbox: (anchor.path?.length
            ? pathBBox(anchor.path as [number, number][])
            : [anchor.x, anchor.y, anchor.w!, anchor.h!]) as [number, number, number, number],
          ...(anchor.path?.length ? { path: anchor.path as [number, number][] } : {}),
        };
  // Scene: the latest structure frame at/before `at`. A frame from AFTER the gesture is admitted only
  // within the window, and only when nothing earlier exists — reading the future is a last resort and
  // never a preference, because a surface that changed in response to the gesture would otherwise be
  // reported as the surface the gesture was aimed at.
  let frame: DeixisStructureFrame | null = null;
  for (let i = structure.length - 1; i >= 0; i--) {
    if (structure[i]!.at <= at) {
      frame = structure[i]!;
      break;
    }
  }
  if (!frame && structure.length) {
    const near = structure.find((f) => Math.abs(f.at - at!) <= window);
    frame = near ?? null;
  }
  let candidates: DeixisElement[] = [];
  if (frame && region) {
    // LASSO: elements substantially enclosed by the drawn area — LARGEST first (what they circled).
    candidates = frame.elements
      .filter((el) => {
        if (coverage(el.bbox, region.bbox) < REGION_COVERAGE) return false;
        if (!region.path) return true;
        const cx = el.bbox[0] + el.bbox[2] / 2;
        const cy = el.bbox[1] + el.bbox[3] / 2;
        return inPolygon(region.path, cx, cy);
      })
      .sort((a, b) => AREA(b.bbox) - AREA(a.bbox));
  } else if (frame && point) {
    // POINT: elements under the cursor — SMALLEST first (most specific).
    candidates = frame.elements
      .filter((el) => CONTAINS(el.bbox, point.x, point.y))
      .sort((a, b) => AREA(a.bbox) - AREA(b.bbox));
  }
  // Speech around `at` — a span, not a segment: "what was being said around then" is several words.
  let spoken: string | undefined;
  if (transcript?.length) {
    const words = transcript.filter((s) => Math.abs(s.at - at!) <= window).map((s) => s.text);
    if (words.length) spoken = words.join(" ").trim();
  }
  return {
    at,
    point,
    mode,
    ...(region ? { region } : {}),
    targets,
    element: candidates[0] ?? null,
    candidates,
    spoken,
    clock,
    uncertainty,
  };
}

/**
 * Resolve EVERY explicit `mark` in the log to its referent — the "here are the things the human pointed
 * out" list an agent reads (each mark's optional `label`/`voiceRef` rides along on the frame's own text).
 */
export function resolveMarks(
  inputs: DeixisInputs,
  opts: { window?: number } = {},
): DeixisReferent[] {
  return inputs.interaction.items
    .filter((e) => e.t === "mark" || e.t === "select")
    .map((m) =>
      resolveDeixis(inputs, {
        ...opts,
        at: m.ts,
        // Pin this event's OWN anchor so its lasso/point wins over any same-tick `move`.
        ...("at" in m && m.at?.space === "frame" ? { anchor: m.at } : {}),
        ...("targets" in m && m.targets?.length ? { targets: m.targets } : {}),
      }),
    );
}

/** Fold an interaction log into its current {@link InteractionState} (the `.latest.json` reduction). */
export function reduceInteraction(events: InteractionEvent[], maxMarks = 32): InteractionState {
  const state: InteractionState = { cursors: {}, selections: {}, viewports: {}, marks: [] };
  for (const e of events) {
    const actor = ("actor" in e && e.actor) || "anon";
    switch (e.t) {
      case "move":
      case "hover":
      case "down":
      case "up":
      case "click":
      case "dblclick":
        state.cursors[actor] = { at: e.at, ts: e.ts };
        break;
      case "select":
        state.selections[actor] = { at: e.at, ts: e.ts };
        break;
      case "viewport":
        state.viewports[actor] = { at: e.at, ts: e.ts };
        break;
      case "mark":
        state.marks.push({
          at: e.at,
          ts: e.ts,
          actor: e.actor,
          label: e.label,
          voiceRef: e.voiceRef,
        });
        if (state.marks.length > maxMarks) state.marks.shift();
        break;
      case "enter":
        break;
      case "leave":
        delete state.cursors[actor];
        delete state.selections[actor];
        break;
    }
  }
  return state;
}
