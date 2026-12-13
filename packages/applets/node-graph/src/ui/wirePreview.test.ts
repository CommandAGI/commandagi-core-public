import { describe, expect, it } from "vitest";
import {
  carriedFacts,
  describeValue,
  isRenderable,
  previewBody,
  socketPreviewModel,
  wirePreviewModel,
  type PreviewCopy,
} from "./wirePreview";
import type { NGNode, NGSocket } from "./types";
import type { FormatContext } from "@commandagi/primitives/format";

/**
 * The viewer every assertion below formats for. Pinned on purpose — a test that read the ambient locale
 * would pass on this machine and fail in a CI container with a different ICU default, which is the same
 * class of bug the `fmt` parameter exists to delete (.old/docs/product/I18N.md §4).
 */
const fmt: FormatContext = { locale: "en-GB", timeZone: "UTC" };

/**
 * The card's words, as `editor/NodeGraphEditor.tsx` resolves them from the English catalog.
 *
 * The module under test is pure and locale-free — it decides WHICH rung of the ladder speaks and what
 * it says ABOUT the data; the sentences themselves are the caller's. Pinning the English here keeps
 * every assertion below reading as the sentence a user sees, without the module owning it.
 */
const copy: PreviewCopy = {
  connection: "Connection",
  connectionGone: "This connection no longer exists.",
  port: "Port",
  portGone: "This port no longer exists.",
  carries: "carries",
  moreKinds: (count) => `+${count} more kinds`,
  tookCase: "took case",
  switchedOn: "switched on",
  switchedOff: "switched off",
  nothing: "nothing",
  value: "value",
  list: "list",
  items: (count) => `${count} ${count === 1 ? "item" : "items"}`,
  fields: "fields",
  of: "of",
  keys: "keys",
  emptyObject: "empty object",
  shapeOnlyNote: "No preview for this type — showing its shape.",
  nothingYet: "Nothing on this connection yet.",
  noPreviewFor: (type) => `Nothing to show for this ${type} — this editor has no preview for it.`,
};

// The wire preview replaced a permanent viewer pane at the foot of the editor. The pane could get away
// with being blank — it was always there, and "nothing selected" was its resting state. A card that
// appears BECAUSE you pointed at a connection cannot: a blank one asserts the wire is empty. So what
// every rung of the degradation ladder actually SAYS is the thing worth pinning down, and it is pinned
// down here rather than in the renderer.

const socket = (over: Partial<NGSocket> = {}): NGSocket => ({
  id: "out",
  name: "Out",
  type: "raster2d",
  direction: "out",
  ...over,
});

const node = (over: Partial<NGNode> = {}): NGNode => ({
  id: "n1",
  type: "blur",
  title: "Blur",
  x: 0,
  y: 0,
  inputs: [],
  outputs: [socket()],
  ...over,
});

describe("wirePreviewModel — the header", () => {
  it("names both ends of the connection and the port type", () => {
    const model = wirePreviewModel({
      from: {
        node: node({ id: "blur", title: "Blur" }),
        socket: socket({ id: "out", name: "Out" }),
      },
      to: {
        node: node({ id: "mix", title: "Mix" }),
        socket: socket({ id: "layers", name: "Layers", direction: "in" }),
      },
      preview: { type: "raster2d", raster: "data:image/png;base64,AA" },
      fmt,
      copy,
    });

    expect(model.title).toBe("Blur → Mix");
    expect(model.detail).toBe("Out → Layers");
    expect(model.type).toBe("raster2d");
  });

  it("does not pretend to describe a wire whose source has gone", () => {
    const model = wirePreviewModel({ from: null, preview: null, fmt, copy });
    expect(model.body).toEqual({ kind: "none", note: "This connection no longer exists." });
  });
});

describe("wirePreviewModel — what a wire summarises to", () => {
  it("renders the value when the domain gave one", () => {
    const model = wirePreviewModel({
      from: { node: node(), socket: socket() },
      preview: { type: "raster2d", raster: "data:image/png;base64,AA" },
      fmt,
      copy,
    });
    expect(model.body.kind).toBe("value");
  });

  it("surfaces the domain's own error sentence ahead of everything else", () => {
    const model = wirePreviewModel({
      from: { node: node({ carries: { count: 9 } }), socket: socket() },
      preview: { type: "bundle", error: "route has no rung at organ scale" },
      fmt,
      copy,
    });
    expect(model.body).toEqual({ kind: "error", message: "route has no rung at organ scale" });
  });

  it("shows loading only while the binding is genuinely resolving", () => {
    const model = wirePreviewModel({
      from: { node: node(), socket: socket() },
      preview: { type: "raster2d", loading: true },
      fmt,
      copy,
    });
    expect(model.body.kind).toBe("loading");
  });
});

