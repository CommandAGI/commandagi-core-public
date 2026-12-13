/**
 * DesktopStructureProvider — native accessibility-tree capture for a registered desktop, the
 * "DOM-eyes" analogue of the cloud runtime's a11y path. Implements host-core's {@link StructureProvider}
 * by shelling out to each OS's accessibility API:
 *
 *   - macOS   → AXUIElement via JXA (`osascript -l JavaScript`): walk System Events' frontmost app.
 *   - Windows → UI Automation via PowerShell: walk the foreground window's control tree.
 *   - Linux   → AT-SPI2 via `python3` + gobject-introspection (gir1.2-atspi-2.0): walk active windows.
 *
 * Every backend returns the SAME flat shape host-core expects ({@link StructureCapture}): elements
 * with a screen-coordinate bbox + role + text, plus the screen `viewport` the bboxes live in (so the
 * caller normalizes against the captured frame). Capability-gated: `available()` is true only on the
 * matching platform; a backend that errors at runtime returns an empty element list (never throws).
 */
import { spawn } from "node:child_process";
import type {
  StructureCapture,
  StructureElementLite,
  StructureProvider,
} from "@commandagi/host-core";

const CAP = 400; // max elements returned — keeps the payload + walk bounded on dense UIs.

/** Run a command, feed `input` on stdin, resolve stdout (or "" on any failure / timeout). */
function run(cmd: string, args: string[], input: string, timeoutMs = 8000): Promise<string> {
  return new Promise((resolve) => {
    let out = "";
    let done = false;
    const finish = (v: string) => {
      if (!done) {
        done = true;
        resolve(v);
      }
    };
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(cmd, args, { stdio: ["pipe", "pipe", "ignore"] });
    } catch {
      return finish("");
    }
    const timer = setTimeout(() => {
      try {
        child.kill("SIGKILL");
      } catch {
        /* already gone */
      }
      finish("");
    }, timeoutMs);
    child.stdout?.on("data", (d) => (out += String(d)));
    child.on("error", () => {
      clearTimeout(timer);
      finish("");
    });
    child.on("close", () => {
      clearTimeout(timer);
      finish(out);
    });
    try {
      child.stdin?.end(input);
    } catch {
      /* spawn already failed */
    }
  });
}

function parseElements(stdout: string): {
  viewport?: { width: number; height: number };
  elements: StructureElementLite[];
} {
  try {
    const j = JSON.parse(stdout) as {
      viewport?: { width: number; height: number };
      elements?: StructureElementLite[];
    };
    const elements = Array.isArray(j.elements) ? j.elements.slice(0, CAP) : [];
    return { viewport: j.viewport, elements };
  } catch {
    return { elements: [] };
  }
}

// ─── macOS (AXUIElement via JXA) ────────────────────────────────────────────────
// Walks the frontmost application's windows. AX positions/sizes are in screen POINTS (top-left
// origin); we report the main screen size in points as the viewport so normalization stays consistent
// with the screenshot (which covers the same screen). Requires Accessibility permission for the host.
const MAC_JXA = `
ObjC.import('AppKit');
function run() {
  var out = [];
  var CAP = ${CAP};
  function walk(el, depth) {
    if (out.length >= CAP || depth > 14) return;
    var pos, size, role, title, desc, val;
    try { pos = el.position(); } catch (e) {}
    try { size = el.size(); } catch (e) {}
    if (pos && size && size.length === 2 && size[0] > 0 && size[1] > 0) {
      try { role = el.role(); } catch (e) {}
      try { title = el.title(); } catch (e) {}
      try { desc = el.description(); } catch (e) {}
      try { val = el.value(); } catch (e) {}
      var text = (title || desc || (typeof val === 'string' ? val : '') || '').toString().slice(0, 80);
      var e = { bbox: { x: pos[0], y: pos[1], width: size[0], height: size[1] } };
      if (role) e.aria_role = String(role);
      if (text) e.text = text;
      out.push(e);
    }
    var kids = [];
    try { kids = el.uiElements(); } catch (e) {}
    for (var i = 0; i < kids.length && out.length < CAP; i++) walk(kids[i], depth + 1);
  }
  try {
    var se = Application('System Events');
    var procs = se.applicationProcesses.whose({ frontmost: true });
    var wins = procs.length ? procs[0].windows() : [];
    for (var i = 0; i < wins.length; i++) walk(wins[i], 0);
  } catch (e) {}
  var vw = 0, vh = 0;
  try { var f = $.NSScreen.mainScreen.frame; vw = f.size.width; vh = f.size.height; } catch (e) {}
  return JSON.stringify({ viewport: { width: vw, height: vh }, elements: out });
}
`;

async function captureMac(): Promise<StructureCapture> {
  const stdout = await run("osascript", ["-l", "JavaScript", "-"], MAC_JXA);
  const { viewport, elements } = parseElements(stdout);
  return { source: "ax", viewport, elements };
}

