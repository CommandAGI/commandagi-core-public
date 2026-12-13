/**
 * `commandagi-hid` — this device AS a Bluetooth mouse and keyboard, so it can drive a paired host.
 *
 * The reason the role exists at all: some targets cannot be driven from inside. An iOS app may not read
 * another app's accessibility tree or synthesize touch into it — but iOS accepts a paired pointer
 * system-wide through AssistiveTouch, and a pointer is not an app. So control arrives from OUTSIDE, and
 * this module is one of the things that can be standing outside holding it.
 *
 * Native side:
 *  - **Android (Kotlin)**: real. `BluetoothHidDevice` (API 28+) registers a descriptor with a relative
 *    mouse, an ABSOLUTE digitizer and a keyboard, then sends input reports to whatever host pairs.
 *  - **iOS (Swift)**: a declared no-op. HID-over-GATT is reserved by the system; a third-party app
 *    cannot advertise as a keyboard or mouse, and there is no entitlement to ask for. The stub keeps
 *    the JS contract identical so no caller needs a `Platform.OS` branch — `isSupported()` answers
 *    false and every mutating verb rejects rather than dropping intents silently.
 *
 * THE MAPPING LIVES HERE, not in either native module. `HidControl` is the platform-wide intent
 * vocabulary (`@commandagi/core`), already shared by the ESP32 firmware and the web adapter; lowering
 * it to reports once means a second provider cannot quietly disagree about what a double-click is.
 */
import { HID_BUTTONS, type HidControl, type HidRelay } from "@commandagi/primitives";
import { getNativeModule } from "./src/CommandagiHidModule";

/** The button index the native side expects: 0 left, 1 right, 2 middle — the order `HID_BUTTONS`
 *  already declares, read from it rather than restated so the two cannot drift. */
const buttonIndex = (b: string | undefined): number => Math.max(0, HID_BUTTONS.indexOf(b as never));

/** A short settle between the halves of a synthesized gesture. Without it a tap can arrive as a
 *  pointer move and a *separate* click at the old position — the host coalesces reports that land in
 *  the same event batch, and an absolute move followed instantly by a press is exactly that case. */
const SETTLE_MS = 12;
const settle = () => new Promise((r) => setTimeout(r, SETTLE_MS));

/**
 * This device as a relay, or `null` when it cannot be one.
 *
 * Returning null rather than a throwing object is deliberate: the caller's question is "can I offer
 * this?", and every surface that asks has a sensible alternative to render.
 */
export function localHidRelay(): HidRelay | null {
  const n = getNativeModule();
  if (!n || !n.isSupported()) return null;

  return {
    providerId: "android-hid",
    available: async () => n.isSupported(),
    connect: async () => {
      await n.register();
    },
    disconnect: async () => {
      await n.unregister();
    },
    send: async (intent: HidControl) => {
      switch (intent.t) {
        case "moveTo":
          // Hover, not a tap: the tip stays up so a bare move never presses anything.
          await n.moveTo(intent.x, intent.y, false);
          return;
        case "move":
          await n.move(Math.round(intent.dx), Math.round(intent.dy));
          return;
        case "down":
          await n.buttonDown(buttonIndex(intent.button));
          return;
        case "up":
          await n.buttonUp(buttonIndex(intent.button));
          return;
        case "click": {
          const b = buttonIndex(intent.button);
          for (let i = 0; i < intent.count; i++) {
            await n.buttonDown(b);
            await settle();
            await n.buttonUp(b);
            // Between the presses of a multi-click, not after the last one — a trailing pause would
            // just delay whatever the agent does next.
            if (i < intent.count - 1) await settle();
          }
          return;
        }
        case "scroll":
          // HID wheel detents are signed bytes; the intent is already in detents, so this only rounds.
          await n.scroll(Math.round(intent.dy || 0));
          return;
        case "type":
          for (const ch of intent.text) {
            const k = keycodeForChar(ch);
            if (k) await n.key(k.modifiers, [k.code]);
          }
          return;
        case "key": {
          const chord = keycodeForChord(intent.key);
          if (chord) await n.key(chord.modifiers, [chord.code]);
          return;
        }
      }
    },
  };
}