describe("the no-renderer degradation — never a blank box", () => {
  it("describes the SHAPE of a value the editor cannot draw", () => {
    const model = wirePreviewModel({
      from: { node: node(), socket: socket({ type: "spec" }) },
      preview: { type: "spec", json: { kind: "mix", balance: 0.5, layers: [1, 2, 3] } },
      fmt,
      copy,
    });

    expect(model.body.kind).toBe("facts");
    if (model.body.kind !== "facts") throw new Error("unreachable");
    expect(model.body.facts).toContainEqual({ label: "fields", value: "3" });
    expect(model.body.facts).toContainEqual({ label: "keys", value: "kind, balance, layers" });
    expect(model.body.note).toBe("No preview for this type — showing its shape.");
  });

  it("distinguishes an EMPTY wire from one whose value simply cannot be drawn", () => {
    const empty = previewBody({ type: "raster2d", absent: true }, undefined, "raster2d", fmt, copy);
    expect(empty).toEqual({ kind: "none", note: "Nothing on this connection yet." });

    const undrawable = previewBody({ type: "reality" }, undefined, "reality", fmt, copy);
    expect(undrawable).toEqual({
      kind: "none",
      note: "Nothing to show for this reality — this editor has no preview for it.",
    });
  });

  it("treats an empty payload as unrenderable rather than as a value", () => {
    // `{type, raster: undefined}` is what the op-graph adapter produces for an image port in a domain
    // that ships no `rasterPreview`. Rendering it would put an empty <img> on screen.
    expect(isRenderable({ type: "raster2d", raster: undefined })).toBe(false);
    expect(isRenderable({ type: "midi", midi: { notes: [] } })).toBe(false);
    expect(isRenderable({ type: "number", number: 0 })).toBe(true);
    expect(isRenderable({ type: "text", text: "" })).toBe(true);
  });
});

describe("the bundle case — a 3D/stage wire", () => {
  // The 3D domain publishes its graph for EDITING, not evaluation: `makeOpGraphBinding` gets no
  // `evaluate`, so every socket comes back with an empty payload. Its wires still carry something very
  // specific, and `stage-projection.ts` already counts it — this is the rung that says so.
  const stageNode = node({
    id: "resolve",
    type: "resolution",
    title: "Resolution",
    carries: {
      count: 117,
      unit: "member",
      breakdown: { "organ·mesh": 96, "cell·point-cloud": 21 },
      extra: [{ label: "governed here", value: "12" }],
    },
    outputs: [socket({ type: "bundle", name: "Out" })],
  });

  it("says what the bundle carries instead of showing an empty frame", () => {
    const model = wirePreviewModel({
      from: { node: stageNode, socket: socket({ type: "bundle", name: "Out" }) },
      to: {
        node: node({ id: "out", title: "Output" }),
        socket: socket({ id: "in", name: "In", direction: "in" }),
      },
      preview: { type: "bundle" },
      fmt,
      copy,
    });

    expect(model.type).toBe("bundle");
    expect(model.body.kind).toBe("facts");
    if (model.body.kind !== "facts") throw new Error("unreachable");
    expect(model.body.facts).toEqual([
      { label: "carries", value: "117 members" },
      { label: "organ·mesh", value: "96" },
      { label: "cell·point-cloud", value: "21" },
      { label: "governed here", value: "12" },
    ]);
  });

  it("keeps an empty bundle honest — zero is stated, not implied by a blank", () => {
    const model = wirePreviewModel({
      from: {
        node: node({ carries: { count: 0, unit: "member" } }),
        socket: socket({ type: "bundle" }),
      },
      preview: { type: "bundle" },
      fmt,
      copy,
    });
    if (model.body.kind !== "facts") throw new Error("expected facts");
    expect(model.body.facts).toEqual([{ label: "carries", value: "0 members" }]);
  });

  it("caps a long histogram rather than growing the card without bound", () => {
    const facts = carriedFacts(
      {
        count: 6,
        breakdown: { a: 6, b: 5, c: 4, d: 3, e: 2, f: 1 },
      },
      fmt,
      copy,
    );
    expect(facts[0]).toEqual({ label: "carries", value: "6 items" });
    expect(facts.map((f) => f.label)).toEqual(["carries", "a", "b", "c", "d", "+2 more kinds"]);
  });

  it("pluralizes a single member correctly", () => {
    expect(carriedFacts({ count: 1, unit: "member" }, fmt, copy)[0]).toEqual({
      label: "carries",
      value: "1 member",
    });
  });
});

