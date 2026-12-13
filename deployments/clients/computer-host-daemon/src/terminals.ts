/**
 * SystemTerminals — the host daemon's {@link TerminalProvider}: list and TAP INTO terminals the
 * human already has open, plus spawn new watchable ones (docs/architecture/platform/SURFACES.md §2g).
 *
 * Kinds, capability-gated per OS (a kind that isn't present never appears in `list()`):
 *   - tmux         `tmux list-panes -a -F …` → poll `capture-pane -p`, input `send-keys`
 *   - screen       `screen -ls` → poll `-X hardcopy <tmp>`, input `-X stuff`
 *   - terminal-app macOS Terminal.app via AppleScript (`contents of tab`, `do script … in tab`)
 *   - iterm        iTerm2 via AppleScript (`contents of current session`, `write text`)
 *   - spawned      `stream_terminal` — a command we launch ourselves (child_process, rolling tail)
 *
 * Windows honesty: there is NO general attach API for existing console/Windows Terminal tabs
 * (`wt.exe` can only create panes, not read others' buffers), so on win32 the attach kinds are
 * absent and `capabilities()` says so — spawned terminals are the Windows path.
 *
 * All process invocations use execFile (argv, no shell) so titles/keys never need quoting.
 */
import { execFile } from "node:child_process";
import { spawn } from "node:child_process";
import { readFile, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

import type {
  TerminalInfo,
  TerminalKind,
  TerminalProvider,
  TerminalSurface,
} from "@commandagi/host-core";

const execFileAsync = promisify(execFile);

/** Rolling tail cap for every surface — mirrors the VM runtime's 16KB term-v1 buffers. */
const TAIL_BYTES = 16_384;
/** How long attach waits for a screen session's first hardcopy on a loaded host. */
const SCREEN_FIRST_FRAME_MS = 10_000;

/** Scrollback lines captured per poll for tmux/screen. */
const SCROLLBACK_LINES = 200;
const CMD_TIMEOUT_MS = 5_000;

async function run(cmd: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync(cmd, args, {
    timeout: CMD_TIMEOUT_MS,
    maxBuffer: 4 * 1024 * 1024,
  });
  return stdout;
}

/** Does `cmd` exist and answer at all? (capability probe; never throws) */
async function probes(cmd: string, args: string[]): Promise<boolean> {
  try {
    await run(cmd, args);
    return true;
  } catch {
    return false;
  }
}

function tail(s: string): string {
  return s.length > TAIL_BYTES ? s.slice(-TAIL_BYTES) : s;
}

// ─── key-combo translation ────────────────────────────────────────────────────
// The wire carries xdotool-style combos ("Return", "ctrl+c", "Up") — the same vocabulary desktop
// and tab input use. Each backend maps them to its own send mechanism.

/** xdotool key name → tmux send-keys key name. */
const TMUX_KEYS: Record<string, string> = {
  Return: "Enter",
  BackSpace: "BSpace",
  space: "Space",
  Escape: "Escape",
  Tab: "Tab",
  Up: "Up",
  Down: "Down",
  Left: "Left",
  Right: "Right",
  Page_Up: "PageUp",
  Page_Down: "PageDown",
  Home: "Home",
  End: "End",
  Delete: "DC",
};

/** Translate "ctrl+c" / "Return" → a tmux send-keys key argument. */
export function tmuxKey(combo: string): string {
  const parts = combo.split("+");
  const name = parts.pop() ?? "";
  let prefix = "";
  for (const m of parts) {
    const p = m.toLowerCase();
    if (p === "ctrl" || p === "control") prefix += "C-";
    else if (p === "alt" || p === "meta") prefix += "M-";
    else if (p === "shift") prefix += "S-";
  }
  return prefix + (TMUX_KEYS[name] ?? name);
}

/** xdotool key name → raw bytes for `screen -X stuff` / a spawned process stdin. */
const RAW_KEYS: Record<string, string> = {
  Return: "\r",
  BackSpace: "\x7f",
  space: " ",
  Escape: "\x1b",
  Tab: "\t",
  Up: "\x1b[A",
  Down: "\x1b[B",
  Right: "\x1b[C",
  Left: "\x1b[D",
  Home: "\x1b[H",
  End: "\x1b[F",
  Delete: "\x1b[3~",
  Page_Up: "\x1b[5~",
  Page_Down: "\x1b[6~",
};

/** Translate "ctrl+c" / "Return" → the raw byte sequence a PTY would receive. */
export function rawKey(combo: string): string {
  const parts = combo.split("+");
  const name = parts.pop() ?? "";
  const mods = parts.map((p) => p.toLowerCase());
  if (mods.includes("ctrl") || mods.includes("control")) {
    // ^A..^Z and a few friends; "ctrl+c" → \x03.
    const c = name.toLowerCase().charCodeAt(0);
    if (name.length === 1 && c >= 97 && c <= 122) return String.fromCharCode(c - 96);
  }
  if (mods.includes("alt") || mods.includes("meta")) {
    return "\x1b" + (RAW_KEYS[name] ?? name); // ESC-prefix, the terminal Meta convention
  }
  return RAW_KEYS[name] ?? name;
}

// ─── tmux ─────────────────────────────────────────────────────────────────────

const TMUX_LIST_FORMAT =
  "#{pane_id}\t#{session_name}:#{window_index}.#{pane_index}\t#{window_name}\t#{pane_current_command}";

async function tmuxList(): Promise<TerminalInfo[]> {
  // Exits non-zero when no server is running — that's just "no tmux terminals".
  let out: string;
  try {
    out = await run("tmux", ["list-panes", "-a", "-F", TMUX_LIST_FORMAT]);
  } catch {
    return [];
  }
  return out
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [paneId, addr, windowName, cmd] = line.split("\t");
      return {
        kind: "tmux" as TerminalKind,
        id: `tmux:${paneId}`,
        title: `${addr} ${windowName ?? ""}${cmd ? ` (${cmd})` : ""}`.trim(),
      };
    });
}

