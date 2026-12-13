/**
 * Occlusion-free per-window capture for {@link import("./computer.js").DesktopComputer.captureWindow}. Each OS gets a
 * native ladder, detected ONCE per process and capability-gated like every sensor: when every rung fails the stream
 * reports "window capture unavailable" (null). The whole screen is the local host's computer driver; nothing here
 * crops a full-screen grab.
 *
 *   - macOS: `screencapture -l <CGWindowID>` — captures exactly one window occlusion-free. The
 *     `get-windows` id IS the CGWindowID (its Swift binary reads `kCGWindowNumber`), and the only
 *     permission needed is Screen Recording.
 *   - Windows: a PowerShell helper (scripts/print-window.ps1) that P/Invokes `PrintWindow` with
 *     `PW_RENDERFULLCONTENT`. The `get-windows` id is the HWND cast to LONG (Sources/windows/main.cc
 *     `obj.Set("id", (LONG)hwnd)`), so sign-extending it back to an IntPtr recovers the real HWND;
 *     the helper also re-finds the window by pid+title if the handle has gone stale.
 *   - Linux/Wayland: grim with sway-tree geometry (wlroots), gnome-screenshot -w (active window
 *     only), then the xdg-desktop-portal Screenshot D-Bus call (full screen with user consent,
 *     cropped to the window when geometry is known).
 *   - Linux/X11: `import -window <id>` (ImageMagick) or `xwd | convert` — XGetImage on the window
 *     itself, which a compositor serves from the window's own backing store (occlusion-free there).
 *
 * Everything here returns raw image bytes; the caller scales + re-encodes them (sharp) as JPEG.
 */
