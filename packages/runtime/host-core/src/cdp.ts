/**
 * Minimal Chrome DevTools Protocol client for tab surfaces (docs/architecture/platform/SURFACES.md §2b).
 *
 * The desktop daemon attaches to the user's own browser when it exposes the debugging port
 * (Chrome/Edge/Brave launched with `--remote-debugging-port=9222`). One {@link TabSession} per
 * watched tab: screenshots for the visual tile, a `dom-v1` text extract (title/url + readable
 * text + interactables) for the agent. Capability-gated: no debug port → `listTabs` returns [] and
 * the stream_tab action reports why.
 */

import type { StructureCapture } from "./adapters.js";
import { axPageText, axStructure, currentEntry, layoutViewport, type AxNode, type DomSnapshot, type LayoutMetrics } from "./cdp-read.js";

export interface TabTarget {
  id: string;
  title: string;
  url: string;
  webSocketDebuggerUrl: string;
}

/**
 * A live attached browser tab, transport-agnostic: the CDP {@link TabSession} below and the
 * companion-extension surface (deployments/clients/computer-host-daemon `ExtensionTabSurface`) both implement it, so the
 * the HostClient's per-tab input routing doesn't care which transport
 * carried it. Coordinates are tab-viewport CSS pixels (callers rescale from the 1280×800 wire).
 */
export interface TabSurface {
  closed: boolean;
  /** JPEG screenshot (base64), or null when this transport can't capture right now. */
  screenshot(): Promise<string | null>;
  /** dom-v1 text extract of the WHOLE page (title/url + readable text + interactables). */
  domText(cap?: number): Promise<string | null>;
  /** DOM-eyes: per-element compositional structure (bbox + role/tag/text) in CSS-viewport space.
   *  Optional — a transport that can't introspect omits it; callers fall back to native a11y. */
  captureStructure?(): Promise<StructureCapture>;
  viewport(): Promise<{ w: number; h: number }>;
  click(x: number, y: number): Promise<void>;
  type(text: string): Promise<void>;
  key(combo: string): Promise<void>;
  scroll(x: number, y: number, dy: number): Promise<void>;
  close(): void;
}

/** A tab as listed by a {@link TabProvider}. */
export interface TabListing {
  id: string;
  title: string;
  url: string;
  /** The tab the person is looking at: the active tab of the focused window (a provider that knows says so). */
  active?: boolean;
}

/**
 * An alternative tab transport (the companion extension over native messaging). `stream_tab`
 * tries CDP first (zero install when the debug port is open), then falls back to a provider.
 */
export interface TabProvider {
  /** Short transport name reported in notes, e.g. "extension". */
  readonly transport: string;
  available(): Promise<boolean>;
  listTabs(): Promise<TabListing[]>;
  /** Attach to a listed tab; throws with an honest reason on failure. */
  attach(id: string): Promise<TabSurface>;
  /** Open a new background tab at `url` in the browser's own profile (its sign-ins); a provider that cannot omits it. */
  open?(url: string): Promise<TabListing>;
}

// An extension worker has no `process`; only the desktop daemon sets the port.
const DEFAULT_PORT = Number(globalThis.process?.env?.COMMANDAGI_CDP_PORT ?? 9222);

export async function listTabs(
  port = DEFAULT_PORT,
  fetchImpl: typeof fetch = fetch,
): Promise<TabTarget[]> {
  try {
    const res = await fetchImpl(`http://127.0.0.1:${port}/json/list`);
    if (!res.ok) return [];
    const targets = (await res.json()) as Array<Record<string, string>>;
    return targets
      .filter((t) => t.type === "page" && t.webSocketDebuggerUrl)
      .map((t) => ({
        id: t.id!,
        title: t.title ?? "",
        url: t.url ?? "",
        webSocketDebuggerUrl: t.webSocketDebuggerUrl!,
      }));
  } catch {
    return [];
  }
}

/**
 * Live tab sessions by channelId (CDP **or** extension transport — anything implementing
 * {@link TabSurface}). Module-level so the {@link HostClient} in the same process can route human
 * control input to a watched tab (a control stream request owns connect/close; the client looks up).
 * A control payload carrying a registered channelId goes here instead of the desktop.
 */
export const activeTabs = new Map<string, TabSurface>();

/** xdotool key names → CDP `key` values (the rest pass through unchanged). */
const KEY_NAMES: Record<string, string> = {
  Return: "Enter",
  BackSpace: "Backspace",
  space: " ",
  Up: "ArrowUp",
  Down: "ArrowDown",
  Left: "ArrowLeft",
  Right: "ArrowRight",
};

/** One attached tab: request/response over the CDP WebSocket (Node 22's global WebSocket). */
export class TabSession implements TabSurface {
  private ws: WebSocket | null = null;
  private nextId = 1;
  private pending = new Map<
    number,
    { resolve: (v: unknown) => void; reject: (e: Error) => void }
  >();
  private vp: { w: number; h: number } | null = null;
  closed = false;

  constructor(public target: TabTarget) {}

