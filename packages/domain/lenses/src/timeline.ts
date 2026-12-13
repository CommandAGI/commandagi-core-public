/**
 * The TIMELINE lens as a `Scene2D` — dated events as dots on an axis, labels alternating above and
 * below so they cannot collide, and optional causal links as arcs with an arrowhead.
 *
 * Two things move here that could not move before. The DATE PARSING and the chronological ordering are
 * document semantics, not view code, so a headless consumer can now ask "what order are these events
 * in" without a browser. And the arrowhead stops being an SVG `<marker>`: markers are an SVG-only
 * feature, so a scene draws the triangle itself and every backend gets the same arrow.
 */

import { emptyScene, group, pathNode, type Scene2D, type SceneNode } from "@commandagi/2d-core/2d/scene";
import { pathFromEllipse, type Vec2 } from "@commandagi/2d-core/2d/geometry";
import { clipChars, label, line, markedIndices, paint, quadSegment, trianglePath } from "./internal.js";
import type { LensCompileInput } from "./contract.js";

export interface TimelineEvent {
  id: string;
  /** Epoch ms, or null when the date could not be read at all (the event still shows, undated). */
  ts: number | null;
  /** The date exactly as written, so a bare year can be shown as a bare year. */
  raw: string;
  label: string;
  note?: string;
}

export interface TimelineData {
  events: TimelineEvent[];
  /** Causal links, as index pairs into `events` AFTER chronological ordering. */
  links: [number, number][];
}

const PAD_X = 24;
/** Horizontal room one event's label needs; the content box grows until every event has it. */
const MIN_GAP = 96;
/** …but once placed by DATE, two events may still crowd; this is the floor they are pushed apart to. */
const MIN_SEPARATION = 44;
export const DEFAULT_HEIGHT = 200;
const EVENT_LABEL = { sizePx: 11 } as const;
const DATE_LABEL = { sizePx: 9 } as const;

/** A date as epoch ms: an ISO string, anything `Date.parse` knows, or a bare number (a year). */
export function parseEventDate(x: unknown): number | null {
  if (typeof x === "number" && Number.isFinite(x)) return x;
  if (typeof x === "string") {
    const t = Date.parse(x);
    if (Number.isFinite(t)) return t;
    const n = Number(x);
    if (Number.isFinite(n)) return n;
  }
  return null;
}

/**
 * Read the several shapes callers actually send.
 *
 * Verbatim from the renderer this replaces: events from `events`/`items`/`points` or a bare array, the
 * date from `date`/`t`/`when`/`time`/`year`, the label from `label`/`title`/`name`, the note from
 * `note`/`description`, and links from `links`/`causal`/`chain` with `from`/`source`/`s` and
 * `to`/`target`/`t`.
 *
 * KNOWN QUIRK, preserved deliberately: when every event is dated the list is REORDERED chronologically,
 * and a link that names its endpoints by NUMBER is resolved against that reordered list rather than
 * against the input array — so `{from: 0}` means "the earliest event", not "the first one written".
 * Changing it would silently re-point the links in every saved `.vizx` that uses numeric refs, so it
 * stays, and callers that mean a specific event should name it by `id`.
 */
