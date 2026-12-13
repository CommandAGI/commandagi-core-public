/**
 * Native scene-PRESENT windows (the opaque dual of overlay-window.ts). When an agent presents a scene
 * on this computer (the `present` control action), the embedded host hands the program here and we
 * paint it FULLSCREEN on the target display — an opaque, always-on-top, borderless window running the
 * shared {@link SCENE_HOST_HTML} (which mounts the right renderer per scene kind: face, canvas,
 * whiteboard, media, html, mirror). Unlike the overlay (a transparent click-through layer ATOP the
 * screen), present OWNS the display: it's a kiosk surface.
 *
 * Escape hatch (docs/architecture/platform/PRESENCE.md §6): Esc closes the present window — the person physically at the
 * machine can always dismiss it. One window per targeted display (default = the primary display).
 */
import { BrowserWindow, screen, type Display } from "electron";
import { SCENE_HOST_HTML } from "@commandagi/primitives";

interface PresentSurface {
  outputId: string;
  win: BrowserWindow;
  ready: boolean;
  pending: (() => void)[];
}

const surfaces = new Map<string, PresentSurface>();

/** Resolve an outputId ("display:<id>") to an Electron Display, defaulting to the primary. */
function displayForOutput(outputId?: string): Display {
  const all = screen.getAllDisplays();
  if (outputId && outputId.startsWith("display:")) {
    const id = outputId.slice("display:".length);
    const match = all.find((d) => String(d.id) === id);
    if (match) return match;
  }
  return screen.getPrimaryDisplay();
}

function outputIdForDisplay(d: Display): string {
  return `display:${d.id}`;
}

function makeWindow(outputId: string, display: Display): PresentSurface {
  const { bounds } = display;
  const win = new BrowserWindow({
    x: bounds.x,
    y: bounds.y,
    width: bounds.width,
    height: bounds.height,
    frame: false,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    skipTaskbar: true,
    hasShadow: false,
    roundedCorners: false,
    alwaysOnTop: true,
    fullscreenable: true,
    backgroundColor: "#0b0b0c",
    show: false,
    webPreferences: { contextIsolation: true, nodeIntegration: false },
  });
  const surface: PresentSurface = { outputId, win, ready: false, pending: [] };
  win.setAlwaysOnTop(true, "screen-saver");
  try {
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  } catch {
    /* best-effort */
  }
  // Escape hatch: Esc dismisses the presented scene (the person at the machine keeps control).
  win.webContents.on("before-input-event", (_e, input) => {
    if (input.type === "keyDown" && input.key === "Escape") stopPresent(outputId);
  });
  win.webContents.once("did-finish-load", () => {
    surface.ready = true;
    for (const fn of surface.pending.splice(0)) fn();
  });
  void win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(SCENE_HOST_HTML)}`);
  win.showInactive();
  win.on("closed", () => surfaces.delete(outputId));
  return surface;
}

function run(surface: PresentSurface, js: string): void {
  const exec = () => {
    if (!surface.win.isDestroyed()) surface.win.webContents.executeJavaScript(js).catch(() => {});
  };
  if (surface.ready) exec();
  else surface.pending.push(exec);
}

/** Present a scene (a `@commandagi/core` PresentProgram) on the target display. */
export function presentScene(program: Record<string, unknown>): void {
  const scene = (program?.scene ?? {}) as Record<string, unknown>;
  const outputId = (program?.outputId as string) || outputIdForDisplay(screen.getPrimaryDisplay());
  let surface = surfaces.get(outputId);
  if (!surface || surface.win.isDestroyed()) {
    surface = makeWindow(outputId, displayForOutput(outputId));
    surfaces.set(outputId, surface);
  }
  run(surface, `window.__applyScene && window.__applyScene(${JSON.stringify(scene)});`);
  const ttl = Number(program?.ttlMs ?? 0);
  if (ttl > 0) setTimeout(() => stopPresent(outputId), ttl);
}

/** Hand a display back — close its present window. Omit outputId to close all. */
export function stopPresent(outputId?: string): void {
  const targets = outputId ? [outputId] : [...surfaces.keys()];
  for (const id of targets) {
    const s = surfaces.get(id);
    if (s && !s.win.isDestroyed()) s.win.destroy();
    surfaces.delete(id);
  }
}

/** Drive a presented `face` scene's mouth (0..1) on every present window while speaking. */
export function presentFaceLevel(level: number): void {
  for (const s of surfaces.values())
    run(s, `window.__faceLevel && window.__faceLevel(${JSON.stringify(level)});`);
}

/** Live-update a presented whiteboard (`{ channelId, op?, full? }`). */
export function presentWhiteboard(payload: Record<string, unknown>): void {
  const js = Array.isArray(payload.full)
    ? `window.__whiteboardState && window.__whiteboardState(${JSON.stringify({ ops: payload.full })});`
    : payload.op
      ? `window.__whiteboardOp && window.__whiteboardOp(${JSON.stringify(payload.op)});`
      : "";
  if (js) for (const s of surfaces.values()) run(s, js);
}

/** Tear down all present windows (sign-out / quit). */
export function destroyPresent(): void {
  stopPresent();
}