class TmuxSurface implements TerminalSurface {
  closed = false;
  constructor(
    public readonly info: TerminalInfo,
    private pane: string,
  ) {}

  async read(): Promise<string | null> {
    try {
      const out = await run("tmux", [
        "capture-pane",
        "-p",
        "-t",
        this.pane,
        "-S",
        `-${SCROLLBACK_LINES}`,
      ]);
      return tail(out.replace(/\s+$/, "") + "\n");
    } catch {
      // Pane gone (window closed / server exited) — report closed so the channel drops.
      this.closed = true;
      return null;
    }
  }

  async sendText(text: string): Promise<void> {
    if (!text) return;
    await run("tmux", ["send-keys", "-t", this.pane, "-l", "--", text]);
  }

  async sendKey(combo: string): Promise<void> {
    await run("tmux", ["send-keys", "-t", this.pane, tmuxKey(combo)]);
  }

  close(): void {
    this.closed = true; // detach only — never kill the human's pane
  }
}

// ─── GNU screen ───────────────────────────────────────────────────────────────

async function screenList(): Promise<TerminalInfo[]> {
  // `screen -ls` exits 1 when sessions exist on some versions — parse stdout regardless.
  let out = "";
  try {
    out = await run("screen", ["-ls"]);
  } catch (err) {
    out = String((err as { stdout?: string }).stdout ?? "");
  }
  const infos: TerminalInfo[] = [];
  for (const line of out.split("\n")) {
    const m = line.match(/^\s+(\S+)\s+\(([^)]*)\)\s*(\([^)]*\))?/);
    if (!m) continue;
    // A socket whose screen process died is listed as "(Dead ???)" and cannot be attached.
    if (/\(Dead/.test(line)) continue;
    infos.push({
      kind: "screen",
      id: `screen:${m[1]}`,
      title: `${m[1]} ${m[3] ?? m[2] ?? ""}`.trim(),
    });
  }
  return infos;
}

class ScreenSurface implements TerminalSurface {
  closed = false;
  private seq = 0;
  constructor(
    public readonly info: TerminalInfo,
    private session: string,
  ) {}

  async read(): Promise<string | null> {
    // hardcopy -h dumps the window incl. scrollback to a file; we tail it.
    const file = join(tmpdir(), `cagi-screen-${process.pid}-${++this.seq}.txt`);
    try {
      await run("screen", ["-S", this.session, "-X", "hardcopy", "-h", file]);
      // hardcopy is async inside screen; the file lands almost immediately — short retry loop.
      for (let i = 0; i < 10; i++) {
        try {
          const text = await readFile(file, "utf8");
          const lines = text.replace(/\s+$/, "").split("\n");
          return tail(lines.slice(-SCROLLBACK_LINES).join("\n") + "\n");
        } catch {
          await new Promise((r) => setTimeout(r, 50));
        }
      }
      return null; // transient — keep watching
    } catch {
      this.closed = true; // session gone
      return null;
    } finally {
      await rm(file, { force: true }).catch(() => {});
    }
  }

