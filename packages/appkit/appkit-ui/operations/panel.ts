/**
 * THE OP PANEL'S CONTROLLER: the one implementation of an operation's panel (docs/operations-and-tools.md § the
 * panel). No framework: it keeps the panels of a root, builds each panel's frame (header, title, minimize, close, an
 * empty body) in the root's dock, and owns everything that is the same for every panel: where it opens, the cascade,
 * the stacking, the clamp to the visible area, the bottom sheet, the dock's order, the drag, the keys and where focus
 * goes. The kit's React `OpPanel` (../opPanel.tsx) portals its form into the frame's body; the plain-JavaScript shell
 * (workbench/op-panel.js) appends its form there. Neither repeats a rule of this file.
 *
 * ONE PANEL PER OPERATION AND ROOT. A root is the element a panel stays inside: an editor's `data-op-root`, or a pane
 * of the shell. The shell draws its panes again on every render, so it names a root by a key (the pane id) and the
 * dock moves into the element drawn next (`attachPanels`). Opening an operation whose panel is open brings that
 * panel to the front, restored.
 *
 * ONE AT A TIME, WHERE THE OPERATIONS SAY SO. `exclusive` names a group: opening a panel of the group closes the open
 * or minimized panel of another operation of it. Panels with no group, or of different groups, open beside each other.
 *
 * THE KEYBOARD (WAI-ARIA APG, non-modal dialog). The frame is `role="dialog"` without `aria-modal`, named by its
 * title. Opening moves focus to the first field; Enter in a field (not in a textarea, not on a button) presses Apply
 * (`[data-apply]`, or the body's last `button.primary`); Escape closes (a minimized panel ignores it); closing returns
 * focus to the button that opened it, or to a visible button of the operation. Tab is not trapped.
 *
 * The stores live on `globalThis`, so two copies of this module in one page (an app chunk and the shell's
 * `code/operations.js`) keep one dock per root. Nothing here runs at import: the local host loads the same bundle.
 */

export const PANEL_W = 300;
export const HEAD_H = 34;
/** Below this width (the viewport's, or a root two thirds of it) a panel is a bottom sheet. */
export const SHEET_BELOW = 640;
/** How far a panel opened on top of another moves, so both headers show. */
export const CASCADE = 24;

/** The words of a frame's two buttons, in the reader's language. */
export interface PanelWords {
  minimize: string;
  restore: string;
  close: string;
  /** With the operation's name: "Minimize Extrude". */
  minimizeOp: string;
  restoreOp: string;
  closeOp: string;
}

/** A place an operation's panel can open from (a ribbon button, its copy in a menu); a panel with no button has none. */
export interface PanelSource {
  button(): HTMLElement | null;
  /** Where the panel opens when no button is shown, in the root's coordinates. */
  at(): { x: number; y: number } | undefined;
  exclusive(): string | undefined;
  words(): PanelWords;
}

export interface OpenPanel {
  /** The button it opens under and returns focus to. */
  anchor?: HTMLElement | null;
  at?: { x: number; y: number };
  exclusive?: string;
  /** The title as text. A caller that draws its own title (React) leaves it out and fills `panel.title`. */
  title?: string;
  words?: () => PanelWords;
  /** Fill the body of a panel this call made, before it is measured and takes the keyboard. */
  fill?(panel: Panel): void;
}

export interface Panel {
  readonly id: string;
  readonly element: HTMLDivElement;
  /** The title's element and the empty body: the caller fills them. */
  readonly title: HTMLSpanElement;
  readonly body: HTMLDivElement;
  minimized: boolean;
  x: number;
  y: number;
  /** Stacking: the panel used last is on top. */
  z: number;
  /** Place in the dock: the order of minimizing. */
  order: number;
  /** Place in a host's column (`stackOf`): the order of opening. */
  stack: number;
  anchor: HTMLElement | null;
  /** What had the keyboard when it opened, when no button opened it. */
  opener: HTMLElement | null;
  exclusive: string | undefined;
  words: () => PanelWords;
  /** Focus the first field once the body is filled. */
  focus: boolean;
  /** Listeners to remove when it closes. */
  release: (() => void)[];
}

