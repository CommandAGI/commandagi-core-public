/**
 * Reading a tab through the DevTools protocol's own domains — never by running script in the page.
 *
 * A page can see, patch or stall script that is evaluated in it (`Runtime.evaluate` runs in the page's world, with
 * the page's `document`, `JSON` and getters). What an observer reads should come from the browser instead:
 *
 *   viewport    `Page.getLayoutMetrics` → `cssLayoutViewport` (CSS pixels, what `Input.dispatch*` coordinates use)
 *   title, url  `Page.getNavigationHistory` → the current entry
 *   text        `Accessibility.getFullAXTree` → the static text of the whole page, blocks on their own lines, and
 *               the interactables (links with their `url`, buttons, fields) by their accessible names
 *   structure   the same tree joined with `DOMSnapshot.captureSnapshot` layout boxes (by backend node id), in
 *               viewport coordinates (minus the document's scroll offset)
 *
 * The functions here are pure: they shape what those commands answered. `TabSession` (cdp.ts) sends the commands.
 */
import type { StructureCapture, StructureElementLite } from "./adapters.js";

export interface AxValue {
  type?: string;
  value?: unknown;
}
export interface AxNode {
  nodeId: string;
  ignored?: boolean;
  role?: AxValue;
  name?: AxValue;
  value?: AxValue;
  properties?: { name: string; value: AxValue }[];
  childIds?: string[];
  parentId?: string;
  backendDOMNodeId?: number;
}
export interface LayoutMetrics {
  cssLayoutViewport?: { clientWidth?: number; clientHeight?: number; pageX?: number; pageY?: number };
  layoutViewport?: { clientWidth?: number; clientHeight?: number; pageX?: number; pageY?: number };
}
export interface DomSnapshot {
  documents?: {
    nodes?: { backendNodeId?: number[]; nodeName?: number[]; attributes?: number[][] };
    layout?: { nodeIndex?: number[]; bounds?: number[][] };
    scrollOffsetX?: number;
    scrollOffsetY?: number;
  }[];
  strings?: string[];
}

/** Roles a person or an agent acts on: what `interactables` and the structure list. */
export const INTERACTIVE_ROLES = new Set([
  "link", "button", "textbox", "searchbox", "combobox", "listbox", "option", "checkbox", "radio", "switch", "slider",
  "spinbutton", "menuitem", "menuitemcheckbox", "menuitemradio", "tab", "treeitem", "PopUpButton",
]);
/** Roles the structure also lists, for orientation (what the old `[role]` selector picked up). */
const LANDMARK_ROLES = new Set(["heading", "img", "image", "dialog", "alertdialog", "alert", "navigation", "main", "banner", "search", "form", "tablist", "menu", "menubar", "toolbar"]);
/** Roles whose text starts on its own line. */
const BLOCK_ROLES = new Set([
  "paragraph", "heading", "listitem", "row", "article", "section", "main", "navigation", "banner", "contentinfo", "list",
  "table", "form", "region", "complementary", "blockquote", "figure", "LineBreak", "dialog", "separator", "Pre",
]);

const str = (v: AxValue | undefined): string => (typeof v?.value === "string" ? v.value : v?.value == null ? "" : String(v.value));
const role = (n: AxNode): string => str(n.role);
const prop = (n: AxNode, name: string): string | undefined => {
  const p = n.properties?.find((x) => x.name === name);
  return p ? str(p.value) || undefined : undefined;
};

/** The viewport in CSS pixels from `Page.getLayoutMetrics`, or null when it reported none. */
export function layoutViewport(m: LayoutMetrics | null | undefined): { w: number; h: number } | null {
  const v = m?.cssLayoutViewport ?? m?.layoutViewport;
  const w = Number(v?.clientWidth), h = Number(v?.clientHeight);
  return Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0 ? { w, h } : null;
}

/** The current entry of `Page.getNavigationHistory`, as { title, url }. */
export function currentEntry(h: { currentIndex?: number; entries?: { url?: string; title?: string }[] } | null | undefined): { title: string; url: string } {
  const e = typeof h?.currentIndex === "number" ? h.entries?.[h.currentIndex] : undefined;
  return { title: e?.title ?? "", url: e?.url ?? "" };
}

