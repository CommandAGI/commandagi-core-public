/**
 * The bare-CLI **scene presenter** — when an agent PRESENTS a scene (the `present` control action) and
 * there's no Electron embedder, we render it natively here: an OPAQUE, always-on-top, fullscreen window
 * that loads the shared {@link SCENE_HOST_HTML} (which mounts the right renderer per scene kind — face,
 * canvas, whiteboard, media, html, mirror). This is the output dual of the local host's screen overlay
 * (packages/runtime/local-host/overlay.mjs): overlay paints a transparent layer ATOP the screen, present OWNS the surface.
 *
 * A per-OS helper reads one JSON command per line on stdin (`{t:"scene"|"faceLevel"|"wbOp"|"mirror"|"stop"}`)
 * and drives the page via `window.__applyScene` / `__faceLevel` / `__whiteboardOp` / `__mirrorFrame`.
 * Linux (GTK3+WebKit2) is implemented + is the validated path; on macOS/Windows the bare CLI degrades to
 * a no-op (the Electron desktop app is the turnkey presenter there, exactly like the overlay renderer).
 */
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SCENE_HOST_HTML } from "./present-helpers.js";

/** The Linux presenter: an opaque, override-redirect, keep-above, fullscreen GTK window running the
 *  scene host in a WebKit2 WebView. Mirrors the overlay Linux helper but opaque + scene-driven. */
const LINUX_PRESENT_PY = `
import sys, json, gi
gi.require_version("Gtk", "3.0")
gi.require_version("WebKit2", "4.1")
from gi.repository import Gtk, WebKit2, GLib, Gdk

HTML_PATH = sys.argv[1]
with open(HTML_PATH, "r") as f:
    HTML = f.read()

win = Gtk.Window(type=Gtk.WindowType.TOPLEVEL)
win.set_decorated(False)
win.set_keep_above(True)
win.set_skip_taskbar_hint(True)
try:
    win.fullscreen()
except Exception:
    win.maximize()
web = WebKit2.WebView()
win.add(web)
web.load_html(HTML, "file://" + HTML_PATH)
win.show_all()

_ready = {"v": False}
def _on_load(w, ev):
    if ev == WebKit2.LoadEvent.FINISHED:
        _ready["v"] = True
web.connect("load-changed", _on_load)

def run_js(js):
    try:
        web.run_javascript(js, None, None, None)
    except Exception:
        pass

def dispatch(cmd):
    t = cmd.get("t")
    if t == "scene":
        run_js("window.__applyScene && window.__applyScene(%s);" % json.dumps(cmd.get("scene") or {}))
    elif t == "faceLevel":
        run_js("window.__faceLevel && window.__faceLevel(%s);" % json.dumps(cmd.get("level") or 0))
    elif t == "wbOp":
        run_js("window.__whiteboardOp && window.__whiteboardOp(%s);" % json.dumps(cmd.get("op") or {}))
    elif t == "wbState":
        run_js("window.__whiteboardState && window.__whiteboardState(%s);" % json.dumps(cmd.get("state") or {}))
    elif t == "mirror":
        run_js("window.__mirrorFrame && window.__mirrorFrame(%s);" % json.dumps(cmd.get("url") or ""))
    elif t == "stop":
        Gtk.main_quit()

def on_stdin(source, condition):
    line = source.readline()
    if not line:
        Gtk.main_quit()
        return False
    line = line.strip()
    if line:
        try:
            cmd = json.loads(line)
        except Exception:
            return True
        if _ready["v"]:
            dispatch(cmd)
        else:
            GLib.timeout_add(120, lambda: (dispatch(cmd), False)[1])
    return True

GLib.io_add_watch(sys.stdin, GLib.IO_IN, on_stdin)
Gtk.main()
`;

interface HelperSpec {
  cmd: string;
  args: string[];
}

export class PresentRenderer {
  private proc: ChildProcess | null = null;
  private spec: HelperSpec | null = null;
  private prepared = false;
  private unsupported = false;
  private lastScene: Record<string, unknown> | null = null;

  /** Present a scene (a `@commandagi/core` PresentProgram `{ scene, outputId?, ttlMs? }`). */
  present(program: Record<string, unknown>): void {
    const scene = (program?.scene ?? {}) as Record<string, unknown>;
    this.lastScene = scene;
    this.write({ t: "scene", scene });
  }

  /** Hand the display back (close the presenter). */
  stop(): void {
    this.write({ t: "stop" });
    this.destroy();
  }

  /** Drive a presented `face` scene's mouth (0..1) while the embodiment is speaking. */
  faceLevel(level: number): void {
    if (!this.proc) return;
    this.write({ t: "faceLevel", level });
  }

  /** Live-update a presented whiteboard (`{ channelId, op?, full? }`). */
  whiteboard(payload: Record<string, unknown>): void {
    if (!this.proc) return;
    if (Array.isArray(payload.full)) this.write({ t: "wbState", state: { ops: payload.full } });
    else if (payload.op) this.write({ t: "wbOp", op: payload.op });
  }

  destroy(): void {
    try {
      this.proc?.stdin?.end();
      this.proc?.kill();
    } catch {
      /* already gone */
    }
    this.proc = null;
  }

  private write(cmd: Record<string, unknown>): void {
    if (this.unsupported) return;
    const proc = this.ensure();
    if (!proc?.stdin) return;
    try {
      proc.stdin.write(JSON.stringify(cmd) + "\n");
    } catch {
      this.proc = null;
    }
  }

  private ensure(): ChildProcess | null {
    if (this.proc && this.proc.exitCode === null && !this.proc.killed) return this.proc;
    const spec = this.helperSpec();
    if (!spec) {
      this.unsupported = true;
      return null;
    }
    try {
      this.proc = spawn(spec.cmd, spec.args, {
        stdio: ["pipe", "ignore", "ignore"],
        windowsHide: true,
      });
      this.proc.on("error", () => {
        this.unsupported = true;
        this.proc = null;
      });
      this.proc.on("exit", () => {
        this.proc = null;
      });
      // Re-assert the last scene on a fresh helper (e.g. after a crash/respawn).
      if (this.lastScene) {
        try {
          this.proc.stdin?.write(JSON.stringify({ t: "scene", scene: this.lastScene }) + "\n");
        } catch {
          /* will retry on next write */
        }
      }
      return this.proc;
    } catch {
      this.unsupported = true;
      return null;
    }
  }

  private helperSpec(): HelperSpec | null {
    if (this.prepared) return this.spec;
    this.prepared = true;
    try {
      const dir = mkdtempSync(join(tmpdir(), "cagi-present-"));
      const htmlPath = join(dir, "scene.html");
      writeFileSync(htmlPath, SCENE_HOST_HTML, "utf8");
      if (process.platform === "linux") {
        const p = join(dir, "present_helper.py");
        writeFileSync(p, LINUX_PRESENT_PY, "utf8");
        this.spec = { cmd: "python3", args: [p, htmlPath] };
      } else {
        // macOS / Windows bare CLI: no built-in presenter — the Electron desktop app is the turnkey
        // presenter there (it provides the onPresent hook). Degrade to a no-op rather than fail.
        this.spec = null;
      }
    } catch {
      this.spec = null;
    }
    return this.spec;
  }
}
