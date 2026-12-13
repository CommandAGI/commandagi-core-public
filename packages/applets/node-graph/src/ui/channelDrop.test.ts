import { describe, expect, it } from "vitest";
import { createOpRegistry, type OpGraph, type OpRegistry } from "@commandagi/document/graph";
import { variadicCount, type VariadicPortSet } from "@commandagi/document/graph/variadic";
import { makeOpGraphBinding, opGraphToView } from "./adapters/opgraph";
import { channelDrop } from "./variadicPorts";

// ─────────────────────────────────────────────────────────────────────────────
// A WIRE DROPPED ON "+ CHANNEL" adds the channel and wires it, in one edit.
//
// An empty channel set shows only "+ Channel", so before this the only way to wire a new upstream in was
// two gestures (add a channel, then drag to it). `channelDrop` says where such a drop may land; the
// binding's `appendChannel` does it as ONE mutation, so one undo takes the whole gesture back.
// ─────────────────────────────────────────────────────────────────────────────

const CHANNELS: VariadicPortSet = { id: "in", name: "Channel", type: "audio", min: 0, max: 2, count: 0 };

function registry(): OpRegistry<unknown> {
  const reg = createOpRegistry<unknown>();
  reg.register({
    type: "mixer",
    inputs: [],
    variadic: [CHANNELS],
    outputs: [{ id: "out", name: "Out", type: "audio" }],
    evaluate: () => ({ out: null }),
  });
  reg.register({
    type: "tone",
    inputs: [],
    outputs: [{ id: "out", name: "Out", type: "audio" }],
    evaluate: () => ({ out: 1 }),
  });
  reg.register({
    type: "picture",
    inputs: [],
    outputs: [{ id: "out", name: "Out", type: "image" }],
    evaluate: () => ({ out: 1 }),
  });
  return reg;
}

function graph(): OpGraph {
  return {
    id: "g",
    nodes: {
      mix: { id: "mix", type: "mixer", inputs: {} },
      a: { id: "a", type: "tone", inputs: {} },
      b: { id: "b", type: "tone", inputs: {} },
      c: { id: "c", type: "tone", inputs: {} },
      pic: { id: "pic", type: "picture", inputs: {} },
    },
  };
}

const mixView = (g: OpGraph) => opGraphToView(g, registry()).nodes.find((n) => n.id === "mix")!;
const fromA = { node: "a", dir: "out" as const, type: "audio" };

describe("where a wire may land on + Channel", () => {
  it("an empty set shows only + Channel, and a wire from an output of the right type lands there", () => {
    const node = mixView(graph());
    expect(node.variadic?.[0]).toMatchObject({ id: "in", type: "audio", count: 0 });
    expect(node.inputs).toEqual([]);
    expect(channelDrop(fromA, node, "in")).toEqual({ node: "mix", set: "in" });
  });

  it("refuses what the model would refuse, or what is not a new channel", () => {
    const node = mixView(graph());
    expect(channelDrop({ ...fromA, dir: "in" }, node, "in"), "a channel is an input").toBeNull();
    expect(channelDrop({ ...fromA, node: "mix" }, node, "in"), "no self-loop").toBeNull();
    expect(channelDrop({ ...fromA, type: "image" }, node, "in"), "the set's type").toBeNull();
    expect(channelDrop(fromA, node, "nope"), "no such set").toBeNull();
    expect(channelDrop(fromA, undefined, "in")).toBeNull();
    expect(channelDrop({ ...fromA, type: "any" }, node, "in"), "a wildcard fits").not.toBeNull();
    const full = { ...node, variadic: node.variadic!.map((s) => ({ ...s, count: s.max })) };
    expect(channelDrop(fromA, full, "in"), "at the set's maximum").toBeNull();
  });
});

describe("the binding's appendChannel", () => {
  function bound() {
    let g = graph();
    let edits = 0;
    const binding = makeOpGraphBinding({
      id: "g",
      registry: registry(),
      getGraph: () => g,
      mutate: (fn) => {
        edits++;
        g = fn(g);
      },
      subscribe: () => () => {},
      containment: null,
    });
    return { binding, graph: () => g, edits: () => edits };
  }

  it("adds channel N+1 and wires it in ONE edit", () => {
    const s = bound();
    s.binding.appendChannel!({ node: "a", socket: "out" }, "mix", "in");
    expect(s.edits()).toBe(1);
    expect(variadicCount(s.graph().nodes.mix, CHANNELS)).toBe(1);
    expect(s.graph().nodes.mix!.inputs["in.1"]).toEqual({ wire: { node: "a", port: "out" } });

    s.binding.appendChannel!({ node: "b", socket: "out" }, "mix", "in");
    expect(s.edits()).toBe(2);
    expect(s.graph().nodes.mix!.inputs["in.2"]).toEqual({ wire: { node: "b", port: "out" } });
    const view = mixView(s.graph());
    expect(view.inputs.map((i) => i.id)).toEqual(["in.1", "in.2"]);
  });

  it("past the set's maximum it throws and changes nothing (the editor speaks the throw)", () => {
    const s = bound();
    s.binding.appendChannel!({ node: "a", socket: "out" }, "mix", "in");
    s.binding.appendChannel!({ node: "b", socket: "out" }, "mix", "in");
    const before = s.graph();
    expect(() => s.binding.appendChannel!({ node: "c", socket: "out" }, "mix", "in")).toThrow(/maximum/);
    expect(s.graph()).toBe(before);
  });
});