import { execFile, spawn } from "node:child_process";
import { accessSync, constants, existsSync } from "node:fs";
import { readFile, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import sharp from "sharp";

const execFileAsync = promisify(execFile);

/** Generous cap for image bytes piped over stdout (grim / import / convert). */
const IMG_MAX_BUFFER = 64 * 1024 * 1024;
/** Per-capture wall clock for the non-interactive methods. */
const CAPTURE_TIMEOUT_MS = 10_000;
/** The portal's first call can pop a consent dialog — give the human time to answer it. */
const PORTAL_TIMEOUT_MS = 60_000;

/** What the ladder needs to know about the target window (built from a get-windows result). */
export interface WindowCaptureTarget {
  /** get-windows id, stringified (CGWindowID / HWND-as-LONG / X11 client-leader-or-window id). */
  id: string;
  title: string;
  /** Owner process id — used to re-find the window when the raw id can't be used directly. */
  pid?: number;
  /** Window bounds in screen space — used to crop full-screen rungs (portal). */
  bounds?: { x: number; y: number; width: number; height: number };
  /** True when this window is frontmost — gates rungs that can only shoot the active window. */
  frontmost?: boolean;
}

export type WindowCaptureMethod =
  | "screencapture" // macOS: per-window CGWindowID capture
  | "printwindow" // Windows: PrintWindow(PW_RENDERFULLCONTENT) via PowerShell helper
  | "grim-sway" // Wayland/wlroots: grim region capture with swaymsg geometry
  | "gnome-screenshot" // Wayland/GNOME: active-window shot (frontmost target only)
  | "portal" // Wayland: xdg-desktop-portal Screenshot (consent), cropped to bounds
  | "x11-import" // X11: ImageMagick `import -window`
  | "x11-xwd"; // X11: xwd | convert

// ─── method detection (once per process) ──────────────────────────────────────

let detected: WindowCaptureMethod[] | undefined;

/** PATH lookup without spawning a shell (works identically under tsx, tsc dist, and the desktop
 *  app's esbuild CJS bundle — no reliance on CWD or `which`). */
function findOnPath(cmd: string): string | null {
  const exts = process.platform === "win32" ? [".exe", ".cmd", ".bat", ""] : [""];
  for (const dir of (process.env.PATH ?? "").split(delimiter)) {
    if (!dir) continue;
    for (const ext of exts) {
      const p = join(dir, cmd + ext);
      try {
        accessSync(p, constants.X_OK);
        return p;
      } catch {
        // keep scanning
      }
    }
  }
  return null;
}

function isWayland(): boolean {
  return (
    Boolean(process.env.WAYLAND_DISPLAY) ||
    (process.env.XDG_SESSION_TYPE ?? "").toLowerCase().includes("wayland")
  );
}

/**
 * Resolve the PowerShell helper. It ships as `scripts/print-window.ps1` next to src/ and dist/
 * (module-URL-relative), and the desktop app's esbuild step copies it beside the bundle
 * (`__dirname`-relative; inside an asar we hop to the unpacked twin, since powershell.exe can't
 * read asar archives).
 */
function resolvePrintWindowScript(): string | null {
  const candidates: string[] = [];
  try {
    // ESM (tsx on src/, or the tsc dist/ build): scripts/ is a sibling of this module's dir.
    const url = import.meta.url;
    if (url) candidates.push(fileURLToPath(new URL("../scripts/print-window.ps1", url)));
  } catch {
    // CJS bundle: esbuild compiles `import.meta` to {} — fall through to __dirname.
  }
  if (typeof __dirname === "string") {
    candidates.push(join(__dirname, "print-window.ps1"));
    candidates.push(join(__dirname, "..", "scripts", "print-window.ps1"));
  }
  for (const c of candidates) {
    const real = c.includes(`app.asar${sep}`)
      ? c.replace(`app.asar${sep}`, `app.asar.unpacked${sep}`)
      : c;
    if (existsSync(real)) return real;
  }
  return null;
}

/** Absolute powershell.exe (Electron's PATH can be minimal), falling back to PATH lookup. */
function powershellBin(): string | null {
  if (process.env.SystemRoot) {
    const p = join(
      process.env.SystemRoot,
      "System32",
      "WindowsPowerShell",
      "v1.0",
      "powershell.exe",
    );
    if (existsSync(p)) return p;
  }
  return findOnPath("powershell");
}

/**
 * Detect the ordered capture ladder for this machine. Pure env/PATH inspection (no spawns), cached
 * for the process lifetime, and logged once so operators can see which rung a host will use.
 * An empty ladder is honest: the caller reports "window capture unavailable".
 */
export function detectWindowCaptureMethods(): WindowCaptureMethod[] {
  if (detected) return detected;
  const ladder: WindowCaptureMethod[] = [];
  if (process.platform === "darwin") {
    // /usr/sbin/screencapture ships with every macOS; PATH lookup is just belt-and-braces.
    if (existsSync("/usr/sbin/screencapture") || findOnPath("screencapture"))
      ladder.push("screencapture");
  } else if (process.platform === "win32") {
    if (powershellBin() && resolvePrintWindowScript()) ladder.push("printwindow");
  } else if (process.platform === "linux") {
    if (isWayland()) {
      if (findOnPath("grim") && findOnPath("swaymsg") && process.env.SWAYSOCK)
        ladder.push("grim-sway");
      if (findOnPath("gnome-screenshot")) ladder.push("gnome-screenshot");
      if (findOnPath("gdbus")) ladder.push("portal");
    } else {
      if (findOnPath("import")) ladder.push("x11-import");
      if (findOnPath("xwd") && findOnPath("convert")) ladder.push("x11-xwd");
    }
  }
  detected = ladder;
  console.log(
    `[host] window capture: ${ladder.length ? ladder.join(" → ") : "none"}`,
  );
  return detected;
}

// ─── capture entry ────────────────────────────────────────────────────────────

/**
 * Capture one window occlusion-free via the best native method available, or null when no rung
 * succeeds (window capture is then unavailable). Never throws.
 */
export async function captureWindowNative(win: WindowCaptureTarget): Promise<Buffer | null> {
  for (const method of detectWindowCaptureMethods()) {
    try {
      const buf = await captureVia(method, win);
      if (buf && buf.length > 0) return buf;
    } catch {
      // Rung failed (window gone, tool errored, permission denied) — try the next one.
    }
  }
  return null;
}

function captureVia(method: WindowCaptureMethod, win: WindowCaptureTarget): Promise<Buffer | null> {
  switch (method) {
    case "screencapture":
      return captureMacScreencapture(win);
    case "printwindow":
      return captureWinPrintWindow(win);
    case "grim-sway":
      return captureGrimSway(win);
    case "gnome-screenshot":
      return captureGnomeScreenshot(win);
    case "portal":
      return capturePortal(win);
    case "x11-import":
      return captureX11(win, "import");
    case "x11-xwd":
      return captureX11(win, "xwd");
  }
}

function tmpFile(ext: string): string {
  return join(
    tmpdir(),
    `cagi-win-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}.${ext}`,
  );
}

async function readAndUnlink(path: string): Promise<Buffer | null> {
  try {
    const buf = await readFile(path);
    return buf.length > 0 ? buf : null;
  } finally {
    await unlink(path).catch(() => {});
  }
}

// ─── macOS: screencapture -l <CGWindowID> ─────────────────────────────────────

async function captureMacScreencapture(win: WindowCaptureTarget): Promise<Buffer | null> {
  const id = Number(win.id);
  if (!Number.isFinite(id) || id <= 0) return null;
  const out = tmpFile("jpg");
  const bin = existsSync("/usr/sbin/screencapture") ? "/usr/sbin/screencapture" : "screencapture";
  // -x no sound, -o no window shadow, -l exactly this window (occlusion-free, straight from the
  // window server). Non-zero exit (window closed, permission missing) rejects → next rung.
  await execFileAsync(bin, ["-x", "-o", "-l", String(id), "-t", "jpg", out], {
    timeout: CAPTURE_TIMEOUT_MS,
  });
  return readAndUnlink(out);
}

// ─── Windows: PrintWindow(PW_RENDERFULLCONTENT) via the .ps1 helper ───────────

async function captureWinPrintWindow(win: WindowCaptureTarget): Promise<Buffer | null> {
  const ps = powershellBin();
  const script = resolvePrintWindowScript();
  if (!ps || !script) return null;
  const out = tmpFile("jpg");
  const args = [
    "-NoProfile",
    "-NonInteractive",
    "-ExecutionPolicy",
    "Bypass",
    "-File",
    script,
    "-WindowId",
    win.id,
    "-OutFile",
    out,
  ];
  // pid + title let the helper re-find the window when the raw handle has gone stale.
  if (win.pid) args.push("-ProcessId", String(win.pid));
  if (win.title) args.push("-Title", win.title);
  await execFileAsync(ps, args, { timeout: CAPTURE_TIMEOUT_MS, windowsHide: true });
  return readAndUnlink(out);
}

// ─── Linux/Wayland ────────────────────────────────────────────────────────────

interface SwayNode {
  pid?: number;
  name?: string | null;
  rect?: { x: number; y: number; width: number; height: number };
  visible?: boolean;
  nodes?: SwayNode[];
  floating_nodes?: SwayNode[];
}

/** Depth-first walk of the sway tree for the best window match (pid+title > pid > title). */
function findSwayNode(root: SwayNode, win: WindowCaptureTarget): SwayNode | null {
  let byPid: SwayNode | null = null;
  let byTitle: SwayNode | null = null;
  const visit = (n: SwayNode): SwayNode | null => {
    const isWindow = Boolean(n.pid && n.rect && n.rect.width > 0 && n.rect.height > 0);
    if (isWindow) {
      const pidMatch = win.pid !== undefined && n.pid === win.pid;
      const titleMatch = Boolean(win.title && n.name === win.title);
      if (pidMatch && titleMatch) return n;
      if (pidMatch && !byPid) byPid = n;
      if (titleMatch && !byTitle) byTitle = n;
    }
    for (const child of [...(n.nodes ?? []), ...(n.floating_nodes ?? [])]) {
      const hit = visit(child);
      if (hit) return hit;
    }
    return null;
  };
  return visit(root) ?? byTitle ?? byPid;
}

/**
 * wlroots/sway: resolve the window's geometry from the compositor tree, then grim that region to
 * stdout. (Region capture is screen content, so a fully covered window still shows the cover — but
 * it is the only flicker-free per-window path wlroots offers without the portal, and on sway the
 * target is almost always the visible container the agent just listed.)
 */
async function captureGrimSway(win: WindowCaptureTarget): Promise<Buffer | null> {
  const { stdout } = await execFileAsync("swaymsg", ["-t", "get_tree"], {
    timeout: CAPTURE_TIMEOUT_MS,
    maxBuffer: 16 * 1024 * 1024,
  });
  const node = findSwayNode(JSON.parse(stdout) as SwayNode, win);
  const r = node?.rect;
  if (!r || r.width <= 0 || r.height <= 0) return null;
  const img = await execFileAsync(
    "grim",
    ["-t", "jpeg", "-g", `${r.x},${r.y} ${r.width}x${r.height}`, "-"],
    {
      timeout: CAPTURE_TIMEOUT_MS,
      maxBuffer: IMG_MAX_BUFFER,
      encoding: "buffer",
    },
  );
  return img.stdout.length > 0 ? img.stdout : null;
}

/** GNOME Wayland: `gnome-screenshot -w` shoots the ACTIVE window only — gate on frontmost so we
 *  never stream the wrong window. */
async function captureGnomeScreenshot(win: WindowCaptureTarget): Promise<Buffer | null> {
  if (!win.frontmost) return null;
  const out = tmpFile("png");
  await execFileAsync("gnome-screenshot", ["-w", "-f", out], { timeout: CAPTURE_TIMEOUT_MS });
  return readAndUnlink(out);
}

/** The portal needs consent once; a denial would otherwise re-prompt every frame, so remember it. */
let portalDenied = false;

/**
 * xdg-desktop-portal Screenshot: ask the portal for a (full-screen) shot over D-Bus and crop to the
 * window's bounds when known. The reply arrives as a `Request.Response` signal, so we watch the
 * portal's signals with `gdbus monitor` while issuing the call. `interactive:false` means the
 * compositor prompts the user the first time and (on portals with a permission store) silently
 * allows after that.
 */
async function capturePortal(win: WindowCaptureTarget): Promise<Buffer | null> {
  if (portalDenied) return null;
  const token = `cagi${Date.now().toString(36)}${Math.floor(Math.random() * 1e6)}`;
  const monitor = spawn(
    "gdbus",
    ["monitor", "--session", "--dest", "org.freedesktop.portal.Desktop"],
    {
      stdio: ["ignore", "pipe", "ignore"],
    },
  );
  try {
    const response = new Promise<{ code: number; uri?: string }>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("portal timeout")), PORTAL_TIMEOUT_MS);
      let acc = "";
      monitor.stdout.on("data", (chunk: Buffer) => {
        acc += chunk.toString("utf8");
        // Match only OUR request (the object path embeds our handle_token).
        const m = acc.match(
          new RegExp(
            `/request/[^:]*${token}: org\\.freedesktop\\.portal\\.Request\\.Response \\(uint32 (\\d+)(?:, .*?'uri': <'([^']+)'>)?`,
            "s",
          ),
        );
        if (m) {
          clearTimeout(timer);
          resolve({ code: Number(m[1]), uri: m[2] });
        }
      });
      monitor.on("error", (err) => {
        clearTimeout(timer);
        reject(err);
      });
      monitor.on("exit", () => {
        clearTimeout(timer);
        reject(new Error("gdbus monitor exited"));
      });
    });
    // Give the monitor a beat to attach before firing the request.
    await new Promise((r) => setTimeout(r, 150));
    await execFileAsync(
      "gdbus",
      [
        "call",
        "--session",
        "--dest",
        "org.freedesktop.portal.Desktop",
        "--object-path",
        "/org/freedesktop/portal/desktop",
        "--method",
        "org.freedesktop.portal.Screenshot.Screenshot",
        "",
        `{'handle_token': <'${token}'>, 'interactive': <false>}`,
      ],
      { timeout: CAPTURE_TIMEOUT_MS },
    );
    const { code, uri } = await response;
    if (code !== 0 || !uri) {
      // User denied (or portal cancelled) — don't re-prompt on every frame for this process.
      portalDenied = true;
      return null;
    }
    const path = decodeURIComponent(uri.replace(/^file:\/\//, ""));
    const full = await readAndUnlink(path);
    if (!full) return null;
    const b = win.bounds;
    if (!b || b.width <= 0 || b.height <= 0) return full; // no geometry — honest full-screen frame
    // Crop to the window. Bounds come from get-windows (XWayland coords) — clamp to the image.
    const img = sharp(full);
    const meta = await img.metadata();
    const w = meta.width ?? 0;
    const h = meta.height ?? 0;
    if (!w || !h) return full;
    const left = Math.max(0, Math.min(b.x, w - 1));
    const top = Math.max(0, Math.min(b.y, h - 1));
    const cw = Math.max(1, Math.min(b.width, w - left));
    const ch = Math.max(1, Math.min(b.height, h - top));
    return img.extract({ left, top, width: cw, height: ch }).png().toBuffer();
  } finally {
    monitor.kill();
  }
}