  async connect(): Promise<void> {
    const ws = new WebSocket(this.target.webSocketDebuggerUrl);
    await new Promise<void>((resolve, reject) => {
      ws.addEventListener("open", () => resolve());
      ws.addEventListener("error", () => reject(new Error("cdp connect failed")));
    });
    ws.addEventListener("message", (ev) => {
      try {
        const msg = JSON.parse(String(ev.data)) as {
          id?: number;
          result?: unknown;
          error?: { message?: string };
        };
        if (msg.id && this.pending.has(msg.id)) {
          const p = this.pending.get(msg.id)!;
          this.pending.delete(msg.id);
          if (msg.error) p.reject(new Error(msg.error.message ?? "cdp error"));
          else p.resolve(msg.result);
        }
      } catch {
        /* events we don't track */
      }
    });
    ws.addEventListener("close", () => {
      this.closed = true;
      for (const p of this.pending.values()) p.reject(new Error("cdp closed"));
      this.pending.clear();
    });
    this.ws = ws;
  }

  send<T = unknown>(method: string, params?: Record<string, unknown>): Promise<T> {
    const ws = this.ws;
    if (!ws || this.closed) return Promise.reject(new Error("cdp not connected"));
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
      ws.send(JSON.stringify({ id, method, params: params ?? {} }));
    });
  }

  /** JPEG screenshot of the tab (base64). */
  async screenshot(): Promise<string | null> {
    try {
      const r = await this.send<{ data: string }>("Page.captureScreenshot", {
        format: "jpeg",
        quality: 70,
      });
      return r.data || null;
    } catch {
      return null;
    }
  }

  /** dom-v1 — the WHOLE page as text (title/url + readable text + interactables), not just the
   *  scrolled viewport: the agent-vs-human split in docs/architecture/agents/OBSERVATION.md §7. Read
   *  from the browser's accessibility tree, never by running script in the page (cdp-read.ts). */
  async domText(cap = 12_000): Promise<string | null> {
    try {
      const [ax, history] = await Promise.all([
        this.send<{ nodes?: AxNode[] }>("Accessibility.getFullAXTree"),
        this.send<Parameters<typeof currentEntry>[0]>("Page.getNavigationHistory"),
      ]);
      if (!Array.isArray(ax?.nodes) || !ax.nodes.length) return null;
      return axPageText(ax.nodes, currentEntry(history), cap);
    } catch {
      return null;
    }
  }

  /** DOM-eyes: structured per-element evidence (bbox + tag/role/name) in CSS-viewport space — the same
   *  shape the cloud runtime's CDP path produces, so an agent reads tab structure identically whether the
   *  page is on a cloud VM or a registered desktop's own browser. The accessibility tree joined with
   *  DOMSnapshot's layout boxes; no script runs in the page. */
  async captureStructure(): Promise<StructureCapture> {
    try {
      const [ax, snap, metrics] = await Promise.all([
        this.send<{ nodes?: AxNode[] }>("Accessibility.getFullAXTree"),
        this.send<DomSnapshot>("DOMSnapshot.captureSnapshot", { computedStyles: [] }),
        this.send<LayoutMetrics>("Page.getLayoutMetrics"),
      ]);
      return axStructure(ax?.nodes ?? [], snap, layoutViewport(metrics));
    } catch {
      return { source: "cdp", elements: [] };
    }
  }

  /** Tab viewport in CSS pixels — what CDP Input coordinates are expressed in (`Page.getLayoutMetrics`).
   *  Cached: callers rescale every event, and a tab resize mid-session is rare enough to not chase. */
  async viewport(): Promise<{ w: number; h: number }> {
    if (this.vp) return this.vp;
    const vp = layoutViewport(await this.send<LayoutMetrics>("Page.getLayoutMetrics"));
    if (!vp) throw new Error("the tab reported no layout viewport");
    this.vp = vp;
    return this.vp;
  }

  async click(x: number, y: number): Promise<void> {
    const base = { x, y, button: "left", clickCount: 1 };
    await this.send("Input.dispatchMouseEvent", { type: "mousePressed", ...base });
    await this.send("Input.dispatchMouseEvent", { type: "mouseReleased", ...base });
  }

  async type(text: string): Promise<void> {
    await this.send("Input.insertText", { text });
  }

  /** Press an xdotool-style combo ("ctrl+l", "Return", "shift+Tab"). Bare printable chars go
   *  through insertText — a raw key event without a real keycode doesn't produce text. */
  async key(combo: string): Promise<void> {
    const parts = combo.split("+");
    const name = parts.pop() ?? "";
    let modifiers = 0;
    for (const m of parts) {
      const p = m.toLowerCase();
      if (p === "alt") modifiers |= 1;
      else if (p === "ctrl" || p === "control") modifiers |= 2;
      else if (p === "meta" || p === "super" || p === "cmd") modifiers |= 4;
      else if (p === "shift") modifiers |= 8;
    }
    const key = KEY_NAMES[name] ?? name;
    if (!modifiers && key.length === 1) {
      await this.send("Input.insertText", { text: key });
      return;
    }
    await this.send("Input.dispatchKeyEvent", { type: "rawKeyDown", modifiers, key });
    await this.send("Input.dispatchKeyEvent", { type: "keyUp", modifiers, key });
  }

  async scroll(x: number, y: number, dy: number): Promise<void> {
    await this.send("Input.dispatchMouseEvent", {
      type: "mouseWheel",
      x,
      y,
      deltaX: 0,
      deltaY: dy * 60,
    });
  }

  close(): void {
    this.closed = true;
    try {
      this.ws?.close();
    } catch {
      /* already closed */
    }
  }
}