/** Nodes in document order: from the root (the node no other node lists as a child), depth first. */
function walk(nodes: AxNode[], visit: (n: AxNode, enter: boolean) => boolean | void): void {
  const byId = new Map(nodes.map((n) => [n.nodeId, n]));
  const children = new Set(nodes.flatMap((n) => n.childIds ?? []));
  const roots = nodes.filter((n) => !children.has(n.nodeId));
  const stack: [AxNode, boolean][] = roots.reverse().map((n) => [n, true]);
  while (stack.length) {
    const [n, enter] = stack.pop()!;
    if (!enter) {
      visit(n, false);
      continue;
    }
    if (visit(n, true) === false) continue;
    stack.push([n, false]);
    const kids = (n.childIds ?? []).map((id) => byId.get(id)).filter((k): k is AxNode => !!k);
    for (let i = kids.length - 1; i >= 0; i--) stack.push([kids[i]!, true]);
  }
}

/**
 * The page as the `dom-v1` text an agent reads — `{ title, url, text, interactables: [{ t, text, href? }] }` as JSON,
 * capped at `cap` characters — from the accessibility tree. `t` is the accessible role (link, button, textbox …).
 */
export function axPageText(nodes: AxNode[], page: { title: string; url: string }, cap = 12_000): string {
  const parts: string[] = [];
  const interactables: { t: string; text: string; href?: string }[] = [];
  walk(nodes, (n, enter) => {
    const r = role(n);
    if (BLOCK_ROLES.has(r)) parts.push("\n");
    if (!enter) return;
    if (r === "StaticText") {
      if (!n.ignored) parts.push(str(n.name));
      return false; // its InlineTextBox children repeat it
    }
    if (!n.ignored && INTERACTIVE_ROLES.has(r) && interactables.length < 120) {
      const text = (str(n.name) || str(n.value)).trim().slice(0, 80);
      if (text) interactables.push({ t: r, text, ...(r === "link" && prop(n, "url") ? { href: prop(n, "url") } : {}) });
    }
  });
  const text = parts
    .join(" ")
    .replace(/[ \t]*\n[\s]*/g, "\n")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
  const raw = JSON.stringify({ title: page.title, url: page.url, text, interactables });
  return raw.length > cap ? raw.slice(0, cap) + "…(truncated)" : raw;
}

/**
 * DOM-eyes structure: the accessibility tree's interactive and landmark nodes with the layout box DOMSnapshot gives
 * their DOM node, in viewport CSS pixels; only boxes that are on screen and not empty, at most 200.
 */
export function axStructure(nodes: AxNode[], snap: DomSnapshot | null | undefined, viewport: { w: number; h: number } | null): StructureCapture {
  const doc = snap?.documents?.[0];
  const strings = snap?.strings ?? [];
  const index = new Map<number, number>();
  doc?.nodes?.backendNodeId?.forEach((b, i) => index.set(b, i));
  const box = new Map<number, number[]>();
  doc?.layout?.nodeIndex?.forEach((ni, li) => {
    const b = doc.layout?.bounds?.[li];
    if (b && !box.has(ni)) box.set(ni, b);
  });
  const sx = doc?.scrollOffsetX ?? 0, sy = doc?.scrollOffsetY ?? 0;
  const vw = viewport?.w ?? Infinity, vh = viewport?.h ?? Infinity;
  const elements: StructureElementLite[] = [];
  walk(nodes, (n, enter) => {
    if (!enter || n.ignored || elements.length >= 200) return;
    const r = role(n);
    if (!INTERACTIVE_ROLES.has(r) && !LANDMARK_ROLES.has(r)) return;
    const ni = n.backendDOMNodeId === undefined ? undefined : index.get(n.backendDOMNodeId);
    const b = ni === undefined ? undefined : box.get(ni);
    if (!b || b.length < 4) return;
    const x = Math.round(b[0]! - sx), y = Math.round(b[1]! - sy), width = Math.round(b[2]!), height = Math.round(b[3]!);
    if (width <= 0 || height <= 0 || x + width < 0 || y + height < 0 || x > vw || y > vh) return;
    const tag = strings[doc?.nodes?.nodeName?.[ni!] ?? -1]?.toLowerCase();
    const attrs = doc?.nodes?.attributes?.[ni!] ?? [];
    let cls: string | undefined;
    for (let i = 0; i + 1 < attrs.length; i += 2) if (strings[attrs[i]!] === "class") cls = strings[attrs[i + 1]!];
    const text = (str(n.name) || str(n.value)).trim().slice(0, 80);
    elements.push({
      bbox: { x, y, width, height },
      ...(tag ? { tag } : {}),
      ...(cls ? { class_name: cls.slice(0, 80) } : {}),
      aria_role: r,
      ...(text ? { text } : {}),
    });
  });
  return { source: "cdp", ...(viewport ? { viewport: { width: viewport.w, height: viewport.h } } : {}), elements };
}