/** Is a relay possible on this device at all? Cheap, safe anywhere, never prompts. */
export function hidRelaySupported(): boolean {
  return Boolean(getNativeModule()?.isSupported());
}

/** The host currently being driven, when one is connected — for a UI that says WHICH device. */
export function hidRelayHost(): string | null {
  const n = getNativeModule();
  return n?.isConnected() ? n.connectedHostName() : null;
}

// ── USB HID keycodes ────────────────────────────────────────────────────────────
// Only what a relay actually needs. Deliberately not a full layout table: a relay types ASCII and
// presses named chords, and pretending to handle every keyboard layout would be a claim we cannot
// back — a US-layout assumption stated plainly beats a lookup that is wrong for half the world
// silently.

const MOD_SHIFT = 0x02;
const MOD_CTRL = 0x01;
const MOD_ALT = 0x04;
const MOD_GUI = 0x08;

interface Keystroke {
  modifiers: number;
  code: number;
}

function keycodeForChar(ch: string): Keystroke | null {
  if (ch >= "a" && ch <= "z") return { modifiers: 0, code: 0x04 + (ch.charCodeAt(0) - 97) };
  if (ch >= "A" && ch <= "Z") return { modifiers: MOD_SHIFT, code: 0x04 + (ch.charCodeAt(0) - 65) };
  if (ch >= "1" && ch <= "9") return { modifiers: 0, code: 0x1e + (ch.charCodeAt(0) - 49) };
  if (ch === "0") return { modifiers: 0, code: 0x27 };
  const plain: Record<string, number> = {
    "\n": 0x28, "\t": 0x2b, " ": 0x2c, "-": 0x2d, "=": 0x2e, "[": 0x2f, "]": 0x30,
    "\\": 0x31, ";": 0x33, "'": 0x34, "`": 0x35, ",": 0x36, ".": 0x37, "/": 0x38,
  };
  if (plain[ch] !== undefined) return { modifiers: 0, code: plain[ch] };
  const shifted: Record<string, string> = {
    "!": "1", "@": "2", "#": "3", $: "4", "%": "5", "^": "6", "&": "7", "*": "8",
    "(": "9", ")": "0", _: "-", "+": "=", "{": "[", "}": "]", "|": "\\", ":": ";",
    '"': "'", "~": "`", "<": ",", ">": ".", "?": "/",
  };
  const base = shifted[ch];
  if (base) {
    const k = keycodeForChar(base);
    return k ? { modifiers: MOD_SHIFT, code: k.code } : null;
  }
  // A character outside the layout is DROPPED rather than substituted. Typing the wrong glyph is worse
  // than typing nothing: the agent can detect an empty field, but not a field that quietly says
  // something else.
  return null;
}

const NAMED: Record<string, number> = {
  return: 0x28, enter: 0x28, escape: 0x29, esc: 0x29, backspace: 0x2a, tab: 0x2b,
  space: 0x2c, delete: 0x4c, right: 0x4f, left: 0x50, down: 0x51, up: 0x52,
  home: 0x4a, end: 0x4d, pageup: 0x4b, pagedown: 0x4e,
};

/** `"ctrl+shift+t"` / `"cmd+space"` / `"Return"` → one keystroke. Unknown names return null and are
 *  dropped by the caller, for the same reason an unmappable character is. */
function keycodeForChord(spec: string): Keystroke | null {
  const parts = spec.split("+").map((p) => p.trim().toLowerCase()).filter(Boolean);
  let modifiers = 0;
  let code: number | null = null;
  for (const p of parts) {
    switch (p) {
      case "ctrl": case "control": modifiers |= MOD_CTRL; break;
      case "shift": modifiers |= MOD_SHIFT; break;
      case "alt": case "option": modifiers |= MOD_ALT; break;
      case "cmd": case "meta": case "super": case "gui": modifiers |= MOD_GUI; break;
      default: {
        const named = NAMED[p];
        if (named !== undefined) code = named;
        else if (p.length === 1) code = keycodeForChar(p)?.code ?? null;
      }
    }
  }
  return code === null ? null : { modifiers, code };
}
