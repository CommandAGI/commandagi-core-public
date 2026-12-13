/**
 * The desktop app's screen-overlay windows: the local host's overlay embedder (packages/runtime/local-host/overlay.mjs,
 * docs/computer-use.md § the overlay). The local host makes the SVG of an agent's drawing; this module shows it in a
 * transparent, frameless, click-through, always-on-top window over every display, each loading the local host's own
 * overlay page (packages/runtime/local-host/overlay/page.html, window.__show). The page runs nothing it is sent.
 *
 * Coordinates: the payload's region is in the input tool's units (X11 and Windows pixels, macOS points). Each window
 * is told its display's origin (`ox`, `oy`) in Electron's screen coordinates, which are DIPs: points on macOS (equal
 * to the input units there), physical pixels / scale on Windows and Linux. This module assumes a scale factor of 1 on
 * Windows and Linux; on a scaled display there the drawing is offset and sized by that factor (docs/next.md).
 *
 * Click-through (`setIgnoreMouseEvents`) means the overlay never takes input. Windows are made on the first show and
 * rebuilt when displays change.
 */
import { BrowserWindow, screen, type Display } from "electron";
import { pathToFileURL } from "node:url";

/** What the local host shows: an SVG over a screen region, or nothing. */
export type OverlayPayload = { svg: string; x: number; y: number; w: number; h: number } | { clear: true };

interface OverlaySurface {
  win: BrowserWindow;
  display: Display;
  loaded: Promise<void>;
}

let surfaces: OverlaySurface[] = [];
let displayHooked = false;

function makeWindow(display: Display, page: string): OverlaySurface {
  const { bounds } = display;
  const win = new BrowserWindow({
    x: bounds.x,
    y: bounds.y,
    width: bounds.width,
    height: bounds.height,
    transparent: true,
    backgroundColor: "#00000000",
    frame: false,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    skipTaskbar: true,
    focusable: false,
    hasShadow: false,
    roundedCorners: false,
    alwaysOnTop: true,
    fullscreenable: false,
    show: false,
    // 'panel' (macOS) floats above other apps' fullscreen spaces without activating; ignored elsewhere.
    type: process.platform === "darwin" ? "panel" : undefined,
    webPreferences: { contextIsolation: true, nodeIntegration: false, javascript: true },
  });
  win.setIgnoreMouseEvents(true);
  win.setAlwaysOnTop(true, "screen-saver");
  try {
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  } catch {
    /* not on every platform */
  }
  const loaded = win.loadURL(pathToFileURL(page).href).then(() => undefined);
  win.showInactive();
  return { win, display, loaded };
}

function ensureWindows(page: string): void {
  surfaces = surfaces.filter((s) => !s.win.isDestroyed());
  if (surfaces.length === 0) surfaces = screen.getAllDisplays().map((d) => makeWindow(d, page));
  if (!displayHooked) {
    displayHooked = true;
    const rebuild = () => destroyOverlay();
    screen.on("display-added", rebuild);
    screen.on("display-removed", rebuild);
    screen.on("display-metrics-changed", rebuild);
  }
}

/**
 * The embedder the local host takes (startHost `computer.overlayEmbedder`). `page` is the local host's overlay page.
 * `show` resolves true once every display's window shows the payload.
 */
export function overlayEmbedder(page: string): { show(payload: OverlayPayload): Promise<boolean> } {
  return {
    async show(payload) {
      ensureWindows(page);
      const results = await Promise.all(
        surfaces.map(async (s) => {
          if (s.win.isDestroyed()) return false;
          await s.loaded;
          const p = "clear" in payload ? { clear: true } : { ...payload, ox: s.display.bounds.x, oy: s.display.bounds.y };
          return (await s.win.webContents.executeJavaScript(`window.__show(${JSON.stringify(p)})`).catch(() => false)) === true;
        }),
      );
      return results.every(Boolean);
    },
  };
}

/** Tear the overlay windows down (sign-out, quit, a display change). */
export function destroyOverlay(): void {
  for (const s of surfaces) if (!s.win.isDestroyed()) s.win.destroy();
  surfaces = [];
}
