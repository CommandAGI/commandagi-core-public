// ─────────────────────────────────────────────────────────────────────────────
// THE PREVIEW MODEL — what a wire (or a port) is showing, decided BEFORE any React runs.
//
// Previewing used to live in a permanent strip at the foot of the editor: you selected a node and a
// 128px pane at the bottom told you what its first output currently held. That pane cost vertical
// space on every surface that mounts the dock, on a phone most of all, and it answered a question
// about a NODE when the thing a person actually points at is a WIRE — a connection is the only place
// in a dataflow graph where a value is unambiguously "in transit". So the pane is gone and the same
// read now happens where the value is: hover a connection (tap it on touch) and the card appears at
// the pointer.
//
// This module is the whole decision, kept pure so it can be tested without a DOM: given the two
// endpoints and whatever the binding's `preview()` returned, what does the card say?
//
// The rule that matters is the DEGRADATION rule. A domain that has no renderer for a type must never
// fall through to a blank frame — a bundle carrying 117 structures and a bundle carrying nothing
// render identically as an empty box, and the reader concludes "empty" when the truth is "not shown".
// So the ladder is: render the value if we can → else state what it CARRIES (`NGNode.carries`, which
// the 3D stage projection fills from its bundle summary) → else describe the value's SHAPE → else say
// plainly that there is nothing to show and why. Every rung is a sentence about the wire; none of them
// is a void.
// ─────────────────────────────────────────────────────────────────────────────

import { formatNumber, type FormatContext } from "@commandagi/primitives/format";
import type { NGCarried, NGNode, NGPreview, NGSocket } from "./types";

/** One labelled row in the card's fact list. `value` may be empty for a bare note row. */
export interface PreviewFact {
  label: string;
  value: string;
}

/** What the card renders under its header — exactly one of these. */
export type PreviewBody =
  /** the binding is still resolving the value. */
  | { kind: "loading" }
  /** evaluation failed; `message` is the domain's own sentence. */
  | { kind: "error"; message: string }
  /** a payload the shared `PreviewRender` can actually draw. */
  | { kind: "value"; preview: NGPreview }
  /** no renderer, but we can say what is on the wire. NEVER a blank box. */
  | { kind: "facts"; facts: PreviewFact[]; note?: string }
  /** genuinely nothing to say beyond why. */
  | { kind: "none"; note: string };

export interface PreviewModel {
  /** who → who (or the node, for a port). */
  title: string;
  /** the ports involved, e.g. `out → layers`. */
  detail?: string;
  /** the port type, shown as a quiet uppercase tag. */
  type: string;
  body: PreviewBody;
}

const MAX_BREAKDOWN_ROWS = 4;

/**
 * EVERY WORD THIS MODULE PUTS ON A CARD, supplied by the caller.
 *
 * Same reasoning as the `fmt` parameter above and applied one step further: these sentences are read
 * once and thrown away, so they belong in the viewer's language — and this module is pure, so it
 * cannot hold a translator. The caller (`editor/PreviewCard.tsx`) resolves them from the catalog with
 * literal keys, which is also what keeps `check-catalog-freshness` able to see them.
 *
 * The two entries that take a count are functions rather than strings because their number is only
 * known here, from the data.
 */
export interface PreviewCopy {
  connection: string;
  connectionGone: string;
  port: string;
  portGone: string;
  carries: string;
  moreKinds: (count: number) => string;
  tookCase: string;
  switchedOn: string;
  switchedOff: string;
  nothing: string;
  value: string;
  list: string;
  items: (count: number) => string;
  fields: string;
  of: string;
  keys: string;
  emptyObject: string;
  shapeOnlyNote: string;
  nothingYet: string;
  noPreviewFor: (type: string) => string;
}

// ── the two entry points ─────────────────────────────────────────────────────────────────────────

/**
 * The card for a hovered/tapped CONNECTION. A wire carries the value leaving its source port, so that
 * is what we read; the target only names the far end of the sentence.
 */