export interface PanelStore {
  /** A number per root: the palette's key of its entries. */
  readonly key: number;
  /** The name the shell gives the root across its renders; undefined for a root named by its element. */
  readonly name: string | undefined;
  root: HTMLElement;
  dock: HTMLElement;
  panels: Map<string, Panel>;
  sources: Map<string, PanelSource[]>;
  listeners: Set<() => void>;
  z: number;
  order: number;
  /** Counts every change a renderer draws from: open, close, minimize, restore, the sources. */
  version: number;
  observer: ResizeObserver | null;
  keep: () => void;
  watching: boolean;
}

interface Registry {
  byElement: WeakMap<HTMLElement, PanelStore>;
  byName: Map<string, PanelStore>;
  keys: number;
  titles: number;
  /** The last place given in a host's column (`stackOrder`). */
  stacked?: number;
}

const registry = (): Registry => ((globalThis as { commandagiOpPanels?: Registry }).commandagiOpPanels ??= { byElement: new WeakMap(), byName: new Map(), keys: 0, titles: 0 });

/**
 * A HOST'S COLUMN. A root marked `data-op-place="stack"` that holds an element marked `data-op-stack` (an editor whose
 * dialogs stand one under another at its view's top right: VibeCAD) puts its open panels in that element, a panel
 * opened later under those open. The element lays them out (a column that scrolls when they do not fit); there a panel
 * does not cascade, drag or become a bottom sheet. Any other root keeps its panels floating in the dock over it.
 */
export function stackOf(root: HTMLElement): HTMLElement | null {
  if (root.dataset.opPlace !== "stack") return null;
  return root.querySelector<HTMLElement>("[data-op-stack]");
}

/** The next place in a host's column: its own cards there take theirs from here, so they keep the order of opening. */
export const stackOrder = (): number => {
  const R = registry();
  return (R.stacked = (R.stacked ?? 0) + 1);
};

const inStack = (s: PanelStore): boolean => s.dock.classList.contains("is-stack");

const DEFAULT_WORDS: PanelWords = { minimize: "Minimize", restore: "Restore", close: "Close", minimizeOp: "Minimize", restoreOp: "Restore", closeOp: "Close" };

export const isShown = (e: Element | null | undefined): e is HTMLElement => !!e && e.isConnected && e.getClientRects().length > 0;

function changed(s: PanelStore) {
  s.version++;
  for (const l of [...s.listeners]) l();
}

/** Hear every change of a root's panels that a renderer draws from. → stop hearing. */
export function subscribePanels(s: PanelStore, listener: () => void): () => void {
  s.listeners.add(listener);
  return () => void s.listeners.delete(listener);
}

/**
 * The panels of a root. `name` (the shell's pane id) keeps them across elements: the store of that name moves into
 * `root`. `dockClass` goes on the dock (the shell's `cagi-app`, so the kit's stylesheet draws a panel outside an app).
 */
export function panelStore(root: HTMLElement, { name, dockClass }: { name?: string; dockClass?: string } = {}): PanelStore {
  const R = registry();
  let s = name !== undefined ? R.byName.get(name) : R.byElement.get(root);
  if (!s) {
    const dock = (name === undefined ? root.querySelector<HTMLElement>(":scope > .cagi-op-dock") : null) ?? document.createElement("div");
    dock.className = ["cagi-op-dock", dockClass].filter(Boolean).join(" ");
    const made: PanelStore = { key: ++R.keys, name, root, dock, panels: new Map(), sources: new Map(), listeners: new Set(), z: 0, order: 0, version: 0, observer: null, keep: () => keepAll(made), watching: false };
    s = made;
    if (name !== undefined) R.byName.set(name, s);
    R.byElement.set(root, s);
  }
  adopt(s, root);
  return s;
}

/** The store of a root that has one, without making it. */
export const panelStoreOf = (root: HTMLElement): PanelStore | undefined => registry().byElement.get(root);

