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

const ANNOTATION_UI_SELECTOR = ".pane-ann-stage, .pane-ann-composer, .pane-ann-rail, [data-annotation-ui]";
const FOCUSABLE_TAGS = new Set(["A", "AREA", "AUDIO", "BUTTON", "IFRAME", "INPUT", "SELECT", "SUMMARY", "TEXTAREA", "VIDEO"]);

function isEditableElement(el: unknown): boolean {
  const node = el as HTMLElement | null;
  if (!node || !node.tagName) return false;
  if (node.isContentEditable) return true;
  if (node.tagName === "TEXTAREA" || node.tagName === "SELECT") return true;
  if (node.tagName === "INPUT") {
    const type = (node as HTMLInputElement).type;
    return !["checkbox", "radio", "range", "button", "color"].includes(type);
  }
  if (node.getAttribute?.("role") === "textbox") return true;
  return false;
}

function deepActiveElement(): Element | null {
  if (typeof document === "undefined") return null;
  let el: Element | null = document.activeElement;
  while (el && (el as HTMLElement).shadowRoot?.activeElement) {
    el = (el as HTMLElement).shadowRoot!.activeElement;
  }
  return el;
}

function resolveTargetElement(targetOrEvent: Event | EventTarget | null): Element | null {
  if (!targetOrEvent) return null;
  let raw: unknown = targetOrEvent;
  if (typeof (targetOrEvent as Event).composedPath === "function") {
    const path = (targetOrEvent as Event).composedPath();
    raw = path[0] ?? (targetOrEvent as Event).target;
  } else if (typeof targetOrEvent === "object" && "target" in targetOrEvent && !("tagName" in targetOrEvent)) {
    raw = (targetOrEvent as Event).target;
  }
  if (!raw || typeof raw !== "object") return null;
  const node = raw as Node;
  if (node.nodeType === 3) return node.parentElement;
  return "tagName" in node ? (node as Element) : null;
}

function isInShadowRoot(el: Element | null): boolean {
  if (!el || typeof ShadowRoot === "undefined") return false;
  return el.getRootNode?.() instanceof ShadowRoot;
}

/** True when `el` is part of a foreign overlay outside `#app` (e.g. a browser annotation extension). */
function isExternalOverlayElement(el: Element | null): boolean {
  if (!el || typeof document === "undefined") return false;
  if (el === document.body || el === document.documentElement) return false;
  if (isInShadowRoot(el) || !!(el as HTMLElement).shadowRoot) return true;
  const appRoot = document.getElementById("app");
  if (!appRoot || appRoot.contains(el)) return false;
  if (el.closest?.("dialog, .menu, .sheet-scrim, .setm-bg, .toast, [data-cagi-overlay]")) return false;
  if (isEditableElement(el)) return true;
  // A closed shadow root retargets document.activeElement to a non-focusable host container outside #app.
  if (el === document.activeElement && !FOCUSABLE_TAGS.has(el.tagName) && !(el as HTMLElement).isContentEditable && !el.hasAttribute("tabindex")) {
    return true;
  }
  return false;
}

/** True when a keydown is typing into a field (including Shadow DOM fields): bare-key tool shortcuts must not fire then. */
export function isTyping(target: EventTarget | Event | null): boolean {
  const el = resolveTargetElement(target);
  if (isEditableElement(el)) return true;
  if (el && (el as HTMLElement).shadowRoot?.activeElement) {
    let inner: Element | null = (el as HTMLElement).shadowRoot!.activeElement;
    while (inner && (inner as HTMLElement).shadowRoot?.activeElement) {
      inner = (inner as HTMLElement).shadowRoot!.activeElement;
    }
    if (isEditableElement(inner)) return true;
  }
  if (isExternalOverlayElement(el)) return true;
  return false;
}

/**
 * True when keyboard focus or the event target is inside an annotation UI (CommandAGI's pane annotation
 * composer/rail or an external annotation overlay such as a Shadow DOM extension widget).
 */
export function isAnnotating(targetOrEvent?: Event | EventTarget | null): boolean {
  const el = resolveTargetElement(targetOrEvent ?? null);
  const active = typeof document !== "undefined" ? document.activeElement : null;
  const deep = deepActiveElement();
  for (const node of [el, active, deep]) {
    if (!node) continue;
    if (node.closest?.(ANNOTATION_UI_SELECTOR)) return true;
    if (isExternalOverlayElement(node)) return true;
  }
  if (targetOrEvent && typeof (targetOrEvent as Event).composedPath === "function") {
    for (const item of (targetOrEvent as Event).composedPath()) {
      if (item && typeof (item as Element).matches === "function" && (item as Element).matches(ANNOTATION_UI_SELECTOR)) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Whether keys pressed now belong to the editor at `scope`: the focus is inside it, or the focus is on nothing in
 * particular (or in a dock) and its pane is the shell's focused pane, or there is no shell around it.
 */
export function ownsKeys(scope: HTMLElement | null): boolean {
  if (!scope || !scope.isConnected) return false;
  if (isAnnotating()) return false;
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
