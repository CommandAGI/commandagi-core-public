/**
 * Transport KEYBOARD — one dispatch table, so space means the same thing in every editor.
 *
 * Before this module the video NLE, the DAW and the 3D timeline each had their own key handling: video
 * bound space/arrows/Home/End, music bound only space, 3D bound nothing at all. Same gesture, three
 * answers. The mapping now lives here as a pure function from a key event to a COMMAND, which is what
 * makes it testable without a DOM and impossible to fork by accident.
 *
 * This file decides WHICH command; it never decides what a command does to a document. The host binds
 * the command to its own seek/play/zoom, so a DAW steps by a beat and an NLE steps by a frame while
 * both agree that "→ steps forward".
 */

export type TransportCommand =
  | "toggle-play"
  | "stop"
  | "step-back"
  | "step-forward"
  | "coarse-back"
  | "coarse-forward"
  | "jump-start"
  | "jump-end"
  | "toggle-loop"
  | "zoom-in"
  | "zoom-out";

/** The shape of a key event this module reads — a subset of `KeyboardEvent`, so tests need no DOM. */
export interface TransportKeyEvent {
  key: string;
  shiftKey?: boolean;
  metaKey?: boolean;
  ctrlKey?: boolean;
  altKey?: boolean;
  target?: EventTarget | null;
}

/**
 * Whether a transport shortcut must yield to whatever currently has focus.
 *
 * Wider than a plain "is this a text field": a focused BUTTON already answers to space (that is the
 * platform's own activation key), so a transport that also claimed space would fire both. Links and
 * `<summary>` are the same story. This is the single definition; the video and music packages delegate
 * to it rather than keeping their own near-copies.
 */
export function isTransportBlockingTarget(target: EventTarget | null | undefined): boolean {
  if (!target || typeof target !== "object") return false;
  const el = target as {
    tagName?: string;
    isContentEditable?: boolean;
    getAttribute?: (n: string) => string | null;
  };
  if (el.isContentEditable) return true;
  if (typeof el.getAttribute === "function" && el.getAttribute("role") === "textbox") return true;
  switch (el.tagName?.toUpperCase()) {
    case "INPUT":
    case "TEXTAREA":
    case "SELECT":
    case "BUTTON":
    case "A":
    case "SUMMARY":
      return true;
    default:
      return false;
  }
}

/**
 * The command a key event asks for, or `null` when the transport should keep its hands off.
 *
 * Modifier chords are always `null`: Cmd/Ctrl/Alt belong to the host's own shortcuts (undo, save,
 * copy), and a transport that swallowed Cmd+← would break "go to line start" everywhere it mounts.
 */
export function transportCommand(e: TransportKeyEvent): TransportCommand | null {
  if (e.metaKey || e.ctrlKey || e.altKey) return null;
  if (isTransportBlockingTarget(e.target)) return null;
  const shift = e.shiftKey === true;
  switch (e.key) {
    case " ":
    case "Space":
    case "Spacebar":
      return "toggle-play";
    case "ArrowLeft":
      return shift ? "coarse-back" : "step-back";
    case "ArrowRight":
      return shift ? "coarse-forward" : "step-forward";
    case "Home":
      return "jump-start";
    case "End":
      return "jump-end";
    case "l":
    case "L":
      return "toggle-loop";
    case "+":
    case "=":
      return "zoom-in";
    case "-":
    case "_":
      return "zoom-out";
    default:
      return null;
  }
}

/** The commands that move the playhead — the ones a host must pause playback for before applying. */
export function isSeekCommand(cmd: TransportCommand): boolean {
  switch (cmd) {
    case "step-back":
    case "step-forward":
    case "coarse-back":
    case "coarse-forward":
    case "jump-start":
    case "jump-end":
      return true;
    default:
      return false;
  }
}
