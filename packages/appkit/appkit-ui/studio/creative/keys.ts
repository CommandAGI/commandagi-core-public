/**
 * Shortcut spelling for the creative kit, the same as the shell's keybindings (domain/world/keybindings.js):
 * modifiers first in the order Mod, Ctrl, Alt, Shift, then the key ("Mod+Shift+Z", "B", "[", "Delete"). Mod is ⌘ on
 * Apple systems and Ctrl elsewhere.
 */
const apple = () => typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

const MOD_ORDER = ["Mod", "Ctrl", "Alt", "Shift"] as const;

function parts(shortcut: string): { mods: Set<string>; key: string } {
  const bits = shortcut.split("+");
  // "Mod++" and "+" name the plus key.
  const key = shortcut.endsWith("++") || shortcut === "+" ? "+" : (bits.pop() ?? "");
  return { mods: new Set(bits.filter((b) => b && (MOD_ORDER as readonly string[]).includes(b))), key };
}

const keyOf = (e: KeyboardEvent) => (e.key.length === 1 ? e.key.toUpperCase() : e.key);

/** Whether a keydown is this shortcut. A one-character key ignores Shift when the shortcut names the shifted glyph. */
export function matchesShortcut(e: KeyboardEvent, shortcut: string): boolean {
  const { mods, key } = parts(shortcut);
  const mac = apple();
  const wantMeta = mac ? mods.has("Mod") : false;
  const wantCtrl = mac ? mods.has("Ctrl") : mods.has("Mod") || mods.has("Ctrl");
  if (e.metaKey !== wantMeta || e.ctrlKey !== wantCtrl || e.altKey !== mods.has("Alt")) return false;
  const k = keyOf(e);
  if (key.length === 1 && !/[A-Z0-9]/i.test(key)) return k === key; // "[", "]", "+", "-": the glyph decides Shift
  if (e.shiftKey !== mods.has("Shift")) return false;
  return k.toUpperCase() === key.toUpperCase() || (key.length === 1 && e.code === `Key${key.toUpperCase()}`);
}

/** Whether a shortcut is a single key with no modifier (a tool key: "V", "B", "["). */
export const isBareKey = (shortcut: string) => !shortcut.includes("+") || shortcut === "+";

/** How a shortcut is shown: "⌘⇧Z" on Apple systems, "Ctrl+Shift+Z" elsewhere. */
export function showShortcut(shortcut: string): string {
  const { mods, key } = parts(shortcut);
  const mac = apple();
  const order = MOD_ORDER.filter((m) => mods.has(m));
  if (mac) return order.map((m) => ({ Mod: "⌘", Ctrl: "⌃", Alt: "⌥", Shift: "⇧" })[m]).join("") + key;
  return [...order.map((m) => (m === "Mod" ? "Ctrl" : m)), key].join("+");
}

/** True when a keydown is typing into a field: bare-key tool shortcuts must not fire then. */
export function isTyping(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el || !el.tagName) return false;
  if (el.isContentEditable) return true;
  if (el.tagName === "TEXTAREA" || el.tagName === "SELECT") return true;
  if (el.tagName === "INPUT") {
    const type = (el as HTMLInputElement).type;
    return !["checkbox", "radio", "range", "button", "color"].includes(type);
  }
  return false;
}

/**
 * Whether keys pressed now belong to the editor at `scope`: the focus is inside it, or the focus is on nothing in
 * particular (or in a dock) and its pane is the shell's focused pane, or there is no shell around it.
 */
export function ownsKeys(scope: HTMLElement | null): boolean {
  if (!scope || !scope.isConnected) return false;
  const active = document.activeElement;
  if (active && active !== document.body && scope.contains(active)) return true;
  if (active && active !== document.body && !scope.contains(active)) {
    // Focus is elsewhere in the same pane, or in a dock, which shows the focused pane's panels (an inspector field).
    const pane = scope.closest(".pane");
    if (!pane || !paneFocused(pane)) return false;
    return pane.contains(active) || !!active.closest("aside.dock");
  }
  const pane = scope.closest(".pane");
  return pane ? paneFocused(pane) : true;
}

/** The shell marks the focused pane `.focused` only when its tab has several; a lone pane has the focus. */
const paneFocused = (pane: Element) => pane.classList.contains("focused") || !document.querySelector(".pane.focused");