// ─── Linux/X11: per-window XGetImage via import / xwd ─────────────────────────

/**
 * get-windows' Linux `id` is the WM_CLIENT_LEADER window when the app sets one (usually a hidden
 * 1×1 leader shared by all the app's windows) — drawing from it captures nothing. Re-resolve the
 * REAL window id from `_NET_CLIENT_LIST_STACKING`: if our id is itself in the stacking list use it,
 * otherwise find the stacked window whose WM_CLIENT_LEADER is our id (preferring an exact title
 * match when one app has several windows). Cached per id; dropped on capture failure.
 */
const x11IdCache = new Map<string, string>();

async function resolveX11WindowId(win: WindowCaptureTarget): Promise<string | null> {
  const cached = x11IdCache.get(win.id);
  if (cached) return cached;
  const target = Number(win.id);
  if (!Number.isFinite(target) || target <= 0) return null;
  const { stdout } = await execFileAsync("xprop", ["-root", "_NET_CLIENT_LIST_STACKING"], {
    timeout: CAPTURE_TIMEOUT_MS,
  });
  const stacked = [...stdout.matchAll(/0x[0-9a-f]+/gi)].map((m) => m[0]);
  if (stacked.length === 0) return null;
  const targetHex = `0x${target.toString(16)}`;
  if (stacked.some((id) => Number.parseInt(id, 16) === target)) {
    x11IdCache.set(win.id, targetHex);
    return targetHex;
  }
  // Walk top-of-stack first so overlapping same-app windows resolve to the one in front.
  let leaderMatch: string | null = null;
  for (const wid of [...stacked].reverse()) {
    let props: string;
    try {
      const r = await execFileAsync(
        "xprop",
        ["-id", wid, "WM_CLIENT_LEADER", "_NET_WM_NAME", "WM_NAME"],
        { timeout: CAPTURE_TIMEOUT_MS, env: { ...process.env, LC_ALL: "C.utf8" } },
      );
      props = r.stdout;
    } catch {
      continue; // window vanished mid-walk
    }
    const leader = props.match(/WM_CLIENT_LEADER\(WINDOW\):[^#]*# (0x[0-9a-f]+)/i)?.[1];
    if (!leader || Number.parseInt(leader, 16) !== target) continue;
    const name = props.match(
      /(?:_NET_WM_NAME\(UTF8_STRING\)|WM_NAME\(STRING\)) = "((?:[^"\\]|\\.)*)"/,
    )?.[1];
    if (win.title && name === win.title) {
      x11IdCache.set(win.id, wid);
      return wid;
    }
    leaderMatch ??= wid;
  }
  if (leaderMatch) x11IdCache.set(win.id, leaderMatch);
  return leaderMatch;
}

