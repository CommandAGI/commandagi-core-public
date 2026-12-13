import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { TrajectoryLayer } from "./trajectoryLayer";

describe("TrajectoryLayer (3D Digital Twin Trajectory Ribbons)", () => {
  it("builds velocity- and error-colored 3D ribbons for recorded frames and twin-vs-real comparisons", () => {
    const layer = new TrajectoryLayer();
    assert.equal(layer.isVisible(), false);
    layer.setVisible(true);
    assert.equal(layer.isVisible(), true);

    const fields = ["t", "robot.arm.tool.x", "robot.arm.tool.y", "robot.arm.tool.z"];
    const frames = [
      [0.0, 0.0, 0.0, 0.2],
      [0.5, 0.1, 0.0, 0.25],
      [1.0, 0.2, 0.05, 0.18],
    ];
    layer.setRecordedFrames(fields, frames);
    assert.equal(layer.ribbonCount(), 1);

    layer.setColorMode("error");
    assert.equal(layer.getColorMode(), "error");
    assert.equal(layer.ribbonCount(), 1);

    // Live frame appending
    layer.clear();
    assert.equal(layer.ribbonCount(), 0);
    layer.appendLiveFrame(fields, frames[0]!);
    layer.appendLiveFrame(fields, frames[1]!);
    assert.equal(layer.ribbonCount(), 1);

    // Twin vs real comparison with deviation connectors
    layer.setTwinRealComparison(
      [
        { t: 0, pos: [0, 0, 0.2] },
        { t: 1, pos: [0.1, 0, 0.2] },
      ],
      [
        { t: 0, pos: [0, 0, 0.2], errorMm: 0 },
        { t: 1, pos: [0.1, 0, 0.215], errorMm: 15 },
      ],
      5,
    );
    assert.equal(layer.ribbonCount(), 2);
    assert.ok(layer.group.children.some((c) => c.name === "twin-real-deviation"));

    layer.dispose();
    assert.equal(layer.ribbonCount(), 0);
  });
});