describe("describeValue", () => {
  it("counts a list and names the fields of its elements", () => {
    expect(
      describeValue(
        [
          { pitch: 60, dur: 1 },
          { pitch: 64, dur: 1 },
        ],
        fmt,
        copy,
      ),
    ).toEqual([
      { label: "list", value: "2 items" },
      { label: "fields", value: "pitch, dur" },
    ]);
  });

  it("handles primitives, null and empty objects without inventing structure", () => {
    expect(describeValue(null, fmt, copy)).toEqual([{ label: "value", value: "null" }]);
    expect(describeValue({}, fmt, copy)).toEqual([{ label: "value", value: "empty object" }]);
    expect(describeValue(42, fmt, copy)).toEqual([{ label: "number", value: "42" }]);
  });

  it("truncates a long key list instead of overflowing the card", () => {
    const facts = describeValue({ a: 1, b: 2, c: 3, d: 4, e: 5, f: 6, g: 7 }, fmt, copy);
    expect(facts).toContainEqual({ label: "keys", value: "a, b, c, d, e +2" });
  });
});

describe("socketPreviewModel", () => {
  it("labels the port and its direction", () => {
    const model = socketPreviewModel({
      node: node({ title: "Mix" }),
      socket: socket({ name: "Layers", direction: "in", type: "raster2d" }),
      preview: { type: "raster2d", absent: true },
      fmt,
      copy,
    });
    expect(model.title).toBe("Mix");
    expect(model.detail).toBe("Layers in");
    expect(model.body.kind).toBe("none");
  });

  it("only applies the node's carry description to its OUTPUT ports", () => {
    const carrier = node({ carries: { count: 3, unit: "member" } });
    const out = socketPreviewModel({
      node: carrier,
      socket: socket({ direction: "out" }),
      preview: { type: "bundle" },
      fmt,
      copy,
    });
    const inn = socketPreviewModel({
      node: carrier,
      socket: socket({ direction: "in" }),
      preview: { type: "bundle" },
      fmt,
      copy,
    });
    expect(out.body.kind).toBe("facts");
    expect(inn.body.kind).toBe("none");
  });
});

// ── Routing decisions ────────────────────────────────────────────────────────────────────────────
// A `gate`-ish wire carries a statement about what is and is not running. Left to the generic shape
// describer it renders as `fields 4 · keys node, on, off, cases` — every word true, and none of it the
// question the reader has, which is why the stage they were expecting is not there. `picked` is that
// answer for a chooser, so it leads; a router has no single picked case and must not pretend to.

describe("a routing decision on the wire", () => {
  it("leads with the case a chooser took — the reason everything else is switched off", () => {
    const body = previewBody(
      {
        type: "gate",
        decision: {
          picked: "soft",
          on: ["soft_1"],
          off: ["rigid_1", "rigid_prep"],
          cases: [
            { label: "rigid", when: "rigid", matched: false },
            { label: "soft", when: "soft", matched: true },
          ],
        },
      },
      undefined,
      "gate",
      fmt,
      copy,
    );

    expect(body.kind).toBe("facts");
    const facts = body.kind === "facts" ? body.facts : [];
    expect(facts[0]).toEqual({ label: "took case", value: "soft" });
    expect(facts).toContainEqual({ label: "switched off", value: "rigid_1, rigid_prep" });
    expect(facts.some((f) => f.label.startsWith("· soft"))).toBe(true);
  });

  it("does not invent a picked case for a router, whose matching cases union", () => {
    const body = previewBody(
      { type: "gate", decision: { on: ["a", "b"], off: [] } },
      undefined,
      "gate",
      fmt,
      copy,
    );
    const facts = body.kind === "facts" ? body.facts : [];
    expect(facts.some((f) => f.label === "took case")).toBe(false);
    expect(facts).toContainEqual({ label: "switched off", value: "nothing" });
  });

  it("beats the node's carry description — a gate wire carries a decision, not a bundle", () => {
    const body = previewBody(
      { type: "gate", decision: { on: [], off: ["x"] } },
      { count: 117, unit: "member" },
      "gate",
      fmt,
      copy,
    );
    const facts = body.kind === "facts" ? body.facts : [];
    expect(facts.some((f) => f.label === "carries")).toBe(false);
  });
});