function adopt(s: PanelStore, root: HTMLElement) {
  const home = stackOf(root) ?? root;
  s.dock.classList.toggle("is-stack", home !== root);
  if (s.dock.parentElement === home) return;
  // Moving the dock takes the keyboard out of its field: the field gets it back with its selection, so typing (and a
  // "select all" before it) continues across a render of the shell.
  const active = document.activeElement;
  const focused = active instanceof HTMLElement && s.dock.contains(active) ? active : null;
  let selection: [number | null, number | null, "forward" | "backward" | "none" | null] | null = null;
  try {
    const field = focused as HTMLInputElement | null;
    selection = field && typeof field.selectionStart === "number" ? [field.selectionStart, field.selectionEnd, field.selectionDirection] : null;
  } catch {
    /* a field with no text selection (a date) */
  }
  if (s.name !== undefined) {
    root.setAttribute("data-op-root", "");
    if (getComputedStyle(root).position === "static") root.style.position = "relative";
  }
  home.appendChild(s.dock);
  if (s.root !== root) {
    registry().byElement.delete(s.root);
    registry().byElement.set(root, s);
    s.root = root;
  }
  if (s.watching) watch(s, true);
  if (focused && focused !== document.activeElement)
    try {
      focused.focus({ preventScroll: true });
      if (selection) (focused as HTMLInputElement).setSelectionRange(selection[0], selection[1], selection[2] ?? undefined);
    } catch {
      /* gone */
    }
}

/** While a root has panels, a change of its size, a panel's or the window's keeps them in the visible area. */
function watch(s: PanelStore, on: boolean) {
  s.observer?.disconnect();
  s.observer = null;
  if (on !== s.watching) {
    if (on) window.addEventListener("resize", s.keep);
    else window.removeEventListener("resize", s.keep);
    s.watching = on;
  }
  if (on && typeof ResizeObserver !== "undefined") {
    s.observer = new ResizeObserver(s.keep);
    s.observer.observe(s.root);
    // A panel whose form grows (an issue, a field shown) is kept in the area too.
    for (const p of s.panels.values()) s.observer.observe(p.element);
  }
}

/** The shell drew the root `name` again as `root`: its panels move into it, as they were. */
export function attachPanels(name: string, root: HTMLElement) {
  const s = registry().byName.get(name);
  if (s) adopt(s, root);
}

/** Roots that are gone close their panels: `names` are the named roots there are now; `keep` names one more. */
export function keepPanels(names: readonly string[], keep?: string) {
  const live = new Set(names);
  for (const s of [...registry().byName.values()]) if (!live.has(s.name!) && s.name !== keep) drop(s);
}

function drop(s: PanelStore) {
  for (const p of [...s.panels.values()]) remove(s, p);
  watch(s, false);
  s.dock.remove();
  if (s.name !== undefined) registry().byName.delete(s.name);
  registry().byElement.delete(s.root);
}

/**
 * The part of a root a person can see, in the root's coordinates: the root within the viewport, less any shell dock
 * (`aside`, `.dock`) or element marked `data-op-obstruct` that lies over it. A promoted stage bleeds under the shell's
 * frosted docks; a panel placed there could not be reached.
 */
export function visibleArea(root: HTMLElement): { left: number; top: number; right: number; bottom: number } {
  const r = root.getBoundingClientRect();
  const whole = { left: Math.max(r.left, 0), top: Math.max(r.top, 0), right: Math.min(r.right, window.innerWidth), bottom: Math.min(r.bottom, window.innerHeight) };
  let { left, top, right, bottom } = whole;
  for (const d of document.querySelectorAll<HTMLElement>("aside, .dock, [data-op-obstruct]")) {
    if (d.contains(root) || root.contains(d)) continue;
    const o = d.getBoundingClientRect();
    if (!o.width || !o.height || o.right <= left || o.left >= right || o.bottom <= top || o.top >= bottom) continue;
    // Cut the side that loses the least of the area.
    const cuts: [number, () => void][] = [
      [(o.right - left) * (bottom - top), () => void (left = o.right)],
      [(right - o.left) * (bottom - top), () => void (right = o.left)],
      [(o.bottom - top) * (right - left), () => void (top = o.bottom)],
      [(bottom - o.top) * (right - left), () => void (bottom = o.top)],
    ];
    cuts.sort((a, b) => a[0] - b[0])[0]![1]();
  }
  if (right - left < 40 || bottom - top < 40) ({ left, top, right, bottom } = whole);
  return { left: left - r.left, top: top - r.top, right: right - r.left, bottom: bottom - r.top };
}

/**
 * A panel's top-left kept in the visible area: all of its width, and all of its height when it fits (else its header:
 * its body scrolls inside it).
 */
