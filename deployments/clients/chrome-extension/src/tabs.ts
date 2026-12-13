/**
 * The extension's tab reach — and it is deliberately NOT a second implementation of one.
 *
 * `packages/runtime/host-core/src/cdp.ts` already holds the platform's browser-tab client: `TabSession`
 * speaks the DevTools protocol and implements the `TabSurface` contract that `HostClient` and the
 * daemon's `ExtensionTabProvider` both consume. Everything above the wire — how a screenshot is
 * asked for, what `dom-v1` text extraction looks like, how an xdotool-flavoured key combo becomes a
 * CDP key event, how `captureStructure` shapes DOM-eyes evidence — is that file's business, and it
 * is the same business here.
 *
 * The ONLY thing that differs in an extension is the transport: `chrome.debugger.sendCommand`
 * instead of a WebSocket to a `--remote-debugging-port`. So {@link DebuggerTabSurface} extends
 * `TabSession` and overrides exactly `send()` and `close()`. Nothing else is restated, and a fix to
 * the CDP semantics in host-core reaches the extension without anybody remembering it should.
 *
 * This also quietly upgrades the daemon's extension path. `ExtensionTabProvider`'s header warns that
 * extension-backed input is synthetic (`isTrusted: false`) and that some sites ignore it, and that
 * backgrounded tabs cannot be screenshotted because `captureVisibleTab` only sees the active one.
 * Neither is true of the debugger: `Input.dispatchMouseEvent` is trusted, and `Page.captureScreenshot`
 * works on an attached background tab. That is the whole reason the decision note picked
 * `chrome.debugger` over content-script synthesis.
 *
 * ⟨needs real host⟩ — the attach itself, and a trusted event actually landing on a real page, need
 * Chrome. What IS tested here (`tabs.test.ts`) is every CDP command this builds, against a fake
 * `DebuggerApi` that records what it was asked for.
 */
import {
  TabSession,
  type TabListing,
  type TabProvider,
  type TabSurface,
  type TabTarget,
} from "@commandagi/host-core";

import { CDP_VERSION, type ChromeLike, type ChromeTab, type DebuggerApi } from "./chrome-api.js";

/**
 * A `TabSurface` over `chrome.debugger`.
 *
 * The `TabTarget` a `TabSession` normally carries describes a CDP endpoint to dial. There is no
 * endpoint to dial here — Chrome routes by tab id — so the target is synthesised from what the tab
 * API already told us, and `webSocketDebuggerUrl` is empty on purpose: nothing in this subclass can
 * reach the code that would have used it, because `connect()` is never called and `send()` never
 * looks at the socket.
 */
export class DebuggerTabSurface extends TabSession {
  constructor(
    private readonly dbg: DebuggerApi,
    readonly tabId: number,
    listing: { title?: string; url?: string } = {},
  ) {
    const target: TabTarget = {
      id: String(tabId),
      title: listing.title ?? "",
      url: listing.url ?? "",
      webSocketDebuggerUrl: "",
    };
    super(target);
  }

  /** The one thing that differs from the daemon's CDP path: where the command is posted. */
  override send<T = unknown>(method: string, params?: Record<string, unknown>): Promise<T> {
    if (this.closed) return Promise.reject(new Error("tab detached"));
    return this.dbg.sendCommand({ tabId: this.tabId }, method, params ?? {}) as Promise<T>;
  }

  /** Detach the debugger as well as marking the surface closed, so Chrome drops the "CommandAGI is
   *  debugging this browser" banner instead of leaving it up over a tab nobody is driving. */
  override close(): void {
    if (this.closed) return;
    super.close();
    void this.dbg.detach({ tabId: this.tabId }).catch(() => {
      /* already detached (tab closed, or the user hit Cancel on the banner) */
    });
  }

  /** Mark this surface dead WITHOUT calling detach — for the `onDetach` event, where Chrome has
   *  already torn the session down and a detach call would just throw. */
  markDetached(): void {
    this.closed = true;
  }
}