export function wirePreviewModel(input: {
  from?: { node: NGNode; socket: NGSocket } | null;
  to?: { node: NGNode; socket: NGSocket } | null;
  preview?: NGPreview | null;
  /**
   * The resolved viewer. Required, and it is worth saying why this module takes one at all: every string
   * it returns is a SENTENCE ON A HOVER CARD, read once and thrown away — nothing here is stored, keyed,
   * or compared, so localizing the counts is unambiguously correct (contrast `deployments/platform/cloudflare/api-worker/scripts/kg/**`,
   * which pins `en-US` because its numbers end up IN the graph). See .old/docs/product/I18N.md §4.
   */
  fmt: FormatContext;
  /** The card's own words, in the viewer's language. See {@link PreviewCopy}. */
  copy: PreviewCopy;
}): PreviewModel {
  const { from, to, preview, fmt, copy } = input;
  if (!from) {
    return {
      title: copy.connection,
      type: preview?.type ?? "",
      body: { kind: "none", note: copy.connectionGone },
    };
  }
  const type = from.socket.type || preview?.type || "";
  return {
    title: to ? `${from.node.title} → ${to.node.title}` : from.node.title,
    detail: to ? `${from.socket.name} → ${to.socket.name}` : from.socket.name,
    type,
    body: previewBody(preview, from.node.carries, type, fmt, copy),
  };
}

/** The card for a hovered/pinned PORT — same body rules, a node-shaped header. */
export function socketPreviewModel(input: {
  node?: NGNode | null;
  socket?: NGSocket | null;
  preview?: NGPreview | null;
  fmt: FormatContext;
  copy: PreviewCopy;
}): PreviewModel {
  const { node, socket, preview, fmt, copy } = input;
  if (!node || !socket) {
    return {
      title: copy.port,
      type: preview?.type ?? "",
      body: { kind: "none", note: copy.portGone },
    };
  }
  const type = socket.type || preview?.type || "";
  return {
    title: node.title,
    detail: `${socket.name} ${socket.direction === "in" ? "in" : "out"}`,
    type,
    // A port on the OUT side carries what its node produces; an input carries what arrives, which the
    // upstream node describes. We only have this node's description, so it applies to its outputs.
    body: previewBody(
      preview,
      socket.direction === "out" ? node.carries : undefined,
      type,
      fmt,
      copy,
    ),
  };
}

// ── the degradation ladder ───────────────────────────────────────────────────────────────────────

export function previewBody(
  preview: NGPreview | null | undefined,
  carried: NGCarried | undefined,
  type: string,
  fmt: FormatContext,
  copy: PreviewCopy,
): PreviewBody {
  if (preview?.error) return { kind: "error", message: preview.error };
  if (preview?.loading) return { kind: "loading" };
  if (preview && isRenderable(preview)) return { kind: "value", preview };
  // Rung 1½: a DECISION. Not renderable and not really a "value" — it is the answer to the question a
  // person is most likely to be asking while pointing at this part of a graph, which is why something
  // downstream of it is not running. So it is said in words, `picked` first, rather than left to the
  // generic shape describer.
  if (preview?.decision) return { kind: "facts", facts: decisionFacts(preview.decision, copy) };
  // Rung 2: the domain can't draw it but knows what it is. This is the 3D/stage case — every wire
  // there carries a bundle and there is no raster preview anywhere in the domain.
  if (carried) return { kind: "facts", facts: carriedFacts(carried, fmt, copy) };
  // Rung 3: an opaque value we can at least anatomize.
  if (preview && preview.json !== undefined) {
    return {
      kind: "facts",
      facts: describeValue(preview.json, fmt, copy),
      note: copy.shapeOnlyNote,
    };
  }
  // Rung 4: say why, in one line. "The wire is empty" and "we can't draw what's on it" are different
  // facts and a person acts on them differently, so they are different sentences.
  if (!preview || preview.absent) return { kind: "none", note: copy.nothingYet };
  return { kind: "none", note: copy.noPreviewFor(type || copy.value) };
}

/** Does the payload carry something `PreviewRender` can actually draw? */
export function isRenderable(p: NGPreview): boolean {
  return !!(
    p.raster ||
    p.frames?.length ||
    p.waveform?.length ||
    p.midi?.notes?.length ||
    p.number != null ||
    p.text != null
  );
}

