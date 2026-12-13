import { wiresInto } from "@commandagi/document/graph";
import { describe, expect, it } from "vitest";
import { evaluateGraph, type OpGraph } from "@commandagi/document/graph";
import { STAGE_REGISTRY, type Bundle, type StageCtx } from "@commandagi/document/stage";
import { inferContainment, innerGraphOf, wrapSelection } from "./containment";

// ─────────────────────────────────────────────────────────────────────────────
// The neutral machinery, pointed at the domain that actually shipped nesting.
//
// `containment.test.ts` proves the transform on a synthetic registry, which is the part that proves it
// is domain-neutral. This file proves the other half — that the neutrality was not bought by being
// wrong about the real thing. The descriptor here is DERIVED, not written: if the inference reads the
// stage registry's own ports and arrives at container/inlet/outlet, then the dock offering to wrap a
// stage selection is offering something the domain will accept.
// ─────────────────────────────────────────────────────────────────────────────

const containment = inferContainment(STAGE_REGISTRY);

/** group(heart, lung) → solver(rigid) → output. */
function stageDoc(): OpGraph {
  return {
    id: "doc",
    nodes: {
      g1: {
        id: "g1",
        type: "group",
        inputs: { members: [
            {
              id: "organ:heart",
              name: "Heart",
              representations: [{ level: "organ", kind: "mesh" }],
            },
            { id: "organ:lung", name: "Lung", representations: [{ level: "organ", kind: "mesh" }] },
          ] },
        meta: { x: 0, y: 0 },
      },
      dyn: {
        id: "dyn",
        type: "solver",
        inputs: { solver: "rigid", "in.1": { wire: { node: "g1", port: "out" } } },
        meta: { x: 260, y: 0 },
      },
      out1: {
        id: "out1",
        type: "output",
        inputs: { role: "viewport", "in.1": { wire: { node: "dyn", port: "out" } } },
        meta: { x: 520, y: 0 },
      },
    },
    meta: { domain: "stage" },
  };
}

function membersAt(graph: OpGraph): { id: string; solvers: string[] }[] {
  const result = evaluateGraph<StageCtx>(graph, STAGE_REGISTRY, {});
  expect(result.errors).toEqual({});
  const bundle = result.outputs.out1?.in as Bundle | undefined;
  return (bundle?.members ?? []).map((m) => ({
    id: m.id,
    solvers: m.governedBy.map((g) => String(g.solver)),
  }));
}

describe("the stage registry, read by the neutral inference", () => {
  it("derives the real container/inlet/outlet contract from port topology alone", () => {
    expect(containment).not.toBeNull();
    expect(containment!.type).toBe("container");
    expect(containment!.graphParam).toBe("graph");
    expect(containment!.entryType).toBe("inlet");
    expect(containment!.exitType).toBe("outlet");
    expect(containment!.entries).toEqual([
      { outerPort: "in", innerPort: "out", type: "bundle" },
      { outerPort: "signals", innerPort: "signals", type: "signal" },
    ]);
    expect(containment!.exit).toEqual({ outerPort: "out", innerPort: "in", type: "bundle" });
  });

  it("wraps a real stage selection into something the domain evaluates without complaint", () => {
    const before = stageDoc();
    expect(membersAt(before)).toEqual([
      { id: "organ:heart", solvers: ["rigid"] },
      { id: "organ:lung", solvers: ["rigid"] },
    ]);

    const after = wrapSelection(before, ["dyn"], {
      containment: containment!,
      registry: STAGE_REGISTRY,
      newId: (type) => `${type}_x`,
      label: "Dynamics",
    });

    // The SAME scene, still governed by the same family. The one thing that legitimately changes is
    // the stage's ADDRESS: the domain re-keys an inner stage to `<container>/<stage>` on the way out,
    // by its own design, so the plan it splices can name it. That is a rename, not a re-physics.
    expect(membersAt(after)).toEqual([
      { id: "organ:heart", solvers: ["rigid"] },
      { id: "organ:lung", solvers: ["rigid"] },
    ]);

    const inner = innerGraphOf(after.nodes.container_x)!.graph;
    expect(Object.keys(inner.nodes).sort()).toEqual(["dyn", "inlet_x", "outlet_x"]);
    expect(wiresInto(inner.nodes.dyn!, "in")[0]).toEqual({ node: "inlet_x", port: "out" });
    expect(wiresInto(inner.nodes.outlet_x!, "in")[0]).toEqual({ node: "dyn", port: "out" });
    expect(wiresInto(after.nodes.container_x!, "in")[0]).toEqual({ node: "g1", port: "out" });
    expect(wiresInto(after.nodes.out1!, "in")[0]).toEqual({ node: "container_x", port: "out" });
  });
});