  async sendText(text: string): Promise<void> {
    if (!text) return;
    // `stuff` expands $VAR and ^X in its argument (screen string escapes) — escape for literal text.
    await run("screen", ["-S", this.session, "-X", "stuff", text.replace(/[$^\\]/g, "\\$&")]);
  }

  async sendKey(combo: string): Promise<void> {
    await run("screen", ["-S", this.session, "-X", "stuff", rawKey(combo)]);
  }

  close(): void {
    this.closed = true; // detach only
  }
}

// ─── macOS Terminal.app + iTerm2 (AppleScript, automation-permission gated) ───

async function osascript(script: string): Promise<string> {
  return run("osascript", ["-e", script]);
}

/** Is this app running? (asking System Events avoids launching the app just to enumerate). */
async function macAppRunning(app: string): Promise<boolean> {
  try {
    const out = await osascript(
      `tell application "System Events" to (name of processes) contains "${app}"`,
    );
    return out.trim() === "true";
  } catch {
    return false; // no osascript / automation permission denied — honest degrade
  }
}

async function terminalAppList(): Promise<TerminalInfo[]> {
  if (process.platform !== "darwin" || !(await macAppRunning("Terminal"))) return [];
  try {
    // One line per tab: "<windowId>\t<tabIndex>\t<tab name>"
    const script = `
      set out to ""
      tell application "Terminal"
        repeat with w in windows
          set wid to id of w
          set i to 1
          repeat with t in tabs of w
            set out to out & wid & "\\t" & i & "\\t" & (custom title of t) & linefeed
            set i to i + 1
          end repeat
        end repeat
      end tell
      return out`;
    const out = await osascript(script);
    return out
      .split("\n")
      .filter(Boolean)
      .map((line) => {
        const [wid, idx, title] = line.split("\t");
        return {
          kind: "terminal-app" as TerminalKind,
          id: `terminal-app:${wid}:${idx}`,
          title: `Terminal window ${wid} tab ${idx}${title ? ` — ${title}` : ""}`,
        };
      });
  } catch {
    return []; // automation permission missing — capability simply absent
  }
}

class TerminalAppSurface implements TerminalSurface {
  closed = false;
  constructor(
    public readonly info: TerminalInfo,
    private windowId: string,
    private tabIndex: string,
  ) {}

  async read(): Promise<string | null> {
    try {
      const out = await osascript(
        `tell application "Terminal" to get contents of tab ${this.tabIndex} of window id ${this.windowId}`,
      );
      return tail(out.replace(/\s+$/, "") + "\n");
    } catch {
      this.closed = true;
      return null;
    }
  }

  /** Terminal.app's scripting model is line-oriented: `do script` types the text AND runs it.
   *  Honest limitation — there is no character-level injection without GUI System Events focus. */
  async sendText(text: string): Promise<void> {
    if (!text) return;
    const esc = text.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
    await osascript(
      `tell application "Terminal" to do script "${esc}" in tab ${this.tabIndex} of window id ${this.windowId}`,
    );
  }

  async sendKey(combo: string): Promise<void> {
    if (combo === "Return") return; // do script already submits a line
    if (combo.toLowerCase() === "ctrl+c") {
      // ETX via an empty `do script` is not possible; honest no-op with error so the agent learns.
      throw new Error(
        "Terminal.app attach supports line input only (do script); ctrl+c is not scriptable without GUI focus",
      );
    }
    throw new Error(
      `Terminal.app attach supports line input only; key '${combo}' is not scriptable`,
    );
  }

  close(): void {
    this.closed = true;
  }
}

