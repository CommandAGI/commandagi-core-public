/**
 * Phone presence output — the phone's OUTPUT brain (docs/architecture/platform/PRESENCE.md §4b, "the robot head").
 *
 * (Named `phonePresence` to avoid the unrelated `presence.ts` — geo-supplier dispatch.)
 *
 * host-core routes the presence control verbs to a set of callbacks; {@link PresenceController} turns
 * them into a fullscreen **scene takeover**:
 *   - `present(program)` renders a `@commandagi/core` {@link PresentProgram} scene, either on the phone's
 *     OWN screen (a WebView overlay atop worker mode — {@link PresenceOverlayHost}) or on an attached
 *     EXTERNAL display (the native `commandagi-display` module), chosen by `program.outputId`.
 *   - `whiteboard(payload)` forwards live board ops into the presented scene.
 *   - `setSpeaking(active)` oscillates a `face` scene's mouth amplitude while the phone talks (host-core
 *     fires this around `say`/`play_audio`, having already ducked the mic).
 *   - `stop()` tears the takeover down and returns to normal worker-mode UI.
 *
 * Scenes are DATA: every kind is rendered by the same self-contained renderer HTML the browser tile
 * uses (`FACE_RENDERER_HTML` / `WHITEBOARD_RENDERER_HTML` from `@commandagi/core`; a `canvas` scene is a drawing,
 * shown as the SVG the api worker rendered from it in the scriptless `overlayPage`), so the phone and remote viewers show the identical thing with no capture
 * round-trip. This module is UI-free (no React / react-native-webview import) so it's safe to
 * construct inside {@link import("./useRobotHost").useRobotHost} and unit-test in isolation; the
 * {@link import("./PhonePresenceOverlay").PhonePresenceOverlay} component attaches as the own-screen host.
 */
import {
  FACE_RENDERER_HTML,
  WHITEBOARD_RENDERER_HTML,
  overlayPage,
  buildTsxDoc,
  PresentProgram,
  type Scene,
} from "@commandagi/primitives";
import {
  NativeExternalSurface,
  externalDisplayId,
  isExternalOutputId,
} from "../modules/commandagi-display";

/** What the own-screen overlay component should render (its WebView source + backing color). */
export interface SceneRender {
  /** The self-contained HTML document the WebView loads. */
  html: string;
  /** Opaque backing color behind the (possibly transparent) WebView — matches the scene's background. */
  background: string;
  /** The scene kind (drives a couple of WebView props, e.g. whether media/html needs scrolling off). */
  kind: Scene["kind"];
}

/** The own-screen surface: the overlay component implements this and registers via {@link PresenceController.attachOverlay}. */
export interface PresenceOverlayHost {
  /** Show a scene (or `null` to tear the takeover down and reveal worker mode). */
  setScene(render: SceneRender | null): void;
  /** Inject JS into the currently-rendered WebView (drives face/whiteboard/canvas live). */
  inject(js: string): void;
}

/**
 * The TRANSPARENT overlay layer over the live worker screen — the dual of {@link PresenceOverlayHost}
 * (which is an opaque takeover). A persistent, click-through WebView sitting atop the camera preview
 * implements this and registers via {@link PresenceController.attachOverlayLayer}; `computer_annotate` overlays
 * (drawings, shown as the SVG the api worker rendered from them) paint onto it without occluding the live feed.
 */
export interface PhoneOverlayHost {
  /** Show an overlay: the scriptless page of its SVG (an empty page clears it). */
  apply(html: string): void;
}

type PresenceTarget = { kind: "self" } | { kind: "external"; displayId: string };

/** JSON that's safe to embed inside a `<script>` block (neutralizes `</script>` / `<!--`). */
function embedJson(value: unknown): string {
  return JSON.stringify(value ?? null).replace(/</g, "\\u003c");
}

/** An expression string safe to hand to WebView.injectJavaScript (must end truthy to suppress warnings). */
function injectable(expr: string): string {
  return `${expr};true;`;
}

