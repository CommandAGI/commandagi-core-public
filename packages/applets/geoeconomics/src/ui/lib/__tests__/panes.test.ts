// Two workbench panes, two geo studios: each has its own store (they shared one module-level store before, so a
// second pane's project replaced the first's and a time scrub in one moved the other).
import { describe, expect, it } from "vitest";
import { activateGeoStore, activeGeoStore, createGeoStore, projectPath, useGeo } from "../store";

describe("geo stores are one per pane", () => {
  it("keeps two panes' state apart", () => {
    const a = createGeoStore();
    const b = createGeoStore();
    a.getState().setTime("2029-03");
    expect(a.getState().timeline.current).toBe("2029-03");
    expect(b.getState().timeline.current).not.toBe("2029-03");
    a.setState({ project: { nodeId: "x/one.geo.tsx", name: "one.geo.tsx", path: "x/one.geo.tsx", root: "x" } as never });
    b.setState({ project: { nodeId: "y/two.geo.tsx", name: "two.geo.tsx", path: "y/two.geo.tsx", root: "y" } as never });
    expect(projectPath("layers", a)).toBe("x/layers");
    expect(projectPath("layers", b)).toBe("y/layers");
  });

  it("the agent tools act on the pane used last", () => {
    const a = createGeoStore();
    const b = createGeoStore();
    activateGeoStore(a);
    useGeo.getState().setTime("2030-01");
    expect(a.getState().timeline.current).toBe("2030-01");
    activateGeoStore(b);
    expect(activeGeoStore()).toBe(b);
    expect(useGeo.getState().timeline.current).toBe(b.getState().timeline.current);
  });
});