/**
 * Attach the debugger to one tab and hand back its surface.
 *
 * Throws with the browser's own reason rather than degrading: an attach can fail because another
 * DevTools client already owns the tab, because the URL is one extensions may not debug
 * (`chrome://`, the Web Store), or because the tab is discarded. Each of those is a different thing
 * for the operator to do, and a null return would erase the difference.
 */
export async function attachTab(
  dbg: DebuggerApi,
  tabId: number,
  listing: { title?: string; url?: string } = {},
): Promise<DebuggerTabSurface> {
  await dbg.attach({ tabId }, CDP_VERSION);
  return new DebuggerTabSurface(dbg, tabId, listing);
}

/** URL schemes Chrome refuses to let an extension debug. Attaching throws on these, so an honest
 *  listing says so up front rather than offering a tab that cannot be driven. */
const UNDEBUGGABLE = /^(chrome|chrome-extension|devtools|edge|about|chrome-untrusted):/i;

/** True when a tab can actually be attached to — the test the listing and the picker share. */
export function isDebuggableTab(tab: ChromeTab): boolean {
  if (typeof tab.id !== "number" || tab.discarded) return false;
  const url = tab.url || tab.pendingUrl || "";
  if (!url || UNDEBUGGABLE.test(url)) return false;
  return !url.startsWith("https://chromewebstore.google.com/");
}

/**
 * This browser's tabs, in the `TabListing` shape the daemon's `TabProvider` already speaks — so a
 * tab list reads identically whether it came from a debug port, from the daemon, or from here.
 */
export async function listBrowserTabs(chrome: ChromeLike): Promise<TabListing[]> {
  const tabs = await chrome.tabs.query({});
  const [looked] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  return tabs.filter(isDebuggableTab).map((t) => ({
    id: String(t.id),
    title: t.title ?? "",
    url: t.url || t.pendingUrl || "",
    active: t.id === looked?.id,
  }));
}

/**
 * Every tab of this browser, as the machine's tab manager (host-core's `tabs` channel: `list_tabs`, `stream_tab`,
 * `open_tab`). An agent lists the tabs, sees which one the person is looking at, streams any of them as its own
 * `tab:<id>` channel and drives it, or opens a page in a new background tab — all in the person's own profile, with
 * their sign-ins. Attaching shows Chrome's "is debugging this browser" bar, which the person can cancel at any time.
 */
export class ExtensionTabs implements TabProvider {
  readonly transport = "extension";

  constructor(
    private readonly chrome: ChromeLike,
    private readonly attachments: { get(tabId: number, listing?: { title?: string; url?: string }): Promise<TabSurface> },
    /** How long `open` waits for the new tab's page to load, and how often it looks. */
    private readonly load: { waitMs: number; everyMs: number } = { waitMs: 10_000, everyMs: 200 },
  ) {}

  async available(): Promise<boolean> {
    return true;
  }

  listTabs(): Promise<TabListing[]> {
    return listBrowserTabs(this.chrome);
  }

  async attach(id: string): Promise<TabSurface> {
    const tabId = Number(id);
    if (!Number.isInteger(tabId)) throw new Error(`no tab ${id}`);
    const tab = await this.chrome.tabs.get(tabId);
    if (!isDebuggableTab(tab)) throw new Error(`tab ${id} is a page Chrome lets no extension drive (${tab.url ?? "discarded"})`);
    return this.attachments.get(tabId, { title: tab.title, url: tab.url || tab.pendingUrl });
  }

  /**
   * A new background tab, answered once its page has loaded (at most `load.waitMs`), so the answer and the `tab:<id>`
   * channel it streams on carry the page's title: a tab just made has none yet. A page that is still loading then is
   * answered as it is, its url as its title.
   */
  async open(url: string): Promise<TabListing> {
    let tab = await this.chrome.tabs.create({ url, active: false });
    if (typeof tab.id !== "number") throw new Error("Chrome opened no tab");
    const until = Date.now() + this.load.waitMs;
    while (tab.status !== "complete" && Date.now() < until) {
      await new Promise((r) => setTimeout(r, this.load.everyMs));
      tab = await this.chrome.tabs.get(tab.id!);
    }
    return { id: String(tab.id), title: tab.title ?? "", url: tab.url || tab.pendingUrl || url, active: false };
  }
}