/** A domain's own description of what leaves a node, as card rows. */
export function carriedFacts(c: NGCarried, fmt: FormatContext, copy: PreviewCopy): PreviewFact[] {
  const n = (v: number) => formatNumber(v, fmt, "integer");
  // `unit` is the ADAPTER's noun for what the wire carries ("member", "structure", …) — a domain word
  // this module does not own and cannot translate. When the adapter names none, the count is ours and
  // is worded from the catalog.
  const facts: PreviewFact[] = [
    {
      label: copy.carries,
      value: c.unit ? `${n(c.count)} ${plural(c.unit, c.count)}` : copy.items(c.count),
    },
  ];
  const entries = Object.entries(c.breakdown ?? {})
    .filter(([, v]) => v > 0)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  for (const [key, v] of entries.slice(0, MAX_BREAKDOWN_ROWS))
    facts.push({ label: key, value: n(v) });
  if (entries.length > MAX_BREAKDOWN_ROWS) {
    facts.push({ label: copy.moreKinds(entries.length - MAX_BREAKDOWN_ROWS), value: "" });
  }
  // An adapter hands `extra` a raw number precisely so this is where it becomes text — see `NGCarried`.
  for (const e of c.extra ?? [])
    facts.push({ label: e.label, value: typeof e.value === "number" ? n(e.value) : e.value });
  return facts;
}

/**
 * A routing decision, as card rows.
 *
 * `picked` leads when it is there, because a chooser and a router answer different questions and only
 * one of them has a single answer: a router's matching cases UNION their sets, so there is no "the"
 * case it took, while a chooser takes exactly one and every branch it did not take is switched off
 * BECAUSE of that name. Printing "took case" for a router would invent a fact; omitting it for a
 * chooser would drop the only fact that explains the rest of the card.
 */
export function decisionFacts(
  d: NonNullable<NGPreview["decision"]>,
  copy: PreviewCopy,
): PreviewFact[] {
  const facts: PreviewFact[] = [];
  if (d.picked) facts.push({ label: copy.tookCase, value: d.picked });
  facts.push({ label: copy.switchedOn, value: d.on.length ? nodeList(d.on) : copy.nothing });
  facts.push({ label: copy.switchedOff, value: d.off.length ? nodeList(d.off) : copy.nothing });
  for (const c of d.cases ?? []) {
    // The test itself is the value: for a router that is its expression, for a chooser the name its
    // signal had to produce. Same row either way — "this is what it took to select this branch".
    facts.push({ label: `${c.matched ? "· " : "  "}${c.label}`, value: c.when });
  }
  return facts;
}

function nodeList(ids: readonly string[]): string {
  const shown = ids.slice(0, 3).join(", ");
  return ids.length > 3 ? `${shown} +${ids.length - 3}` : shown;
}

/** The SHAPE of an otherwise unrenderable value — the last honest thing we can say about it. */
export function describeValue(v: unknown, fmt: FormatContext, copy: PreviewCopy): PreviewFact[] {
  // `null` / `undefined` / the `typeof` names below are JavaScript's own spelling of the value, not
  // prose about it — they stay verbatim in every locale, the way a type tag does.
  if (v === null) return [{ label: copy.value, value: "null" }];
  if (v === undefined) return [{ label: copy.value, value: "undefined" }];
  if (Array.isArray(v)) {
    const facts: PreviewFact[] = [{ label: copy.list, value: copy.items(v.length) }];
    const first = v.find((x) => x != null);
    if (first && typeof first === "object" && !Array.isArray(first)) {
      const keys = Object.keys(first as object);
      if (keys.length) facts.push({ label: copy.fields, value: keyList(keys) });
    } else if (first !== undefined) {
      facts.push({ label: copy.of, value: typeof first });
    }
    return facts;
  }
  if (typeof v === "object") {
    const keys = Object.keys(v as object);
    if (!keys.length) return [{ label: copy.value, value: copy.emptyObject }];
    return [
      { label: copy.fields, value: formatNumber(keys.length, fmt, "integer") },
      { label: copy.keys, value: keyList(keys) },
    ];
  }
  return [{ label: typeof v, value: truncate(String(v), 64) }];
}

// ── small helpers ────────────────────────────────────────────────────────────────────────────────

function plural(unit: string, n: number): string {
  return n === 1 ? unit : `${unit}s`;
}

function keyList(keys: string[]): string {
  const shown = keys.slice(0, 5).join(", ");
  return keys.length > 5 ? `${shown} +${keys.length - 5}` : shown;
}

function truncate(s: string, n: number): string {
  return s.length > n ? `${s.slice(0, n - 1)}…` : s;
}
