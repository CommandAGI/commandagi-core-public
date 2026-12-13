// ─────────────────────────────────────────────────────────────────────────────
// WHAT A WIRE IS CARRYING, ENCODED IN THE WIRE ITSELF.
//
// A dataflow graph's edges are typed — `raster2d`, `audio`, `midi`, `frames`, a modality, a net — and
// until now every one of them was drawn as the same gray curve. Reading a dense graph therefore meant
// tracing each wire back to a socket glyph to find out what was on it.
//
// ── Why this is NOT simply "colour the wires" ────────────────────────────────────────────────────
//
// docs/product/DESIGN.md is explicit and locked: the app is strictly grayscale, driven by one `--accent`
// var, and only `--good/--warn/--bad` are ever colourful (genuine semantic status). A permanent palette
// of type hues would break that on the one surface most likely to be screenshotted as "the product".
// `types.ts` already made the same call for sockets: type is encoded by SHAPE, never by hue.
//
// So the DEFAULT here is monochrome and shape-based — the wire wears its source port's own glyph at its
// midpoint, the same glyph the socket at either end is drawn with. Nothing new is invented: the mark a
// person already learned on the pin is the mark on the wire.
//
// Hue is then offered as an EXPLICIT, OFF-BY-DEFAULT view mode ("Colour by type"), which is the one
// place the design language already permits colour: DESIGN.md § Icons carves out app-launcher tiles,
// where "each app owns one hue … color identifies the app, it never decorates chrome". Wire type is
// exactly that — colour identifying data, with every other pixel of the editor still monochrome. The
// glyph marker stays on in colour mode too, so the encoding is never hue-only (a colour-blind reader
// loses nothing, and the mode is additive rather than a different language).
//
// The hues are generated, not a hardcoded palette of brand hex: one `oklch()` lightness/chroma pair
// (chosen to read on both the light `#fbfbf9` and dark `#08080a` fields) plus an angle per type. A type
// the table has never seen — `PortType` is an OPEN union each domain extends — hashes onto the same
// wheel, so a new domain gets a stable, distinct wire without editing this file.
//
// PURE: no React, no DOM. The renderer (`./editor/Noodle.tsx`) only draws what this decides.
// ─────────────────────────────────────────────────────────────────────────────

import { socketShape, type SocketGlyph } from "./types";

/** How a wire should be drawn. `stroke` is a CSS colour string; `glyph` is the midpoint type marker. */
export interface WireStyle {
  /** The source port's shape — the same glyph its sockets wear. */
  glyph: SocketGlyph;
  /** CSS colour for the stroke (a token in monochrome mode, a generated `oklch()` in colour mode). */
  stroke: string;
  /** Stroke width in world units at scale 1. */
  width: number;
  /** Dash pattern, or undefined for a solid wire. */
  dash?: string;
  /** Whether the midpoint type marker should be drawn at all (see {@link showsTypeMarker}). */
  marker: boolean;
}

export interface WireStyleState {
  /** The "Colour by type" view mode. Default OFF — see the header. */
  colored?: boolean;
  selected?: boolean;
  hovered?: boolean;
  /** Either endpoint is muted: the wire is inert, and says so the way a muted node does. */
  muted?: boolean;
  /** A rubber-band wire following the cursor: it has no committed type yet. */
  pending?: boolean;
}

// ── The hue wheel ────────────────────────────────────────────────────────────────────────────────

/**
 * One lightness/chroma pair for every wire, so the mode reads as ONE family rather than a bag of
 * unrelated brand colours — and so a hue is legible against both themes without a second table to
 * keep in sync. Mid lightness + modest chroma is the band that survives `#fbfbf9` and `#08080a` alike.
 */
const WIRE_L = 62;
const WIRE_C = 0.132;

/** Eight positions on the wheel, far enough apart to be told apart at 1.7px. */
const WHEEL = [250, 40, 130, 300, 200, 90, 330, 170] as const;

/**
 * Declared angles for the port types the platform already ships. The mapping is SEMANTIC where the
 * substrate gives it a meaning — the editor op-graph's `raster2d` and the Model Fabric's `visual` are
 * the same kind of thing arriving from two substrates, so they get the same hue and a graph of either
 * reads the same way.
 */
const TYPE_HUE: Record<string, number> = {
  // editor op-graph port types
  raster2d: 250,
  vector2d: 300,
  frames: 200,
  audio: 40,
  midi: 330,
  number: 130,
  mesh: 90,
  reality: 170,
  // agent Model Fabric modality types — paired with their op-graph counterparts above
  visual: 250,
  spatial: 300,
  temporal: 200,
  auditory: 40,
  semantic: 330,
  linguistic: 130,
  proprioceptive: 90,
  affective: 20,
  // EDA connectivity: a net is one kind of thing and the whole board is made of it, so it takes the
  // wheel's anchor rather than a hash slot that could collide with a future declared type.
  net: 250,
};

