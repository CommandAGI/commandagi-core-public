import { describe, expect, it } from "vitest";
import {
  MARKER_MIN_SCALE,
  hashHue,
  showsTypeMarker,
  wireColor,
  wireHue,
  wireMidpoint,
  wireTypeStyle,
} from "./wireStyle";
import { socketShape } from "./types";

// The thing worth pinning down here is not "does it return a string" — it is the DISCIPLINE. The editor
// is on a strictly monochrome surface (docs/product/DESIGN.md), so the default must be provably colourless
// and the type must be legible WITHOUT hue even when hue is on. Each block below therefore carries its own
// must-fail control: an assertion that would pass if the encoding had quietly become hue-only, or if a
// colour had leaked into the default.

describe("the default is monochrome — no hue unless it is asked for", () => {
  it("draws every port type with a token stroke when the colour mode is off", () => {
    for (const type of [
      "raster2d",
      "audio",
      "midi",
      "frames",
      "number",
      "net",
      "any",
      "whatever-a-domain-invents",
    ]) {
      const style = wireTypeStyle(type);
      expect(style.stroke).toBe("var(--line-strong)");
      // Must-fail control: if a hue ever leaks into the default, `oklch(` shows up here and this trips.
      expect(style.stroke).not.toContain("oklch");
      expect(style.stroke).not.toMatch(/#[0-9a-f]{3,8}/i);
    }
  });

  it("brightens to --text when selected or hovered, and never to a hue", () => {
    expect(wireTypeStyle("audio", { selected: true }).stroke).toBe("var(--text)");
    expect(wireTypeStyle("audio", { hovered: true }).stroke).toBe("var(--text)");
  });

  it("still carries the type — as the source port's own glyph, in both modes", () => {
    for (const type of ["raster2d", "audio", "midi", "gate", "number"]) {
      expect(wireTypeStyle(type).glyph).toBe(socketShape(type));
      expect(wireTypeStyle(type, { colored: true }).glyph).toBe(socketShape(type));
    }
    // Must-fail control: the marker is what makes the encoding survive without hue. If colour mode ever
    // becomes the ONLY encoding (marker switched off when coloured), this trips.
    expect(wireTypeStyle("audio", { colored: true }).marker).toBe(true);
  });
});

describe("colour mode — generated hues, and only for things that are data", () => {
  it("gives each declared port type a stable oklch stroke from one lightness/chroma family", () => {
    const raster = wireTypeStyle("raster2d", { colored: true }).stroke;
    const audio = wireTypeStyle("audio", { colored: true }).stroke;
    expect(raster).toMatch(/^oklch\(62% 0\.132 \d+(\.\d+)?\)$/);
    expect(audio).toMatch(/^oklch\(62% 0\.132 \d+(\.\d+)?\)$/);
    expect(raster).not.toBe(audio);
    // Two calls must agree — a hue that moves between renders is not an encoding.
    expect(wireTypeStyle("raster2d", { colored: true }).stroke).toBe(raster);
  });

  it("pairs a substrate's modality with its op-graph counterpart, so one graph reads like the other", () => {
    expect(wireHue("visual")).toBe(wireHue("raster2d"));
    expect(wireHue("auditory")).toBe(wireHue("audio"));
    expect(wireHue("linguistic")).toBe(wireHue("number"));
    // Must-fail control: pairing is deliberate, not "everything is the same hue".
    expect(wireHue("visual")).not.toBe(wireHue("auditory"));
  });

  it("keeps compiler-read taps and the wildcard NEUTRAL even in colour mode", () => {
    for (const type of ["gate", "plan", "any", ""]) {
      expect(wireHue(type)).toBeNull();
      expect(wireTypeStyle(type, { colored: true }).stroke).toBe("var(--line-strong)");
    }
    // Must-fail control: neutrality is about those three, not about colour mode being inert.
    expect(wireTypeStyle("midi", { colored: true }).stroke).toContain("oklch");
  });

  it("lands an undeclared type on the same wheel, stably", () => {
    const a = wireHue("point-cloud");
    expect(a).not.toBeNull();
    expect(wireHue("point-cloud")).toBe(a);
    expect(hashHue("point-cloud")).toBe(a);
    // Every generated angle is a real wheel position, so an unknown type can never be a muddy in-between.
    expect([250, 40, 130, 300, 200, 90, 330, 170]).toContain(a);
  });

  it("keeps the hue while selected — the mode's one fact must survive the moment it is asked for", () => {
    const resting = wireTypeStyle("frames", { colored: true });
    const selected = wireTypeStyle("frames", { colored: true, selected: true });
    expect(selected.stroke).toBe(resting.stroke);
    expect(selected.width).toBeGreaterThan(resting.width);
  });

  it("builds a colour from an angle without a hardcoded palette", () => {
    expect(wireColor(250)).toBe("oklch(62% 0.132 250)");
  });
});

describe("muted and pending wires", () => {
  it("dashes a wire whose endpoint is muted", () => {
    expect(wireTypeStyle("audio", { muted: true }).dash).toBe("5 5");
    expect(wireTypeStyle("audio").dash).toBeUndefined();
  });

  it("draws a rubber-band wire as accent intent with no type marker", () => {
    const style = wireTypeStyle("audio", { pending: true, colored: true });
    expect(style.stroke).toBe("var(--accent)");
    expect(style.marker).toBe(false);
  });
});

describe("when the type marker appears", () => {
  it("hides at a zoomed-out camera, where a marker per wire is a field of specks", () => {
    expect(showsTypeMarker({ scale: MARKER_MIN_SCALE - 0.01, x1: 0, y1: 0, x2: 900, y2: 0 })).toBe(
      false,
    );
  });

  it("hides on a wire too short to hold one without covering both its ends", () => {
    expect(showsTypeMarker({ scale: 1, x1: 0, y1: 0, x2: 40, y2: 0 })).toBe(false);
  });

  it("shows on a long wire at a readable camera", () => {
    expect(showsTypeMarker({ scale: 1, x1: 0, y1: 0, x2: 300, y2: 40 })).toBe(true);
  });

  it("measures length on SCREEN, not in the world — the same wire hides as you zoom out", () => {
    const wire = { x1: 0, y1: 0, x2: 120, y2: 0 };
    expect(showsTypeMarker({ scale: 1, ...wire })).toBe(true);
    expect(showsTypeMarker({ scale: 0.56, ...wire })).toBe(false);
  });
});

describe("the marker sits ON the curve", () => {
  // `noodlePath` bows both endpoints by the SAME horizontal offset and keeps each control point on its
  // own endpoint's y, so the cubic's t=0.5 point lands exactly on the chord midpoint. That is a property
  // of this curve, not a licence to hardcode `(x1+x2)/2` — these assertions are what would catch the
  // marker drifting off the wire if the path's bow ever became asymmetric.
  it("evaluates the drawn cubic at t=0.5", () => {
    const mid = wireMidpoint(0, 0, 200, 100);
    expect(mid.x).toBeCloseTo(100, 6);
    expect(mid.y).toBeCloseTo(50, 6);
  });

  it("stays centred even when the wire doubles back on itself", () => {
    const mid = wireMidpoint(300, 40, 0, 40);
    expect(mid.x).toBeCloseTo(150, 6);
    expect(mid.y).toBeCloseTo(40, 6);
  });

  // Must-fail control: a midpoint that ignored its arguments would still pass the two above if they
  // happened to centre on the same number. This one cannot.
  it("moves with its endpoints", () => {
    expect(wireMidpoint(0, 0, 100, 0).x).not.toBeCloseTo(wireMidpoint(0, 0, 900, 0).x, 6);
  });
});
