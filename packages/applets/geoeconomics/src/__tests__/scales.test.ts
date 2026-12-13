import { describe, expect, it } from "vitest";

import { DEFAULT_RAMP, DIVERGING_RAMP, rampColor } from "../scales";

// `lerpHex` used to carry a private hex-only parser: a stop written any other way came out `NaN` on
// every channel, and `rgb(NaN,NaN,NaN)` is a colour CSS silently discards, so the shape kept whatever
// fill was set before it. It reads through @commandagi/2d-core now. The interpolated values below are
// the ones the hex path always produced — a stop is FILE data and its rendered shade must not move.
describe("rampColor", () => {
  it("returns the endpoint stop verbatim outside the ramp", () => {
    expect(rampColor(0, DEFAULT_RAMP)).toBe("#e8e8ea");
    expect(rampColor(1, DEFAULT_RAMP)).toBe("#1a1a1e");
    expect(rampColor(-2, DEFAULT_RAMP)).toBe("#e8e8ea");
    expect(rampColor(9, DEFAULT_RAMP)).toBe("#1a1a1e");
  });

  it("interpolates between the bracketing stops on the same byte grid as before", () => {
    // Halfway between #e8e8ea (232,232,234) and #8a8a90 (138,138,144).
    expect(rampColor(0.25, DEFAULT_RAMP)).toBe("rgba(185, 185, 189, 1)");
    expect(rampColor(0.5, DEFAULT_RAMP)).toBe("rgba(138, 138, 144, 1)");
    expect(rampColor(0.75, DIVERGING_RAMP)).toBe("rgba(141, 181, 164, 1)");
  });

  it("reads the stop forms the hex-only parser turned into NaN", () => {
    const named = [
      { t: 0, color: "red" },
      { t: 1, color: "blue" },
    ];
    const modern = [
      { t: 0, color: "rgb(0 0 0 / 100%)" },
      { t: 1, color: "rgb(255 255 255)" },
    ];
    expect(rampColor(0.5, named)).toBe("rgba(128, 0, 128, 1)");
    expect(rampColor(0.5, modern)).toBe("rgba(128, 128, 128, 1)");
  });

  it("throws on an unreadable stop instead of shading the map a colour nobody chose", () => {
    const broken = [
      { t: 0, color: "#000" },
      { t: 1, color: "var(--nope)" },
    ];
    expect(() => rampColor(0.5, broken)).toThrow(/Unreadable ramp stop color/);
  });
});