async function captureX11(
  win: WindowCaptureTarget,
  tool: "import" | "xwd",
): Promise<Buffer | null> {
  const wid = await resolveX11WindowId(win);
  if (!wid) return null;
  try {
    if (tool === "import") {
      // XGetImage on the window itself — a compositor serves the window's own backing store, so
      // overlapping windows don't bleed in. -silent suppresses the capture beep/flash.
      const r = await execFileAsync("import", ["-silent", "-window", wid, "jpg:-"], {
        timeout: CAPTURE_TIMEOUT_MS,
        maxBuffer: IMG_MAX_BUFFER,
        encoding: "buffer",
      });
      return r.stdout.length > 0 ? r.stdout : null;
    }
    // xwd dumps the window; convert turns the dump into JPEG. The ids are our own hex strings, so
    // the shell pipeline is injection-safe.
    const r = await execFileAsync(
      "/bin/sh",
      ["-c", `xwd -silent -id ${wid} | convert xwd:- jpg:-`],
      {
        timeout: CAPTURE_TIMEOUT_MS,
        maxBuffer: IMG_MAX_BUFFER,
        encoding: "buffer",
      },
    );
    return r.stdout.length > 0 ? r.stdout : null;
  } catch (err) {
    // Stale resolution (window closed / replaced) — drop the cache so the next tick re-resolves.
    x11IdCache.delete(win.id);
    throw err;
  }
}