async function itermList(): Promise<TerminalInfo[]> {
  if (process.platform !== "darwin" || !(await macAppRunning("iTerm2"))) return [];
  try {
    // One line per session: "<sessionId>\t<window>\t<tab>\t<session name>"
    const script = `
      set out to ""
      tell application "iTerm2"
        set wi to 1
        repeat with w in windows
          set ti to 1
          repeat with t in tabs of w
            repeat with s in sessions of t
              set out to out & (id of s) & "\\t" & wi & "\\t" & ti & "\\t" & (name of s) & linefeed
            end repeat
            set ti to ti + 1
          end repeat
          set wi to wi + 1
        end repeat
      end tell
      return out`;
    const out = await osascript(script);
    return out
      .split("\n")
      .filter(Boolean)
      .map((line) => {
        const [sid, wi, ti, name] = line.split("\t");
        return {
          kind: "iterm" as TerminalKind,
          id: `iterm:${sid}`,
          title: `iTerm w${wi} t${ti}${name ? ` — ${name}` : ""}`,
        };
      });
  } catch {
    return [];
  }
}

class ItermSurface implements TerminalSurface {
  closed = false;
  constructor(
    public readonly info: TerminalInfo,
    private sessionId: string,
  ) {}

  async read(): Promise<string | null> {
    try {
      const out = await osascript(
        `tell application "iTerm2"
           repeat with w in windows
             repeat with t in tabs of w
               repeat with s in sessions of t
                 if (id of s) is "${this.sessionId}" then return contents of s
               end repeat
             end repeat
           end repeat
         end tell
         return ""`,
      );
      if (!out.trim()) {
        this.closed = true;
        return null;
      }
      return tail(out.replace(/\s+$/, "") + "\n");
    } catch {
      this.closed = true;
      return null;
    }
  }

  /** iTerm2's `write text … newline NO` is true character injection (no submit). */
  async sendText(text: string): Promise<void> {
    if (!text) return;
    const esc = text.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
    await this.write(`write text "${esc}" newline NO`);
  }

  async sendKey(combo: string): Promise<void> {
    if (combo === "Return") {
      await this.write(`write text ""`); // newline-only submit
      return;
    }
    const raw = rawKey(combo);
    const esc = raw
      .split("")
      .map((ch) => `(ASCII character ${ch.charCodeAt(0)})`)
      .join(" & ");
    await this.write(`write text (${esc}) newline NO`);
  }

  private async write(cmd: string): Promise<void> {
    await osascript(
      `tell application "iTerm2"
         repeat with w in windows
           repeat with t in tabs of w
             repeat with s in sessions of t
               if (id of s) is "${this.sessionId}" then
                 tell s to ${cmd}
                 return
               end if
             end repeat
           end repeat
         end repeat
       end tell`,
    );
  }

  close(): void {
    this.closed = true;
  }
}

// ─── spawned (the stream_terminal action) ────────────────────────────────────

class SpawnedSurface implements TerminalSurface {
  closed = false;
  readonly info: TerminalInfo;
  private buf = "";
  private done = false;
  private proc: ReturnType<typeof spawn>;

  constructor(
    command: string,
    seq: number,
    opts: { env?: Record<string, string>; cwd?: string } = {},
  ) {
    this.info = { kind: "spawned", id: `spawn:${seq}`, title: `$ ${command}` };
    this.proc = spawn(command, {
      shell: true,
      cwd: opts.cwd || homedir(),
      stdio: ["pipe", "pipe", "pipe"],
      // The caller's drive cascade merged OVER the host environment — this is how a supervised coding
      // CLI (interactive-cli kernel) finds the user's own API keys on a native host, exactly as it does
      // on a cloud VM. Never a replacement: PATH must survive or the CLI itself is unlaunchable.
      env: opts.env ? { ...process.env, ...opts.env } : process.env,
    });
    const push = (chunk: Buffer) => {
      this.buf = tail(this.buf + chunk.toString("utf8"));
    };
    this.proc.stdout?.on("data", push);
    this.proc.stderr?.on("data", push);
    this.proc.on("error", (err) => {
      this.buf = tail(this.buf + `\n[spawn error] ${String(err)}`);
      this.done = true;
      this.closed = true;
    });
    this.proc.on("exit", (code, signal) => {
      this.buf = tail(this.buf + `\n[exited ${code ?? `signal ${signal}`}]`);
      this.done = true;
      this.closed = true;
    });
  }

  async read(): Promise<string | null> {
    return this.buf; // valid after close too — the loop's final publish needs the tail
  }

  async sendText(text: string): Promise<void> {
    if (this.done) throw new Error("process exited");
    this.proc.stdin?.write(text);
  }