export function clampTo(root: HTMLElement, x: number, y: number, width = PANEL_W, height = HEAD_H): { x: number; y: number } {
  const a = visibleArea(root);
  const tall = Math.min(Math.max(height, HEAD_H), a.bottom - a.top);
  return { x: Math.max(a.left, Math.min(a.right - width, x)), y: Math.max(a.top, Math.min(a.bottom - tall, y)) };
}

/** Whether a root shows its panels as bottom sheets. */
export const isNarrow = (root: HTMLElement): boolean => window.innerWidth < SHEET_BELOW || (root.clientWidth > 0 && root.clientWidth < SHEET_BELOW / 1.5);

/** Draw a panel's frame for its state: its place or its dock order, its two buttons' names, its body's height. */
function place(s: PanelStore, p: Panel) {
  const stacked = inStack(s);
  const sheet = !stacked && !p.minimized && isNarrow(s.root);
  p.element.classList.toggle("is-minimized", p.minimized);
  p.element.classList.toggle("is-sheet", sheet);
  p.element.classList.toggle("is-stacked", stacked);
  Object.assign(
    p.element.style,
    stacked
      ? { left: "", top: "", zIndex: "", order: String(p.stack) }
      : p.minimized
        ? { left: "", top: "", zIndex: "", order: String(p.order) }
        : sheet
          ? { left: "", top: "", zIndex: String(p.z), order: "" }
          : { left: `${p.x}px`, top: `${p.y}px`, zIndex: String(p.z), order: "" },
  );
  const w = p.words();
  const [toggle, close] = p.element.querySelectorAll<HTMLButtonElement>(":scope > .cagi-op-head > .cagi-op-btn");
  if (toggle) {
    toggle.title = p.minimized ? w.restore : w.minimize;
    toggle.textContent = p.minimized ? "▢" : "–";
    toggle.setAttribute("aria-label", p.minimized ? w.restoreOp : w.minimizeOp);
    toggle.setAttribute("aria-expanded", String(!p.minimized));
  }
  if (close) {
    close.title = w.close;
    close.setAttribute("aria-label", w.closeOp);
  }
  p.body.hidden = p.minimized;
  // A form taller than what can be seen scrolls inside the panel: its Apply is always reached.
  const area = visibleArea(s.root);
  const tall = stacked ? (s.dock.parentElement?.clientHeight ?? 0) : area.bottom - area.top;
  Object.assign(p.body.style, p.minimized || sheet ? { maxHeight: "", overflowY: "" } : { maxHeight: `${Math.max(120, tall - HEAD_H - 8)}px`, overflowY: "auto" });
  expanded(p, !p.minimized);
}

/** The button that opened a panel says it has one, and whether it is open. */
function expanded(p: Panel, on: boolean) {
  const b = p.anchor ?? p.opener;
  if (!isShown(b) || b.tagName !== "BUTTON") return;
  b.setAttribute("aria-haspopup", "dialog");
  b.setAttribute("aria-expanded", String(on));
}

function keepAll(s: PanelStore) {
  for (const p of s.panels.values()) {
    if (!p.minimized && !inStack(s)) Object.assign(p, clampTo(s.root, p.x, p.y, p.element.offsetWidth || PANEL_W, p.element.offsetHeight));
    place(s, p);
  }
}

const FOCUSABLE = 'input:not([type="hidden"]):not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex="0"], button:not(:disabled):not([tabindex="-1"]), [href]';

/** Focus the first control of a form that takes the keyboard, in document order: Tab goes on from there. */
export function focusFirst(within: Element): boolean {
  const first = within.querySelector<HTMLElement>(FOCUSABLE);
  first?.focus({ preventScroll: true });
  return !!first;
}

/**
 * The body is filled: open the panel whole where it fits (a tall form under a button low in the root moves up, not
 * past the bottom edge) and give its first field the keyboard. A body filled later (a renderer's own commit) is
 * settled on the next frame.
 */
function settle(s: PanelStore, p: Panel, moveUp: boolean) {
  const run = () => {
    if (s.panels.get(p.id) !== p) return;
    if (moveUp && !p.minimized) {
      const area = visibleArea(s.root);
      p.y = Math.max(area.top, Math.min(p.y, area.bottom - p.element.offsetHeight));
      place(s, p);
    }
    if (p.focus && !p.minimized) {
      if (!focusFirst(p.body)) p.element.querySelector<HTMLElement>(".cagi-op-btn")?.focus({ preventScroll: true });
      p.focus = false;
    }
  };
  if (p.body.childElementCount) run();
  else requestAnimationFrame(run);
}