const COMMON_VIDEO = /\.(mp4|m4v|webm|mov|ogv)(\?|#|$)/i;

/** A full-bleed image/video document for a `media` scene. `src` is set from JSON to avoid attr injection. */
function buildMediaHtml(scene: Extract<Scene, { kind: "media" }>): string {
  const bg = scene.background || "#000";
  const fit = scene.fit || "contain";
  const isVideo = COMMON_VIDEO.test(scene.url);
  const url = embedJson(scene.url);
  const loop = scene.loop ? "true" : "false";
  const muted = scene.muted !== false ? "true" : "false"; // default muted (autoplay policy)
  const elJs = isVideo
    ? `var el=document.createElement('video');el.autoplay=true;el.playsInline=true;el.setAttribute('playsinline','');el.loop=${loop};el.muted=${muted};`
    : `var el=document.createElement('img');`;
  return `<!doctype html><html><head><meta charset="utf-8"><style>
html,body{margin:0;padding:0;width:100%;height:100%;overflow:hidden;background:${bg}}
#m{position:fixed;inset:0;width:100%;height:100%;object-fit:${fit};display:block}
</style></head><body><script>
(function(){${elJs}el.id='m';el.src=${url};document.body.appendChild(el);})();
</script></body></html>`;
}

/** A best-effort placeholder for a `mirror` scene (live remote frames aren't locally available on-embodiment). */
function buildMirrorHtml(scene: Extract<Scene, { kind: "mirror" }>): string {
  const bg = scene.background || "#0b0b0c";
  const label = embedJson(`Mirroring ${scene.embodimentId} · ${scene.channelId}`);
  return `<!doctype html><html><head><meta charset="utf-8"><style>
html,body{margin:0;padding:0;width:100%;height:100%;overflow:hidden;background:${bg};
 display:flex;align-items:center;justify-content:center;font-family:sans-serif;color:#f5f5f7}
#t{opacity:0.7;font-size:4vw;text-align:center;padding:6vw}
</style></head><body><div id="t"></div><script>
document.getElementById('t').textContent=${label};
</script></body></html>`;
}

/** Build the WebView source + backing color for a scene. */
export function buildSceneRender(scene: Scene): SceneRender {
  switch (scene.kind) {
    case "face":
      return {
        html: FACE_RENDERER_HTML,
        background: scene.style?.background || "#0b0b0c",
        kind: "face",
      };
    case "canvas":
      // A drawing: the SVG the api worker rendered from it, on a transparent page; the container is the backing.
      return {
        html: overlayPage(scene.program.svg),
        background: scene.background || "#0b0b0c",
        kind: "canvas",
      };
    case "whiteboard":
      return {
        html: WHITEBOARD_RENDERER_HTML,
        background: scene.background || "#fafafa",
        kind: "whiteboard",
      };
    case "media":
      return { html: buildMediaHtml(scene), background: scene.background || "#000", kind: "media" };
    case "html":
      return { html: scene.html, background: scene.background || "#000", kind: "html" };
    case "tsx":
      // Best-effort React render (fetches its runtime); an offline phone shows a note. Treated as an html scene.
      return {
        html: buildTsxDoc(scene.source, scene.background || "#fff"),
        background: scene.background || "#fff",
        kind: "html",
      };
    case "mirror":
      return {
        html: buildMirrorHtml(scene),
        background: scene.background || "#0b0b0c",
        kind: "mirror",
      };
  }
}

/** The JS that re-applies live scene state after a (re)load — face spec, canvas program, whiteboard log. */
export function hydrationJsFor(scene: Scene, whiteboardFull: unknown): string | null {
  switch (scene.kind) {
    case "face":
      return `window.__applyFace&&window.__applyFace(${embedJson({
        expression: scene.expression,
        style: scene.style,
        voice: scene.voice,
      })})`;
    case "whiteboard":
      return whiteboardFull
        ? `window.__applyWhiteboard&&window.__applyWhiteboard(${embedJson(whiteboardFull)})`
        : null;
    default:
      return null;
  }
}

/** Parse a loosely-typed present payload into a validated {@link PresentProgram}, or null. */
export function parsePresentProgram(payload: Record<string, unknown>): PresentProgram | null {
  const parsed = PresentProgram.safeParse(payload);
  if (parsed.success) return parsed.data;
  return null;
}

export class PresenceController {
  private program: PresentProgram | null = null;
  private target: PresenceTarget = { kind: "self" };
  private overlay: PresenceOverlayHost | null = null;
  /** The transparent draw-over-the-live-screen layer (distinct from `overlay`, the opaque takeover). */
  private overlayLayer: PhoneOverlayHost | null = null;
  /** Last overlay page shown — replayed when the layer (re)mounts. */
  private lastOverlay: string | null = null;
  private overlayTtl: ReturnType<typeof setTimeout> | null = null;
  private readonly external = new NativeExternalSurface();
  private ttlTimer: ReturnType<typeof setTimeout> | null = null;
  private faceTimer: ReturnType<typeof setInterval> | null = null;
  /** Last full whiteboard state seen for the active board (replayed on a WebView reload). */
  private whiteboardFull: unknown = null;
  private whiteboardChannelId: string | null = null;

  /** Register the own-screen overlay host. Returns an unregister fn. */
  attachOverlay(host: PresenceOverlayHost): () => void {
    this.overlay = host;
    // A late-attaching overlay (mounted after a present arrived) syncs to the current scene.
    if (this.target.kind === "self" && this.program)
      host.setScene(buildSceneRender(this.program.scene));
    return () => {
      if (this.overlay === host) this.overlay = null;
    };
  }

  /** Register the transparent overlay layer host. Returns an unregister fn. Replays the last program so a
   *  late-mounting layer catches up (mirrors {@link attachOverlay}). */
  attachOverlayLayer(host: PhoneOverlayHost): () => void {
    this.overlayLayer = host;
    if (this.lastOverlay) host.apply(this.lastOverlay);
    return () => {
      if (this.overlayLayer === host) this.overlayLayer = null;
    };
  }

  /** Handle an `overlay` control payload ({ drawing, svg, ttlMs }; empty clears) — show the drawing atop the live
   *  worker screen. The phone shows the SVG the api worker rendered; it runs no drawing code and takes no bitmap. */
  drawOverlay(payload: Record<string, unknown>): void {
    if (this.overlayTtl) clearTimeout(this.overlayTtl);
    this.overlayTtl = null;
    const svg = typeof payload?.svg === "string" ? payload.svg : undefined;
    this.lastOverlay = overlayPage(svg);
    this.overlayLayer?.apply(this.lastOverlay);
    const ttl = payload?.ttlMs;
    if (svg && typeof ttl === "number" && ttl > 0)
      this.overlayTtl = setTimeout(() => this.drawOverlay({}), ttl);
  }

  /** True while a scene owns the phone's own screen (so the overlay is visible). */
  isPresentingOnSelf(): boolean {
    return this.target.kind === "self" && this.program !== null;
  }

  /** Handle a `present` control payload. */
  present(payload: Record<string, unknown>): void {
    const program = parsePresentProgram(payload);
    if (!program) return;
    this.clearTtl();
    this.stopFace();
    // Stop any prior EXTERNAL presentation if we're switching away from it.
    if (this.target.kind === "external") void this.external.clear();

    this.program = program;
    this.target = isExternalOutputId(program.outputId)
      ? { kind: "external", displayId: externalDisplayId(program.outputId) }
      : { kind: "self" };
    // Reset the whiteboard replay cache for a fresh board.
    this.whiteboardChannelId = program.scene.kind === "whiteboard" ? program.scene.channelId : null;
    this.whiteboardFull = null;

    const render = buildSceneRender(program.scene);
    if (this.target.kind === "external") {
      const displayId = this.target.displayId;
      // Keep worker-mode UI on the phone; the scene lives on the external screen.
      this.overlay?.setScene(null);
      void this.external.load(displayId, render.html).then((ok) => {
        if (!ok || this.target.kind !== "external") return;
        const js = hydrationJsFor(program.scene, this.whiteboardFull);
        if (js) void this.external.eval(js);
      });
    } else {
      // Own screen: the overlay renders the WebView and calls hydrateSelf() once it loads.
      this.overlay?.setScene(render);
    }

    if (program.ttlMs && program.ttlMs > 0) {
      this.ttlTimer = setTimeout(() => this.stop(), program.ttlMs);
    }
  }

  /** Handle a `present_stop` control — tear the takeover down. */
  stop(): void {
    this.clearTtl();
    this.stopFace();
    const wasExternal = this.target.kind === "external";
    this.program = null;
    this.whiteboardFull = null;
    this.whiteboardChannelId = null;
    this.target = { kind: "self" };
    if (wasExternal) void this.external.clear();
    this.overlay?.setScene(null);
  }

  /** Handle a `whiteboard` control — forward a live op / full replay into a presented board. */
  whiteboard(payload: Record<string, unknown>): void {
    if (this.program?.scene.kind !== "whiteboard") return;
    // The board is semantic payload; `channelId` is the independently declared transport address.
    const boardChannelId = typeof payload.boardChannelId === "string" ? payload.boardChannelId : "";
    if (
      !boardChannelId ||
      (this.whiteboardChannelId && boardChannelId !== this.whiteboardChannelId)
    )
      return;
    let js: string | null = null;
    if (payload.full && typeof payload.full === "object") {
      this.whiteboardFull = payload.full;
      js = `window.__applyWhiteboard&&window.__applyWhiteboard(${embedJson(payload.full)})`;
    } else if (payload.op && typeof payload.op === "object") {
      js = `window.__whiteboardOp&&window.__whiteboardOp(${embedJson(payload.op)})`;
    }
    if (js) this.route(js);
  }

  /** Handle `onSpeaking` — drive a presented `face` mouth while the phone talks. */
  setSpeaking(active: boolean): void {
    if (active) this.startFace();
    else this.stopFace();
  }

  /** Called by the overlay once its WebView finishes loading — replay live scene state into it. */
  hydrateSelf(): void {
    if (this.target.kind !== "self" || !this.program) return;
    const js = hydrationJsFor(this.program.scene, this.whiteboardFull);
    if (js) this.overlay?.inject(injectable(js));
  }

  /** Free timers + any external window (call from host teardown). */
  dispose(): void {
    this.clearTtl();
    this.stopFace();
    if (this.target.kind === "external") void this.external.clear();
    this.program = null;
    this.overlay = null;
    this.overlayLayer = null;
    this.lastOverlay = null;
  }

  // ── internals ──────────────────────────────────────────────────────────────

  private route(js: string): void {
    if (this.target.kind === "external") void this.external.eval(js);
    else this.overlay?.inject(injectable(js));
  }

  private startFace(): void {
    if (this.faceTimer) return;
    const tick = () => {
      // Oscillate the mouth amplitude 0.2..0.9 (no real viseme stream from embodiment TTS).
      const level = 0.2 + Math.random() * 0.7;
      this.route(`window.__faceLevel&&window.__faceLevel(${level.toFixed(3)})`);
    };
    tick();
    this.faceTimer = setInterval(tick, 90);
  }

  private stopFace(): void {
    if (this.faceTimer) {
      clearInterval(this.faceTimer);
      this.faceTimer = null;
      // Relax the mouth closed.
      this.route(`window.__faceLevel&&window.__faceLevel(0)`);
    }
  }

  private clearTtl(): void {
    if (this.ttlTimer) {
      clearTimeout(this.ttlTimer);
      this.ttlTimer = null;
    }
  }
}