  async sendKey(combo: string): Promise<void> {
    if (this.done) throw new Error("process exited");
    if (combo.toLowerCase() === "ctrl+c") {
      this.proc.kill("SIGINT"); // a pipe (no PTY) won't translate \x03 — send the signal
      return;
    }
    this.proc.stdin?.write(rawKey(combo) === "\r" ? "\n" : rawKey(combo));
  }

  close(): void {
    this.closed = true;
    if (!this.done) this.proc.kill();
  }
}

// ─── the provider ─────────────────────────────────────────────────────────────

export class SystemTerminals implements TerminalProvider {
  private spawnSeq = 0;

  async list(): Promise<TerminalInfo[]> {
    const [tmux, screen, terminalApp, iterm] = await Promise.all([
      tmuxList(),
      screenList(),
      terminalAppList(),
      itermList(),
    ]);
    return [...tmux, ...screen, ...terminalApp, ...iterm];
  }

  async capabilities(): Promise<string[]> {
    const caps: string[] = [];
    caps.push(
      (await probes("tmux", ["-V"]))
        ? "tmux: available (attach + full input)"
        : "tmux: not installed",
    );
    caps.push(
      (await probes("screen", ["-v"]))
        ? "screen: available (attach + input via stuff)"
        : "screen: not installed",
    );
    if (process.platform === "darwin") {
      caps.push(
        (await macAppRunning("Terminal"))
          ? "Terminal.app: running (read + line input via do script; no raw keys)"
          : "Terminal.app: not running or automation permission missing",
      );
      caps.push(
        (await macAppRunning("iTerm2"))
          ? "iTerm2: running (read + char input via write text)"
          : "iTerm2: not running or automation permission missing",
      );
    }
    if (process.platform === "win32") {
      caps.push(
        "Windows: no attach API for existing console/Windows Terminal tabs — use stream_terminal to spawn a watchable terminal instead",
      );
    }
    return caps;
  }

  async attach(id: string): Promise<TerminalSurface> {
    const colon = id.indexOf(":");
    const kind = (colon > 0 ? id.slice(0, colon) : "") as TerminalKind | "";
    const target = colon > 0 ? id.slice(colon + 1) : "";
    if (!kind || !target) {
      throw new Error(
        `bad terminal id '${id}' — expected one of list_terminals' ids (e.g. tmux:%1, screen:1234.work)`,
      );
    }
    if (kind === "tmux") {
      const surface = new TmuxSurface(
        { kind, id, title: (await tmuxList()).find((t) => t.id === id)?.title ?? id },
        target,
      );
      if ((await surface.read()) == null)
        throw new Error(`tmux pane '${target}' not found (run list_terminals for live ids)`);
      return surface;
    }
    if (kind === "screen") {
      const surface = new ScreenSurface({ kind, id, title: id }, target);
      // read() is null both when the session is gone (closed) and when screen has not yet written the
      // hardcopy (a loaded host: the gate's 527 ms miss). Wait for the second; fail at once on the first.
      const deadline = Date.now() + SCREEN_FIRST_FRAME_MS;
      let frame = await surface.read();
      while (frame == null && !surface.closed && Date.now() < deadline) frame = await surface.read();
      if (frame == null)
        throw new Error(`screen session '${target}' not found or unreadable`);
      return surface;
    }
    if (kind === "terminal-app") {
      const [windowId, tabIndex] = target.split(":");
      if (!windowId || !tabIndex)
        throw new Error(
          `bad Terminal.app id '${id}' — expected terminal-app:<windowId>:<tabIndex>`,
        );
      const surface = new TerminalAppSurface({ kind, id, title: id }, windowId, tabIndex);
      if ((await surface.read()) == null)
        throw new Error(`Terminal.app tab '${target}' not found (or automation permission denied)`);
      return surface;
    }
    if (kind === "iterm") {
      const surface = new ItermSurface({ kind, id, title: id }, target);
      if ((await surface.read()) == null)
        throw new Error(`iTerm2 session '${target}' not found (or automation permission denied)`);
      return surface;
    }
    throw new Error(
      `unknown terminal kind '${kind}' — supported: tmux, screen, terminal-app, iterm`,
    );
  }

  async spawn(
    command: string,
    opts?: { env?: Record<string, string>; cwd?: string },
  ): Promise<TerminalSurface> {
    return new SpawnedSurface(command, ++this.spawnSeq, opts);
  }
}