/** The Apply button of a form's element: the one marked, else its last primary button. */
export function applyButton(within: Element | null | undefined): HTMLButtonElement | undefined {
  return within?.querySelector<HTMLButtonElement>("[data-apply]") ?? [...(within?.querySelectorAll<HTMLButtonElement>("button.primary") ?? [])].at(-1);
}

/**
 * Enter in a field of `within` (not in lines of text, not on a button) presses its Apply, after the field's own Enter
 * has committed its value: the button's handler reads the committed form. The keyboard stays in the field when the
 * form stays.
 */
export function enterApplies(e: KeyboardEvent, within: Element): void {
  if (e.key !== "Enter" || e.isComposing || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
  const target = e.target as HTMLElement;
  if (!within.contains(target) || target.closest("textarea, button, a, [role=button], [role=radio], [contenteditable=true]")) return;
  const first = applyButton(within);
  if (!first || first.disabled) return;
  e.preventDefault();
  setTimeout(() => {
    const button = applyButton(within);
    if (!within.isConnected || !button || button.disabled) return;
    button.click();
    if (within.isConnected && !within.contains(document.activeElement) && target.isConnected) target.focus({ preventScroll: true });
  }, 0);
}

const groupOf = (s: PanelStore, id: string, given?: string) => given ?? (s.sources.get(id) ?? []).map((i) => i.exclusive()).find(Boolean);

function frame(s: PanelStore, id: string): Pick<Panel, "element" | "title" | "body"> {
  const element = document.createElement("div");
  element.className = "cagi-op-panel";
  element.setAttribute("role", "dialog");
  element.dataset.opPanel = id;
  const head = document.createElement("div");
  head.className = "cagi-op-head";
  const title = document.createElement("span");
  title.className = "cagi-op-title";
  title.id = `op-title-${s.key}-${++registry().titles}`;
  element.setAttribute("aria-labelledby", title.id);
  const button = () => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "cagi-op-btn";
    return b;
  };
  const toggle = button();
  const close = button();
  close.textContent = "✕";
  head.append(title, toggle, close);
  const body = document.createElement("div");
  body.className = "cagi-op-body";
  element.append(head, body);
  return { element, title, body };
}

/**
 * Open the panel of operation `id` in a root. A panel that is open comes to the front, restored, and takes the
 * keyboard; the caller fills `title` (unless `title` is given) and `body` of a panel it made. → the panel, and
 * whether this call made it.
 */
export function openPanel(s: PanelStore, id: string, opts: OpenPanel = {}): { panel: Panel; made: boolean } {
  const had = s.panels.get(id);
  if (had) {
    frontPanel(s, id, { restore: true, focus: true, anchor: opts.anchor ?? undefined });
    return { panel: had, made: false };
  }
  const source = s.sources.get(id) ?? [];
  const anchor = isShown(opts.anchor) ? opts.anchor : null;
  const active = document.activeElement;
  const p: Panel = {
    id,
    ...frame(s, id),
    minimized: false,
    x: 0,
    y: 0,
    z: ++s.z,
    order: 0,
    stack: stackOrder(),
    anchor,
    opener: anchor ? null : active instanceof HTMLElement && active !== document.body ? active : null,
    exclusive: groupOf(s, id, opts.exclusive),
    words: opts.words ?? (() => source.map((i) => i.words()).find(Boolean) ?? DEFAULT_WORDS),
    focus: true,
    release: [],
  };
  if (opts.title !== undefined) p.title.textContent = opts.title;
  // The host's column may have been drawn since the store was made.
  adopt(s, s.root);
  // One panel of an exclusive group at a time: the others of the group close, as a command ends when the next starts.
  if (p.exclusive) for (const o of [...s.panels.values()]) if (o.exclusive === p.exclusive) remove(s, o);
  // Where it opens: under the button that opened it, else where its editor says, else the root's top right.
  // In a host's column (stackOf) the column places it; the button is still where focus returns.
  const a = inStack(s) ? undefined : anchor?.getBoundingClientRect();
  const r = s.root.getBoundingClientRect();
  const at = a ? undefined : (opts.at ?? source.map((i) => i.at()).find(Boolean));
  const area = visibleArea(s.root);
  let { x, y } = a ? clampTo(s.root, a.left - r.left, a.bottom + 4 - r.top) : clampTo(s.root, at?.x ?? area.right - PANEL_W - 16, at?.y ?? area.top + 48);
  // Cascade: a panel never opens over half or more of another open panel's header, so every open panel can be grabbed.
  const hides = (o: Panel) => {
    const w = o.element.offsetWidth || PANEL_W;
    const across = Math.max(0, Math.min(o.x + w, x + PANEL_W) - Math.max(o.x, x));
    // A panel opened above another covers its header when it reaches down to it (a form is at least 120 px tall).
    const down = y < o.y + HEAD_H && y + 120 > o.y ? o.y + HEAD_H - Math.max(o.y, y) : 0;
    return across * down >= (w * HEAD_H) / 2;
  };
  for (let i = 0; i < 12 && !inStack(s); i++) {
    const over = [...s.panels.values()].some((o) => !o.minimized && hides(o));
    if (!over) break;
    ({ x, y } = clampTo(s.root, x + CASCADE, y + CASCADE));
  }
  Object.assign(p, { x, y });
  s.panels.set(id, p);
  listen(s, p);
  place(s, p);
  s.dock.appendChild(p.element);
  if (!s.watching) watch(s, true);
  else s.observer?.observe(p.element);
  opts.fill?.(p);
  changed(s);
  settle(s, p, true);
  return { panel: p, made: true };
}