export function parseTimeline(data: unknown): TimelineData | null {
  if (!data || typeof data !== "object") return null;
  const d = data as Record<string, unknown>;
  const raw = (Array.isArray(data) ? data : (d.events ?? d.items ?? d.points)) as unknown;
  if (!Array.isArray(raw) || raw.length === 0) return null;
  const events: TimelineEvent[] = [];
  raw.forEach((item, i) => {
    if (!item || typeof item !== "object") return;
    const o = item as Record<string, unknown>;
    const rawDate = o.date ?? o.t ?? o.when ?? o.time ?? o.year;
    events.push({
      id: o.id != null ? String(o.id) : String(i),
      ts: parseEventDate(rawDate),
      raw: rawDate != null ? String(rawDate) : "",
      label: String(o.label ?? o.title ?? o.name ?? (o.id != null ? String(o.id) : String(i))),
      note: o.note != null ? String(o.note) : o.description != null ? String(o.description) : undefined,
    });
  });
  if (events.length === 0) return null;

  const order = events.map((_, i) => i);
  if (events.every((e) => e.ts != null)) order.sort((a, b) => events[a]!.ts! - events[b]!.ts!);
  const ordered = order.map((i) => events[i]!);
  const remap = new Map<string, number>();
  ordered.forEach((e, i) => remap.set(e.id, i));

  const rawLinks = (d.links ?? d.causal ?? d.chain) as unknown;
  const links: [number, number][] = [];
  if (Array.isArray(rawLinks)) {
    for (const l of rawLinks) {
      if (!l || typeof l !== "object") continue;
      const o = l as Record<string, unknown>;
      const resolve = (r: unknown): number | undefined => {
        if (r == null) return undefined;
        if (typeof r === "number" && order[r] != null) {
          const ev = events[order[r]!];
          return ev ? remap.get(ev.id) : undefined;
        }
        return remap.get(String(r));
      };
      const a = resolve(o.from ?? o.source ?? o.s);
      const b = resolve(o.to ?? o.target ?? o.t);
      if (a != null && b != null && a !== b) links.push([a, b]);
    }
  }
  return { events: ordered, links };
}

/** How wide the drawing has to be for every event to get its label room. Never narrower than the
 *  viewport, so a short timeline still fills the box and a long one scrolls inside it. */
export function timelineContentWidth(count: number, viewportWidth: number): number {
  return Math.max(viewportWidth, PAD_X * 2 + (count - 1) * MIN_GAP + MIN_GAP);
}

/**
 * The x of every event.
 *
 * Dated events are placed PROPORTIONALLY along the span, which is the whole point of a time axis — two
 * events a decade apart must not look like two events a day apart. They are then pushed apart to
 * {@link MIN_SEPARATION} where the proportional placement would overlap them, which trades a little
 * positional truth for legibility and is the renderer's existing behaviour. Undated events (or a mixed
 * set) fall back to even spacing.
 */
export function timelinePositions(events: readonly TimelineEvent[], contentWidth: number): number[] {
  const n = events.length;
  const span = contentWidth - PAD_X * 2;
  if (n === 1) return [PAD_X + span / 2];
  if (events.every((e) => e.ts != null)) {
    const min = Math.min(...events.map((e) => e.ts!));
    const max = Math.max(...events.map((e) => e.ts!));
    const range = max - min || 1;
    const xs = events.map((e) => PAD_X + ((e.ts! - min) / range) * span);
    for (let i = 1; i < n; i++) {
      const prev = xs[i - 1]!;
      if (xs[i]! - prev < MIN_SEPARATION) xs[i] = prev + MIN_SEPARATION;
    }
    return xs;
  }
  return events.map((_, i) => PAD_X + (i / (n - 1)) * span);
}

/** The date as it should read on the axis: a bare year stays a bare year, anything else is its day. */
export function shortDate(e: TimelineEvent): string {
  if (e.ts != null) {
    const d = new Date(e.ts);
    if (!Number.isNaN(d.getTime())) {
      if (/^\d{4}$/.test(e.raw.trim())) return e.raw.trim();
      return d.toISOString().slice(0, 10);
    }
  }
  return e.raw.length > 12 ? e.raw.slice(0, 12) : e.raw;
}

/**
 * The arrowhead that used to be `<marker id="tl-arrow" refX=5 refY=3 orient=auto>` on a 6×6 triangle.
 *
 * An SVG marker is placed with its `refX`/`refY` on the path's end point and rotated to the end
 * tangent; reproducing that explicitly is what makes the arrow survive rasterization.
 */
function arrowAt(tip: Vec2, angle: number): ReturnType<typeof trianglePath> {
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const at = (mx: number, my: number): Vec2 => ({
    x: tip.x + (mx - 5) * cos - (my - 3) * sin,
    y: tip.y + (mx - 5) * sin + (my - 3) * cos,
  });
  return trianglePath(at(0, 0), at(6, 3), at(0, 6));
}