// ─── Windows (UI Automation via PowerShell) ─────────────────────────────────────
// Walks the foreground window's control tree (ControlViewWalker). BoundingRectangle is in physical
// screen pixels; viewport is the virtual screen size. Bounded depth + count.
const WIN_PS = `
$ErrorActionPreference = 'SilentlyContinue'
Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes,System.Windows.Forms | Out-Null
Add-Type @"
using System; using System.Runtime.InteropServices;
public class CagiU { [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow(); }
"@ | Out-Null
$cap = ${CAP}
$results = New-Object System.Collections.ArrayList
$h = [CagiU]::GetForegroundWindow()
$root = $null
try { if ($h -ne [IntPtr]::Zero) { $root = [System.Windows.Automation.AutomationElement]::FromHandle($h) } } catch {}
if ($root -eq $null) { $root = [System.Windows.Automation.AutomationElement]::RootElement }
$walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker
function Walk($el, $depth) {
  if ($el -eq $null -or $results.Count -ge $cap -or $depth -gt 14) { return }
  try {
    $r = $el.Current.BoundingRectangle
    if ($r.Width -gt 0 -and $r.Height -gt 0) {
      $name = $el.Current.Name
      if ($name.Length -gt 80) { $name = $name.Substring(0,80) }
      $obj = [ordered]@{ bbox = [ordered]@{ x = [int]$r.X; y = [int]$r.Y; width = [int]$r.Width; height = [int]$r.Height }; aria_role = $el.Current.LocalizedControlType }
      if ($name) { $obj.text = $name }
      [void]$results.Add($obj)
    }
  } catch {}
  $child = $walker.GetFirstChild($el)
  while ($child -ne $null -and $results.Count -lt $cap) { Walk $child ($depth + 1); $child = $walker.GetNextSibling($child) }
}
Walk $root 0
$vw = [System.Windows.Forms.SystemInformation]::VirtualScreen.Width
$vh = [System.Windows.Forms.SystemInformation]::VirtualScreen.Height
[ordered]@{ viewport = [ordered]@{ width = $vw; height = $vh }; elements = $results } | ConvertTo-Json -Depth 6 -Compress
`;

async function captureWin(): Promise<StructureCapture> {
  const stdout = await run(
    "powershell",
    ["-NoProfile", "-NonInteractive", "-Command", "-"],
    WIN_PS,
  );
  const { viewport, elements } = parseElements(stdout);
  return { source: "uia", viewport, elements };
}

// ─── Linux (AT-SPI2 via python3 gobject-introspection) ──────────────────────────
// Walks the active application's windows. Atspi component extents are screen-absolute pixels. Requires
// the at-spi2 service running + gir1.2-atspi-2.0. Shared logic with the cloud runtime's a11y_linux.
const LINUX_PY = `
import json, sys
els = []
CAP = ${CAP}
def walk(node, depth):
    if len(els) >= CAP or depth > 14:
        return
    try:
        comp = node.queryComponent()
    except Exception:
        comp = None
    if comp is not None:
        try:
            ex = comp.getExtents(0)  # 0 = ATSPI_COORD_TYPE_SCREEN
        except Exception:
            ex = None
        if ex is not None and ex.width > 0 and ex.height > 0:
            try: role = node.getRoleName()
            except Exception: role = None
            try: name = node.name or ""
            except Exception: name = ""
            e = {"bbox": {"x": int(ex.x), "y": int(ex.y), "width": int(ex.width), "height": int(ex.height)}}
            if role: e["aria_role"] = role
            if name: e["text"] = name[:80]
            els.append(e)
    try: n = node.childCount
    except Exception: n = 0
    for i in range(n):
        if len(els) >= CAP: break
        try: child = node.getChildAtIndex(i)
        except Exception: child = None
        if child is not None: walk(child, depth + 1)
try:
    import gi
    gi.require_version("Atspi", "2.0")
    from gi.repository import Atspi
    Atspi.init()
    desktop = Atspi.get_desktop(0)
    for i in range(desktop.childCount):
        app = desktop.getChildAtIndex(i)
        if app is None: continue
        try: states = app.getState()
        except Exception: states = None
        for j in range(app.childCount):
            if len(els) >= CAP: break
            walk(app.getChildAtIndex(j), 0)
        if len(els) >= CAP: break
except Exception as e:
    print(json.dumps({"elements": [], "error": str(e)})); sys.exit(0)
print(json.dumps({"elements": els}))
`;

async function captureLinux(): Promise<StructureCapture> {
  const py = process.env.COMMANDAGI_PYTHON ?? "python3";
  const stdout = await run(py, ["-c", LINUX_PY], "");
  const { viewport, elements } = parseElements(stdout);
  return { source: "atspi", viewport, elements };
}

/** The platform-dispatching native structure provider. Construct once and pass to HostClient. */
export class DesktopStructureProvider implements StructureProvider {
  private readonly plat = process.platform;

  available(): boolean {
    return this.plat === "darwin" || this.plat === "win32" || this.plat === "linux";
  }

  async capture(_channelId?: string): Promise<StructureCapture> {
    // _channelId reserved for future per-window scoping; today we capture the active desktop/app.
    if (this.plat === "darwin") return captureMac();
    if (this.plat === "win32") return captureWin();
    if (this.plat === "linux") return captureLinux();
    return { source: "unknown", elements: [] };
  }
}
