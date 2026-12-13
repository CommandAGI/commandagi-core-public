import { beforeEach, describe, expect, it } from "vitest";
import type { OpGraph } from "@commandagi/document/graph";
import {
  __resetGraphFocus,
  focusAppliesTo,
  getGraphFocus,
  graphNodeResolves,
  requestGraphFocus,
  subscribeGraphFocus,
} from "./graphFocus";

/**
 * The graph affordance's two load-bearing rules, asserted where they are pure.
 *
 * NOT asserted here: anything requiring a React tree. `GraphNodeButton` calls `useTranslations`, which
 * cannot run in this workspace (next-intl is not installed — see CLAUDE.md), so the button's own render
 * is checked by CI's web build and by nothing local. That is exactly why the CONDITION it gates on
 * (`graphNodeResolves`) lives in a module with no such import: the rule is the part worth testing, and
 * a rule that can only be exercised through a component is a rule that goes untested on this box.
 */

const graph = (ids: string[]): OpGraph => ({
  id: "g1",
  nodes: Object.fromEntries(ids.map((id) => [id, { id, type: "solver", inputs: {} }])) as never,
});

beforeEach(() => __resetGraphFocus());

describe("graphNodeResolves — the condition the affordance renders under", () => {
  it("is true only for an id the graph actually contains", () => {
    const g = graph(["a", "b"]);
    expect(graphNodeResolves(g, "a")).toBe(true);
    expect(graphNodeResolves(g, "b")).toBe(true);
    // The negative is the point: an affordance on a subject with no node would be a lie.
    expect(graphNodeResolves(g, "c")).toBe(false);
  });

  it("is false with no graph, and false for an empty id", () => {
    expect(graphNodeResolves(null, "a")).toBe(false);
    expect(graphNodeResolves(undefined, "a")).toBe(false);
    expect(graphNodeResolves(graph(["a"]), "")).toBe(false);
  });

  it("does not resolve an inherited Object.prototype key", () => {
    // `"toString" in g.nodes` is TRUE for a plain object literal. A membership test written that way
    // would put a graph icon on anything named after a prototype member and then fail to frame it.
    expect(graphNodeResolves(graph(["a"]), "toString")).toBe(false);
    expect(graphNodeResolves(graph(["a"]), "constructor")).toBe(false);
  });
});

describe("requestGraphFocus", () => {
  it("records the node and graph, and bumps the nonce so a repeat press re-frames", () => {
    requestGraphFocus("a", "g1");
    const first = getGraphFocus();
    expect(first).toMatchObject({ nodeId: "a", graphId: "g1" });
    requestGraphFocus("a", "g1");
    const second = getGraphFocus();
    expect(second).toMatchObject({ nodeId: "a", graphId: "g1" });
    // Same node, same graph — and still a NEW request. Without this the second press does nothing.
    expect(second!.nonce).toBeGreaterThan(first!.nonce);
  });

  it("tells the host on every press, because framing a node inside a collapsed pane shows nobody anything", () => {
    // The host opens its graph tab on each notice; a repeat press after the person closed it must open it again.
    let notices = 0;
    const off = subscribeGraphFocus(() => (notices += 1));
    requestGraphFocus("a", "g1");
    requestGraphFocus("a", "g1");
    off();
    requestGraphFocus("a", "g1");
    expect(notices).toBe(2);
  });
});

describe("focusAppliesTo — which mounted editor should act", () => {
  it("matches only the named graph", () => {
    requestGraphFocus("a", "g1");
    const req = getGraphFocus();
    expect(focusAppliesTo(req, "g1")).toBe(true);
    // Several NodeGraphEditors can be mounted at once and a node id is unique only within a graph, so
    // an unnamed match here would frame an unrelated node in another pane.
    expect(focusAppliesTo(req, "plumbing:thread:t1")).toBe(false);
  });

  it("matches every graph when the request names none", () => {
    requestGraphFocus("a");
    const req = getGraphFocus();
    expect(focusAppliesTo(req, "g1")).toBe(true);
    expect(focusAppliesTo(req, "anything")).toBe(true);
  });

  it("is false with no request at all", () => {
    expect(focusAppliesTo(null, "g1")).toBe(false);
    expect(focusAppliesTo(getGraphFocus(), "g1")).toBe(false);
  });
});