function listen(s: PanelStore, p: Panel) {
  const [toggle, close] = p.element.querySelectorAll<HTMLButtonElement>(":scope > .cagi-op-head > .cagi-op-btn");
  toggle!.addEventListener("click", () => minimizePanel(s, p.id, !p.minimized));
  close!.addEventListener("click", () => closePanel(s, p.id));
  const head = p.element.querySelector<HTMLElement>(":scope > .cagi-op-head")!;
  // The header's press, heard on the window in the capture phase: a page handler in React's capture phase (an editor's
  // canvas) stops the event at React's root, before it would reach a listener on the header.
  const onPress = (e: PointerEvent) => {
    if (!p.element.contains(e.target as Node)) return;
    // The panel used last is on top.
    frontPanel(s, p.id);
    if (!head.contains(e.target as Node) || p.minimized || p.element.classList.contains("is-sheet") || p.element.classList.contains("is-stacked") || (e.target as Element).closest("button") || (e.pointerType === "mouse" && e.button !== 0)) return;
    const d = { pointer: e.pointerId, px: e.clientX, py: e.clientY, x: p.x, y: p.y };
    // The window's listeners: a move past the panel's edge, or one whose capture the browser released, still drags.
    const move = (m: PointerEvent) => {
      if (m.pointerId !== d.pointer) return;
      Object.assign(p, clampTo(s.root, d.x + m.clientX - d.px, d.y + m.clientY - d.py, p.element.offsetWidth || PANEL_W, p.element.offsetHeight));
      place(s, p);
    };
    const end = (m?: PointerEvent) => {
      if (m && m.pointerId !== d.pointer) return;
      window.removeEventListener("pointermove", move, true);
      window.removeEventListener("pointerup", end, true);
      window.removeEventListener("pointercancel", end, true);
      p.release = p.release.filter((f) => f !== stop);
    };
    const stop = () => end();
    p.release.push(stop);
    window.addEventListener("pointermove", move, true);
    window.addEventListener("pointerup", end, true);
    window.addEventListener("pointercancel", end, true);
    e.preventDefault();
  };
  window.addEventListener("pointerdown", onPress, true);
  p.release.push(() => window.removeEventListener("pointerdown", onPress, true));
  p.element.addEventListener("focusin", () => frontPanel(s, p.id));
  // Escape closes, heard on the document in the capture phase: before a field's own Escape (a number field's revert)
  // and an editor's, and after an armed pick's (form.ts pickArming, on the window), which cancels the pick only.
  const onEscape = (e: KeyboardEvent) => {
    if (e.key !== "Escape" || p.minimized || e.isComposing || !p.element.contains(e.target as Node)) return;
    e.preventDefault();
    e.stopPropagation();
    closePanel(s, p.id);
  };
  document.addEventListener("keydown", onEscape, true);
  p.release.push(() => document.removeEventListener("keydown", onEscape, true));
  // Enter, heard on the document: after the field's own handler (a number commits; a field that adds a row stops the
  // key there), whatever draws the field.
  const onEnter = (e: KeyboardEvent) => {
    if (!p.minimized && p.body.contains(e.target as Node)) enterApplies(e, p.body);
  };
  document.addEventListener("keydown", onEnter);
  p.release.push(() => document.removeEventListener("keydown", onEnter));
}

