/**
 * Unit coverage for the pure presence scene-building contract — the mapping from a `@commandagi/core`
 * Scene to the exact renderer HTML + hydration JS the phone injects. These are the load-bearing bits of
 * the on-embodiment present takeover; the WebView/native wiring around them is thin.
 */
// requireOptionalNativeModule returns null when unlinked (the default in jest-expo/node) — so the
// external-display native module is absent and the controller runs its graceful own-screen path.
jest.mock("expo", () => ({
  requireOptionalNativeModule: () => null,
}));

import {
  FACE_RENDERER_HTML,
  WHITEBOARD_RENDERER_HTML,
  overlayPage,
  type Scene,
} from "@commandagi/primitives";
import { externalDisplayId, isExternalOutputId } from "../modules/commandagi-display";
import {
  PresenceController,
  buildSceneRender,
  hydrationJsFor,
  parsePresentProgram,
} from "./phonePresence";

describe("buildSceneRender", () => {
  it("maps face → the core FACE renderer with the style background", () => {
    const scene: Scene = { kind: "face", expression: "happy", style: { background: "#123456" } };
    const r = buildSceneRender(scene);
    expect(r.html).toBe(FACE_RENDERER_HTML);
    expect(r.background).toBe("#123456");
    expect(r.kind).toBe("face");
  });

  it("maps canvas → the drawing's SVG on a scriptless page over an opaque backing", () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="4" height="4"/></svg>';
    const scene: Scene = { kind: "canvas", program: { drawing: { nodes: {} }, svg }, background: "#0a0a0a" };
    const r = buildSceneRender(scene);
    expect(r.html).toBe(overlayPage(svg));
    expect(r.html).not.toContain("<script");
    expect(r.background).toBe("#0a0a0a");
  });

  it("maps whiteboard → the WHITEBOARD renderer defaulting to a light board", () => {
    const scene: Scene = { kind: "whiteboard", channelId: "wb-1" };
    const r = buildSceneRender(scene);
    expect(r.html).toBe(WHITEBOARD_RENDERER_HTML);
    expect(r.background).toBe("#fafafa");
  });

  it("embeds a media url via JSON (no raw attribute injection)", () => {
    const scene: Scene = { kind: "media", url: 'https://x/y"onerror="alert(1)', fit: "cover" };
    const r = buildSceneRender(scene);
    // The url is JSON-encoded into a script, so the raw breakout quote never lands in an attribute.
    expect(r.html).toContain("object-fit:cover");
    expect(r.html).toContain("el.src=");
    expect(r.html).not.toContain('src="https://x/y"onerror');
  });

  it("passes an html scene through verbatim", () => {
    const scene: Scene = { kind: "html", html: "<h1>hi</h1>" };
    expect(buildSceneRender(scene).html).toBe("<h1>hi</h1>");
  });

  it("renders a mirror placeholder that references the source", () => {
    const scene: Scene = { kind: "mirror", embodimentId: "dev-9", channelId: "cam-head" };
    const r = buildSceneRender(scene);
    expect(r.html).toContain("dev-9");
    expect(r.html).toContain("cam-head");
  });
});

describe("hydrationJsFor", () => {
  it("re-applies a face spec (expression + style)", () => {
    const js = hydrationJsFor({ kind: "face", expression: "thinking" }, null);
    expect(js).toContain("__applyFace");
    expect(js).toContain("thinking");
  });

  it("has nothing to hydrate for a canvas scene (its page is the drawing)", () => {
    expect(hydrationJsFor({ kind: "canvas", program: {} }, null)).toBeNull();
  });

  it("replays a cached whiteboard full state, else nothing to hydrate", () => {
    expect(hydrationJsFor({ kind: "whiteboard", channelId: "w" }, null)).toBeNull();
    const js = hydrationJsFor(
      { kind: "whiteboard", channelId: "w" },
      { width: 10, height: 10, ops: [] },
    );
    expect(js).toContain("__applyWhiteboard");
  });

  it("has no hydration for self-rendering scenes (media/html/mirror)", () => {
    expect(hydrationJsFor({ kind: "media", url: "u" }, null)).toBeNull();
    expect(hydrationJsFor({ kind: "html", html: "x" }, null)).toBeNull();
  });
});

describe("parsePresentProgram", () => {
  it("accepts a valid program and rejects a malformed one", () => {
    expect(parsePresentProgram({ scene: { kind: "face" } })?.scene.kind).toBe("face");
    expect(parsePresentProgram({ scene: { kind: "nope" } })).toBeNull();
    expect(parsePresentProgram({})).toBeNull();
  });

  it("carries outputId + ttlMs through", () => {
    const p = parsePresentProgram({
      scene: { kind: "html", html: "x" },
      outputId: "display:2",
      ttlMs: 5000,
    });
    expect(p?.outputId).toBe("display:2");
    expect(p?.ttlMs).toBe(5000);
  });
});

describe("external output routing", () => {
  it("recognizes external output ids and strips the prefix", () => {
    expect(isExternalOutputId("display:hdmi-1")).toBe(true);
    expect(isExternalOutputId("screen")).toBe(false);
    expect(isExternalOutputId(undefined)).toBe(false);
    expect(externalDisplayId("display:2")).toBe("2");
    expect(externalDisplayId("screen")).toBe("");
  });
});

describe("whiteboard control routing", () => {
  it("matches the semantic board id independently of the exact control address", () => {
    const injected: string[] = [];
    const controller = new PresenceController();
    controller.attachOverlay({
      setScene: () => {},
      inject: (script) => injected.push(script),
    });
    controller.present({ scene: { kind: "whiteboard", channelId: "planning-board" } });

    controller.whiteboard({
      channelId: "presence-control",
      boardChannelId: "another-board",
      op: { op: "clear" },
    });
    controller.whiteboard({ channelId: "presence-control", op: { op: "clear" } });
    expect(injected).toEqual([]);

    controller.whiteboard({
      channelId: "presence-control",
      boardChannelId: "planning-board",
      op: { op: "clear" },
    });
    expect(injected).toHaveLength(1);
    expect(injected[0]).toContain("__whiteboardOp");
    controller.dispose();
  });
});

describe("the transparent overlay layer", () => {
  it("shows the drawing's SVG, never script, and an empty program clears it", () => {
    const c = new PresenceController();
    const shown: string[] = [];
    c.attachOverlayLayer({ apply: (html) => shown.push(html) });
    const svg = '<svg xmlns="http://www.w3.org/2000/svg"><text x="1" y="1">click here</text></svg>';
    c.drawOverlay({ drawing: { nodes: {} }, svg });
    expect(shown.at(-1)).toContain("click here");
    expect(shown.at(-1)).not.toContain("<script");
    c.drawOverlay({});
    expect(shown.at(-1)).not.toContain("<svg");
  });
});