export function compileTimelineScene(input: LensCompileInput): Scene2D | null {
  const parsed = parseTimeline(input.data);
  if (!parsed) return null;
  const { width: contentW, height: h } = input.extent;
  if (!(contentW > PAD_X * 2) || !(h > 0)) return null;

  const pal = input.palette;
  const { events, links } = parsed;
  const xs = timelinePositions(events, contentW);
  const axisY = h / 2;
  const { hover, highlighted } = markedIndices(input.interaction);

  const scene = emptyScene({ x: 0, y: 0, width: contentW, height: h });
  const nodes: SceneNode[] = [
    pathNode("axis", line({ x: 8, y: axisY }, { x: contentW - 8, y: axisY }), {
      stroke: { paint: paint(pal, "lineStrong"), width: 1.5 },
      label: "time axis",
    }),
  ];

  // ── causal arcs ──────────────────────────────────────────────────────────────────────────────────
  const arcs: SceneNode[] = [];
  links.forEach(([a, b], i) => {
    const x1 = xs[a];
    const x2 = xs[b];
    if (x1 === undefined || x2 === undefined) return;
    // The further apart the cause and the effect, the higher the arc, so nested chains stay separable.
    const lift = Math.min(60, 18 + Math.abs(b - a) * 8);
    const control: Vec2 = { x: (x1 + x2) / 2, y: axisY - lift };
    const from: Vec2 = { x: x1, y: axisY };
    const to: Vec2 = { x: x2, y: axisY };
    const active = hover == null || hover === a || hover === b;
    arcs.push(
      pathNode(`link-${i}`, { subpaths: [{ start: from, segments: [quadSegment(from, control, to)] }] }, {
        stroke: { paint: paint(pal, "accent"), width: 1 },
        opacity: active ? 0.45 : 0.12,
        label: `${events[a]?.label ?? a} → ${events[b]?.label ?? b}`,
      }),
      pathNode(`link-arrow-${i}`, arrowAt(to, Math.atan2(to.y - control.y, to.x - control.x)), {
        fill: paint(pal, "accent", 0.5),
        opacity: active ? 0.45 : 0.12,
      }),
    );
  });
  if (arcs.length) nodes.push(group("links", arcs, { label: "causal links" }));

  // ── events ───────────────────────────────────────────────────────────────────────────────────────
  const marks: SceneNode[] = [];
  events.forEach((e, i) => {
    const x = xs[i];
    if (x === undefined) return;
    const above = i % 2 === 0;
    const labelY = above ? axisY - 16 : axisY + 16;
    const emph = highlighted.has(i);
    const on = hover === i || emph;
    const active = hover == null || hover === i;
    const r = on ? 6 : 4.5;
    marks.push(
      group(
        `event-${i}`,
        [
          pathNode(
            `stem-${i}`,
            line({ x, y: above ? labelY : axisY }, { x, y: above ? axisY : labelY }),
            { stroke: { paint: paint(pal, "line"), width: 1 } },
          ),
          pathNode(`dot-${i}`, pathFromEllipse(x, axisY, r, r), { fill: paint(pal, on ? "accent" : "textSoft") }),
          label(
            `label-${i}`,
            clipChars(e.label, 20),
            { x, y: above ? labelY - 4 : labelY + 4 },
            "center",
            above ? "baseline" : "top",
            paint(pal, on ? "text" : "textSoft"),
            { ...EVENT_LABEL, weight: emph ? 600 : 400 },
          ),
          label(
            `date-${i}`,
            shortDate(e),
            { x, y: above ? labelY - 18 : labelY + 18 },
            "center",
            above ? "baseline" : "top",
            paint(pal, "muted"),
            DATE_LABEL,
          ),
        ],
        { opacity: active || emph ? 1 : 0.4, label: e.label },
      ),
    );
  });
  nodes.push(group("events", marks, { label: "events" }));

  scene.nodes = nodes;
  scene.source = { domain: "lens", node: "timeline" };
  return scene;
}