/**
 * Ports whose reader is the COMPILER, not another node — a `gate` (which nodes run), a compiled `plan`,
 * and the wildcard `any`. They stay NEUTRAL in colour mode on purpose: hue here means "this is the kind
 * of data on the wire", and none of these three is data. `types.ts` draws them as a flat bar for the
 * same reason.
 */
const NEUTRAL_TYPES = new Set(["gate", "plan", "any", ""]);

/** A stable, well-spread wheel slot for a type this file has never seen (`PortType` is an open union). */
export function hashHue(type: string): number {
  let h = 2166136261;
  for (let i = 0; i < type.length; i++) {
    h ^= type.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return WHEEL[Math.abs(h) % WHEEL.length]!;
}

/** The hue angle for a port type, or `null` when the type is deliberately neutral. */
export function wireHue(type: string): number | null {
  if (NEUTRAL_TYPES.has(type)) return null;
  return TYPE_HUE[type] ?? hashHue(type);
}

/** The generated colour for a hue angle — one lightness/chroma family, never a hardcoded hex. */
export function wireColor(hue: number): string {
  return `oklch(${WIRE_L}% ${WIRE_C} ${hue})`;
}

// ── The style ────────────────────────────────────────────────────────────────────────────────────

/** Selected reads heaviest, hovered next, resting lightest — unchanged from the monochrome original. */
function widthFor(state: WireStyleState): number {
  if (state.selected) return 2.6;
  if (state.hovered) return 2.2;
  return 1.7;
}

/**
 * How to draw one wire of the given port type.
 *
 * The type is ALWAYS carried by the glyph. Colour is additive on top of it, never a replacement — which
 * is what keeps the default monochrome and the mode honest for anyone who cannot separate the hues.
 */
export function wireTypeStyle(type: string, state: WireStyleState = {}): WireStyle {
  const glyph = socketShape(type);
  const width = widthFor(state);
  if (state.pending) {
    // A wire being dragged has a source type but no target yet, so it is drawn as INTENT: the accent,
    // dashed, whatever the colour mode says. Typing it would assert a connection that does not exist.
    return { glyph, stroke: "var(--accent)", width, dash: "6 5", marker: false };
  }
  const hue = state.colored ? wireHue(type) : null;
  // A selected or hovered wire brightens to `--text` in monochrome. In colour mode it KEEPS its hue —
  // flipping to neutral on hover would drop the one fact the mode exists to show at the exact moment
  // the reader is asking for it — and reads as selected through weight instead.
  const stroke =
    hue != null
      ? wireColor(hue)
      : state.selected || state.hovered
        ? "var(--text)"
        : "var(--line-strong)";
  return {
    glyph,
    stroke,
    width,
    ...(state.muted ? { dash: "5 5" } : {}),
    marker: true,
  };
}

/**
 * Should the midpoint type marker be drawn on THIS wire, at THIS zoom?
 *
 * A marker on every wire of a graph zoomed out to fit is a field of specks that reads as noise, and a
 * marker on a wire shorter than the marker itself sits on top of both its endpoints. So it appears only
 * when there is room for it: the wire is long enough on SCREEN, and the camera is close enough that a
 * 9px glyph is actually a glyph.
 */
export const MARKER_MIN_SCALE = 0.55;
export const MARKER_MIN_SCREEN_LENGTH = 72;

export function showsTypeMarker(input: {
  scale: number;
  /** world-space endpoints of the wire. */
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}): boolean {
  if (input.scale < MARKER_MIN_SCALE) return false;
  const dx = (input.x2 - input.x1) * input.scale;
  const dy = (input.y2 - input.y1) * input.scale;
  return Math.hypot(dx, dy) >= MARKER_MIN_SCREEN_LENGTH;
}

/**
 * The midpoint of the cubic the renderer draws, in world space.
 *
 * `noodlePath` bows both endpoints horizontally by `off`, and the cubic's t=0.5 point is
 * `(p0 + 3·c1 + 3·c2 + p3) / 8`. Computing it here rather than eyeballing `(x1+x2)/2` keeps the marker
 * ON the curve — a marker floating beside its own wire is worse than no marker.
 */
export function wireMidpoint(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
): { x: number; y: number } {
  const off = Math.max(36, Math.abs(x2 - x1) * 0.5);
  const c1x = x1 + off;
  const c2x = x2 - off;
  return { x: (x1 + 3 * c1x + 3 * c2x + x2) / 8, y: (y1 + 3 * y1 + 3 * y2 + y2) / 8 };
}
