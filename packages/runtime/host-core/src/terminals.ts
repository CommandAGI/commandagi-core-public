/**
 * Terminal surfaces — attach to terminals the human ALREADY has open, plus spawned ones
 * (docs/architecture/platform/SURFACES.md §2g). host-core stays platform-agnostic: it defines the provider contract and
 * owns the channel/routing glue; the platform layer (deployments/clients/computer-host-daemon `SystemTerminals`, the VM
 * runtime's python mirror) decides which kinds actually exist on this machine:
 *
 *   - tmux       — panes via `tmux list-panes` / `capture-pane` / `send-keys` (Linux/macOS, VMs)
 *   - screen     — sessions via `screen -ls` / `-X hardcopy` / `-X stuff`
 *   - terminal-app / iterm — macOS Terminal.app + iTerm2 via AppleScript (automation-permission gated)
 *   - spawned    — a command the agent launched itself (the existing `stream_terminal` action)
 *
 * Capability-gated like every sensor: a kind that isn't present simply never appears in
 * `list_terminals`, and `capabilities()` reports the honest reason (e.g. Windows has no general
 * attach API for existing tabs — spawned terminals are the Windows path).
 */

export type TerminalKind = "tmux" | "screen" | "terminal-app" | "iterm" | "spawned";

/** One attachable terminal as reported by `list_terminals`. */
export interface TerminalInfo {
  kind: TerminalKind;
  /** Provider-scoped stable id, e.g. "tmux:%3", "screen:12345.work", "iterm:w0t1s0". */
  id: string;
  /** Human-readable title (session/window/pane names, running command). */
  title: string;
}

/**
 * A live attached (or spawned) terminal. `read()` returns the current rolling tail (capped by the
 * provider, ~200 lines / 16KB); the agent loop diffs and republishes `term-v1` on change.
 * Input is two-channel like tabs: literal text vs key combos (xdotool-style names).
 */
export interface TerminalSurface {
  readonly info: TerminalInfo;
  closed: boolean;
  /** Current scrollback tail. `null` = transient read failure (keep watching); a closed/vanished
   *  terminal should set `closed` instead so the loop drops the channel. */
  read(): Promise<string | null>;
  /** Type literal text into the terminal (no newline appended). */
  sendText(text: string): Promise<void>;
  /** Press a key combo, xdotool-style: "Return", "ctrl+c", "Up", "Tab". */
  sendKey(combo: string): Promise<void>;
  close(): void;
}

/**
 * The platform layer's terminal capability surface, injected into HostClient options.
 * Methods throw with an honest, human-readable reason on failure — the agent loop feeds the
 * message straight back to the model as a tool note.
 */
export interface TerminalProvider {
  /** Enumerate every attachable terminal across all kinds present on this machine. */
  list(): Promise<TerminalInfo[]>;
  /** Honest capability notes ("tmux: available", "Windows: no attach API — spawn instead"). */
  capabilities(): Promise<string[]>;
  /** Attach to an existing terminal by its `list()` id. */
  attach(id: string): Promise<TerminalSurface>;
  /**
   * Spawn a command as a new watchable terminal (the `stream_terminal` action).
   *
   * `env` is the caller's resolved drive-cascade environment, MERGED OVER the host process environment —
   * this is how a supervised coding CLI or a scripted kernel finds the user's own keys. `stdin`, when
   * given, is written to the new terminal once it is live (the kernel's opening goal).
   */
  spawn(
    command: string,
    opts?: { env?: Record<string, string>; cwd?: string },
  ): Promise<TerminalSurface>;
}

/**
 * Live terminal surfaces by channelId — module-level for the same reason as {@link activeTabs}:
 * the {@link HostClient} in the same process routes human control input (type/key on a terminal
 * tile) to the matching surface (attach/poll/close ride the control stream requests).
 */
export const activeTerminals = new Map<string, TerminalSurface>();