/** Bring a panel to the front; `restore` takes it out of the dock, `focus` gives its first field the keyboard. */
export function frontPanel(s: PanelStore, id: string, { restore = false, focus = false, anchor }: { restore?: boolean; focus?: boolean; anchor?: HTMLElement } = {}) {
  const p = s.panels.get(id);
  if (!p) return;
  if (isShown(anchor)) p.anchor = anchor;
  const restored = restore && p.minimized;
  if (restored) p.minimized = false;
  if (p.z !== s.z || restored) {
    if (p.z !== s.z) p.z = ++s.z;
    place(s, p);
  }
  if (restored) changed(s);
  if (focus) {
    p.focus = true;
    settle(s, p, false);
  }
}

/** Park a panel in the dock (its form keeps its state), or take it out again. */
export function minimizePanel(s: PanelStore, id: string, minimized: boolean) {
  const p = s.panels.get(id);
  if (!p || p.minimized === minimized) return;
  p.minimized = minimized;
  if (minimized) p.order = ++s.order;
  else p.z = ++s.z;
  place(s, p);
  changed(s);
  if (!minimized) {
    p.focus = true;
    settle(s, p, false);
  }
}

function remove(s: PanelStore, p: Panel) {
  expanded(p, false);
  for (const f of [...p.release]) f();
  p.element.remove();
  if (s.panels.get(p.id) === p) s.panels.delete(p.id);
}

/**
 * Close a panel. Focus goes back when the panel had it (or nothing had): to the button that opened it, else to a
 * visible button of the operation (a source's, or one marked `data-operation-open="<id>"`: the shell draws its
 * buttons again), else to the "More tools" button whose menu held it.
 */
export function closePanel(s: PanelStore, id: string, { restoreFocus = true }: { restoreFocus?: boolean } = {}) {
  const p = s.panels.get(id);
  if (!p) return;
  const active = document.activeElement;
  const within = !active || active === document.body || p.element.contains(active);
  const back = p.anchor ?? p.opener;
  remove(s, p);
  if (!s.panels.size) watch(s, false);
  // A named root (a pane of the shell) with no panel and no source keeps no dock.
  if (!s.panels.size && !s.sources.size && s.name !== undefined) drop(s);
  changed(s);
  if (!restoreFocus || !within) return;
  const more = back?.closest("[data-ribbon-more]")?.querySelector<HTMLElement>(":scope > button");
  const marked = () => [...s.root.querySelectorAll<HTMLElement>("[data-operation-open]")].find((b) => (id === b.dataset.operationOpen || id.endsWith(`.${b.dataset.operationOpen}`)) && isShown(b));
  const target = isShown(back) ? back : ((s.sources.get(id) ?? []).map((i) => i.button()).find(isShown) ?? marked() ?? (isShown(more) ? more : null));
  target?.focus({ preventScroll: true });
}

/**
 * Name a place the panel of operation `id` opens from. The panel goes when the last source goes (the operation left
 * the editor's UI). → remove the source.
 */
export function addPanelSource(s: PanelStore, id: string, source: PanelSource): () => void {
  s.sources.set(id, [...(s.sources.get(id) ?? []), source]);
  changed(s);
  return () => {
    const rest = (s.sources.get(id) ?? []).filter((i) => i !== source);
    if (rest.length) s.sources.set(id, rest);
    else {
      s.sources.delete(id);
      const p = s.panels.get(id);
      if (p) {
        remove(s, p);
        if (!s.panels.size) watch(s, false);
      }
    }
    changed(s);
  };
}

/**
 * Open the panel of operation `id` from one of its sources (the palette, a shortcut, a menu): under its shown button,
 * else where the source says. False when the root names no source for that operation now.
 */
export function openPanelFromSource(s: PanelStore, id: string): boolean {
  const sources = s.sources.get(id);
  if (!sources?.length) return false;
  openPanel(s, id, { anchor: sources.map((c) => c.button()).find(isShown) ?? null });
  return true;
}
